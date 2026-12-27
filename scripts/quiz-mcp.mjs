import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { parseQuizText, searchLibrary } from '../src/lib/quizProposals.ts';

const quizText = z.object({
    name: z.string().min(1).max(250),
    question: z.string().min(1).max(4000),
    answer: z.string().max(4000),
    explanation: z.string().max(4000),
    items: z.array(z.string().max(1000)).max(30),
});
const id = z.string().regex(/^[0-9a-f]{64}$/);
const librarySchema = z.object({
    version: z.literal(1),
    categories: z.array(z.string().max(1000)),
    quizzes: z.array(quizText.extend({ id, revision: id, category: z.string().max(1000), format: z.string() })),
});

export async function makeQuizServer(path) {
    const raw = await readFile(path);
    if (raw.byteLength > 20_000_000) throw new Error('Quiz snapshot is too large.');
    const library = librarySchema.parse(JSON.parse(raw.toString('utf8')));
    const server = new McpServer({ name: 'knowledge-retention-quizzes', version: '1.0.0' }, {
        instructions: 'Search and read only this exported quiz snapshot. Write tools stage proposals. Give the user the proposal JSON to import and approve in the Quiz assistant.',
    });
    const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
    const error = message => ({ isError: true, content: [{ type: 'text', text: message }] });
    const proposal = change => reply({ version: 1, changes: [change] });
    const lookup = quizId => library.quizzes.find(quiz => quiz.id === quizId);

    server.registerTool('quiz_search', {
        description: 'Find quiz IDs and matching questions in the exported library.',
        inputSchema: { query: z.string().max(300), category: z.string().max(1000).optional(), limit: z.number().int().min(1).max(30).default(10) },
        annotations: { readOnlyHint: true },
    }, ({ query, category, limit }) => {
        const rows = library.quizzes.filter(quiz => category === undefined || quiz.category === category);
        return reply(searchLibrary(rows, query, limit).map(({ id: quizId, name, question, category: path }) => ({ id: quizId, name, question, category: path })));
    });
    server.registerTool('quiz_read', {
        description: 'Read one quiz with its answer, choice or list text, and explanation.',
        inputSchema: { id }, annotations: { readOnlyHint: true },
    }, ({ id: quizId }) => lookup(quizId) ? reply(lookup(quizId)) : error('Quiz ID not found.'));
    server.registerTool('quiz_categories', {
        description: 'List the category paths that can receive new quizzes.',
        inputSchema: {}, annotations: { readOnlyHint: true },
    }, () => reply(library.categories));
    server.registerTool('quiz_propose_create', {
        description: 'Prepare a new typed-answer quiz. The user must import and approve the returned JSON before it is saved.',
        inputSchema: { category: z.string().max(1000), text: quizText },
    }, ({ category, text }) => {
        if (!library.categories.includes(category)) return error('Choose a path returned by quiz_categories.');
        if (!text.answer.trim() && text.items.length < 2) return error('Provide a reference answer or at least two list items.');
        return proposal({ action: 'create', category, text: parseQuizText(text) });
    });
    server.registerTool('quiz_propose_edit', {
        description: 'Prepare an edit using the full replacement text. Keep existing choice or list order and item count. The user must approve it in the app.',
        inputSchema: { id, text: quizText },
    }, ({ id: quizId, text }) => {
        const original = lookup(quizId);
        if (!original) return error('Quiz ID not found.');
        if (original.items.length !== text.items.length) return error('Keep the same number of items.');
        return proposal({ action: 'edit', id: quizId, revision: original.revision, text: parseQuizText(text) });
    });
    server.registerTool('quiz_propose_delete', {
        description: 'Prepare a removal for an existing quiz. The user sees the quiz and must approve removal in the app.',
        inputSchema: { id }, annotations: { destructiveHint: false },
    }, ({ id: quizId }) => {
        const original = lookup(quizId);
        return original ? proposal({ action: 'delete', id: quizId, revision: original.revision }) : error('Quiz ID not found.');
    });
    return server;
}

async function main() {
    const [path, mode] = process.argv.slice(2);
    if (!path || (mode && mode !== '--http')) throw new Error('Usage: node scripts/quiz-mcp.mjs <quiz-library.json> [--http]');
    if (!mode) {
        const server = await makeQuizServer(path);
        await server.connect(new StdioServerTransport());
        return;
    }

    const token = process.env.QUIZ_MCP_TOKEN ?? '';
    if (token.length < 32) throw new Error('Set QUIZ_MCP_TOKEN to a private, random token of at least 32 characters.');
    const expected = Buffer.from(`Bearer ${token}`);
    const port = Number(process.env.QUIZ_MCP_PORT ?? 3923);
    const http = createServer(async (req, res) => {
        if (req.url !== '/mcp' || req.headers.origin) {
            res.writeHead(404).end();
            return;
        }
        const supplied = Buffer.from(req.headers.authorization ?? '');
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
            res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
            return;
        }
        if (req.method !== 'POST') {
            res.writeHead(405, { Allow: 'POST' }).end();
            return;
        }
        if (!req.headers['content-type']?.startsWith('application/json')) {
            res.writeHead(415).end();
            return;
        }
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 64_000) { res.writeHead(413).end(); return; }
                chunks.push(chunk);
            }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const server = await makeQuizServer(path);
            const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
            res.on('close', () => void server.close());
            await server.connect(transport);
            await transport.handleRequest(req, res, body);
        } catch {
            if (!res.headersSent) res.writeHead(400).end();
            else res.end();
        }
    });
    http.requestTimeout = 30_000;
    http.listen(port, '127.0.0.1');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
