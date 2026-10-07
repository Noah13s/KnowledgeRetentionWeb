import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import ts from 'typescript';
import { adb, connectPhone } from './phone-cdp.mjs';
const [serial, split = 'all', name = 'phone-gemma4e4-all'] = process.argv.slice(2);
if (!serial) throw new Error('Usage: node benchmarks/grader/run-phone.mjs <ADB serial> [split] [name]');
const local = 'benchmarks/grader/.local';
await fs.writeFile(`${local}/phone-policy.mjs`, ts.transpileModule(await fs.readFile('src/lib/grader.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText);
const policy = await import(pathToFileURL(path.resolve(`${local}/phone-policy.mjs`)).href);
const fixtures = [...JSON.parse(await fs.readFile(`${local}/corrections.json`)).cases,
  ...JSON.parse(await fs.readFile(`${local}/audit-labelled.json`)),
  ...JSON.parse(await fs.readFile('benchmarks/grader/cases.json')),
  ...JSON.parse(await fs.readFile(`${local}/confirmation.json`)),
];
const cases = fixtures.filter(c => split === 'all' || c.split === split);
const previousText = await fs.readFile(`${local}/${name}.jsonl`, 'utf8').catch(() => '');
const previousRows = previousText.trim() ? previousText.trim().split('\n').map(JSON.parse) : [];
const completedRows = previousRows.filter(row => !row.error && typeof row.actual === 'boolean');
for (let i = 0; i < completedRows.length; i++) {
  const row = completedRows[i], fixture = cases[i];
  if (!fixture || row.id !== fixture.id || row.question !== fixture.question || row.reference !== fixture.reference ||
      row.response !== fixture.response || row.expected !== fixture.expected) throw new Error('Resume fixtures do not match the completed prefix. Use a new run name.');
}
const phone = await connectPhone(serial);
const metadata = { model: 'Gemma 4 E4B LiteRT export 2eee7ac325f20eb8c9ac1d0e972f7c84663062da', split,
  engine: 'Android ARM64 LiteRT-LM 0.17.1 via actual Capacitor plugin and app WebView',
  device: await adb(serial, ['shell', 'getprop', 'ro.product.model']),
  android: await adb(serial, ['shell', 'getprop', 'ro.build.version.release']),
  graderSha256: crypto.createHash('sha256').update(await fs.readFile('src/lib/grader.ts')).digest('hex'),
  startedAt: new Date().toISOString(),
  note: 'Literal decisions use the identical compiled app policy on PC; 129 semantic calls run through the installed app Android bridge. Does not record quiz attempts or consult saved overrides.',
};
const previousMetadata = await fs.readFile(`${local}/${name}-metadata.json`, 'utf8').then(JSON.parse).catch(() => null);
if (previousRows.length && previousMetadata?.graderSha256 !== metadata.graderSha256) throw new Error('The grader changed; start a new run.');
metadata.resumedCompletedCases = completedRows.length;
metadata.priorTransportErrors = previousRows.filter(row => row.error).map(row => ({ id: row.id, error: row.error }));
metadata.previousSessions = previousMetadata ? [...(previousMetadata.previousSessions ?? []), { startedAt: previousMetadata.startedAt, initMs: previousMetadata.initMs }] : [];
await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify(metadata, null, 2));
const rows = [...completedRows], memory = await fs.readFile(`${local}/${name}-memory.json`, 'utf8').then(JSON.parse).catch(() => []);
try {
  await phone.native('benchmarkAwake', { enabled: true });
  const initStart = performance.now();
  console.log(JSON.stringify({ phase: 'initializing', device: metadata.device }));
  await phone.native('initialize', { path: '/data/user/0/com.knowledgeretention.app/files/models/gemma-4-E4B-it.litertlm', context: 2048, threads: 4 });
  metadata.initMs = Math.round(performance.now() - initStart);
  await fs.writeFile(`${local}/${name}-metadata.json`, JSON.stringify(metadata, null, 2));
  console.log(JSON.stringify({ phase: 'initialized', elapsedMs: metadata.initMs }));
  for (const c of cases.slice(completedRows.length)) {
    let actual = policy.gradeLiteralAnswer(c.question, c.reference, c.response), raw = null, error = null;
    const bypass = actual !== null, start = performance.now();
    if (!bypass) {
      try {
        const result = await phone.native('grade', { ...policy.buildGraderMessages(c.question, c.reference, c.response), schema: JSON.stringify(policy.GRADER_JSON_SCHEMA) });
        raw = result.text; actual = policy.parseGraderResult(raw).correct;
      } catch (e) { error = e.message; }
    }
    const row = { ...c, actual, agrees: actual === c.expected, raw, error, bypass, elapsedMs: Math.round(performance.now() - start) };
    rows.push(row); await fs.appendFile(`${local}/${name}.jsonl`, JSON.stringify(row) + '\n');
    console.log(JSON.stringify({ n: rows.length, total: cases.length, id: c.id, agrees: row.agrees, error, elapsedMs: row.elapsedMs }));
    if (rows.length % 10 === 0) {
      const report = await adb(serial, ['shell', 'dumpsys', 'meminfo', 'com.knowledgeretention.app']);
      const pss = Number(report.match(/TOTAL PSS:\s+(\d+)/)?.[1]), rss = Number(report.match(/TOTAL RSS:\s+(\d+)/)?.[1]);
      const swapPss = Number(report.match(/TOTAL SWAP PSS:\s+(\d+)/)?.[1]);
      memory.push({ afterCase: rows.length, pssKiB: pss || null, rssKiB: rss || null, swapPssKiB: Number.isFinite(swapPss) ? swapPss : null });
      await fs.writeFile(`${local}/${name}-memory.json`, JSON.stringify(memory, null, 2));
    }
    if (error) throw new Error(`Phone grading failed at case ${rows.length}; inspect private results.`);
  }
} finally {
  try { await phone.native('benchmarkAwake', { enabled: false }); }
  catch (e) { console.log(JSON.stringify({ cleanup: e.message, note: 'Return to the home screen; the flag applies only while this activity is visible.' })); }
  finally { phone.close(); }
}
const summarize = group => ({ n: group.length, agreed: group.filter(r => r.agrees).length,
  falseAccepts: group.filter(r => r.actual === true && r.expected === false).length,
  falseRejects: group.filter(r => r.actual === false && r.expected === true).length,
  invalid: group.filter(r => r.actual === null).length, bypasses: group.filter(r => r.bypass).length });
const evaluated = rows.filter(r => !r.bypass).map(r => r.elapsedMs).sort((a, b) => a - b);
const summary = { ...summarize(rows), medianInferenceMs: evaluated[Math.floor(evaluated.length / 2)],
  p95InferenceMs: evaluated[Math.min(evaluated.length - 1, Math.floor(evaluated.length * .95))],
  groups: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.source)).map(([key, group]) => [key, summarize(group)])),
  maxObservedPssKiB: Math.max(...memory.map(m => m.pssKiB ?? 0)), maxObservedRssKiB: Math.max(...memory.map(m => m.rssKiB ?? 0)), initMs: metadata.initMs };
await fs.writeFile(`${local}/${name}-summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
