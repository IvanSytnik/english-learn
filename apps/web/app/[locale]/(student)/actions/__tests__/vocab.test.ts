import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  auth,
  getLocale,
  nextVocab,
  recordVocabOutcome,
  getVocabPool,
  getNativeLanguage,
  hasItemReviewState,
  setDailyVocabLimit,
  overview,
  remainingNew,
} = vi.hoisted(() => ({
  auth: vi.fn(),
  getLocale: vi.fn(),
  nextVocab: vi.fn(),
  recordVocabOutcome: vi.fn(),
  getVocabPool: vi.fn(),
  getNativeLanguage: vi.fn(),
  hasItemReviewState: vi.fn(),
  setDailyVocabLimit: vi.fn(),
  overview: vi.fn(),
  remainingNew: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@englishlearn/db', () => ({ prisma: { tag: 'prisma' } }));
vi.mock('@englishlearn/db/queries/student-profile', () => ({ getNativeLanguage }));
vi.mock('@englishlearn/db/queries/vocab-session', () => ({
  hasItemReviewState,
  setDailyVocabLimit,
}));
vi.mock('@/lib/auth', () => ({ auth }));
vi.mock('next-intl/server', () => ({ getLocale }));
vi.mock('@/lib/learner', () => ({
  learnerService: { recordVocabOutcome },
  vocabSessionService: { nextVocab, overview, remainingNew },
}));
vi.mock('@/lib/vocab-pool', () => ({ getVocabPool }));
vi.stubEnv('AUTH_SECRET', 'test-secret-at-least-16-chars');

const {
  nextVocabCardAction,
  skipListeningAction,
  startVocabProofAction,
  startWordProofAction,
  submitVocabAttemptAction,
  updateDailyVocabLimitAction,
  vocabOverviewAction,
} = await import('@/app/[locale]/(student)/actions/vocab');
const { decryptVocabRef, encryptVocabRef } = await import('@/lib/crypto/vocab-ref');

const USER = 'user_1';
const CONCEPT = 'vocab.food_drink.a1';
const word = (lemma: string, ru: string) => ({
  itemId: `item-${lemma}`,
  id: `lex-${lemma}`,
  lemma,
  lemmaKey: lemma,
  pos: 'NOUN' as const,
  cefrLevel: 'A1' as const,
  conceptId: CONCEPT,
  ipa: null,
  definitions: { en: `a kind of ${lemma}` },
  translations: { ru },
  examples: [{ sentence: `The ${lemma} is good.`, translation: { ru: 'x' }, clozeTarget: lemma }],
  variants: [],
});
const LEXEMES = [
  word('apple', 'яблоко'),
  word('bread', 'хлеб'),
  word('cheese', 'сыр'),
  word('milk', 'молоко'),
  word('honey', 'мёд'),
];
const APPLE = 'item-apple';

const selection = (over = {}) => ({
  ok: true,
  itemId: APPLE,
  reason: 'NEW',
  mode: 'en_to_l1',
  lastReviewAt: null,
  remainingNew: 9,
  ...over,
});

/** The write path's idempotency, as recordVocabOutcome keeps it: one outcome per key. */
let byKey: Map<string, { correct: boolean; dontKnow: boolean; hinted: boolean }>;
function idempotentRecord(input: {
  idempotencyKey?: string;
  correct?: boolean;
  dontKnow?: boolean;
}) {
  const base = {
    ok: true,
    occurredAt: 1n,
    rating: input.correct ? 'GOOD' : 'AGAIN',
    conceptId: CONCEPT,
    pKnownBefore: 0.3,
    pKnownAfter: 0.4,
    nextDueAt: 2n,
    scheduledDays: 0,
    cardStatus: 'LEARNING',
    stageBefore: 'NOT_STARTED',
    stageAfter: 'NOT_STARTED',
  };
  const key = input.idempotencyKey;
  const original = key ? byKey.get(key) : undefined;
  if (original) return Promise.resolve({ ...base, duplicate: true, original });
  if (key) {
    byKey.set(key, {
      correct: input.correct === true,
      dontKnow: input.dontKnow === true,
      hinted: false,
    });
  }
  return Promise.resolve({ ...base, duplicate: false });
}

/** A served question's ref; a new word's intro card is passed first (B6.5). */
async function servedRef(over = {}) {
  nextVocab.mockResolvedValueOnce(selection(over));
  let out = await nextVocabCardAction({ timeZone: 'Europe/Berlin' });
  if (out.ok && out.value.status === 'intro') {
    out = await nextVocabCardAction({ timeZone: 'Europe/Berlin', afterIntro: out.value.vocabRef });
  }
  if (!out.ok || out.value.status !== 'card') throw new Error('expected a card');
  return out.value.vocabRef;
}

beforeEach(() => {
  vi.clearAllMocks();
  byKey = new Map();
  auth.mockResolvedValue({ user: { id: USER, role: 'STUDENT' } });
  getLocale.mockResolvedValue('ru');
  getNativeLanguage.mockResolvedValue('ru');
  remainingNew.mockResolvedValue(9);
  getVocabPool.mockResolvedValue({
    lexemes: LEXEMES,
    byItemId: new Map(LEXEMES.map((l) => [l.itemId, l])),
    itemIdByLexemeId: new Map(LEXEMES.map((l) => [l.id, l.itemId])),
    bySlug: new Map(LEXEMES.map((l) => [`${l.lemma}-noun`, l])),
    slugByItemId: new Map(LEXEMES.map((l) => [l.itemId, `${l.lemma}-noun`])),
  });
  hasItemReviewState.mockResolvedValue(false);
  nextVocab.mockResolvedValue(selection());
  recordVocabOutcome.mockImplementation(idempotentRecord);
  setDailyVocabLimit.mockResolvedValue(undefined);
});

describe('only learners (S5)', () => {
  const calls = (vocabRef: string) => [
    () => nextVocabCardAction({}),
    () => startVocabProofAction({ vocabRef }),
    () => skipListeningAction({ vocabRef }),
    () => startWordProofAction({ slug: 'apple-noun' }),
    () => submitVocabAttemptAction({ vocabRef, answer: { type: 'dontKnow' } }),
    () => updateDailyVocabLimitAction({ dailyVocabLimit: 20 }),
    () => vocabOverviewAction({ timeZone: 'UTC' }),
  ];

  it.each([
    ['no session', null, 'UNAUTHENTICATED'],
    ['a session without a user', {}, 'UNAUTHENTICATED'],
    ['a TUTOR', { user: { id: USER, role: 'TUTOR' } }, 'FORBIDDEN'],
    ['an ADMIN', { user: { id: USER, role: 'ADMIN' } }, 'FORBIDDEN'],
    ['a session without a role', { user: { id: USER } }, 'FORBIDDEN'],
  ])('%s is refused by every action, nothing read or written', async (_, session, error) => {
    const vocabRef = await servedRef();
    vi.clearAllMocks();
    auth.mockResolvedValue(session);
    for (const call of calls(vocabRef)) {
      expect(await call()).toEqual({ ok: false, error });
    }
    expect(nextVocab).not.toHaveBeenCalled();
    expect(getVocabPool).not.toHaveBeenCalled();
    expect(hasItemReviewState).not.toHaveBeenCalled();
    expect(recordVocabOutcome).not.toHaveBeenCalled();
    expect(setDailyVocabLimit).not.toHaveBeenCalled();
    expect(overview).not.toHaveBeenCalled();
  });
});

describe('input validation', () => {
  it.each([
    ['a non-topic concept', { scope: { kind: 'concept', conceptId: 'grammar.past_simple' } }],
    ['an unknown topic', { scope: { kind: 'concept', conceptId: 'vocab.cooking.a1' } }],
    ['an unknown collection', { scope: { kind: 'collection', key: 'Work and Jobs' } }],
    ['a data key outside the allowlist', { scope: { kind: 'collection', key: 'food_drink' } }],
    ['an unknown scope kind', { scope: { kind: 'list', listId: 'l1' } }],
    ['an extra scope field', { scope: { kind: 'collection', key: 'work_jobs', conceptId: 'x' } }],
    ['too many recent refs', { recentVocabRefs: Array(21).fill('x') }],
    ['an oversized ref', { recentVocabRefs: ['x'.repeat(1025)] }],
    ['a non-string time zone', { timeZone: 42 }],
  ])('nextVocabCardAction refuses %s', async (_, input) => {
    expect(await nextVocabCardAction(input as never)).toEqual({ ok: false, error: 'INVALID' });
    expect(nextVocab).not.toHaveBeenCalled();
  });

  it.each([
    ['no answer', {}],
    ['an index out of range', { answer: { type: 'choice', index: 4 } }],
    ['a fractional index', { answer: { type: 'choice', index: 1.5 } }],
    ['an oversized text', { answer: { type: 'text', value: 'a'.repeat(201) } }],
    ['an unknown answer type', { answer: { type: 'guess' } }],
    ['a non-uuid attempt key', { answer: { type: 'dontKnow' }, attemptKey: 'k1' }],
    ['an implausible time', { answer: { type: 'dontKnow' }, timeMs: 3_600_001 }],
    ['an empty ref', { vocabRef: '', answer: { type: 'dontKnow' } }],
  ])('submitVocabAttemptAction refuses %s', async (_, over) => {
    const vocabRef = await servedRef();
    expect(await submitVocabAttemptAction({ vocabRef, ...over } as never)).toEqual({
      ok: false,
      error: 'INVALID',
    });
    expect(recordVocabOutcome).not.toHaveBeenCalled();
  });

  it.each([
    ['no slug', {}],
    ['an upper-case slug', { slug: 'Apple-noun' }],
    ['a slug with spaces', { slug: 'apple noun' }],
    ['a trailing hyphen', { slug: 'apple-' }],
    ['an oversized slug', { slug: `a${'-a'.repeat(80)}` }],
    ['a number', { slug: 42 }],
  ])('startWordProofAction refuses %s', async (_, input) => {
    expect(await startWordProofAction(input as never)).toEqual({ ok: false, error: 'INVALID' });
    expect(getVocabPool).not.toHaveBeenCalled();
    expect(hasItemReviewState).not.toHaveBeenCalled();
  });

  it.each([0, 51, 10.5, '20', null])('updateDailyVocabLimitAction refuses %s', async (value) => {
    expect(await updateDailyVocabLimitAction({ dailyVocabLimit: value } as never)).toEqual({
      ok: false,
      error: 'INVALID',
    });
    expect(setDailyVocabLimit).not.toHaveBeenCalled();
  });
});

describe('nextVocabCardAction', () => {
  it('serves a card for a topic, skipping the words of recent refs', async () => {
    const recent = await servedRef({ itemId: 'item-bread' });
    const foreign = await encryptVocabRef({
      kind: 'question',
      userId: 'user_2',
      itemId: 'item-cheese',
      mode: 'en_to_l1',
      isProof: false,
      lastReviewAt: null,
      locale: 'ru',
      correctIndex: 0,
      optionItemIds: null,
    });
    const out = await nextVocabCardAction({
      scope: { kind: 'concept', conceptId: CONCEPT },
      recentVocabRefs: [foreign, 'garbage', recent],
      timeZone: 'Europe/Berlin',
    });

    // A new word: its intro card first (B6.5).
    expect(out).toMatchObject({ ok: true, value: { status: 'intro', word: { word: 'apple' } } });
    // Only this learner's decryptable refs steer selection.
    expect(nextVocab).toHaveBeenLastCalledWith({
      userId: USER,
      timeZone: 'Europe/Berlin',
      scope: { kind: 'concept', conceptId: CONCEPT },
      excludeItemIds: ['item-bread'],
    });
  });

  it('serves a collection session (B6.2)', async () => {
    await nextVocabCardAction({ scope: { kind: 'collection', key: 'work_jobs' } });
    expect(nextVocab).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: 'collection', key: 'work_jobs' } }),
    );
  });

  it('an unexpected failure is UNAVAILABLE, logged on the server', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    nextVocab.mockRejectedValueOnce(new Error('db down'));
    expect(await nextVocabCardAction({})).toEqual({ ok: false, error: 'UNAVAILABLE' });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('submitVocabAttemptAction', () => {
  it('records once per attempt key: a resend replays the recorded verdict', async () => {
    const vocabRef = await servedRef();
    const ref = await decryptVocabRef(vocabRef, USER);
    if (!ref.ok || ref.value.correctIndex === null) throw new Error('ref');
    const right = ref.value.correctIndex;
    const attemptKey = crypto.randomUUID();

    const first = await submitVocabAttemptAction({
      vocabRef,
      answer: { type: 'choice', index: right },
      attemptKey,
    });
    // The reply was lost; the client resends — even with another option picked.
    const resend = await submitVocabAttemptAction({
      vocabRef,
      answer: { type: 'choice', index: (right + 1) % 4 },
      attemptKey,
    });

    expect(first).toMatchObject({
      ok: true,
      value: { status: 'answered', verdict: 'correct', chosenIndex: right },
    });
    expect(resend).toMatchObject({
      ok: true,
      value: { status: 'answered', verdict: 'correct', chosenIndex: null },
    });
    expect(recordVocabOutcome).toHaveBeenCalledTimes(2);
    for (const [input] of recordVocabOutcome.mock.calls) {
      expect(input).toMatchObject({ idempotencyKey: attemptKey, expectedLastReviewAt: null });
    }
    expect(byKey.size).toBe(1);
  });

  it('a forged ref is INVALID and records nothing', async () => {
    expect(
      await submitVocabAttemptAction({ vocabRef: 'forged', answer: { type: 'dontKnow' } }),
    ).toEqual({ ok: false, error: 'INVALID' });
    expect(recordVocabOutcome).not.toHaveBeenCalled();
  });

  it('STALE from the write path reaches the client as stale', async () => {
    const vocabRef = await servedRef();
    recordVocabOutcome.mockResolvedValueOnce({ ok: false, error: 'STALE' });
    expect(await submitVocabAttemptAction({ vocabRef, answer: { type: 'dontKnow' } })).toEqual({
      ok: true,
      value: { status: 'stale' },
    });
  });
});

describe('startVocabProofAction', () => {
  it('returns a proof card for a new word', async () => {
    const vocabRef = await servedRef();
    const out = await startVocabProofAction({ vocabRef });
    expect(out).toMatchObject({
      ok: true,
      value: { isProof: true, card: { mode: 'cued_recall', gloss: 'яблоко' } },
    });
  });
});

describe('skipListeningAction (B6.5 audio)', () => {
  it('a card without sound cannot be swapped: INVALID, nothing recorded', async () => {
    const vocabRef = await servedRef();
    expect(await skipListeningAction({ vocabRef })).toEqual({ ok: false, error: 'INVALID' });
    expect(recordVocabOutcome).not.toHaveBeenCalled();
  });

  it('refuses a malformed input', async () => {
    expect(await skipListeningAction({ vocabRef: '' })).toEqual({ ok: false, error: 'INVALID' });
  });
});

describe('nextVocabCardAction listening flag', () => {
  it('refuses a non-boolean listening flag', async () => {
    expect(
      await nextVocabCardAction({ listening: 'no' } as unknown as Parameters<
        typeof nextVocabCardAction
      >[0]),
    ).toEqual({ ok: false, error: 'INVALID' });
  });
});

describe('startWordProofAction (B6.6)', () => {
  it('a word by its public slug: a proof card in the learner’s language, for this learner', async () => {
    const out = await startWordProofAction({ slug: 'apple-noun' });
    expect(out).toMatchObject({
      ok: true,
      value: { isProof: true, card: { mode: 'cued_recall', gloss: 'яблоко' } },
    });
    if (!out.ok || 'status' in out.value) throw new Error('proof');
    expect(await decryptVocabRef(out.value.vocabRef, USER)).toMatchObject({
      ok: true,
      value: { itemId: APPLE, isProof: true, lastReviewAt: null },
    });
    expect(hasItemReviewState).toHaveBeenCalledWith(
      { tag: 'prisma' },
      { userId: USER, itemId: APPLE },
    );
  });

  it('an item or lexeme id is no address: NOT_FOUND', async () => {
    expect(await startWordProofAction({ slug: 'lex-apple' })).toEqual({
      ok: false,
      error: 'NOT_FOUND',
    });
    expect(await startWordProofAction({ slug: 'item-apple' })).toEqual({
      ok: false,
      error: 'NOT_FOUND',
    });
  });

  it('an unexpected failure is UNAVAILABLE', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    getVocabPool.mockRejectedValueOnce(new Error('db down'));
    expect(await startWordProofAction({ slug: 'apple-noun' })).toEqual({
      ok: false,
      error: 'UNAVAILABLE',
    });
    expect(log).toHaveBeenCalledWith('startWordProof failed', expect.any(Error));
    log.mockRestore();
  });
});

describe('updateDailyVocabLimitAction', () => {
  it('stores the limit for the signed-in learner only', async () => {
    expect(await updateDailyVocabLimitAction({ dailyVocabLimit: 25 })).toEqual({
      ok: true,
      value: { dailyVocabLimit: 25 },
    });
    expect(setDailyVocabLimit).toHaveBeenCalledExactlyOnceWith({ tag: 'prisma' }, USER, 25);
  });

  it('a database failure is UNAVAILABLE', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setDailyVocabLimit.mockRejectedValueOnce(new Error('check violated'));
    expect(await updateDailyVocabLimitAction({ dailyVocabLimit: 25 })).toEqual({
      ok: false,
      error: 'UNAVAILABLE',
    });
    error.mockRestore();
  });
});

describe('vocabOverviewAction', () => {
  const EMPTY = { new: 0, learning: 0, familiar: 0, known: 0, mastered: 0 };

  it('loads the overview in the browser’s time zone, titled in the UI locale', async () => {
    overview.mockResolvedValue({
      dueNow: 2,
      newToday: 1,
      dailyLimit: 10,
      remainingNew: 9,
      stages: EMPTY,
      concepts: [
        {
          conceptId: 'vocab.travel.a1',
          total: 3,
          started: 1,
          stages: { ...EMPTY, new: 2, learning: 1 },
        },
      ],
      collections: [],
    });
    const out = await vocabOverviewAction({ timeZone: 'Europe/Kyiv' });
    expect(overview).toHaveBeenCalledWith({ userId: USER, timeZone: 'Europe/Kyiv' });
    expect(out).toMatchObject({
      ok: true,
      value: { dueNow: 2, remainingNew: 9, topics: [{ topicId: 'travel', title: 'Путешествия' }] },
    });
  });

  it('refuses a malformed time zone', async () => {
    expect(await vocabOverviewAction({ timeZone: 'x'.repeat(65) })).toEqual({
      ok: false,
      error: 'INVALID',
    });
    expect(overview).not.toHaveBeenCalled();
  });

  it('a failed read is UNAVAILABLE', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    overview.mockRejectedValueOnce(new Error('db down'));
    expect(await vocabOverviewAction({})).toEqual({ ok: false, error: 'UNAVAILABLE' });
    error.mockRestore();
  });
});
