import {
  type PartOfSpeechValue,
  type PracticeModeValue,
  VOCAB_VARIANT_MODE,
  type VocabLocaleValue,
  type VocabVariantValue,
} from '@englishlearn/db/schemas';
import type { CEFRLevel } from '../core/graph/types';

/**
 * Plain data the vocabulary engine works on: a PUBLISHED Lexeme joined with
 * its VOCAB_WORD item (concept, spelling variants). No Prisma here — the
 * caller loads and maps rows; everything in vocab/ is a pure function of it.
 */
export type VocabLexeme = {
  id: string;
  /** Display form ("English", "look up"). */
  lemma: string;
  /** Comparison key, lower(trim(lemma)). */
  lemmaKey: string;
  pos: PartOfSpeechValue;
  cefrLevel: CEFRLevel;
  /** Topic concept of the word's item (`vocab.<topic>.<level>`). */
  conceptId: string;
  ipa?: string | null;
  definitions: { en: string };
  translations: { ru?: string; uk?: string; de?: string };
  examples: readonly VocabExample[];
  /**
   * Lexeme.collocations (`make a decision`): the collocation card and the
   * intro card (B6.5). Absent = none.
   */
  collocations?: readonly string[];
  /** Other accepted spellings (Item.content.variants). */
  variants: readonly string[];
  /**
   * The word read aloud (B6.4b, an opaque content-hash URL): the audio cards
   * and the intro card's play button (B6.5 audio). Absent = no clip yet.
   */
  audioUrl?: string | null;
};

export type VocabExample = {
  sentence: string;
  translation: { ru?: string; uk?: string; de?: string };
  /** Surface form to blank out; may be inflected ("ran" for "run"). */
  clozeTarget: string;
  /** The sentence read aloud (B6.4b); absent until synced. */
  audioUrl?: string;
};

/**
 * Language of the learner-side text: the gloss (modes 1, 2, 4, 5). `en` is
 * the learner whose native language is `other` (or unknown) — there is no
 * English gloss, so the English definition stands in.
 */
export type VocabLocale = VocabLocaleValue;

/**
 * The five practice modes of the word ladder (B2.1 / B2.5) — the first five
 * ids of the payload's `variant` enum (@englishlearn/db). That enum also
 * holds variant ids accepted schema-first before any card serves them
 * (B6.5), so the rungs are listed here, checked against it at compile time.
 */
export const VOCAB_MODES = Object.freeze([
  'en_to_l1',
  'l1_to_en',
  'cloze',
  'cued_recall',
  'full_recall',
] as const satisfies readonly VocabVariantValue[]);
export type VocabMode = (typeof VOCAB_MODES)[number];

/**
 * Every card the engine builds: the five rungs and the variants served on a
 * rung instead of its own card (B6.5, B6-SPEC §3). The payload's `variant`
 * records which one was shown.
 */
export const VOCAB_CARD_VARIANTS = Object.freeze([
  ...VOCAB_MODES,
  'definition_to_en',
  'collocation',
  'audio_to_l1',
  'dictation',
] as const satisfies readonly VocabVariantValue[]);
export type VocabVariantId = (typeof VOCAB_CARD_VARIANTS)[number];

/** The event payload's coarser mode (LearnerEvent `mode`) of each card. */
export const PAYLOAD_MODE: Readonly<Record<VocabVariantId, PracticeModeValue>> = Object.freeze(
  Object.fromEntries(VOCAB_CARD_VARIANTS.map((m) => [m, VOCAB_VARIANT_MODE[m]])) as Record<
    VocabVariantId,
    PracticeModeValue
  >,
);
