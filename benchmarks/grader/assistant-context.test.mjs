import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAssistantContext } from '../../src/lib/quizAssistantContext.ts';

const paths = ['', 'Nature', 'Nature/Birds'];
const rows = [
    { id: '1', name: 'Animals', question: 'How many legs does a fox have?', category: 'Nature', items: [] },
    { id: '2', name: 'Migration', question: 'How do swallows migrate?', category: 'Nature/Birds', items: [] },
    { id: '3', name: 'Gym', question: 'What is the total number of sets?', category: '', items: [] },
].map(row => ({ ...row, revision: '1', explanation: '', answer: '', format: 'Input' }));
const previous = [{ role: 'assistant', text: 'I found 2 quizzes.' }];
const context = (request, recent = ['1']) => buildAssistantContext(request, previous, rows, paths, recent);

test('total and category counts send exact sizes without sample records or previous replies', () => {
    const { payload, candidates } = context('How many quizzes in total are there ?');
    assert.equal(payload.librarySize, 3);
    assert.deepEqual(payload.quizzes, []);
    assert.deepEqual(payload.conversation, []);
    assert.deepEqual(candidates, []);
    const category = context('Combien de quiz dans Nature ?').payload;
    assert.equal(category.librarySize, 3);
    assert.equal(category.categorySize, 2);
    assert.deepEqual(category.quizzes, []);
});

test('general chat and untargeted reviews have no arbitrary sample quizzes', () => {
    assert.deepEqual(context('How do swallows migrate?').candidates, []);
    assert.deepEqual(context('Please review my quizzes').candidates, []);
    assert.deepEqual(context('Find my quiz about an unknown subject').candidates, []);
});

test('a specific quiz lookup and explicit follow-up still get the relevant records', () => {
    assert.deepEqual(context('Find my quiz about swallows').candidates.map(row => row.id), ['2']);
    assert.deepEqual(context('Proofread this quiz').candidates.map(row => row.id), ['1']);
});
