import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../create-client';
import type { PrismaClient } from '../../generated/client/client';
import { AUDIO_URL_PATTERN } from '../../schemas/lexeme';
import { audioHash, audioUrlFor, ipaToKokoro, syncAudio } from '../audio';
import { importCefrJ } from '../import';
import { type CefrJEntry, normalizeDataset } from '../normalize';

/**
 * vocab:sync-audio against a real Postgres (B6.4b): URLs land on headwords
 * and examples, a re-run writes nothing, a dry run writes nothing, an edited
 * sentence or a clip gone from the manifest loses its URL, and no URL carries
 * a row id (V2-25). Rows carry this run's tag and are deleted.
 */

const url = process.env.DIAG_DB_TEST_URL;
if (!url && process.env.CI) {
  throw new Error('DIAG_DB_TEST_URL is not set in CI: the audio sync DB tests would be skipped');
}

const RUN = `test-audio-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const k = (w: string) => `${RUN}-${w}`;
const BASE = 'https://audio.example.org';

const ENTRIES: CefrJEntry[] = [
  { lemma: k('apple'), pos: 'noun', cefrJLevel: 'A1', topic: 'food_drink' },
  { lemma: k('live'), pos: 'verb', cefrJLevel: 'A1', topic: 'food_drink' },
  { lemma: k('live'), pos: 'adjective', cefrJLevel: 'B1', topic: 'food_drink' },
];
const DATASET = normalizeDataset({
  source: {
    name: 'CEFR-J Wordlist',
    version: 'test',
    citation: 'c',
    url: 'https://example.org/cefrj.csv',
    terms: 't',
    selection: 's',
    topics: 'x',
  },
  entries: ENTRIES,
}).lexemes;
const READ_FROM_IPA = new Set([k('live')]);
const SENTENCES = {
  apple: ['I eat an apple every day.', 'The apple is red.'],
  live: ['We live in a small town.'],
};
const example = (sentence: string, clozeTarget: string) => ({
  sentence,
  translation: { ru: 'x', uk: 'x', de: 'x' },
  clozeTarget,
});
const ours = { lemmaKey: { startsWith: RUN } };

describe.skipIf(!url)('vocab:sync-audio (real Postgres)', () => {
  let db: PrismaClient;
  const all = new Set([
    audioHash({ text: k('apple') }),
    audioHash({ text: k('live'), phonemes: ipaToKokoro('lɪv') }),
    audioHash({ text: k('live'), phonemes: ipaToKokoro('laɪv') }),
    ...[...SENTENCES.apple, ...SENTENCES.live].map((text) => audioHash({ text })),
  ]);
  const input = (clips: ReadonlySet<string> = all) => ({
    clips,
    baseUrl: BASE,
    readFromIpa: READ_FROM_IPA,
  });
  // By the part of speech as text (Postgres orders an enum by declaration).
  const rows = async () =>
    (
      await db.lexeme.findMany({
        where: ours,
        select: { id: true, pos: true, audioUrl: true, examples: true },
      })
    ).sort((a, b) => (a.pos < b.pos ? -1 : 1));

  beforeAll(async () => {
    db = createPrismaClient(url);
  });

  beforeEach(async () => {
    await db.item.deleteMany({ where: { lexeme: ours } });
    await db.lexeme.deleteMany({ where: ours });
    await db.concept.deleteMany({ where: { id: { startsWith: `${RUN}.` } } });
    await importCefrJ(db, DATASET, { conceptPrefix: RUN });
    await db.lexeme.updateMany({
      where: { lemmaKey: k('apple') },
      data: { ipa: 'ˈæpəl', examples: SENTENCES.apple.map((s) => example(s, 'apple')) },
    });
    await db.lexeme.updateMany({
      where: { lemmaKey: k('live'), pos: 'VERB' },
      data: { ipa: 'lɪv', examples: SENTENCES.live.map((s) => example(s, 'live')) },
    });
    await db.lexeme.updateMany({
      where: { lemmaKey: k('live'), pos: 'ADJECTIVE' },
      data: { ipa: 'laɪv' },
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.item.deleteMany({ where: { lexeme: ours } });
    await db.lexeme.deleteMany({ where: ours });
    await db.concept.deleteMany({ where: { id: { startsWith: `${RUN}.` } } });
    await db.$disconnect();
  });

  it('a dry run counts and writes nothing', async () => {
    const r = await syncAudio(db, input(), { lemmaKeyPrefix: RUN, dryRun: true });
    expect(r).toMatchObject({
      lexemes: 3,
      wordsWithAudio: 3,
      examples: 3,
      examplesWithAudio: 3,
      changed: 3,
      written: 0,
    });
    expect((await rows()).every((row) => row.audioUrl === null)).toBe(true);
  });

  it('writes opaque URLs on headwords and examples; a re-run writes nothing', async () => {
    const r = await syncAudio(db, input(), { lemmaKeyPrefix: RUN, chunkSize: 2 });
    expect(r).toMatchObject({ changed: 3, written: 3, chunks: 2, wordsWithoutClip: [] });

    const after = await rows();
    const [adjective, noun, verb] = after; // ADJECTIVE < NOUN < VERB
    expect(noun?.audioUrl).toBe(audioUrlFor(BASE, audioHash({ text: k('apple') })));
    expect(verb?.audioUrl).toBe(
      audioUrlFor(BASE, audioHash({ text: k('live'), phonemes: 'lˈɪv' })),
    );
    expect(adjective?.audioUrl).not.toBe(verb?.audioUrl); // /laɪv/ vs /lɪv/
    expect((noun?.examples as { audioUrl?: string }[]).map((e) => e.audioUrl)).toEqual(
      SENTENCES.apple.map((text) => audioUrlFor(BASE, audioHash({ text }))),
    );

    // V2-25: no URL carries the id of a lexeme or of its item.
    const ids = [
      ...after.map((row) => row.id),
      ...(await db.item.findMany({ where: { lexeme: ours }, select: { id: true } })).map(
        (i) => i.id,
      ),
    ];
    const urls = after.flatMap((row) => [
      row.audioUrl,
      ...(row.examples as { audioUrl?: string }[]).map((e) => e.audioUrl),
    ]);
    expect(urls).toHaveLength(6);
    for (const u of urls) {
      expect(u).toMatch(AUDIO_URL_PATTERN);
      for (const id of ids) expect(u).not.toContain(id);
    }

    expect(await syncAudio(db, input(), { lemmaKeyPrefix: RUN })).toMatchObject({
      changed: 0,
      written: 0,
      chunks: 0,
    });
  });

  it('an edited sentence and a clip gone from the manifest lose their URL', async () => {
    await syncAudio(db, input(), { lemmaKeyPrefix: RUN });
    // An edit of the sentence text that keeps the example's audioUrl.
    const apple = await db.lexeme.findFirstOrThrow({ where: { lemmaKey: k('apple') } });
    const synced = apple.examples as { sentence: string; audioUrl?: string }[];
    expect(synced[0]?.audioUrl).toMatch(AUDIO_URL_PATTERN);
    await db.lexeme.update({
      where: { id: apple.id },
      data: {
        examples: synced.map((e, i) =>
          i === 0 ? { ...e, sentence: 'I eat a green apple every day.' } : e,
        ),
      },
    });
    const without = new Set(all);
    without.delete(audioHash({ text: k('live'), phonemes: 'lˈIv' }));

    const r = await syncAudio(db, input(without), { lemmaKeyPrefix: RUN });
    expect(r).toMatchObject({ changed: 2, written: 2, wordsWithAudio: 2, examplesWithAudio: 2 });
    expect(r.wordsWithoutClip).toEqual([`${k('live')} ADJECTIVE `]);
    const [adjective, noun] = await rows();
    expect(adjective?.audioUrl).toBeNull();
    const examples = noun?.examples as { sentence: string; audioUrl?: string }[];
    expect(examples[0]).not.toHaveProperty('audioUrl');
    expect(examples[1]?.audioUrl).toBe(
      audioUrlFor(BASE, audioHash({ text: SENTENCES.apple[1] as string })),
    );
  });
});
