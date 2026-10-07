import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import crypto from 'node:crypto';

const [split = 'development', name = 'litert-gemma4e4-development'] = process.argv.slice(2);
const local = 'benchmarks/grader/.local';
const code = ts.transpileModule(await fs.readFile('src/lib/grader.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
await fs.writeFile(`${local}/litert-policy.mjs`, code);
const policy = await import(pathToFileURL(path.resolve(`${local}/litert-policy.mjs`)).href);
const fixtures = JSON.parse(await fs.readFile('benchmarks/grader/cases.json'));
const cases = [...JSON.parse(await fs.readFile(`${local}/corrections.json`)).cases,
  ...JSON.parse(await fs.readFile(`${local}/audit-labelled.json`)), fixtures,
  ...JSON.parse(await fs.readFile(`${local}/confirmation.json`)),
].flat().filter(c => split === 'all' || (split === 'remaining' ? c.split !== 'development' : c.split === split));
if (await fs.stat(`${local}/${name}.jsonl`).then(() => true).catch(() => false)) throw new Error('Use a new run name.');
await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify({ split, startedAt: new Date().toISOString(),
  model: 'Gemma 4 E4B LiteRT-LM 2eee7ac325f20eb8c9ac1d0e972f7c84663062da',
  graderSha256: crypto.createHash('sha256').update(await fs.readFile('src/lib/grader.ts')).digest('hex'),
  engine: 'LiteRT-LM JVM 0.17.1 CPU4 Windows; not Android phone timings',
  sampling: { topK: 1, topP: 1, temperature: 0, seed: 42, thinking: false, context: 2048, maxOutput: 160, jsonSchema: policy.GRADER_JSON_SCHEMA },
}, null, 2));
const java = path.join(process.env.JAVA_HOME, 'bin/java.exe');
const child = spawn(java, ['-Xmx512m', '-cp', `${local}/litert-host/build/install/grader-litert-host/lib/*`, 'GraderLiteRtHost',
  path.resolve(`${local}/gemma-4-E4B-it.litertlm`), path.resolve(`${local}/litert-cache`)], { windowsHide: true });
const log = await fs.open(`${local}/${name}-engine.log`, 'w');
child.stderr.on('data', data => void log.write(data));
const iterator = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function readResult() {
  while (true) {
    const result = await iterator.next();
    if (result.done) throw new Error('LiteRT process stopped; inspect private engine log.');
    try { return JSON.parse(result.value); } catch { await log.write(result.value + '\n'); }
  }
}
if (!(await readResult()).ready) throw new Error('Engine failed to initialize');
const rows = [];
for (const c of cases) {
  const start = performance.now();
  let actual = policy.gradeLiteralAnswer(c.question, c.reference, c.response), raw = null, error = null, tokens = 0;
  const bypass = actual !== null;
  if (!bypass) {
    const prompt = JSON.stringify({ question: c.question, reference: c.reference, student: c.response }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    child.stdin.write(JSON.stringify({ id: c.id, system: policy.GRADER_SYSTEM_PROMPT, prompt, schema: policy.GRADER_JSON_SCHEMA }) + '\n');
    const result = await readResult();
    raw = result.text; tokens = result.tokens;
    try {
      if (result.error) throw new Error(result.error);
      if (result.stopped_limit) throw new Error('Incomplete result at output limit');
      actual = policy.parseGraderResult(raw).correct;
    } catch (e) { error = e.message; }
  }
  const row = { ...c, actual, agrees: actual === c.expected, raw, tokens, error, bypass, elapsedMs: Math.round(performance.now() - start) };
  rows.push(row); await fs.appendFile(`${local}/${name}.jsonl`, JSON.stringify(row) + '\n');
  console.log(JSON.stringify({ n: rows.length, total: cases.length, id: c.id, agrees: row.agrees, error, elapsedMs: row.elapsedMs }));
}
child.stdin.end();
await new Promise((resolve, reject) => child.once('exit', code => code === 0 ? resolve() : reject(new Error(`LiteRT exit ${code}`))));
await log.close();
const summary = { n: rows.length, agreed: rows.filter(r => r.agrees).length,
  falseAccepts: rows.filter(r => r.actual === true && r.expected === false).length,
  falseRejects: rows.filter(r => r.actual === false && r.expected === true).length,
  invalid: rows.filter(r => r.actual === null).length,
  groups: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.source)).map(([key, group]) => [key, {
    n: group.length, agreed: group.filter(r => r.agrees).length,
    falseAccepts: group.filter(r => r.actual === true && r.expected === false).length,
    falseRejects: group.filter(r => r.actual === false && r.expected === true).length,
  }])) };
await fs.writeFile(`${local}/${name}-summary.json`, JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary));
