export type AnswerInputKind = 'text' | 'number' | 'date';

const NUMERIC_DATE = /^(?:\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?|\d{4}[./-]\d{1,2}[./-]\d{1,2})$/;
const NUMBER = /^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:\s*%)?$/;

/** Selects the most useful mobile control from the quiz's expected answer. */
export function inferAnswerInputKind(expectedAnswer: string | null | undefined): AnswerInputKind {
  const answer = expectedAnswer?.trim() ?? '';
  if (!answer) return 'text';
  if (NUMERIC_DATE.test(answer)) return 'date';
  if (NUMBER.test(answer)) return 'number';
  return 'text';
}
