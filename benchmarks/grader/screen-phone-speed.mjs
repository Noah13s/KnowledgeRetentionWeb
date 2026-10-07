import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { connectPhone, adb } from './phone-cdp.mjs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

const [serial, backend = 'cpu', threadArg = '4', speculativeArg = 'false', name = 'phone-speed-screen', selection = 'screen', prepareArg = 'false'] = process.argv.slice(2);
if (!serial) throw new Error('Usage: node benchmarks/grader/screen-phone-speed.mjs serial backend threads speculative name [screen|all]');
const local = 'benchmarks/grader/.local';
const source = await fs.readFile('src/lib/grader.ts', 'utf8');
await fs.writeFile(`${local}/speed-policy.mjs`, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText);
const policy = await import(pathToFileURL(path.resolve(`${local}/speed-policy.mjs`)).href);
const baseline = (await fs.readFile(`${local}/phone-gemma4e4-all.jsonl`, 'utf8')).trim().split('\n').map(JSON.parse).filter(r => !r.error);
const ids = ['dev-month', 'dev-missing-list', 'dev-negation', 'dev-definition', 'test-direction-contradiction',
  'confirmation-2-negative', '53b1aa8b-5d5a-48ff-9598-642b4c93dea0', '67cbe59e-a1a2-4a6a-8ce3-98f6764218a8',
  '88056817-9c77-4e9e-afcc-ab1f7312ac9b', 'test-related-name', 'test-causal-reversal', 'test-typo'];
const cases = selection === 'all' ? baseline : (selection === 'quick' ? ids.slice(0, 4) : ids).map(id => baseline.find(c => c.id === id));
if (cases.some(c => !c)) throw new Error('Missing screening fixture.');
const output = `${local}/${name}.jsonl`;
if (await fs.stat(output).then(() => true).catch(() => false)) throw new Error('Use a fresh run name.');
const phone = await connectPhone(serial), rows = [];
const metadata = { backend, threads: Number(threadArg), speculative: speculativeArg === 'true', selection,
  prepared: prepareArg === 'true',
  startedAt: new Date().toISOString(), graderSha256: crypto.createHash('sha256').update(source).digest('hex'),
  engineSha256: crypto.createHash('sha256').update(await fs.readFile('android/app/src/main/java/com/knowledgeretention/app/OfflineGraderEngine.java')).digest('hex'),
  model: 'Gemma 4 E4B LiteRT 2eee7ac325f20eb8c9ac1d0e972f7c84663062da', note: 'Fixed matched screening cases include every prior phone disagreement. Raw private answers stay local.' };
await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify(metadata, null, 2));
try {
  await phone.native('benchmarkAwake', { enabled: true });
  console.log(JSON.stringify({ phase: 'initializing', backend, threads: metadata.threads, speculative: metadata.speculative }));
  const start = performance.now();
  await phone.native('initialize', { path: '/data/user/0/com.knowledgeretention.app/files/models/gemma-4-E4B-it.litertlm',
    context: 2048, backend, threads: metadata.threads, speculative: metadata.speculative, benchmark: true });
  metadata.initMs = Math.round(performance.now() - start);
  await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify(metadata, null, 2));
  console.log(JSON.stringify({ phase: 'initialized', elapsedMs: metadata.initMs }));
  for (const c of cases) {
    let actual = policy.gradeLiteralAnswer(c.question, c.reference, c.response), raw = null, timing = null, error = null;
    let prepareMs = 0;
    const bypass = actual !== null;
    const messages = policy.buildGraderMessages(c.question, c.reference, c.response);
    if (!bypass && metadata.prepared) {
      const prepStart = performance.now();
      await phone.native('prepare', { system: messages.system });
      prepareMs = Math.round(performance.now() - prepStart);
    }
    const start = performance.now();
    if (!bypass) {
      try {
        const result = await phone.native('grade', { ...messages, schema: JSON.stringify(policy.GRADER_JSON_SCHEMA) });
        raw = result.text; timing = result.timing; actual = policy.parseGraderResult(raw).correct;
      } catch (e) { error = e.message; }
    }
    const row = { ...c, originalPhone: c.actual, actual, raw, timing, error, bypass,
      prepareMs, elapsedMs: Math.round(performance.now() - start), agrees: actual === c.expected };
    rows.push(row); await fs.appendFile(output, JSON.stringify(row) + '\n');
    console.log(JSON.stringify({ n: rows.length, total: cases.length, agrees: row.agrees, matchesOriginalPhone: actual === c.actual, prepareMs, elapsedMs: row.elapsedMs, timing, error }));
    if (error) throw new Error(`Runtime failed on case ${rows.length}.`);
  }
  const elapsed = rows.filter(r => !r.bypass).map(r => r.elapsedMs).sort((a,b) => a-b);
  const previous = cases.filter(r => !r.bypass).map(r => r.elapsedMs).sort((a,b) => a-b);
  const prep = rows.filter(r => !r.bypass).map(r => r.prepareMs).sort((a,b) => a-b);
  const total = rows.filter(r => !r.bypass).map(r => r.prepareMs + r.elapsedMs).sort((a,b) => a-b);
  const summary = { n: rows.length, agreed: rows.filter(r => r.agrees).length,
    falseAccepts: rows.filter(r => r.actual === true && r.expected === false).length,
    falseRejects: rows.filter(r => r.actual === false && r.expected === true).length,
    invalid: rows.filter(r => typeof r.actual !== 'boolean').length,
    matchesOriginalPhone: rows.filter(r => r.actual === r.originalPhone).length,
    medianInferenceMs: elapsed[Math.floor(elapsed.length/2)],
    medianPreparationMs: prep[Math.floor(prep.length/2)],
    medianTotalComputeMs: total[Math.floor(total.length/2)],
    p95InferenceMs: elapsed[Math.min(elapsed.length-1,Math.floor(elapsed.length*.95))],
    previousMatchedMedianMs: previous[Math.floor(previous.length/2)], initMs: metadata.initMs,
    memory: await adb(serial, ['shell','dumpsys','meminfo','com.knowledgeretention.app']),
    battery: await adb(serial, ['shell','dumpsys','battery']) };
  await fs.writeFile(`${local}/${name}-summary.json`, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, memory: undefined, battery: undefined }));
} catch (e) {
  await fs.writeFile(`${local}/${name}-failure.json`, JSON.stringify({ error: e.message, completed: rows.length, metadata }, null, 2));
  throw e;
} finally {
  try { await phone.native('benchmarkAwake', { enabled: false }); } catch {}
  phone.close();
}
