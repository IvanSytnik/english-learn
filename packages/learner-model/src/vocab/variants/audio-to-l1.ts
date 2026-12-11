import { VOCAB_VARIANT_MODE } from '@englishlearn/db/schemas';
import { glossOf } from '../text';
import {
  audioPromptOf,
  cardRng,
  choice,
  gradeChoice,
  pickFor,
  soundsLike,
  VocabCardError,
} from './shared';
import type { VocabVariant } from './types';

/**
 * Mode 1 by ear (B6.5 audio): the word read aloud, choose its meaning in the
 * learner's language — served on the en_to_l1 rung instead of it, chosen by
 * card seed among the eligible variants. Eligible when the word has a clip
 * and an IPA and the learner can listen; a word that sounds the same
 * (`write` for `right`) is never a distractor — two right answers by ear.
 */
export const audioToL1: VocabVariant<'audio_to_l1'> = {
  id: 'audio_to_l1',
  rung: 'en_to_l1',
  payloadMode: VOCAB_VARIANT_MODE.audio_to_l1,
  keyKind: 'choice',
  eligible: (target, ctx) => audioPromptOf(target, ctx) !== null,
  build(input) {
    const { target, locale } = input;
    const audioUrl = audioPromptOf(target, {});
    if (audioUrl === null) throw new VocabCardError(`"${target.lemma}" has no audio card`);
    const pool = input.pool.filter((l) => !soundsLike(l, target));
    const rng = cardRng(input, 'audio_to_l1');
    const correct = glossOf(target, locale);
    return choice(
      { mode: 'audio_to_l1', audioUrl },
      { option: correct, lexemeId: target.id },
      // The options are en_to_l1's: glosses, none sharing a content word (V2-14).
      pickFor({ ...input, pool }, rng, correct, (l) => glossOf(l, locale), {
        avoidGlossOverlap: true,
      }),
      rng,
    );
  },
  grade: gradeChoice,
};
