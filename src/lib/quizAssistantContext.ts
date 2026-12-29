import { searchLibrary } from './quizProposals.ts';
import type { QuizListing } from './quizProposals';
import { serializeAssistantRequest } from './assistantPolicy.ts';

export type ChatLine = { role: 'user' | 'assistant'; text: string };
const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const topic = (text: string) => text.replace(/\b(?:review|proofread|grammar|spelling|check|correct|fix|edit|delete|make|change|update|draft|please|bonjour|corrige|corriger|grammaire|orthographe|mes|ajoute|supprime|question|answer|how|many|quizz?|quizzes|are|there|total|overall|number|count|library|my|combien|nombre|bibliotheque)\b/gi, ' ');
const aggregate = /^(?:please )?(?:how many|what (?:is|s) (?:the|my) (?:total )?number of|quiz count|combien|quel est le nombre)\b/u;
const libraryRequest = /\b(?:quizz?|quizzes|library|category|categories|bibliotheque|categorie)\b/u;
const quizAction = /\b(?:edit|delete|proofread|corrige|corriger|supprime)\b/u;
const followUp = /\b(?:this quiz|that quiz|the previous quiz|the last quiz|the last one|this one|that one|ce quiz|celui ci|celui la|le dernier quiz)\b/u;

export function buildAssistantContext<T extends QuizListing>(
    request: string, lines: ChatLine[], rows: T[], paths: string[], previousIds: string[],
) {
    const tokens = (text: string) => ` ${normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    const prompt = tokens(request);
    const category = [...paths].filter(Boolean).sort((a, b) => b.length - a.length)
        .find(path => prompt.includes(tokens(path)) || prompt.includes(tokens(path.split('/').at(-1) ?? '')));
    const scoped = category ? rows.filter(row => row.category === category || row.category.startsWith(category + '/')) : rows;
    const countRequest = aggregate.test(prompt.trimStart()) && libraryRequest.test(prompt);
    const lookup = topic(prompt).trim();
    const matches = !countRequest && lookup && (category || libraryRequest.test(prompt) || quizAction.test(prompt))
        ? searchLibrary(scoped, lookup, 6) : [];
    const previous = !countRequest && followUp.test(prompt) ? scoped.filter(row => previousIds.includes(row.id)) : [];
    const conversation = countRequest ? [] : lines.slice(-4).map(({ role, text }) => ({ role, text: text.slice(0, 240) }));
    const knownCategories = [...new Set(['', category ?? '', ...matches.map(row => row.category), ...previous.map(row => row.category), ...paths])]
        .filter(path => paths.includes(path) && path.length <= 160).slice(0, 12);
    while (knownCategories.join('').length > 700) knownCategories.pop();
    const quizzes: Array<{ key: string; category: string; format: string; name: string; question: string;
        answer: string; explanation: string; items: string[] }> = [];
    const payload = {
        task: 'chat', request, conversation, category: category ?? '', categories: knownCategories,
        librarySize: rows.length, ...(category ? { categorySize: scoped.length } : {}), quizzes,
    };
    const candidates: T[] = [];
    const ordered = [...new Set([...previous, ...matches])];
    for (const row of ordered) {
        if (candidates.length === 3) break;
        const { category, format, name, question, answer, explanation, items } = row;
        quizzes.push({ key: String(candidates.length + 1), category, format, name, question, answer, explanation, items });
        if (serializeAssistantRequest(payload).length > 3300) quizzes.pop();
        else candidates.push(row);
    }
    return { payload, candidates };
}
