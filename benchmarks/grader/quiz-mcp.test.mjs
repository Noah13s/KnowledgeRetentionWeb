import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { applyQuizText, readProposalFile } from '../../src/lib/quizProposals.ts';

test('MCP searches and reads a library and returns importable create, edit and delete proposals', async () => {
    const root = await mkdtemp(join(tmpdir(), 'knowledge-mcp-'));
    const path = join(root, 'library.json');
    const quiz = { id: 'a'.repeat(64), revision: 'b'.repeat(64), name: 'France', question: 'Capital of France?',
        answer: 'Paris', explanation: '', items: [], category: 'Geography', format: 'Input' };
    const before = JSON.stringify({ version: 1, categories: ['', 'Geography'], quizzes: [quiz] });
    await writeFile(path, before);
    const client = new Client({ name: 'test-fixture', version: '1' });
    try {
        await client.connect(new StdioClientTransport({ command: process.execPath, args: ['scripts/quiz-mcp.mjs', path] }));
        const run = async (name, args) => {
            const result = await client.callTool({ name, arguments: args });
            assert(!result.isError);
            return JSON.parse(result.content[0].text);
        };
        assert.equal((await run('quiz_search', { query: 'France' }))[0].id, quiz.id);
        assert.equal((await run('quiz_read', { id: quiz.id })).answer, 'Paris');
        const text = { name: 'Germany', question: 'Capital of Germany?', answer: 'Berlin', explanation: '', items: [] };
        const add = await run('quiz_propose_create', { category: 'Geography', text });
        const edit = await run('quiz_propose_edit', { id: quiz.id, text });
        const remove = await run('quiz_propose_delete', { id: quiz.id });
        const parsed = readProposalFile(JSON.stringify({ version: 1, changes: [...add.changes, ...edit.changes, ...remove.changes] }));
        assert.deepEqual(parsed.map(change => change.action), ['create', 'edit', 'delete']);
        assert.equal(parsed[1].revision, quiz.revision);
        assert.equal(applyQuizText(parsed[0].text).inputAnswer, 'Berlin');
        assert.equal(await readFile(path, 'utf8'), before, 'Generating proposals does not modify the snapshot.');
    } finally {
        await client.close();
        await rm(root, { recursive: true, force: true });
    }
});

test('proposal edits preserve the image and the correct choice and validate new content', () => {
    const original = {
        quizName: 'Map', questionType: 'Question + Image', question: 'Which city?', questionImage: 'images/map.png',
        webSearch: '', answerType: 'Text select', inputAnswer: '', category: 'Maps',
        answers: [{ text: 'Berlin', correct: true }, { text: 'Bonn', correct: false }],
    };
    const text = { name: 'Map', question: 'Which city is shown?', answer: '', explanation: '', items: ['Berlin', 'Bonn'] };
    const edited = applyQuizText(text, original);
    assert.equal(edited.questionImage, original.questionImage);
    assert.equal(edited.category, original.category);
    assert.deepEqual(edited.answers, original.answers);
    assert.throws(() => applyQuizText({ ...text, items: ['Berlin'] }, original), /same number/);
    assert.throws(() => applyQuizText({ ...text, name: '../unsafe' }), /path separators/);
});
