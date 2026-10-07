import fs from 'node:fs/promises';
import crypto from 'node:crypto';

// Publish counts and artifact identities only, never private questions/answers.
const names = ['baseline-final-all', 'qwen4-final-all', 'qwen35-final-all', 'qwen4-q8-final', 'qwen4-direct',
  'qwen4-rubric-all', 'qwen4-calibration', 'gemma4e2-development', 'gemma4e4-development', 'gemma4e4-final-all',
  'litert-gemma4e4-development-v2', 'litert-gemma4e4-final-all', 'phone-gemma4e4-all',
  'qwen17-structured-development', 'lfm-development', 'gemma4-development', 'gemma4-heldout', 'deepseek8-development',
  'native-qwen4-selected-avx2', 'native-qwen4-old-rope-avx2', 'native-qwen4-selected-all'];
const runs = {};
for (const name of names) {
  const summary = await fs.readFile(`benchmarks/grader/.local/${name}-summary.json`, 'utf8').catch(() => null);
  if (summary) {
    const metadata = JSON.parse(await fs.readFile(`benchmarks/grader/.local/${name}-metadata.json`, 'utf8').catch(() => '{}'));
    runs[name] = { ...JSON.parse(summary), graderSha256: metadata.graderSha256, model: metadata.model, mode: metadata.mode,
      split: metadata.split, ropeBase: metadata.ropeBase, device: metadata.device, android: metadata.android,
      engine: metadata.engine };
  }
}
const apk = 'android/app/build/outputs/apk/debug/app-debug.apk';
const result = { generatedAt: new Date().toISOString(), scope: 'Local desktop benchmarks and Android device verification; regression labels, not production accuracy',
  apk: { path: apk, bytes: (await fs.stat(apk)).size, sha256: crypto.createHash('sha256').update(await fs.readFile(apk)).digest('hex') }, runs };
const sdkChecks = await fs.readFile('benchmarks/grader/.local/litert-runtime-smoke-summary.json', 'utf8').then(JSON.parse).catch(() => null);
if (sdkChecks) result.litertChecks = sdkChecks.groups;
const phoneChecks = await fs.readFile('benchmarks/grader/.local/phone-ui-checks.json', 'utf8').then(JSON.parse).catch(() => null);
if (phoneChecks) result.phoneUiChecks = {
  checkedAt: phoneChecks.checkedAt,
  checks: phoneChecks.checks.map(({ id, passed }) => ({ id, passed })),
  memory: phoneChecks.memory, battery: phoneChecks.battery,
};
if (runs['phone-gemma4e4-all']) {
  const readRows = async name => (await fs.readFile(`benchmarks/grader/.local/${name}.jsonl`, 'utf8'))
    .trim().split('\n').map(JSON.parse).filter(r => !r.error && typeof r.actual === 'boolean');
  const phoneRows = await readRows('phone-gemma4e4-all');
  const desktop = new Map((await readRows('litert-gemma4e4-final-all')).map(r => [r.id, r.actual]));
  result.phoneDesktopComparison = { n: phoneRows.length, sameVerdicts: phoneRows.filter(r => r.actual === desktop.get(r.id)).length };
}
await fs.writeFile('benchmarks/grader/results-2026-10-01.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ artifact: 'benchmarks/grader/results-2026-10-01.json', runs: Object.keys(runs).length, apk: result.apk }));
