export type AnswerInputKind = 'text' | 'number' | 'date';
export type InputAnswerMode = 'auto' | 'single' | 'list';

interface InputReference {
  question?: string;
  inputAnswer?: string;
  inputAnswerMode?: InputAnswerMode;
  inputAnswerItems?: string[];
}

export function formatListAnswer(items: string[]): string {
  return items.map((item, index) => `${index + 1}. ${item.trim()}`).join('\n');
}

/** Delimiters inside parentheses or quoted names belong to the same element. */
function splitElements(value: string, delimiter: string): string[] {
  const items: string[] = [];
  let start = 0, depth = 0, quoted = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === '"' && value[index - 1] !== '\\') quoted = !quoted;
    if (quoted) continue;
    if ('([{'.includes(char)) depth++;
    else if (')]}'.includes(char)) depth = Math.max(0, depth - 1);
    if (!depth && char === delimiter) {
      if (delimiter === ',' && /\d/.test(value[index - 1] ?? '') && /\d/.test(value[index + 1] ?? '')) continue;
      items.push(value.slice(start, index).trim()); start = index + 1;
    }
  }
  items.push(value.slice(start).trim());
  return items;
}

/** Conservative compatibility detection; ambiguous prose can always be forced single. */
export function detectListAnswer(reference: string, question = ''): string[] {
  const lines = reference.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const marker = /^(?:[-*•]\s+|\d+[.)]\s+)/;
  if (lines.length >= 2 && lines.every(line => marker.test(line))) {
    const items = lines.map(line => line.replace(marker, '').trim());
    if (items.every(Boolean)) return items;
  }
  const asksForList = /\b(?:list|enumerate|listez|citez|énumérez|enumerez|quels|quelles)\b|\b(?:what|which)\s+(?:are|were)\b|\b(?:name|give|identify)\s+(?:the\s+)?(?:\d+|two|three|four|five|six|seven|eight|nine|ten|all|some|several)\b/i.test(question);
  if (!asksForList) return [];
  const items = lines.length >= 2 ? lines.map(line => line.replace(marker, '').trim())
    : splitElements(reference.trim(), reference.includes(';') ? ';' : ',');
  // Complete paragraphs or incomplete separators should remain an ordinary answer.
  return items.length >= 2 && items.every(item => item && !/[.!?]\s/.test(item) && item.length <= 180) ? items : [];
}

export function resolveInputAnswer(quiz: InputReference | undefined): { mode: 'single' | 'list'; items: string[]; reference: string } {
  const reference = typeof quiz?.inputAnswer === 'string' ? quiz.inputAnswer : '';
  if (quiz?.inputAnswerMode === 'list') {
    const items = Array.isArray(quiz.inputAnswerItems) ? quiz.inputAnswerItems.map(item => typeof item === 'string' ? item.trim() : '') : [];
    return { mode: 'list', items, reference: formatListAnswer(items) };
  }
  const items = quiz?.inputAnswerMode === 'single' ? [] : detectListAnswer(reference, quiz?.question);
  return { mode: items.length ? 'list' : 'single', items, reference };
}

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
