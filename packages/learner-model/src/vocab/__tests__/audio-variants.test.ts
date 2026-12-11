import { describe, expect, it } from 'vitest';
import { buildVocabCard, buildVocabVariant } from '../card';
import { gradeVocabAnswer } from '../grade';
import { buildVocabIntro } from '../intro';
import type { VocabLexeme } from '../types';
import { RUNG_VARIANTS, VocabCardError } from '../variants';
import { audioToL1 } from '../variants/audio-to-l1';
import { dictation } from '../variants/dictation';
import { lex } from './fixtures';

/** B6.5 audio: `audio_to_l1` (rung 1) and `dictation` (rung 4) — eligibility, homophones, keys. */

const clip = (n: number) =>
  `https://audio.example.com/audio/vocab/${String(n).padStart(64, '0')}.mp3`;
const voiced = (
  lemma: string,
  ipa: string | null,
  n: number | null,
  opts: Parameters<typeof lex>[1] = {},
): VocabLexeme => ({ ...lex(lemma, opts), ipa, audioUrl: n === null ? null : clip(n) });

const right = voiced('right', 'raɪt', 1, { pos: 'ADJECTIVE' });
const write = voiced('write', 'raɪt', 2, { pos: 'VERB' });
const apple = voiced('apple', 'ˈæpəl', 3, { variants: ['aple'] });
const OTHERS = ['bread', 'milk', 'cheese', 'egg', 'rice'].map((w, i) =>
  voiced(w, `ipa-${w}`, 10 + i),
);
const POOL = [right, write, apple, ...OTHERS];

const ctx = (pool: readonly VocabLexeme[], listening?: boolean) => ({
  pool,
  locale: 'ru' as const,
  seed: 's',
  ...(listening === undefined ? {} : { listening }),
});
const SEEDS = Array.from({ length: 60 }, (_, i) => `u:i:${i}`);

describe('the rungs serve the audio variants', () => {
  it('audio_to_l1 on en_to_l1, dictation on cued_recall', () => {
    expect(RUNG_VARIANTS.en_to_l1).toEqual(['en_to_l1', 'audio_to_l1']);
    expect(RUNG_VARIANTS.cued_recall).toEqual(['cued_recall', 'dictation']);
  });
});

describe('audio_to_l1', () => {
  it('eligible with a clip and an IPA, unless the learner cannot listen', () => {
    expect(audioToL1.eligible(apple, ctx(POOL))).toBe(true);
    expect(audioToL1.eligible(apple, ctx(POOL, true))).toBe(true);
    expect(audioToL1.eligible(apple, ctx(POOL, false))).toBe(false);
  });

  it('no clip or no IPA (homophones unknown): not eligible', () => {
    expect(audioToL1.eligible(voiced('pear', 'pɛr', null), ctx(POOL))).toBe(false);
    expect(audioToL1.eligible(voiced('pear', null, 4), ctx(POOL))).toBe(false);
  });

  it('a homophone with its own meaning is never a distractor', () => {
    // Same POS-less tier for everything: `write` would be a candidate on every seed.
    for (const seed of SEEDS) {
      const card = buildVocabVariant(
        { target: right, pool: POOL, locale: 'ru', seed },
        'audio_to_l1',
      );
      expect(card.view.mode).toBe('audio_to_l1');
      if (card.key.kind !== 'choice') throw new Error('choice key expected');
      expect(card.key.optionLexemeIds).not.toContain(write.id);
      expect(card.key.optionLexemeIds[card.key.correctIndex]).toBe(right.id);
    }
  });

  it('the view is the clip and glosses — never the word, its IPA or an id', () => {
    const card = buildVocabVariant(
      { target: apple, pool: POOL, locale: 'ru', seed: 's' },
      'audio_to_l1',
    );
    expect(card.view).toMatchObject({ mode: 'audio_to_l1', audioUrl: clip(3) });
    const json = JSON.stringify(card.view);
    for (const leak of ['apple', 'ˈæpəl', apple.id]) {
      expect(json.replace('apple-ru', '')).not.toContain(leak);
    }
    if (card.view.mode !== 'audio_to_l1') throw new Error('unreachable');
    expect(card.view.options).toContain('apple-ru');
    if (card.key.kind !== 'choice') throw new Error('choice key expected');
    expect(gradeVocabAnswer(card.key, { kind: 'choice', index: card.key.correctIndex })).toBe(
      'CORRECT',
    );
  });

  it('building it for a word without a clip throws (a forged sealed variant)', () => {
    const silent = voiced('pear', 'pɛr', null);
    expect(() =>
      buildVocabVariant(
        { target: silent, pool: [...POOL, silent], locale: 'ru', seed: 's' },
        'audio_to_l1',
      ),
    ).toThrow(VocabCardError);
  });

  it('the rung serves both variants by seed, and only en_to_l1 when the learner cannot listen', () => {
    const served = (listening?: boolean) =>
      new Set(
        SEEDS.map(
          (seed) =>
            buildVocabCard({
              target: apple,
              pool: POOL,
              mode: 'en_to_l1',
              locale: 'ru',
              seed,
              listening,
            }).view.mode,
        ),
      );
    expect(served()).toEqual(new Set(['en_to_l1', 'audio_to_l1']));
    expect(served(false)).toEqual(new Set(['en_to_l1']));
  });
});

describe('dictation', () => {
  it('eligible with a clip, an IPA and no homophone in the pool', () => {
    expect(dictation.eligible(apple, ctx(POOL))).toBe(true);
    expect(dictation.eligible(apple, ctx(POOL, false))).toBe(false);
  });

  it('a published homophone makes it ineligible (right / write), both ways', () => {
    expect(dictation.eligible(right, ctx(POOL))).toBe(false);
    expect(dictation.eligible(write, ctx(POOL))).toBe(false);
    // Without the other one in the pool, each is fine.
    expect(dictation.eligible(right, ctx(POOL.filter((l) => l !== write)))).toBe(true);
  });

  it('another sense of the same lemma is not a homophone', () => {
    const bankNoun = voiced('bank', 'bæŋk', 5, { id: 'lx.bank.n' });
    const bankVerb = voiced('bank', 'bæŋk', 5, { pos: 'VERB', id: 'lx.bank.v' });
    expect(dictation.eligible(bankNoun, ctx([...POOL, bankNoun, bankVerb]))).toBe(true);
  });

  it('accepts the lemma and its spellings; a same-gloss word is just wrong, not a synonym', () => {
    const card = buildVocabVariant(
      { target: apple, pool: POOL, locale: 'ru', seed: 's' },
      'dictation',
    );
    expect(card.view).toEqual({ mode: 'dictation', audioUrl: clip(3) });
    expect(card.key).toEqual({
      kind: 'text',
      mode: 'dictation',
      accepted: ['apple', 'aple'],
      synonyms: [],
    });
    if (card.key.kind !== 'text') throw new Error('text key expected');
    expect(gradeVocabAnswer(card.key, { kind: 'text', text: ' Apple ' })).toBe('CORRECT');
    expect(gradeVocabAnswer(card.key, { kind: 'text', text: 'aple' })).toBe('CORRECT');
    expect(gradeVocabAnswer(card.key, { kind: 'text', text: 'appel' })).toBe('INCORRECT');
    expect(gradeVocabAnswer(card.key, { kind: 'dont_know' })).toBe('DONT_KNOW');
  });

  it('a homophone sealed into a forged ref cannot be built', () => {
    expect(() =>
      buildVocabVariant({ target: right, pool: POOL, locale: 'ru', seed: 's' }, 'dictation'),
    ).toThrow(VocabCardError);
  });

  it('the rung serves cued_recall alone when dictation is not eligible', () => {
    const served = (target: VocabLexeme, listening?: boolean) =>
      new Set(
        SEEDS.map(
          (seed) =>
            buildVocabCard({
              target,
              pool: POOL,
              mode: 'cued_recall',
              locale: 'ru',
              seed,
              listening,
            }).view.mode,
        ),
      );
    expect(served(apple)).toEqual(new Set(['cued_recall', 'dictation']));
    expect(served(apple, false)).toEqual(new Set(['cued_recall']));
    expect(served(right)).toEqual(new Set(['cued_recall']));
  });
});

describe('a word without audio is served exactly as before B6.5 audio', () => {
  it('no clip: the rungs never pick an audio variant', () => {
    const plain = lex('apple');
    for (const mode of ['en_to_l1', 'cued_recall'] as const) {
      for (const seed of SEEDS) {
        const card = buildVocabCard({
          target: plain,
          pool: [plain, ...OTHERS],
          mode,
          locale: 'ru',
          seed,
        });
        expect(card.view.mode).toBe(mode);
      }
    }
  });
});

describe('the intro card carries the clips', () => {
  it('the word and its example, null when absent', () => {
    const withExample: VocabLexeme = {
      ...apple,
      examples: [
        {
          sentence: 'I eat an apple.',
          translation: { ru: 'x' },
          clozeTarget: 'apple',
          audioUrl: clip(9),
        },
      ],
    };
    const view = buildVocabIntro(withExample, { locale: 'ru', learnerLevel: null, seed: 's' });
    expect(view.audioUrl).toBe(clip(3));
    expect(view.example?.audioUrl).toBe(clip(9));
    const silent = buildVocabIntro(lex('apple'), { locale: 'ru', learnerLevel: null, seed: 's' });
    expect(silent.audioUrl).toBeNull();
    expect(silent.example?.audioUrl).toBeNull();
  });
});
