import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { applyQuizText, getQuizText, parseQuizText, searchLibrary } from '../src/lib/quizProposals.ts';
import { getQuizCategoryOptions } from '../src/lib/quizCategories.ts';
import { getQuizStoragePath } from '../src/lib/quizStoragePath.ts';

const cardUri = 'ui://widget/knowledge-quiz-approval-v2.html';
const cardMimeType = 'text/html;profile=mcp-app';
const id = z.string().min(1).max(100);
const quizText = z.object({
    name: z.string().max(250), question: z.string().max(4000), answer: z.string().max(4000),
    explanation: z.string().max(4000), items: z.array(z.string().max(1000)).max(30),
});
const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const failed = text => ({ isError: true, content: [{ type: 'text', text }] });
const stableId = (path, quiz) => quiz.syncId || createHash('sha256')
    .update(JSON.stringify([path, quiz.quizName, quiz.question])).digest('hex');
const withRevision = (file, data) => ({ path: file.path, expectedRevision: file.revision, data });

export async function makeSharedQuizMcp(request) {
    const server = new McpServer({ name: 'knowledge-retention-quizzes', version: '2.0.0' }, {
        instructions: 'Search the live private quiz library. For changes, show the proposal in this chat and ask the user to click Apply change on the preview card. Only the user may approve. Applied changes sync automatically to the app.',
    });
    server.registerResource('Review and apply a quiz change', cardUri, { mimeType: cardMimeType }, async () => ({
        contents: [{ uri: cardUri, mimeType: cardMimeType, text: await readFile(new URL('./quiz-approval.html', import.meta.url), 'utf8') }],
    }));

    async function readLibrary() {
        const { files } = await request('/sync', { since: 0 });
        const categoryFile = files.find(file => file.path === 'categories.json');
        const categories = getQuizCategoryOptions(categoryFile?.data?.categories ?? []);
        const rows = files.filter(file => file.path !== 'categories.json' && file.data).flatMap(file => {
            const quizzes = Array.isArray(file.data) ? file.data : [file.data];
            return quizzes.flatMap((quiz, index) => {
                if (!quiz?.quizName || typeof quiz.question !== 'string' || !Array.isArray(quiz.answers)) return [];
                return [{ file, quiz, index, listing: {
                    ...getQuizText(quiz), id: stableId(file.path, quiz), revision: String(file.revision),
                    category: categories.find(category => category.id && category.id === quiz.categoryId)?.path ?? quiz.category ?? '',
                    format: quiz.answerType,
                } }];
            });
        });
        return { files, categories, categoryFile, rows };
    }

    server.registerTool('quiz_search', {
        description: 'Search your live personal quiz library.',
        inputSchema: { query: z.string().max(300), category: z.string().max(1000).optional(), limit: z.number().int().min(1).max(30).default(10) },
        annotations: { readOnlyHint: true },
    }, async ({ query, category, limit }) => {
        const { rows } = await readLibrary();
        const listings = rows.map(row => row.listing).filter(row => category === undefined || row.category === category);
        return reply(searchLibrary(listings, query, limit).map(({ id: quizId, name, question, category: path }) => ({ id: quizId, name, question, category: path })));
    });
    server.registerTool('quiz_read', {
        description: 'Read one quiz with its answer, choices or list, and explanation.',
        inputSchema: { id }, annotations: { readOnlyHint: true },
    }, async ({ id: quizId }) => {
        const { rows } = await readLibrary();
        const matches = rows.filter(row => row.listing.id === quizId);
        return matches.length === 1 ? reply(matches[0].listing) : failed('Quiz ID missing or ambiguous.');
    });
    server.registerTool('quiz_categories', {
        description: 'List the live category paths that can receive new quizzes.',
        inputSchema: {}, annotations: { readOnlyHint: true },
    }, async () => reply((await readLibrary()).categories.map(category => category.path)));

    function previewTool(name, description, schema, prepare) {
        server.registerTool(name, {
            description, inputSchema: schema, annotations: { readOnlyHint: true },
            _meta: { ui: { resourceUri: cardUri } },
        }, async input => {
            try {
                const preview = prepare(await readLibrary(), input);
                const { token } = await request('/preview', { changes: preview.changes });
                const { changes, ...card } = preview;
                return {
                    content: [{ type: 'text', text: 'Show the user this preview and ask them to click Apply change in ChatGPT.' }],
                    structuredContent: card,
                    _meta: { token },
                };
            } catch (error) {
                return failed(error.message);
            }
        });
    }

    previewTool('quiz_propose_create', 'Preview adding a new typed-answer quiz. Ask the user to approve in the in-chat card.',
        { category: z.string().max(1000), text: quizText }, ({ files, categories, categoryFile }, input) => {
            const category = categories.find(option => option.path === input.category);
            if (!category) throw new Error('Choose a path returned by quiz_categories.');
            const quiz = { ...applyQuizText(parseQuizText(input.text)), syncId: randomUUID(), category: category.path, categoryId: category.id || undefined };
            const path = getQuizStoragePath(quiz);
            const destination = files.find(file => file.path === path);
            if (destination?.data) throw new Error('A quiz already uses that name in this category.');
            const changes = [{ path, expectedRevision: destination?.revision ?? null, data: quiz }];
            if (categoryFile) changes.push(withRevision(categoryFile, categoryFile.data));
            return { action: 'Create', category: category.path, after: getQuizText(quiz), changes };
        });

    function target(rows, quizId) {
        const matches = rows.filter(row => row.listing.id === quizId);
        if (matches.length !== 1) throw new Error('Quiz ID missing or ambiguous.');
        return matches[0];
    }

    previewTool('quiz_propose_edit', 'Preview changing a quiz. Provide all its text and keep the number and order of choices. Ask the user to approve in the in-chat card.',
        { id, text: quizText }, ({ files, rows }, input) => {
            const { file, quiz, index, listing } = target(rows, input.id);
            const edited = { ...applyQuizText(parseQuizText(input.text), quiz), syncId: listing.id };
            const legacy = Array.isArray(file.data);
            const remaining = legacy ? file.data.filter((_, position) => position !== index) : [];
            const changes = [];
            if (edited.quizName === quiz.quizName) {
                changes.push(withRevision(file, legacy ? file.data.map((item, position) => position === index ? edited : item) : edited));
            } else {
                const path = getQuizStoragePath({ ...edited, category: listing.category });
                const destination = files.find(row => row.path === path);
                if (destination?.data && path !== file.path) throw new Error('A quiz already uses that name in this category.');
                if (path === file.path) {
                    changes.push(withRevision(file, legacy ? file.data.map((item, position) => position === index ? edited : item) : edited));
                } else {
                    changes.push(withRevision(file, remaining.length ? remaining : null));
                    changes.push({ path, expectedRevision: destination?.revision ?? null, data: edited });
                }
            }
            return { action: 'Edit', category: listing.category, before: getQuizText(quiz), after: getQuizText(edited), changes };
        });

    previewTool('quiz_propose_delete', 'Preview removing one quiz. Ask the user to approve in the in-chat card.',
        { id }, ({ rows }, input) => {
            const { file, quiz, index, listing } = target(rows, input.id);
            const remaining = Array.isArray(file.data) ? file.data.filter((_, position) => position !== index) : [];
            return { action: 'Delete', category: listing.category, before: getQuizText(quiz), changes: [withRevision(file, remaining.length ? remaining : null)] };
        });

    server.registerTool('quiz_apply_approved_change', {
        description: 'Apply the exact quiz change reviewed by the user in the preview card.',
        inputSchema: { token: z.string().regex(/^[a-f0-9]{64}$/) },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        _meta: { ui: { visibility: ['app'] }, 'openai/widgetAccessible': true, 'openai/visibility': 'private' },
    }, async ({ token }) => {
        const result = await request('/approve', { token });
        const message = result.applied ? 'Change applied to your shared library.' :
            result.expired ? 'This preview expired. Ask for a new preview.' : 'The library changed. Ask for a new preview.';
        return { content: [{ type: 'text', text: message }], structuredContent: { applied: result.applied, message } };
    });
    return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const token = (await readFile(process.argv[2], 'utf8')).trim();
    const request = async (path, body) => {
        const res = await fetch(`http://127.0.0.1:18776${path}`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error('The shared quiz library is unavailable.');
        return res.json();
    };
    await (await makeSharedQuizMcp(request)).connect(new StdioServerTransport());
}
