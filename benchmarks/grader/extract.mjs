import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import JSZip from 'jszip';

const backup = process.argv[2];
if (!backup) throw new Error('Usage: node benchmarks/grader/extract.mjs <backup.zip>');
const bytes = await fs.readFile(backup);
const zip = await JSZip.loadAsync(bytes);
const quizzes = await Promise.all(Object.keys(zip.files)
  .filter(path => path.startsWith('quizzes/') && path.endsWith('.json'))
  .map(async path => JSON.parse(await zip.file(path).async('string'))));
const history = JSON.parse(await zip.file('learning-history.json').async('string'));
const split = key => crypto.createHash('sha256').update(key).digest()[0] % 3 === 0 ? 'heldout' : 'development';
const matchQuiz = attempt => {
  const matches = quizzes.filter(q => q.quizName === attempt.quizName && q.question === attempt.question && q.category === attempt.category);
  if (matches.length !== 1) throw new Error(`Quiz match count ${matches.length}: ${attempt.quizName}`);
  return matches[0];
};
const cases = history.attempts.filter(a => a.overridden).map(a => {
  const q = matchQuiz(a);
  return { id: a.id, quizKey: a.quizKey, question: a.question, reference: q.inputAnswer,
    response: a.response, expected: a.correct, answeredAt: a.answeredAt,
    questionType: q.questionType, source: 'user-override', split: split(a.quizKey) };
});
const correctedKeys = new Set(cases.map(c => c.quizKey));
const sample = [...new Map(history.attempts.filter(a => a.source === 'ai' && !a.overridden && a.response?.trim() && !correctedKeys.has(a.quizKey))
  .map(a => [a.quizKey, a])).values()].sort((a, b) => crypto.createHash('sha256').update(a.quizKey).digest('hex').localeCompare(crypto.createHash('sha256').update(b.quizKey).digest('hex')))
  .slice(0, 24).map(a => ({ id: a.id, quizKey: a.quizKey, question: a.question, reference: matchQuiz(a).inputAnswer,
    response: a.response, originalAiLabel: a.correct, source: 'independent-history-audit', split: 'heldout' }));
const summary = { backupSha256: crypto.createHash('sha256').update(bytes).digest('hex'), quizzes: quizzes.length,
  attempts: history.attempts.length, correctedCases: cases.length, correctedToCorrect: cases.filter(c => c.expected).length,
  correctedToIncorrect: cases.filter(c => !c.expected).length, development: cases.filter(c => c.split === 'development').length,
  heldout: cases.filter(c => c.split === 'heldout').length };
await fs.mkdir('benchmarks/grader/.local', { recursive: true });
await fs.writeFile('benchmarks/grader/.local/corrections.json', JSON.stringify({ summary, cases }, null, 2));
await fs.writeFile('benchmarks/grader/.local/audit-unlabelled.json', JSON.stringify(sample, null, 2));
console.log(JSON.stringify(summary));
