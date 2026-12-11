import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { PrismaClient } from '../generated/client/client';
import { AudioUrlSchema, type LexemeExample, LexemeExampleSchema } from '../schemas/lexeme';
import { lexemeIdentity } from './dataset';
import type { ExamplesSnapshot } from './examples-snapshot';
import type { IpaData } from './ipa-data';
import { ipaOf } from './ipa-data';
import type { LocalizationSnapshot } from './localization-snapshot';
import type { NormalizedLexemeEntry } from './normalize';

/**
 * Vocabulary audio (B6.4b, B6-SPEC V2-8 / V2-25): every catalogue word and
 * example sentence read aloud offline by Kokoro-82M (`tts/synthesize.py`),
 * one MP3 per distinct spoken text, stored in R2 under an opaque key.
 *
 * The key is `audio/vocab/<sha256>.mp3` over the spoken text (or the
 * phonemes), the voice and the toolchain — never a row id, because the URL
 * reaches the client (Axiom 3). The same text shares one object, and a
 * re-run finds the objects it made. Change the voice, the weights, the
 * processing or the encoding → bump TTS_TOOLCHAIN → every key changes.
 *
 * Flow (from packages/db): `vocab:tts-jobs` (this module → .cache/tts/jobs.jsonl)
 * → `vocab:tts` (Python, MP3s) → `vocab:audio-manifest` (data/audio-vocab.json,
 * committed) → `vocab:upload-audio` (R2) → `vocab:sync-audio` (the URLs into
 * Lexeme.audioUrl and each example's audioUrl).
 */

export const TTS_VOICE = 'af_heart';
/** Weights revision, library versions, mastering and encoding of tts/synthesize.py. */
export const TTS_TOOLCHAIN =
  'kokoro-82m-v1.0@f3ff357/kokoro-0.9.4/misaki-0.9.4/mp3-64k-24k-mono/v1';
export const AUDIO_KEY_PREFIX = 'audio/vocab/';
/** Jobs, MP3s and the clip log of `vocab:tts` (gitignored; never committed). */
export const TTS_CACHE_URL = new URL('../../.cache/tts/', import.meta.url);

/** What is read aloud: the text, or for a heteronym its phonemes (Kokoro's misaki set). */
export type SpokenUnit = { text: string; phonemes?: string };

export function audioHash(unit: SpokenUnit): string {
  const canonical = JSON.stringify({
    toolchain: TTS_TOOLCHAIN,
    voice: TTS_VOICE,
    text: unit.text,
    phonemes: unit.phonemes ?? null,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export const audioKey = (hash: string): string => `${AUDIO_KEY_PREFIX}${hash}.mp3`;

/**
 * `AUDIO_BASE_URL` checked: an https origin with no path, query or fragment,
 * so nothing but the opaque key can follow it.
 */
export function parseAudioBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`AUDIO_BASE_URL must be an https origin without a path: ${value}`);
  }
  return url.origin;
}

export function audioUrlFor(baseUrl: string, hash: string): string {
  return AudioUrlSchema.parse(`${parseAudioBaseUrl(baseUrl)}/${audioKey(hash)}`);
}

// --- Heteronyms: the word is read from its IPA -------------------------------

/**
 * Words whose pronunciation depends on the part of speech or sense. Kokoro
 * reads a lone word one way (`live` /laɪv/ for the verb too, `read` as /rɛd/),
 * so these lexemes are read from the IPA the page shows (B6.2c): the
 * lemmaKeys whose IPA differs by part of speech in the IPA file, plus these,
 * whose IPA file entry is one pronunciation for every sense or whose text is
 * read the other way.
 */
export const READ_FROM_IPA_EXTRA: readonly string[] = ['lead', 'read', 'separate', 'wind', 'wound'];

export function lemmaKeysReadFromIpa(ipa: Pick<IpaData, 'byPos'>): ReadonlySet<string> {
  return new Set([...Object.keys(ipa.byPos), ...READ_FROM_IPA_EXTRA]);
}

/** Two-symbol IPA first (greedy), then one symbol. */
const IPA_TO_KOKORO: readonly (readonly [string, string])[] = [
  ['aʊ', 'W'],
  ['aɪ', 'I'],
  ['eɪ', 'A'],
  ['oʊ', 'O'],
  ['ɔɪ', 'Y'],
  ['tʃ', 'ʧ'],
  ['dʒ', 'ʤ'],
  ['ɚ', 'əɹ'],
  ['ɝ', 'ɜɹ'],
  ['r', 'ɹ'],
  ...[...'ɑæɔɛɪiʊuʌə'].map((v) => [v, v] as const),
  ...[...'bdðfɡhklmnŋpsʃtθvwjzʒ'].map((c) => [c, c] as const),
];
const KOKORO_VOWEL_START = new Set([...'WIAOYɑæɔɛɪiʊuʌəɜ']);

/**
 * The IPA of ./ipa.ts (CMUdict, US) in Kokoro's phoneme set (misaki), word
 * by word. IPA puts a stress mark before the syllable, misaki before its
 * vowel, and misaki marks a one-syllable word too.
 */
export function ipaToKokoro(ipa: string): string {
  return ipa.split(' ').map(wordToKokoro).join(' ');
}

function wordToKokoro(ipa: string): string {
  const out: string[] = [];
  let pending: string | null = null;
  let vowels = 0;
  let marks = 0;
  for (let i = 0; i < ipa.length; ) {
    const ch = ipa[i] as string;
    if (ch === 'ˈ' || ch === 'ˌ') {
      pending = ch;
      marks += 1;
      i += 1;
      continue;
    }
    const hit = IPA_TO_KOKORO.find(([from]) => ipa.startsWith(from, i));
    if (!hit) throw new Error(`ipaToKokoro: unknown symbol ${JSON.stringify(ch)} in ${ipa}`);
    const [from, to] = hit;
    if (KOKORO_VOWEL_START.has(to[0] as string)) {
      vowels += 1;
      if (pending) out.push(pending);
      pending = null;
    }
    out.push(to);
    i += from.length;
  }
  if (pending) throw new Error(`ipaToKokoro: a stress mark with no vowel after it in ${ipa}`);
  const phonemes = out.join('');
  if (marks > 0 || vowels === 0) return phonemes;
  // One syllable, no mark: misaki stresses the vowel.
  const v = out.findIndex((p) => KOKORO_VOWEL_START.has(p[0] as string));
  return [...out.slice(0, v), 'ˈ', ...out.slice(v)].join('');
}

/** How a lexeme's headword is read. A heteronym without IPA falls back to its text. */
export function spokenWord(
  lexeme: { lemma: string; lemmaKey: string; ipa: string | null | undefined },
  readFromIpa: ReadonlySet<string>,
): SpokenUnit {
  if (lexeme.ipa && readFromIpa.has(lexeme.lemmaKey)) {
    return { text: lexeme.lemma, phonemes: ipaToKokoro(lexeme.ipa) };
  }
  return { text: lexeme.lemma };
}

// --- Jobs: what the catalogue reads aloud --------------------------------------

export type AudioJob = SpokenUnit & { hash: string };

export type AudioJobsReport = {
  jobs: AudioJob[];
  words: number;
  wordsFromIpa: number;
  sentences: number;
};

/**
 * Every spoken unit of the committed catalogue, one job per distinct hash,
 * sorted by hash: each lexeme's headword, and the sentences the database
 * holds after the import (localization snapshot, examples[0…]) and
 * vocab:sync-examples (examples snapshot).
 */
export function catalogueAudioJobs(input: {
  lexemes: readonly NormalizedLexemeEntry[];
  ipa: Pick<IpaData, 'entries' | 'byPos'>;
  localization: Pick<LocalizationSnapshot, 'entries'>;
  examples: Pick<ExamplesSnapshot, 'entries'>;
}): AudioJobsReport {
  const readFromIpa = lemmaKeysReadFromIpa(input.ipa);
  const jobs = new Map<string, AudioJob>();
  const add = (unit: SpokenUnit) => {
    const hash = audioHash(unit);
    if (!jobs.has(hash)) jobs.set(hash, { hash, ...unit });
  };
  let wordsFromIpa = 0;
  for (const l of input.lexemes) {
    const unit = spokenWord({ ...l, ipa: ipaOf(input.ipa, l) }, readFromIpa);
    if (unit.phonemes) wordsFromIpa += 1;
    add(unit);
  }
  const sentences = new Set<string>();
  for (const e of input.localization.entries)
    for (const ex of e.examples) sentences.add(ex.sentence);
  for (const e of input.examples.entries) for (const ex of e.examples) sentences.add(ex.sentence);
  for (const s of sentences) add({ text: s });
  return {
    jobs: [...jobs.values()].sort((a, b) => (a.hash < b.hash ? -1 : 1)),
    words: input.lexemes.length,
    wordsFromIpa,
    sentences: sentences.size,
  };
}

// --- Manifest: the clips that exist --------------------------------------------

export const AUDIO_MANIFEST_URL = new URL('../../data/audio-vocab.json', import.meta.url);

const HashSchema = z.string().regex(/^[0-9a-f]{64}$/u);

export const AudioManifestSchema = z
  .object({
    source: z
      .object({
        model: z.string().min(1),
        voice: z.literal(TTS_VOICE),
        toolchain: z.literal(TTS_TOOLCHAIN),
        format: z.literal('audio/mpeg'),
        updatedAt: z.iso.datetime(),
      })
      .strict(),
    /** [hash, durationMs, bytes], sorted by hash. */
    clips: z.array(z.tuple([HashSchema, z.number().int().positive(), z.number().int().positive()])),
  })
  .strict()
  .refine((m) => m.clips.every((c, i) => i === 0 || (m.clips[i - 1]?.[0] ?? '') < c[0]), {
    message: 'clips must be sorted by hash, without duplicates',
    path: ['clips'],
  });
export type AudioManifest = z.infer<typeof AudioManifestSchema>;

export function loadAudioManifest(url: URL = AUDIO_MANIFEST_URL): AudioManifest {
  return AudioManifestSchema.parse(JSON.parse(readFileSync(url, 'utf8')) as unknown);
}

/** One clip per line, so a re-run diffs by clip. */
export function serializeAudioManifest(manifest: AudioManifest): string {
  const clips = manifest.clips.map((c) => `    ${JSON.stringify(c)}`);
  return `{\n  "source": ${JSON.stringify(manifest.source)},\n  "clips": [\n${clips.join(',\n')}\n  ]\n}\n`;
}

// --- Sync: the URLs into the database ------------------------------------------

export const AUDIO_CHUNK_SIZE = 500;

export type SyncAudioReport = {
  lexemes: number;
  wordsWithAudio: number;
  examples: number;
  examplesWithAudio: number;
  /** Headwords with no clip in the manifest (first 20). */
  wordsWithoutClip: string[];
  /** Rows whose audioUrl or examples would change (written unless dry run). */
  changed: number;
  written: number;
  chunks: number;
};

/**
 * Sets `Lexeme.audioUrl` and each example's `audioUrl` to the URL of its
 * clip — or clears it when the manifest has no clip for what the row says
 * now (an edited sentence loses its stale audio). The hash is computed from
 * the row, never looked up by id. A re-run writes nothing; a row that
 * changed since it was read is not written (`written` < `changed`).
 */
export async function syncAudio(
  db: Pick<PrismaClient, 'lexeme' | '$executeRaw'>,
  input: {
    clips: ReadonlySet<string>;
    baseUrl: string;
    readFromIpa: ReadonlySet<string>;
  },
  options: { dryRun?: boolean; lemmaKeyPrefix?: string; chunkSize?: number } = {},
): Promise<SyncAudioReport> {
  const urlOf = (unit: SpokenUnit): string | null => {
    const hash = audioHash(unit);
    return input.clips.has(hash) ? audioUrlFor(input.baseUrl, hash) : null;
  };
  const rows = await db.lexeme.findMany({
    where: options.lemmaKeyPrefix ? { lemmaKey: { startsWith: options.lemmaKeyPrefix } } : {},
    select: {
      id: true,
      lemma: true,
      lemmaKey: true,
      pos: true,
      sense: true,
      ipa: true,
      audioUrl: true,
      examples: true,
    },
    orderBy: [{ lemmaKey: 'asc' }, { pos: 'asc' }, { sense: 'asc' }],
  });
  const report: SyncAudioReport = {
    lexemes: rows.length,
    wordsWithAudio: 0,
    examples: 0,
    examplesWithAudio: 0,
    wordsWithoutClip: [],
    changed: 0,
    written: 0,
    chunks: 0,
  };
  const writes: {
    id: string;
    beforeAudio: string | null;
    beforeExamples: unknown;
    audioUrl: string | null;
    examples: LexemeExample[];
  }[] = [];
  for (const row of rows) {
    const audioUrl = urlOf(spokenWord(row, input.readFromIpa));
    if (audioUrl) report.wordsWithAudio += 1;
    else if (report.wordsWithoutClip.length < 20) {
      report.wordsWithoutClip.push(lexemeIdentity(row).replaceAll('\u0000', ' '));
    }
    const current = z.array(LexemeExampleSchema).parse(row.examples);
    const examples = current.map(({ audioUrl: _old, ...ex }): LexemeExample => {
      const url = urlOf({ text: ex.sentence });
      return url ? { ...ex, audioUrl: url } : ex;
    });
    report.examples += examples.length;
    report.examplesWithAudio += examples.filter((ex) => ex.audioUrl).length;
    const same =
      audioUrl === row.audioUrl && examples.every((ex, i) => ex.audioUrl === current[i]?.audioUrl);
    if (same) continue;
    writes.push({
      id: row.id,
      beforeAudio: row.audioUrl,
      beforeExamples: row.examples,
      audioUrl,
      examples: z.array(LexemeExampleSchema).parse(examples),
    });
  }
  report.changed = writes.length;
  if (options.dryRun) return report;
  const size = options.chunkSize ?? AUDIO_CHUNK_SIZE;
  for (let i = 0; i < writes.length; i += size) {
    const chunk = writes.slice(i, i + size);
    report.written += await db.$executeRaw`
      UPDATE "public"."Lexeme" AS l
      SET "audioUrl" = v.audio, "examples" = v.examples::jsonb
      FROM unnest(
        ${chunk.map((w) => w.id)}::text[],
        ${chunk.map((w) => w.beforeAudio)}::text[],
        ${chunk.map((w) => JSON.stringify(w.beforeExamples))}::text[],
        ${chunk.map((w) => w.audioUrl)}::text[],
        ${chunk.map((w) => JSON.stringify(w.examples))}::text[]
      ) AS v(id, before_audio, before_examples, audio, examples)
      WHERE l."id" = v.id
        AND l."audioUrl" IS NOT DISTINCT FROM v.before_audio
        AND l."examples" = v.before_examples::jsonb`;
    report.chunks += 1;
  }
  return report;
}
