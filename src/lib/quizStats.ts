import type { Quiz } from '../pages/main/types';
import { markBackupNeeded } from './backupStatus';
import type { GradingExample } from './grader';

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
  return { version: 1, attempts: [], answerOverrides: {}, answerCounts: {} };
}

function countsFromAttempts(attempts: QuizAttempt[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const attempt of attempts) {
    if (typeof attempt.quizKey === 'string' && attempt.source !== 'revealed') {
      counts[attempt.quizKey] = (counts[attempt.quizKey] ?? 0) + 1;
    }
  }
  return counts;
}

function readHistory(): LearningHistory {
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
    };
  } catch (error) {
    console.warn('Could not read quiz learning history:', error);
    return emptyHistory();
  }
}

function writeHistory(history: LearningHistory): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    markBackupNeeded();
    window.dispatchEvent(new Event(HISTORY_CHANGED_EVENT));
  } catch (error) {
    console.warn('Could not save quiz learning history:', error);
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
    (override.reference !== undefined && override.reference !== quiz.inputAnswer)) return null;
  // Legacy history folded command option case. Do not reuse that ambiguous key.
  if (/\b(?:command|commande|bash|cmd)\b/i.test(quiz.question) && override.response !== response.trim()) return null;
  return override.correct;
}

/** Examples calibrate new paraphrases; exact remembered grades still take priority. */
export function getQuizGradingExamples(quiz: Quiz): GradingExample[] {
  const key = getQuizStatsKey(quiz);
  return Object.values(readHistory().answerOverrides)
    .filter(override => override.quizKey === key && override.normalizedResponse && typeof override.correct === 'boolean' &&
      (override.reference === undefined || override.reference === quiz.inputAnswer) &&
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
  };
  history.attempts = [...history.attempts, attempt].slice(-MAX_ATTEMPTS);
  if (source !== 'revealed') {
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

  const normalized = normalizeResponse(response);
  if (normalized) {
    const quizKey = getQuizStatsKey(quiz);
    history.answerOverrides[getOverrideKey(quizKey, normalized)] = {
      quizKey,
      normalizedResponse: normalized,
      correct,
      updatedAt: new Date().toISOString(),
      reference: quiz.inputAnswer,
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

export function importQuizHistoryJson(raw: string): void {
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
  };
  writeHistory(history);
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
  // Never-seen quizzes are overdue by definition and should enter the rotation
  // early without always displacing material the learner is actively missing.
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

export function prioritizeDifficultQuizzes(quizzes: Quiz[]): Quiz[] {
  const answerCounts = getQuizAnswerCounts();
  const performanceByKey = new Map(
    getQuizPerformance().map((performance) => [performance.quizKey, performance]),
  );
  const now = Date.now();

  // The lifetime answer count is the primary sort key. Randomized weighting
  // only breaks ties, so an unseen quiz cannot be displaced by a repeated one.
  return quizzes
    .map((quiz) => {
      const weight = selectionWeight(quiz, performanceByKey, now);
      return {
        quiz,
        count: answerCounts[getQuizStatsKey(quiz)] ?? 0,
        priority: -Math.log(Math.max(Number.EPSILON, Math.random())) / weight,
      };
    })
    .sort((a, b) => a.count - b.count || a.priority - b.priority)
    .map(({ quiz }) => quiz);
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
