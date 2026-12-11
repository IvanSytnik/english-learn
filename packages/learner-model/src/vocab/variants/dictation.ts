import { VOCAB_VARIANT_MODE } from '@englishlearn/db/schemas';
import { normalizeAnswer } from '../text';
import type { VocabLexeme } from '../types';
import { audioPromptOf, gradeText, soundsLike, VocabCardError } from './shared';
import type { VariantContext, VocabVariant } from './types';

/**
 * Mode 4 by ear (B6.5 audio): the word read aloud, type it — served on the
 * cued_recall rung instead of it, chosen by card seed. Eligible when the
 * word has a clip and an IPA, the learner can listen, and no published word
 * sounds the same: `right` heard could be `write`, and the clip alone cannot
 * say which. The accepted answers are cued recall's (the lemma and its
 * spellings); there are no synonyms — what was heard is one word.
 */
export const dictation: VocabVariant<'dictation'> = {
  id: 'dictation',
  rung: 'cued_recall',
  payloadMode: VOCAB_VARIANT_MODE.dictation,
  keyKind: 'text',
  eligible: (target, ctx) => dictationClip(target, ctx) !== null,
  build({ target, pool }) {
    const audioUrl = dictationClip(target, { pool, listening: true });
    if (audioUrl === null) throw new VocabCardError(`"${target.lemma}" has no dictation card`);
    const accepted = [...new Set([target.lemma, ...target.variants].map(normalizeAnswer))];
    return {
      view: { mode: 'dictation', audioUrl },
      key: { kind: 'text', mode: 'dictation', accepted, synonyms: [] },
    };
  },
  grade: gradeText,
};

function dictationClip(
  target: VocabLexeme,
  ctx: Pick<VariantContext, 'pool' | 'listening'>,
): string | null {
  const audioUrl = audioPromptOf(target, ctx);
  if (audioUrl === null || ctx.pool.some((l) => soundsLike(l, target))) return null;
  return audioUrl;
}
