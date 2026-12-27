import type { Quiz } from '../pages/main/types';
import { validateQuiz } from './quizValidation.ts';

export type QuizText = { name: string; question: string; answer: string; explanation: string; items: string[] };
export type QuizListing = QuizText & { id: string; revision: string; category: string; format: string };
export type QuizChange =
    | { action: 'create'; category: string; text: QuizText }
    | { action: 'edit'; id: string; revision: string; text: QuizText }
    | { action: 'delete'; id: string; revision: string };

export function getQuizText(quiz: Quiz): QuizText {
    let items: string[] = [];
    if (quiz.answerType === 'Input') {
        if (quiz.inputAnswerMode === 'list') items = quiz.inputAnswerItems ?? [];
    } else {
        items = quiz.answers.map(item => typeof item === 'string' ? item :
            (item as { text?: string } | null)?.text ?? '');
    }
    return {
        name: quiz.quizName, question: quiz.question, answer: quiz.inputAnswer ?? '',
        explanation: quiz.explanation ?? '', items,
    };
}

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
    return value as Record<string, unknown>;
}

function string(value: unknown, limit: number): string {
    if (typeof value !== 'string' || value.length > limit) throw new Error('Invalid quiz text.');
    return value.trim();
}

export function parseQuizText(value: unknown): QuizText {
    const text = record(value);
    if (!Array.isArray(text.items) || text.items.length > 30) throw new Error('Invalid answer items.');
    return {
        name: string(text.name, 250), question: string(text.question, 4000), answer: string(text.answer, 4000),
        explanation: string(text.explanation, 4000), items: text.items.map(item => string(item, 1000)),
    };
}

export function readProposalFile(raw: string): QuizChange[] {
    const file = record(JSON.parse(raw));
    if (file.version !== 1 || !Array.isArray(file.changes) || file.changes.length > 50) throw new Error('Invalid proposal file.');
    return file.changes.map(value => {
        const change = record(value);
        if (change.action === 'create') {
            return { action: 'create', category: string(change.category, 1000), text: parseQuizText(change.text) };
        }
        const id = string(change.id, 100), revision = string(change.revision, 100);
        if (change.action === 'edit') return { action: 'edit', id, revision, text: parseQuizText(change.text) };
        if (change.action === 'delete') return { action: 'delete', id, revision };
        throw new Error('Unknown proposed change.');
    });
}

/** Rebuild supported text fields while preserving image sources, category and correct choices. */
export function applyQuizText(text: QuizText, original?: Quiz): Quiz {
    const quiz: Quiz = original ? { ...original } : {
        quizName: '', question: '', questionType: 'Question', questionImage: '',
        webSearch: '', answerType: 'Input', inputAnswer: '', answers: [],
    };
    quiz.quizName = text.name;
    quiz.question = text.question;
    quiz.explanation = text.explanation || undefined;
    if (quiz.answerType === 'Input') {
        if (quiz.inputAnswerMode === 'list' || (!original && text.items.length)) {
            if (original && text.items.length !== original.inputAnswerItems?.length) throw new Error('Keep the same number of list items when editing.');
            quiz.inputAnswerMode = 'list';
            quiz.inputAnswerItems = text.items;
            quiz.inputAnswer = text.items.map((item, index) => `${index + 1}. ${item}`).join('\n');
        } else {
            if (text.items.length) throw new Error('The quiz expects a single answer.');
            quiz.inputAnswer = text.answer;
        }
    } else {
        if (text.items.length !== quiz.answers.length) throw new Error('Keep the same number and order of choices.');
        quiz.answers = quiz.answers.map((item, index) => typeof item === 'string' ? text.items[index]
            : { ...(item as object ?? {}), text: text.items[index] });
    }
    const issues = validateQuiz(quiz);
    if (issues.length) throw new Error(issues[0].message);
    return quiz;
}

export function searchLibrary<T extends QuizListing>(quizzes: T[], query: string, limit: number): T[] {
    const normalize = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    const common = new Set('a an about and are any can create delete does edit exists find for i in is me of on quiz quizzes remove show the there to what which you ai je la le les un une des de sur'.split(' '));
    const words = normalize(query).match(/[\p{L}\p{N}]+/gu) ?? [];
    const tokens = [...new Set(words.filter(token => !common.has(token)))];
    if (words.length && !tokens.length) return [];
    if (!tokens.length) return quizzes.slice(0, limit);
    return quizzes.map(quiz => {
        const title = normalize(`${quiz.name} ${quiz.question}`);
        const other = normalize(`${quiz.category} ${quiz.answer} ${quiz.explanation} ${quiz.items.join(' ')}`);
        const score = tokens.reduce((sum, token) => sum + (title.includes(token) ? 3 : other.includes(token) ? 1 : 0), 0);
        return { quiz, score };
    }).filter(row => row.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(row => row.quiz);
}
