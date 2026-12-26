import type { Quiz } from '../pages/main/types';

export type QuizValidationField = 'quizName' | 'question' | 'questionType' | 'answerType' | 'imageMode'
  | 'questionImage' | 'webSearch' | 'inputAnswer' | 'inputAnswerMode' | 'answers' | 'correctAnswer'
  | `inputAnswerItem-${number}`
  | `answer-${number}-text` | `answer-${number}-image` | `answer-${number}-webSearch`;
export interface QuizValidationIssue { field: QuizValidationField; message: string }
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const query = (value: unknown): string => text(value).replace(/\s+/g, ' ');
const hasControls = (value: string): boolean => [...value].some(character => character.charCodeAt(0) < 32);

function imageSource(value: unknown): string {
  const source = text(value);
  if (!source || hasControls(source)) return '';
  if (/^https?:\/\//i.test(source)) {
    try { const url = new URL(source); return url.hostname && !url.username && !url.password ? url.href : ''; }
    catch { return ''; }
  }
  if (/^data:/i.test(source)) return /^data:image\/[^,]+,.+/i.test(source) ? source : '';
  if (/^file:\/\//i.test(source)) {
    try { return new URL(source).pathname.length > 1 ? source : ''; } catch { return ''; }
  }
  if (/^blob:(?:https?:\/\/[^/]+\/|null\/).+/i.test(source)) return source;
  if (/^[a-z][a-z\d+.-]*:/i.test(source)) return '';
  return source; // Relative library paths, including legacy names, remain valid.
}

/** Structural validation only; never contacts the grader or requires a network connection. */
export function validateQuiz(quiz: Quiz): QuizValidationIssue[] {
  const issues: QuizValidationIssue[] = [];
  const add = (field: QuizValidationField, message: string) => issues.push({ field, message });
  const name = text(quiz.quizName);
  if (!name) add('quizName', 'Enter a quiz name.');
  else if (/[/\\]/.test(name) || hasControls(name) || name === '.' || name === '..') {
    add('quizName', 'Quiz names cannot contain path separators or control characters, or be . or ..');
  } else if (new TextEncoder().encode(name).length > 250) add('quizName', 'Shorten the quiz name so it fits in a file name.');
  if (!text(quiz.question)) add('question', 'Enter the question.');
  if (!['Question', 'Question + Image'].includes(quiz.questionType)) add('questionType', 'Choose a question type.');
  if (quiz.questionType === 'Question + Image') {
    const mode = quiz.questionImageMode ?? 'saved';
    const validPool = Array.isArray(quiz.webImagePool) && quiz.webImagePool.some(item =>
      item && /^https:\/\//i.test(text(item.image)) && imageSource(item.image));
    if (!['saved', 'random'].includes(mode)) add('imageMode', 'Choose saved image or random web photo.');
    if (text(quiz.questionImage) && !imageSource(quiz.questionImage)) add('questionImage', 'Choose a valid library image or web image.');
    if (query(quiz.webSearch).length > 200) add('webSearch', 'Keep the image search query to 200 characters or fewer.');
    if (mode === 'random' && !query(quiz.webSearch) && !validPool) add('webSearch', 'Enter an image search query or select reviewed photos for random images.');
    if (mode === 'saved' && !imageSource(quiz.questionImage) && !query(quiz.webSearch) && !validPool) add('questionImage', 'Choose a question image or enter an image search query.');
  }
  if (!['Input', 'Text select', 'Image select'].includes(quiz.answerType)) {
    add('answerType', 'Choose an answer type.');
    return issues;
  }
  if (quiz.answerType === 'Input') {
    if (quiz.inputAnswerMode !== undefined && !['auto', 'single', 'list'].includes(quiz.inputAnswerMode)) add('inputAnswerMode', 'Choose automatic, single answer or list of elements.');
    if (quiz.inputAnswerMode === 'list') {
      const items = Array.isArray(quiz.inputAnswerItems) ? quiz.inputAnswerItems : [];
      if (items.length < 2) add('inputAnswer', 'Add at least two expected elements for a list answer.');
      const seen = new Set<string>();
      items.forEach((item, index) => {
        const value = text(item).normalize('NFC').replace(/\s+/g, ' ');
        if (!value) add(`inputAnswerItem-${index}`, `Enter expected element ${index + 1}.`);
        else if (seen.has(value)) add(`inputAnswerItem-${index}`, `Expected element ${index + 1} duplicates another element.`);
        seen.add(value);
      });
    } else if (!text(quiz.inputAnswer)) add('inputAnswer', 'Enter the correct answer for the grader.');
    return issues;
  }
  const answers = Array.isArray(quiz.answers) ? quiz.answers.map(value => {
    const item = value && typeof value === 'object' ? value as { text?: unknown; image?: unknown; webSearch?: unknown; correct?: unknown } : {};
    return { text: typeof value === 'string' ? text(value) : text(item.text), image: text(item.image),
      query: query(item.webSearch), correct: item.correct === true };
  }) : [];
  if (answers.length < 2) add('answers', 'Add at least two answer choices.');
  if (answers.length && answers.filter(answer => answer.correct).length !== 1) add('correctAnswer', 'Select exactly one correct answer.');
  const seen = new Map<string, number>();
  answers.forEach((answer, index) => {
    const field = quiz.answerType === 'Text select' ? `answer-${index}-text` as const : `answer-${index}-image` as const;
    let identity: string;
    if (quiz.answerType === 'Text select') {
      if (!answer.text) add(field, `Enter the text for answer ${index + 1}.`);
      identity = answer.text.normalize('NFC').replace(/\s+/g, ' '); // Case can be meaningful, e.g. command flags.
    } else {
      const image = imageSource(answer.image);
      if (answer.image && !image) add(field, `Choose a valid image for answer ${index + 1}.`);
      else if (!image && !answer.query) add(field, `Choose an image or enter a search query for answer ${index + 1}.`);
      if (answer.query.length > 200) add(`answer-${index}-webSearch`, `Keep the search query for answer ${index + 1} to 200 characters or fewer.`);
      identity = image ? `image:${image}` : answer.query ? `query:${answer.query.toLocaleLowerCase()}` : '';
    }
    if (identity && seen.has(identity)) add(field, `Answer ${index + 1} duplicates answer ${seen.get(identity)! + 1}. Use a different ${quiz.answerType === 'Text select' ? 'answer' : 'image or search query'}.`);
    else if (identity) seen.set(identity, index);
  });
  return issues;
}
