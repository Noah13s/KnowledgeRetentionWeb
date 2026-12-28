import { searchLibrary } from './quizProposals';
import type { QuizListing } from './quizProposals';
import { serializeAssistantRequest } from './assistantPolicy';

export type ChatLine = { role: 'user' | 'assistant'; text: string };
const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const topic = (text: string) => text.replace(/\b(?:review|grammar|spelling|check|correct|fix|make|change|update|draft|bonjour|corrige|corriger|grammaire|orthographe|mes|ajoute|supprime|question|answer)\b/gi, ' ');

export function buildAssistantContext<T extends QuizListing>(
    request: string, lines: ChatLine[], rows: T[], paths: string[], previousIds: string[],
) {
    const conversation = lines.slice(-4).map(({ role, text }) => ({ role, text: text.slice(0, 240) }));
    const tokens = (text: string) => ` ${normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    const prompt = tokens(request);
    const category = [...paths].filter(Boolean).sort((a, b) => b.length - a.length)
        .find(path => prompt.includes(tokens(path)) || prompt.includes(tokens(path.split('/').at(-1) ?? '')));
    const scoped = category ? rows.filter(row => row.category === category || row.category.startsWith(category + '/')) : rows;
    const matches = searchLibrary(scoped, topic(request), 6);
    const previous = scoped.filter(row => previousIds.includes(row.id));
    const knownCategories = [...new Set(['', category ?? '', ...matches.map(row => row.category), ...previous.map(row => row.category), ...paths])]
        .filter(path => paths.includes(path) && path.length <= 160).slice(0, 12);
    while (knownCategories.join('').length > 700) knownCategories.pop();
    const quizzes: Array<{ key: string; category: string; format: string; name: string; question: string;
        answer: string; explanation: string; items: string[] }> = [];
    const payload = {
        task: 'chat', request, conversation, category: category ?? '', categories: knownCategories,
        librarySize: scoped.length, matchCount: matches.length, quizzes,
    };
    const candidates: T[] = [];
    const relevant = [...new Set([...matches, ...previous])];
    const generalReview = /\b(?:review|proofread|grammar|quizzes|grammaire|orthographe)\b/i.test(request);
    const ordered = relevant.length ? relevant : category || generalReview ? scoped.slice(0, 3) : [];
    for (const row of ordered) {
        if (candidates.length === 3) break;
        const { category, format, name, question, answer, explanation, items } = row;
        quizzes.push({ key: String(candidates.length + 1), category, format, name, question, answer, explanation, items });
        if (serializeAssistantRequest(payload).length > 3300) quizzes.pop();
        else candidates.push(row);
    }
    return { payload, candidates };
}
