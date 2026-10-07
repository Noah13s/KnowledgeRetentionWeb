import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';

const source = (await fs.readFile('src/lib/quizStats.ts', 'utf8')).replace("import { markBackupNeeded } from './backupStatus';", 'const markBackupNeeded = () => {};');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const history = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
function storage() {
  const values = new Map();
  globalThis.window = { localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }, dispatchEvent() {} };
}
const quiz = { quizName: 'Example', question: 'What city?', inputAnswer: 'Paris', categoryId: 'test' };
test('saved corrections calibrate this quiz and expire after its reference changes', () => {
  storage();
  const id = history.recordQuizAttempt(quiz, false, 'ai', 'The city of Paris');
  history.overrideQuizAttempt(id, quiz, 'The city of Paris', true);
  assert.equal(history.getRememberedGrade(quiz, 'The city of Paris'), true);
  assert.deepEqual(history.getQuizGradingExamples(quiz), [{ response: 'The city of Paris', correct: true }]);
  const edited = { ...quiz, inputAnswer: 'Rome' };
  assert.equal(history.getRememberedGrade(edited, 'The city of Paris'), null);
  assert.deepEqual(history.getQuizGradingExamples(edited), []);
});
test('remembered grades cannot conflate case-sensitive command options', () => {
  storage();
  const command = { ...quiz, question: 'What command shows all IP addresses?', inputAnswer: 'hostname -I' };
  const id = history.recordQuizAttempt(command, true, 'ai', 'hostname -I');
  history.overrideQuizAttempt(id, command, 'hostname -I', true);
  assert.equal(history.getRememberedGrade(command, 'hostname -I'), true);
  assert.equal(history.getRememberedGrade(command, 'hostname -i'), null);
});

test('moving a quiz keeps its answer count, past attempts and saved corrections', () => {
  storage();
  const id = history.recordQuizAttempt(quiz, false, 'ai', 'The city of Paris');
  history.overrideQuizAttempt(id, quiz, 'The city of Paris', true);
  const moved = { ...quiz, categoryId: 'destination', category: 'General/Geography' };
  history.moveQuizHistory(quiz, moved);
  assert.equal(history.getQuizAnswerCounts()[history.getQuizStatsKey(moved)], 1);
  assert.equal(history.getQuizAnswerCounts()[history.getQuizStatsKey(quiz)], undefined);
  assert.equal(history.getRememberedGrade(moved, 'The city of Paris'), true);
  assert.equal(history.getQuizAttempts()[0].category, moved.category);
  assert.equal(history.getQuizAttempts()[0].quizKey, history.getQuizStatsKey(moved));
  history.moveQuizHistory(quiz, moved);
  assert.equal(history.getQuizAnswerCounts()[history.getQuizStatsKey(moved)], 1, 'repeating migration cannot double the count');
});

test('a rewritten question does not inherit corrections for the old question', () => {
  storage();
  const id = history.recordQuizAttempt(quiz, false, 'ai', 'The city of Paris');
  history.overrideQuizAttempt(id, quiz, 'The city of Paris', true);
  const changed = { ...quiz, categoryId: 'destination', question: 'Name a city in Texas' };
  history.moveQuizHistory(quiz, changed);
  assert.equal(history.getRememberedGrade(changed, 'The city of Paris'), null);
});
