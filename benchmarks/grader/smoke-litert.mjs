import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
const local = 'benchmarks/grader/.local';
await fs.writeFile(`${local}/smoke-litert-policy.mjs`, ts.transpileModule(await fs.readFile('src/lib/grader.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText);
const policy = await import(pathToFileURL(path.resolve(`${local}/smoke-litert-policy.mjs`)).href);
const child = spawn(path.join(process.env.JAVA_HOME, 'bin/java.exe'), ['-Xmx512m', '-cp', `${local}/litert-host/build/install/grader-litert-host/lib/*`,
  'GraderLiteRtHost', path.resolve(`${local}/gemma-4-E4B-it.litertlm`), path.resolve(`${local}/litert-cache`)], { windowsHide: true });
const log = await fs.open(`${local}/litert-runtime-smoke.log`, 'w');
child.stderr.on('data', data => void log.write(data));
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function receive() {
  while (true) { const next = await lines.next(); if (next.done) throw new Error('SDK process stopped');
    try { return JSON.parse(next.value); } catch { await log.write(next.value + '\n'); }
  }
}
if (!(await receive()).ready) throw new Error('Not initialized');
const cases = [
  { id: 'A', question: 'Which month follows October?', reference: 'November', response: 'novembre', expected: true },
  { id: 'B', question: 'Quel côté est bâbord ?', reference: 'gauche', response: 'droite', expected: false },
  { id: 'A-repeat', question: 'Which month follows October?', reference: 'November', response: 'novembre', expected: true },
  { id: 'context-overflow', question: 'Which month follows October?', reference: 'November ' + 'explanatory context '.repeat(6000), response: 'novembre', expectedError: true },
];
const calibration = JSON.parse(await fs.readFile(`${local}/calibration.json`));
const rows = [];
for (const c of [...cases, ...calibration]) {
  const messages = policy.buildGraderMessages(c.question, c.reference, c.response, c.examples ?? []);
  child.stdin.write(JSON.stringify({ id: c.id, system: messages.system, prompt: messages.data, schema: policy.GRADER_JSON_SCHEMA }) + '\n');
  const result = await receive();
  const passed = c.expectedError ? Boolean(result.error) : !result.error && policy.parseGraderResult(result.text).correct === c.expected;
  const row = { id: c.id, group: c.source ?? 'runtime', passed, error: result.error ?? null, elapsedMs: result.elapsedMs };
  rows.push(row); console.log(JSON.stringify(row));
}
child.stdin.end();
await new Promise((resolve, reject) => child.once('exit', code => code === 0 ? resolve() : reject(new Error(`SDK exit ${code}`))));
await log.close();
const groups = Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.group)).map(([key, group]) => [key, { passed: group.filter(r => r.passed).length, n: group.length }]));
await fs.writeFile(`${local}/litert-runtime-smoke-summary.json`, JSON.stringify({ rows, groups }, null, 2));
if (rows.filter(r => r.group === 'runtime').some(r => !r.passed)) process.exitCode = 1;
