import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const local = 'benchmarks/grader/.local';
const inputs = ['litert-gemma4e4-development-v2', 'litert-gemma4e4-remaining'];
const name = 'litert-gemma4e4-final-all';
const metadata = await Promise.all(inputs.map(input => fs.readFile(`${local}/${input}-metadata.json`, 'utf8').then(JSON.parse)));
for (const field of ['model', 'graderSha256', 'engine', 'sampling']) assert.deepEqual(metadata[0][field], metadata[1][field]);
const rows = (await Promise.all(inputs.map(input => fs.readFile(`${local}/${input}.jsonl`, 'utf8'))))
  .flatMap(text => text.trim().split('\n').map(JSON.parse));
assert.equal(rows.length, 170);
assert.equal(new Set(rows.map(row => row.id)).size, 170);
// Both fixed partitions are included, without cherry-picking results or remembered grades.
for (const input of inputs) await fs.access(`${local}/${input}-summary.json`);
const summarize = group => ({ n: group.length, agreed: group.filter(r => r.agrees).length,
  falseAccepts: group.filter(r => r.actual === true && r.expected === false).length,
  falseRejects: group.filter(r => r.actual === false && r.expected === true).length,
  invalid: group.filter(r => r.actual === null).length, bypasses: group.filter(r => r.bypass).length });
const summary = { ...summarize(rows), groups: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.source)).map(([key, group]) => [key, summarize(group)])) };
await fs.writeFile(`${local}/${name}.jsonl`, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify({ ...metadata[0], split: 'all', mergedFrom: inputs,
  note: 'Complete fixed development and remaining partitions, fresh conversation per answer. Same API parameters; development used inline SDK calls, remaining used the identical calls in OfflineGraderEngine.' }, null, 2));
await fs.writeFile(`${local}/${name}-summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
