/** Transparent spacing rules, shared by selection, recording and grade corrections. */
export type AnswerFormat = 'Input' | 'Text select' | 'Image select';
export interface ReviewEvent {
  quizKey: string;
  answeredAt: string;
  correct: boolean;
  source: string;
  format?: AnswerFormat;
  assistance?: 'none' | 'answer';
  retry?: boolean;
  reference?: string;
}
export interface QuizReviewState {
  lastReviewedAt: string;
  dueAt: string;
  intervalDays: number;
  successfulDays: number;
  lastSuccessAt?: string;
  lapses: number;
  reference?: string;
}
export type ReviewStates = Record<string, QuizReviewState>;
const DAY = 86_400_000;

export function reviewKey(quizKey: string, format?: AnswerFormat): string {
  return `${quizKey}::${format ?? 'legacy'}`;
}

export function nextReview(previous: QuizReviewState | undefined, event: ReviewEvent): QuizReviewState {
  const time = Date.parse(event.answeredAt);
  const state = previous && (!event.reference || !previous.reference || previous.reference === event.reference)
    ? previous : undefined;
  // A retry checks the correction; it never earns another spaced success or lapse.
  if (event.retry && state) return state;
  const success = event.correct && event.source !== 'revealed' && event.assistance !== 'answer' && !event.retry;
  if (!success) return {
    lastReviewedAt: event.answeredAt, dueAt: new Date(time + 10 * 60_000).toISOString(),
    intervalDays: 0, successfulDays: 0, lapses: (state?.lapses ?? 0) + 1,
    reference: event.reference ?? state?.reference,
  };
  const elapsed = time - Date.parse(state?.lastSuccessAt ?? '');
  const spaced = !state?.successfulDays || elapsed >= Math.max(DAY, state.intervalDays * DAY * .8);
  if (!spaced && state) return { ...state, lastReviewedAt: event.answeredAt };
  // Recognition grows more cautiously than unaided production. These are product
  // defaults, not a fitted forgetting model or a claim of optimal intervals.
  const multiplier = event.format === 'Input' ? 2.5 : 1.6;
  const intervalDays = state?.successfulDays ? Math.min(180, Math.ceil(Math.max(1, state.intervalDays) * multiplier)) : 1;
  return {
    lastReviewedAt: event.answeredAt, dueAt: new Date(time + intervalDays * DAY).toISOString(),
    intervalDays, successfulDays: (state?.successfulDays ?? 0) + 1,
    lastSuccessAt: event.answeredAt, lapses: state?.lapses ?? 0,
    reference: event.reference ?? state?.reference,
  };
}

export function replayReviews(events: ReviewEvent[], now = Date.now(), initial: ReviewStates = {}): ReviewStates {
  const states = { ...initial };
  const ordered = events.filter(event => Number.isFinite(Date.parse(event.answeredAt)) && Date.parse(event.answeredAt) <= now)
    .sort((a, b) => Date.parse(a.answeredAt) - Date.parse(b.answeredAt));
  for (const event of ordered) {
    const key = reviewKey(event.quizKey, event.format);
    states[key] = nextReview(states[key], event);
  }
  return states;
}

/** A wrong quiz returns once, after three intervening questions, if there is room. */
export function insertRetry<T extends { quizIndex: number; retry: boolean }>(queue: T[], index: number, enabled: boolean): T[] {
  const current = queue[index];
  const limit = Math.min(5, Math.floor(queue.filter(item => !item.retry).length * .2));
  if (!enabled || !current || current.retry || queue.filter(item => item.retry).length >= limit ||
    queue.some(item => item.quizIndex === current.quizIndex && item.retry)) return queue;
  const position = index + 4;
  // Never pad a short session or immediately repeat its final questions.
  if (position > queue.length) return queue;
  const result = [...queue];
  result.splice(position, 0, { ...current, retry: true });
  return result;
}

export function shuffled<T>(items: T[], random = Math.random): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const target = Math.min(index, Math.max(0, Math.floor(random() * (index + 1))));
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}
