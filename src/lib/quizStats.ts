import type { Quiz } from '../pages/main/types';
import { markBackupNeeded } from './backupStatus';
import type { GradingExample } from './grader';
import { resolveInputAnswer } from './answerInput';
import { nextReview, replayReviews, reviewKey } from './quizReview';
import type { AnswerFormat, QuizReviewState, ReviewStates } from './quizReview';

export type AttemptSource = 'ai' | 'choice' | 'revealed' | 'manual' | 'remembered';

export interface QuizAttempt {
  id: string;
  quizKey: string;
  quizName: string;
  question: string;
  category: string;
  answeredAt: string;
  correct: boolean;
  source: AttemptSource;
  response?: string;
  overridden?: boolean;
  format?: AnswerFormat;
  assistance?: 'none' | 'answer';
  retry?: boolean;
  sessionId?: string;
  reference?: string;
  /** Snapshot permits accurate correction even after older detailed logs are trimmed. */
  reviewBefore?: QuizReviewState | null;
}

interface AnswerOverride {
  quizKey: string;
  normalizedResponse: string;
  correct: boolean;
  updatedAt: string;
  reference?: string;
  response?: string;
}

interface LearningHistory {
  version: 1;
  attempts: QuizAttempt[];
  answerOverrides: Record<string, AnswerOverride>;
  answerCounts: Record<string, number>;
  reviews: ReviewStates;
}

export interface QuizPerformance {
  quizKey: string;
  quizName: string;
  question: string;
  category: string;
  attempts: number;
  correct: number;
  wrong: number;
  accuracy: number;
  consecutiveWrong: number;
  lastAnsweredAt: string;
  lastCorrect: boolean;
}

const STORAGE_KEY = 'knowledgeRetention.learningHistory.v1';
const HISTORY_CHANGED_EVENT = 'quiz-history-changed';
const MAX_ATTEMPTS = 10_000;

function emptyHistory(): LearningHistory {
  return { version: 1, attempts: [], answerOverrides: {}, answerCounts: {}, reviews: {} };
}

function countsFromAttempts(attempts: QuizAttempt[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const attempt of attempts) {
    if (typeof attempt.quizKey === 'string' && attempt.source !== 'revealed' && !attempt.retry) {
      counts[attempt.quizKey] = (counts[attempt.quizKey] ?? 0) + 1;
    }
  }
  return counts;
}

function readHistory(now = Date.now()): LearningHistory {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyHistory();
    const parsed = JSON.parse(raw) as Partial<LearningHistory>;
    const attempts = Array.isArray(parsed.attempts) ? parsed.attempts : [];
    return {
      version: 1,
      attempts,
      answerOverrides: parsed.answerOverrides && typeof parsed.answerOverrides === 'object'
        ? parsed.answerOverrides
        : {},
      answerCounts: parsed.answerCounts && typeof parsed.answerCounts === 'object'
        ? parsed.answerCounts
        : countsFromAttempts(attempts),
      reviews: restoreReviews(parsed.reviews, attempts, now),
    };
  } catch (error) {
    console.warn('Could not read quiz learning history:', error);
    return emptyHistory();
  }
}

function restoreReviews(raw: unknown, attempts: QuizAttempt[], now = Date.now()): ReviewStates {
  const states = replayReviews(attempts, now);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      const state = value as QuizReviewState;
      if (state && Number.isFinite(Date.parse(state.lastReviewedAt)) && Date.parse(state.lastReviewedAt) <= now &&
        Number.isFinite(Date.parse(state.dueAt)) && Number.isFinite(state.intervalDays) && state.intervalDays >= 0 && state.intervalDays <= 180 &&
        Number.isInteger(state.successfulDays) && state.successfulDays >= 0 && Number.isInteger(state.lapses) && state.lapses >= 0 &&
        (!state.lastSuccessAt || Number.isFinite(Date.parse(state.lastSuccessAt)))) states[key] = state;
    }
  }
  return states;
}

function quizFormat(quiz: Quiz): AnswerFormat | undefined {
  return ['Input', 'Text select', 'Image select'].includes(quiz.answerType) ? quiz.answerType as AnswerFormat : undefined;
}

function quizReference(quiz: Quiz): string {
  if (quiz.answerType === 'Input') return JSON.stringify(resolveInputAnswer(quiz).reference.trim());
  const correct = (Array.isArray(quiz.answers) ? quiz.answers : []).filter((value): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && 'correct' in value && (value.correct === true || value.correct === 1 || value.correct === 'true'));
  return JSON.stringify(correct.map(answer => [answer.text ?? '', answer.image ?? '', answer.webSearch ?? '']));
}

function currentReview(history: LearningHistory, quiz: Quiz): QuizReviewState | undefined {
  const state = history.reviews[reviewKey(getQuizStatsKey(quiz), quizFormat(quiz))];
  return state && (!state.reference || state.reference === quizReference(quiz)) ? state : undefined;
}

function writeHistory(history: LearningHistory, strict = false): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch (error) {
        if (strict) throw error;
        console.warn('Could not save quiz learning history:', error);
        return;
    }
    try {
    markBackupNeeded();
    window.dispatchEvent(new Event(HISTORY_CHANGED_EVENT));
  } catch (error) {
        console.warn('Could not update quiz history status:', error);
  }
}

function makeAttemptId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `attempt_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function hashText(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function normalizeResponse(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?;,]+$/g, '');
}

export function getQuizStatsKey(quiz: Quiz): string {
  const category = quiz.categoryId?.trim() || quiz.category?.trim() || 'uncategorized';
  return `${category}::${quiz.quizName.trim()}::${hashText(quiz.question.trim())}`;
}

/** Category moves and renames keep history when the question itself is unchanged. */
export function moveQuizHistory(original: Quiz, updated: Quiz): void {
  if (original.question.trim() !== updated.question.trim()) return;
  const before = getQuizStatsKey(original);
  const after = getQuizStatsKey(updated);
  const history = readHistory();
  let changed = false;
  history.attempts = history.attempts.map(attempt => {
    if (attempt.quizKey !== before) return attempt;
    changed = true;
    return { ...attempt, quizKey: after, quizName: updated.quizName, category: updated.category ?? '' };
  });
  if (before !== after) {
    for (const format of ['Input', 'Text select', 'Image select', undefined] as const) {
      const oldKey = reviewKey(before, format), newKey = reviewKey(after, format);
      if (history.reviews[oldKey]) {
        history.reviews[newKey] = history.reviews[oldKey];
        delete history.reviews[oldKey];
        changed = true;
      }
    }
    if (Object.hasOwn(history.answerCounts, before)) {
      history.answerCounts[after] = (history.answerCounts[after] ?? 0) + history.answerCounts[before];
      delete history.answerCounts[before];
      changed = true;
    }
    for (const [key, override] of Object.entries(history.answerOverrides)) {
      if (override.quizKey !== before) continue;
      history.answerOverrides[getOverrideKey(after, override.normalizedResponse)] = { ...override, quizKey: after };
      delete history.answerOverrides[key];
      changed = true;
    }
  }
  if (changed) writeHistory(history);
}

function getOverrideKey(quizKey: string, response: string): string {
  return `${quizKey}::${hashText(normalizeResponse(response))}`;
}

export function getRememberedGrade(quiz: Quiz, response: string): boolean | null {
  const normalized = normalizeResponse(response);
  if (!normalized) return null;
  const quizKey = getQuizStatsKey(quiz);
  const override = readHistory().answerOverrides[getOverrideKey(quizKey, normalized)];
  if (!override || override.normalizedResponse !== normalized ||
    (override.reference !== undefined && override.reference !== resolveInputAnswer(quiz).reference)) return null;
  // Legacy history folded command option case. Do not reuse that ambiguous key.
  if (/\b(?:command|commande|bash|cmd)\b/i.test(quiz.question) && override.response !== response.trim()) return null;
  return override.correct;
}

/** Examples calibrate new paraphrases; exact remembered grades still take priority. */
export function getQuizGradingExamples(quiz: Quiz): GradingExample[] {
  const key = getQuizStatsKey(quiz);
  return Object.values(readHistory().answerOverrides)
    .filter(override => override.quizKey === key && override.normalizedResponse && typeof override.correct === 'boolean' &&
      (override.reference === undefined || override.reference === resolveInputAnswer(quiz).reference) &&
      (!/\b(?:command|commande|bash|cmd)\b/i.test(quiz.question) || override.response !== undefined))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
    .map(override => ({ response: override.response ?? override.normalizedResponse, correct: override.correct }));
}

export function recordQuizAttempt(
  quiz: Quiz,
  correct: boolean,
  source: AttemptSource,
  response?: string,
  context: { assistance?: 'none' | 'answer'; retry?: boolean; sessionId?: string } = {},
): string {
  const history = readHistory();
  const attempt: QuizAttempt = {
    id: makeAttemptId(),
    quizKey: getQuizStatsKey(quiz),
    quizName: quiz.quizName || 'Untitled quiz',
    question: quiz.question || '',
    category: quiz.category || '',
    answeredAt: new Date().toISOString(),
    correct,
    source,
    response: response?.trim() || undefined,
    format: quizFormat(quiz),
    assistance: source === 'revealed' ? 'answer' : context.assistance ?? 'none',
    retry: context.retry ?? false,
    sessionId: context.sessionId,
    reference: quizReference(quiz),
    reviewBefore: currentReview(history, quiz) ?? null,
  };
  history.reviews[reviewKey(attempt.quizKey, attempt.format)] = nextReview(attempt.reviewBefore ?? undefined, attempt);
  history.attempts = [...history.attempts, attempt].slice(-MAX_ATTEMPTS);
  if (source !== 'revealed' && !attempt.retry) {
    history.answerCounts[attempt.quizKey] = (history.answerCounts[attempt.quizKey] ?? 0) + 1;
  }
  writeHistory(history);
  return attempt.id;
}

export function overrideQuizAttempt(
  attemptId: string,
  quiz: Quiz,
  response: string,
  correct: boolean,
): void {
  const history = readHistory();
  history.attempts = history.attempts.map((attempt) => (
    attempt.id === attemptId
      ? { ...attempt, correct, source: 'manual', overridden: true }
      : attempt
  ));

  const corrected = history.attempts.find(attempt => attempt.id === attemptId);
  if (corrected) {
    const stateKey = reviewKey(corrected.quizKey, corrected.format);
    const events = history.attempts.filter(attempt => reviewKey(attempt.quizKey, attempt.format) === stateKey)
      .sort((a, b) => Date.parse(a.answeredAt) - Date.parse(b.answeredAt));
    let state = events[0]?.reviewBefore ?? undefined;
    for (const event of events) {
      event.reviewBefore = state ?? null;
      state = nextReview(state, event);
    }
    if (state) history.reviews[stateKey] = state;
  }

  const normalized = normalizeResponse(response);
  if (normalized) {
    const quizKey = getQuizStatsKey(quiz);
    history.answerOverrides[getOverrideKey(quizKey, normalized)] = {
      quizKey,
      normalizedResponse: normalized,
      correct,
      updatedAt: new Date().toISOString(),
      reference: resolveInputAnswer(quiz).reference,
      response: response.trim(),
    };
  }
  writeHistory(history);
}

export function getQuizAttempts(): QuizAttempt[] {
  return readHistory().attempts;
}

export function getQuizAnswerCounts(): Record<string, number> {
  return readHistory().answerCounts;
}

export function exportQuizHistoryJson(): string {
  return JSON.stringify(readHistory(), null, 2);
}

export function importQuizHistoryJson(raw: string, options: { strict?: boolean } = {}): void {
  const parsed = JSON.parse(raw) as Partial<LearningHistory>;
  const attempts = Array.isArray(parsed.attempts) ? parsed.attempts : [];
  const history: LearningHistory = {
    version: 1,
    attempts: attempts.slice(-MAX_ATTEMPTS),
    answerOverrides: parsed.answerOverrides && typeof parsed.answerOverrides === 'object'
      ? parsed.answerOverrides
      : {},
    answerCounts: parsed.answerCounts && typeof parsed.answerCounts === 'object'
      ? parsed.answerCounts
      : countsFromAttempts(attempts),
    reviews: restoreReviews(parsed.reviews, attempts),
  };
  writeHistory(history, options.strict);
}

export function getQuizPerformance(attempts = getQuizAttempts()): QuizPerformance[] {
  const byQuiz = new Map<string, QuizAttempt[]>();
  attempts.forEach((attempt) => {
    const existing = byQuiz.get(attempt.quizKey) ?? [];
    existing.push(attempt);
    byQuiz.set(attempt.quizKey, existing);
  });

  return [...byQuiz.entries()].map(([quizKey, quizAttempts]) => {
    const ordered = [...quizAttempts].sort((a, b) => a.answeredAt.localeCompare(b.answeredAt));
    const latest = ordered[ordered.length - 1];
    const correct = ordered.filter((attempt) => attempt.correct).length;
    let consecutiveWrong = 0;
    for (let index = ordered.length - 1; index >= 0 && !ordered[index].correct; index -= 1) {
      consecutiveWrong += 1;
    }
    return {
      quizKey,
      quizName: latest.quizName,
      question: latest.question,
      category: latest.category,
      attempts: ordered.length,
      correct,
      wrong: ordered.length - correct,
      accuracy: ordered.length > 0 ? correct / ordered.length : 0,
      consecutiveWrong,
      lastAnsweredAt: latest.answeredAt,
      lastCorrect: latest.correct,
    };
  });
}

function selectionWeight(quiz: Quiz, performanceByKey: Map<string, QuizPerformance>, now: number): number {
  const performance = performanceByKey.get(getQuizStatsKey(quiz));
  // No retained outcomes: use a moderate weight. The separate introductory
  // quota keeps unseen material from displacing the whole review pool.
  if (!performance) return 10;

  const wrongRate = performance.attempts > 0 ? performance.wrong / performance.attempts : 0;
  const difficulty = 1
    + wrongRate * 9
    + Math.min(performance.consecutiveWrong, 4) * 2.5
    + (performance.lastCorrect ? 0 : 4);

  const parsedLastAnswer = Date.parse(performance.lastAnsweredAt);
  const ageDays = Number.isFinite(parsedLastAnswer)
    ? Math.max(0, now - parsedLastAnswer) / 86_400_000
    : 365;
  // Recency keeps increasing for a full year instead of treating everything
  // older than three days equally. Wrong and overdue quizzes compound together.
  const overdue = 0.45 + Math.min(ageDays, 365) / 42;
  return Math.max(0.15, difficulty * overdue);
}

const INTRODUCTORY_ANSWERS = 3;
const NEW_QUIZ_SHARE = 0.2;
const RECENT_PRACTICE_MS = 14 * 86_400_000;
const PERFORMANCE_WINDOW = 8;

/** The requested batch mixes introductory practice with reviews, without lifetime catch-up. */
export function prioritizeDifficultQuizzes(
  quizzes: Quiz[],
  batchSize = quizzes.length,
  options: { now?: number; random?: () => number } = {},
): Quiz[] {
  const now = options.now ?? Date.now();
  const history = readHistory(now);
  const random = options.random ?? Math.random;
  const count = Math.max(0, Math.min(quizzes.length, Number.isFinite(batchSize) ? Math.floor(batchSize) : quizzes.length));
  if (!count) return [...quizzes];
  const recentCounts = new Map<string, number>();
  const recentPerformance: QuizAttempt[] = [];
  const performanceCounts = new Map<string, number>();
  const formatByKey = new Map(quizzes.map(quiz => [getQuizStatsKey(quiz), quizFormat(quiz)]));
  const dated = history.attempts
    .map(attempt => ({ attempt, date: Date.parse(attempt.answeredAt) }))
    .filter(({ date }) => Number.isFinite(date) && date <= now)
    .sort((a, b) => b.date - a.date);
  for (const { attempt, date } of dated) {
    if (now - date <= RECENT_PRACTICE_MS) {
      recentCounts.set(attempt.quizKey, (recentCounts.get(attempt.quizKey) ?? 0) + 1);
    }
    if (attempt.retry || (attempt.format && attempt.format !== formatByKey.get(attempt.quizKey))) continue;
    const included = performanceCounts.get(attempt.quizKey) ?? 0;
    if (included < PERFORMANCE_WINDOW) {
      recentPerformance.push(attempt);
      performanceCounts.set(attempt.quizKey, included + 1);
    }
  }
  const performanceByKey = new Map(
    getQuizPerformance(recentPerformance).map(performance => [performance.quizKey, performance]),
  );
  const ranked = quizzes.map(quiz => {
    const key = getQuizStatsKey(quiz);
    const weight = selectionWeight(quiz, performanceByKey, now) / (1 + (recentCounts.get(key) ?? 0));
    const draw = Math.max(Number.EPSILON, Math.min(1 - Number.EPSILON, random()));
    const review = currentReview(history, quiz);
    const dueAt = review ? Date.parse(review.dueAt) : 0;
    const due = !review || dueAt <= now;
    const urgency = !review ? 1 : due
      ? 1 + Math.min(8, Math.max(0, now - dueAt) / (86_400_000 * Math.max(1, review.intervalDays)))
      : .1 + .9 * Math.min(1, Math.max(0, now - Date.parse(review.lastSuccessAt ?? review.lastReviewedAt)) / (86_400_000 * Math.max(1, review.intervalDays)));
    return { quiz, introductory: (history.answerCounts[key] ?? 0) < INTRODUCTORY_ANSWERS,
      due, priority: -Math.log(draw) / (weight * urgency) };
  }).sort((a, b) => Number(b.due) - Number(a.due) || a.priority - b.priority);
  const introductory = ranked.filter(item => item.introductory);
  const reviews = ranked.filter(item => !item.introductory);
  // Fractional slots are randomized, so even one-question sessions can introduce
  // new material. Standard 5/10/15/20 batches have exactly a 20% quota if possible.
  const target = count * NEW_QUIZ_SHARE;
  const quota = Math.floor(target) + (target % 1 > 0 && random() < target % 1 ? 1 : 0);
  const newCount = Math.min(introductory.length, Math.max(quota, count - reviews.length));
  const selected: Quiz[] = [];
  let nextNew = 0, nextReview = 0;
  for (let index = 0; index < count; index++) {
    const useNew = Math.floor((index + 1) * newCount / count) > Math.floor(index * newCount / count);
    selected.push(useNew ? introductory[nextNew++].quiz : reviews[nextReview++].quiz);
  }
  // Keep the complete ordering for existing callers; only the requested prefix
  // is the balanced batch. "All" still includes every selected quiz exactly once.
  const selectedSet = new Set(selected);
  return [...selected, ...ranked.filter(item => !selectedSet.has(item.quiz)).map(item => item.quiz)];
}

export function subscribeQuizHistory(listener: () => void): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener(HISTORY_CHANGED_EVENT, listener);
  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener(HISTORY_CHANGED_EVENT, listener);
    window.removeEventListener('storage', handleStorage);
  };
}
