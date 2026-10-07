import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const args = Object.fromEntries(process.argv.slice(2).map(arg => { const i = arg.indexOf('='); return [arg.slice(0, i), arg.slice(i + 1)]; }));
const model = args.model ?? 'qwen3:1.7b';
const mode = args.mode ?? 'baseline';
const split = args.split ?? 'development';
const name = args.name ?? `${mode}-${model.replace(/[^a-z0-9]/gi, '_')}-${split}`;
const endpoint = args.endpoint ?? 'http://127.0.0.1:11434';
const local = 'benchmarks/grader/.local';
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => JSON.stringify({ ollamaModel: model, ollamaEndpoint: endpoint }), setItem() {} };
async function importSource(path) {
  let source = await fs.readFile(path, 'utf8');
  source = source.replace(/import \{ Capacitor \} from '@capacitor\/core';/, "const Capacitor = { getPlatform: () => 'web' };")
    .replace(/import \{ Filesystem, Directory \} from '@capacitor\/filesystem';/, 'const Filesystem = {}; const Directory = {};');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
  // Put compiled module alongside its TS file so local imports resolve when used.
  const target = `${local}/module-${crypto.createHash('sha256').update(compiled).digest('hex').slice(0, 12)}.mjs`;
  await fs.writeFile(target, compiled);
  return import(pathToFileURL(`${process.cwd()}/${target}`).href);
}
const baseline = mode === 'baseline' ? await importSource(`${local}/localLlm-before-investigation.ts`) : null;
let candidate = null;
if (mode !== 'baseline') {
  const source = await fs.readFile('src/lib/grader.ts', 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
  await fs.writeFile(`${local}/grader.mjs`, compiled);
  candidate = await import(pathToFileURL(`${process.cwd()}/${local}/grader.mjs`).href);
}
const human = JSON.parse(await fs.readFile(`${local}/corrections.json`, 'utf8')).cases;
const audit = JSON.parse(await fs.readFile(`${local}/audit-labelled.json`, 'utf8').catch(() => '[]'));
const fixtures = JSON.parse(await fs.readFile('benchmarks/grader/cases.json', 'utf8').catch(() => '[]'));
const confirmation = JSON.parse(await fs.readFile(`${local}/confirmation.json`, 'utf8').catch(() => '[]'));
const cases = split === 'calibration' ? JSON.parse(await fs.readFile(`${local}/calibration.json`, 'utf8')) :
  [...human, ...audit, ...fixtures, ...confirmation].filter(c => split === 'all' || c.split === split);
const output = `${local}/${name}.jsonl`;
const existing = (await fs.readFile(output, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const done = new Set(existing.map(r => r.id));
const graderHash = crypto.createHash('sha256').update(await fs.readFile(mode === 'baseline' ? `${local}/localLlm-before-investigation.ts` : 'src/lib/grader.ts')).digest('hex');
const previous = JSON.parse(await fs.readFile(`${local}/${name}-metadata.json`, 'utf8').catch(() => 'null'));
if (existing.length && previous?.graderSha256 !== graderHash) throw new Error('Grader changed: use a new run name rather than mix policies.');
const info = await (await fetch(`${endpoint}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) })).json();
await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify({ model, mode, split, info, node: process.version,
  template: args.template, constrained: args.constrained === 'true',
  sampling: baseline ? { source: 'original app configuration and grading overrides', config: baseline.getLlmConfig() } :
    { temperature: 0, repeatPenalty: 1, seed: 42, context: 2048, threads: 4 },
  startedAt: new Date().toISOString(), graderSha256: graderHash }, null, 2));
for (const c of cases) {
  if (done.has(c.id)) continue;
  const start = performance.now(); let actual = null, error = null, raw = null, tokens = 0, bypass = false;
  try {
    if (baseline) {
      actual = await baseline.judgeAnswerWithLlm(c.question, c.reference, c.response);
      tokens = baseline.getLastCompletionStats()?.tokensPredicted ?? 0;
      bypass = !baseline.getLastCompletionStats();
    } else {
      actual = mode === 'model-only' ? null : candidate.gradeLiteralAnswer(c.question, c.reference, c.response);
      bypass = actual !== null;
      if (!bypass) {
        const r = await fetch(`${endpoint}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          model, raw: args.template !== 'model-template',
          ...(args.template === 'model-template' ? { system: candidate.GRADER_SYSTEM_PROMPT, think: false,
            prompt: JSON.stringify({ question: c.question, reference: c.reference, student: c.response }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e') } :
            { prompt: (mode === 'direct' ? candidate.buildDirectGraderPrompt : candidate.buildGraderPrompt)(c.question, c.reference, c.response, args.template ?? 'qwen3-instruct', c.examples ?? []) }),
          stream: false, keep_alive: '30m', options: { num_ctx: 2048, num_thread: 4, num_predict: mode === 'direct' ? 24 : candidate.GRADER_OUTPUT_TOKEN_BUDGET,
            temperature: 0, repeat_penalty: 1, seed: 42, stop: ['<|im_end|>', '<|im_start|>'] },
          ...(args.constrained === 'true' ? { format: mode === 'direct' ? candidate.DIRECT_JSON_SCHEMA : candidate.GRADER_JSON_SCHEMA } : {}),
        }) });
        const result = await r.json(); if (!r.ok || result.error) throw new Error(result.error ?? String(r.status));
        raw = result.response; tokens = result.eval_count; actual = mode === 'direct' ? candidate.parseDirectGraderResult(raw) : candidate.parseGraderResult(raw).correct;
      }
    }
  } catch (e) { error = e.message; }
  const row = { ...c, model, mode, actual, agrees: actual === c.expected, error, raw, tokens, bypass, elapsedMs: Math.round(performance.now() - start) };
  await fs.appendFile(output, JSON.stringify(row) + '\n'); existing.push(row);
  console.log(JSON.stringify({ n: existing.length, total: cases.length, id: c.id, agrees: row.agrees, error, elapsedMs: row.elapsedMs }));
}
const groups = Object.groupBy(existing, r => r.source);
const summarize = rows => ({ n: rows.length, agreed: rows.filter(r => r.agrees).length,
  falseAccepts: rows.filter(r => r.actual === true && r.expected === false).length,
  falseRejects: rows.filter(r => r.actual === false && r.expected === true).length,
  invalid: rows.filter(r => r.actual === null).length,
  bypasses: rows.filter(r => r.bypass).length,
  medianMs: rows.map(r => r.elapsedMs).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
  p95Ms: rows.map(r => r.elapsedMs).sort((a, b) => a - b)[Math.min(rows.length - 1, Math.ceil(rows.length * .95) - 1)] });
const summary = { model, mode, split, ...summarize(existing), groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, summarize(v)])) };
await fs.writeFile(`${local}/${name}-summary.json`, JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary));
