import fs from 'node:fs/promises';
import crypto from 'node:crypto';
const local = 'benchmarks/grader/.local';
const names = ['phone-speed-gpu-screen', 'phone-speed-gpu-mtp-screen', 'phone-speed-cpu-prepared-screen-v2',
  'phone-speed-cpu8-prepared-quick', 'phone-speed-cpu2-prepared-quick', 'phone-speed-cpu-prepared-all'];
const runs = {};
for (const name of names) {
  const metadata = await fs.readFile(`${local}/${name}-metadata.json`, 'utf8').then(JSON.parse).catch(() => null);
  if (!metadata) continue;
  const summary = await fs.readFile(`${local}/${name}-summary.json`, 'utf8').then(JSON.parse).catch(() => null);
  const failure = await fs.readFile(`${local}/${name}-failure.json`, 'utf8').then(JSON.parse).catch(() => null);
  // Only aggregate counts/timing/runtime identity are public; never publish private answers or SDK error dumps.
  const { memory, battery, ...metrics } = summary ?? {};
  runs[name] = { backend: metadata.backend, threads: metadata.threads, speculative: metadata.speculative,
    prepared: metadata.prepared ?? false, selection: metadata.selection,
    graderSha256: metadata.graderSha256, engineSha256: metadata.engineSha256,
    completed: Boolean(summary), ...metrics,
    failure: failure ? { completedCases: failure.completed, note: 'Native JSON-constrained speculative decoding failed; raw diagnostic remains private.' } : undefined,
    memory: memory ? {
      pssKiB: Number(memory.match(/TOTAL PSS:\s+(\d+)/)?.[1]),
      rssKiB: Number(memory.match(/TOTAL RSS:\s+(\d+)/)?.[1]),
      swapPssKiB: Number(memory.match(/TOTAL SWAP PSS:\s+(\d+)/)?.[1]),
    } : undefined };
}
const apk = 'android/app/build/outputs/apk/debug/app-debug.apk';
const ui = await fs.readFile(`${local}/phone-ui-speed-checks.json`, 'utf8').then(JSON.parse).catch(() => null);
const result = { generatedAt: new Date().toISOString(), device: 'OnePlus 8T KB2003 / Snapdragon 865 / Android 14 / 8 GB',
  caveats: ['Screening includes all known prior errors and is not a production accuracy sample.',
    'Prepared latency excludes background preparation; early submission waits for unfinished preparation.',
    'Cache and temperature vary; timings are ordinary device samples.'],
  apk: { path: apk, bytes: (await fs.stat(apk)).size, sha256: crypto.createHash('sha256').update(await fs.readFile(apk)).digest('hex') },
  runs,
  ui: ui ? { preparationWaitMs: ui.preparationWaitMs, checks: ui.checks.map(({ id, passed, elapsedSinceSubmitMs }) => ({ id, passed, elapsedSinceSubmitMs })) } : undefined };
await fs.writeFile('benchmarks/grader/speed-results-2026-10-01.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ artifact: 'benchmarks/grader/speed-results-2026-10-01.json', runs: Object.keys(runs).length }));
