import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { libraryHttp, openLibrary } from '../../scripts/shared-quiz-library.mjs';
import { makeSharedQuizMcp } from '../../scripts/shared-quiz-mcp.mjs';
import { libraryHash, planLibrarySync } from '../../src/lib/librarySyncPlan.ts';

const quiz = { quizName: 'November', question: 'What follows October?', questionType: 'Question',
    questionImage: 'images/autumn.jpg', webSearch: '', answerType: 'Input', inputAnswer: 'November', answers: [] };
const path = 'quizzes/November.json';
const destination = 'quizzes/Next month.json';
const changed = (path, expectedRevision, data) => ({ path, expectedRevision, data });

test('a stale multi-file move is atomic and identical retries are safe', () => {
    const library = openLibrary(':memory:');
    try {
        assert(library.apply([changed(path, null, quiz)]).applied);
        assert(library.apply([changed(path, 1, { ...quiz, explanation: 'Server edit' })]).applied);
        const move = [changed(destination, null, quiz), changed(path, 1, null)];
        assert.equal(library.apply(move).applied, false);
        assert.equal(library.read().files.length, 1);
        move[1].expectedRevision = 2;
        assert(library.apply(move).applied);
        assert(library.apply(move).applied);
        assert.equal(library.read(2).files.length, 2);
        assert.equal(library.read(2).files.find(file => file.path === path).data, null);
    } finally { library.close(); }
});

test('offline edits, initial import and deletions reconcile against their actual baseline', async () => {
    const hash = await libraryHash(quiz);
    const baseline = new Map([[path, { revision: 1, hash }]]);
    const device = { ...quiz, inputAnswer: 'Novembre' };
    const server = { ...quiz, explanation: 'New explanation' };
    const rows = [{ path, revision: 2, data: server }];
    const plan = (local, remote = [], prior = baseline) => planLibrarySync(new Map(local), remote, prior);
    assert.equal((await plan([[path, quiz]], rows)).downloads.length, 1);
    assert.deepEqual((await plan([[path, device]])).uploads, [changed(path, 1, device)]);
    assert.deepEqual((await plan([])).uploads, [changed(path, 1, null)]);
    assert.deepEqual((await plan([], rows, new Map())).downloads, rows);
    assert.equal((await plan([[path, device]], rows)).conflicts.length, 1);
    const removed = [{ path, revision: 3, data: null }];
    assert.equal((await plan([[path, device]], removed, new Map())).conflicts.length, 1);
    assert.deepEqual((await plan([[path, quiz]], removed)).downloads, removed);
});

test('MCP edits remain previews until approved and only the reviewed revision is applied', async () => {
    const library = openLibrary(':memory:');
    library.apply([changed(path, null, quiz)]);
    const query = async (route, input) => route === '/sync' ? library.read(input.since) :
        route === '/preview' ? library.preview(JSON.parse(JSON.stringify(input.changes))) : library.approve(input.token);
    const server = await makeSharedQuizMcp(query);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'approval-test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = (name, args) => client.callTool({ name, arguments: args });
    const search = async () => JSON.parse((await call('quiz_search', { query: 'October' })).content[0].text);
    try {
        const tools = await client.listTools();
        const apply = tools.tools.find(tool => tool.name === 'quiz_apply_approved_change');
        assert.deepEqual(apply._meta.ui.visibility, ['app']);
        const [{ id }] = await search();
        const replacement = { name: 'Next month', question: quiz.question, answer: 'November', explanation: '', items: [] };
        const preview = await call('quiz_propose_edit', { id, text: replacement });
        assert(!preview.isError, preview.content[0]?.text);
        const token = preview._meta.token;
        assert.match(token, /^[a-f0-9]{64}$/);
        assert(!JSON.stringify(preview.content).includes(token));
        assert(!JSON.stringify(preview.structuredContent).includes(token));
        assert.equal((await search())[0].name, 'November');
        assert.equal((await call(apply.name, { token: 'f'.repeat(64) })).structuredContent.applied, false);
        assert.equal((await call(apply.name, { token })).structuredContent.applied, true);
        assert.equal((await call(apply.name, { token })).structuredContent.applied, true);
        assert.equal((await search())[0].id, id);
        assert.equal((await search())[0].name, 'Next month');
        const file = library.read().files.find(file => file.path === destination);
        assert.equal(file.data.questionImage, quiz.questionImage);
        const remove = await call('quiz_propose_delete', { id });
        library.apply([changed(destination, file.revision, { ...file.data, explanation: 'Newer device edit' })]);
        assert.equal((await call(apply.name, { token: remove._meta.token })).structuredContent.applied, false);
        assert.equal((await search()).length, 1);
    } finally {
        await client.close();
        await server.close();
        library.close();
    }
});

test('the sync API enforces the bearer key and restricts browser origins', async () => {
    const library = openLibrary(':memory:');
    const token = 'library-test-token-not-for-production';
    const http = libraryHttp(library, token, ['https://localhost']);
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${http.address().port}/sync`;
    const request = headers => fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ since: 0 }) });
    try {
        assert.equal((await request({})).status, 401);
        assert.equal((await request({ origin: 'https://other.invalid' })).status, 403);
        const res = await request({ authorization: `Bearer ${token}`, origin: 'https://localhost' });
        assert.equal(res.headers.get('access-control-allow-origin'), 'https://localhost');
        assert.deepEqual(await res.json(), { cursor: 0, files: [] });
    } finally {
        await new Promise(resolve => http.close(resolve));
        library.close();
    }
});
