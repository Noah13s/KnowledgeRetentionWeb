import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import crypto from 'node:crypto';

const [model, split = 'all', name = 'native-qwen4', ropeBase = '0'] = process.argv.slice(2);
if (!model) throw new Error('Usage: node benchmarks/grader/run-native.mjs <model.gguf> [split] [name]');
const local = 'benchmarks/grader/.local';
const code = ts.transpileModule(await fs.readFile('src/lib/grader.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
await fs.writeFile(`${local}/native-policy.mjs`, code);
const policy = await import(pathToFileURL(`${process.cwd()}/${local}/native-policy.mjs`).href);
const fixtures = JSON.parse(await fs.readFile('benchmarks/grader/cases.json'));
const allCases = [...JSON.parse(await fs.readFile(`${local}/corrections.json`)).cases,
  ...JSON.parse(await fs.readFile(`${local}/audit-labelled.json`)),
  ...fixtures,
  ...JSON.parse(await fs.readFile(`${local}/confirmation.json`).catch(() => '[]')),
].filter(c => split === 'all' || c.split === split);
const smoke = fixtures.filter(c => c.split === 'development');
// A/B/A checks that previous grammar/sampler state does not change the verdict.
const cases = split === 'native-smoke' ? [...smoke, { ...smoke[0], id: 'repeat-first-after-others' }, { ...smoke[1], id: 'repeat-second-after-others' }] : allCases;
if (await fs.stat(`${local}/${name}.jsonl`).then(() => true).catch(() => false)) throw new Error('Use a new native run name; do not overwrite evidence.');
await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify({ model, split, startedAt: new Date().toISOString(),
  graderSha256: crypto.createHash('sha256').update(await fs.readFile('src/lib/grader.ts')).digest('hex'),
  ropeBase, engine: 'vendored cap-llama CPU x64; not Android JNI or phone timings' }, null, 2));
const child = spawn(`${local}/native-host/build/Release/grader-native-host.exe`, [model, ropeBase], { windowsHide: true });
const log = await fs.open(`${local}/${name}-engine.log`, 'w');
child.stderr.on('data', data => void log.write(data));
const lines = createInterface({ input: child.stdout });
const iterator = lines[Symbol.asyncIterator]();
const rows = [];
for (const c of cases) {
  const start = performance.now();
  let actual = policy.gradeLiteralAnswer(c.question, c.reference, c.response), raw = null, error = null, tokens = 0;
  const bypass = actual !== null;
  if (!bypass) {
    child.stdin.write(JSON.stringify({ id: c.id, prompt: policy.buildGraderPrompt(c.question, c.reference, c.response, 'qwen3-instruct'),
      grammar: policy.GRADER_GRAMMAR, n_predict: policy.GRADER_OUTPUT_TOKEN_BUDGET }) + '\n');
    let response;
    while (!response) {
      const result = await iterator.next();
      if (result.done) throw new Error('Native inference process stopped; inspect engine log.');
      if (result.value.startsWith('{')) response = JSON.parse(result.value);
      else await log.write(result.value + '\n');
    }
    raw = response.text; tokens = response.tokens;
    try {
      if (response.error) throw new Error(response.error);
      if (response.truncated || !response.stopped_eos) throw new Error('Incomplete native result');
      actual = policy.parseGraderResult(raw).correct;
    } catch (e) { error = e.message; }
  }
  const row = { ...c, actual, agrees: actual === c.expected, raw, tokens, error, bypass, elapsedMs: Math.round(performance.now() - start) };
  rows.push(row); await fs.appendFile(`${local}/${name}.jsonl`, JSON.stringify(row) + '\n');
  console.log(JSON.stringify({ n: rows.length, total: cases.length, id: c.id, agrees: row.agrees, error, elapsedMs: row.elapsedMs }));
}
child.stdin.end();
await new Promise((resolve, reject) => child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Native process exit ${code}`))));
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
