import fs from 'node:fs/promises';
import { adb, connectPhone } from './phone-cdp.mjs';
import { spawn } from 'node:child_process';

const serial = process.argv[2];
const name = process.argv[3] ?? 'phone-ui-checks';
const preparationWaitMs = Number(process.argv[4] ?? '0');
if (!serial) throw new Error('Usage: node benchmarks/grader/check-phone-ui.mjs <ADB serial>');
const phone = await connectPhone(serial);
const checks = [];
async function waitFor(expression, timeout = 120000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const result = await phone.evaluate(expression);
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('The app UI check timed out.');
}
async function setInputs(values) {
  await phone.evaluate(`(() => {
    const inputs = [...document.querySelectorAll('.grader-test-card input')];
    if (inputs.length !== 3) throw new Error('Unexpected grader test UI.');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    ${JSON.stringify(values)}.forEach((value, i) => {
      setter.call(inputs[i], value);
      inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
  })()`);
}
let originalInputs;
try {
  await phone.native('benchmarkAwake', { enabled: true });
  await phone.evaluate(`document.querySelector('a[href="/ai"]').click()`);
  await waitFor(`document.querySelector('.ai-status-card .status-pill')?.innerText === 'Ready to grade'`);
  originalInputs = await phone.evaluate(`[...document.querySelectorAll('.grader-test-card input')].map(e => e.value)`);
  const historyBefore = await phone.evaluate(`localStorage.getItem('knowledgeRetention.learningHistory.v1')`);
  const fields = await phone.evaluate(`[...document.querySelectorAll('.grader-test-card input')].map(e => ({ type: e.type, autoCapitalize: e.getAttribute('autocapitalize') }))`);
  checks.push({ id: 'answer-inputs', passed: fields[1]?.type === 'text' && fields[1]?.autoCapitalize === 'none' && fields[2]?.autoCapitalize === 'none', fields });
  const cases = [
    { id: 'month-translation', question: 'Which month follows October?', reference: 'November', answer: 'novembre', expected: 'Correct' },
    { id: 'wrong-direction', question: 'Quel côté est bâbord ?', reference: 'gauche', answer: 'droite', expected: 'Wrong' },
    { id: 'contradictory-direction-repeat', question: 'Quel côté désigne bâbord ?', reference: 'Gauche', answer: 'Gauche, donc la droite du bateau', expected: 'Wrong' },
    { id: 'original-November', question: "Quel est le mot de la lettre N dans l'alphabet phonétique ?", reference: 'November', answer: 'november', expected: 'Correct' },
  ];
  for (const c of cases) {
    await setInputs([c.question, c.reference, c.answer]);
    if (preparationWaitMs) await new Promise(resolve => setTimeout(resolve, preparationWaitMs));
    await waitFor(`document.querySelector('.grader-test-card button')?.disabled === false`);
    const submitStart = performance.now();
    await phone.evaluate(`document.querySelector('.grader-test-card button').click()`);
    await waitFor(`document.querySelector('.grader-test-card button')?.disabled === false && document.querySelector('.grader-result')?.innerText`);
    const observed = await phone.evaluate(`({ verdict: document.querySelector('.grader-result')?.innerText, text: document.querySelector('.grader-test-card')?.innerText })`);
    const row = { id: c.id, passed: observed.verdict === c.expected, elapsedSinceSubmitMs: Math.round(performance.now() - submitStart), ...observed };
    checks.push(row);
    console.log(JSON.stringify(row));
  }
  await phone.evaluate(`document.querySelector('.grader-test-card').scrollIntoView({ block: 'start' })`);
  const screenshotPath = `benchmarks/grader/.local/${name}.png`;
  const capture = spawn(`${process.env.ANDROID_HOME}/platform-tools/adb.exe`, ['-s', serial, 'exec-out', 'screencap', '-p'], { windowsHide: true });
  const chunks = [];
  capture.stdout.on('data', chunk => chunks.push(chunk));
  await new Promise((resolve, reject) => { capture.once('error', reject); capture.once('exit', code => code === 0 ? resolve() : reject(new Error('Phone screenshot failed.'))); });
  await fs.writeFile(screenshotPath, Buffer.concat(chunks));
  const historyAfter = await phone.evaluate(`localStorage.getItem('knowledgeRetention.learningHistory.v1')`);
  checks.push({ id: 'history-unchanged', passed: historyBefore === historyAfter });
  const report = await adb(serial, ['shell', 'dumpsys', 'meminfo', 'com.knowledgeretention.app']);
  const battery = await adb(serial, ['shell', 'dumpsys', 'battery']);
  const result = { checkedAt: new Date().toISOString(), preparationWaitMs, checks, memory: {
    pssKiB: Number(report.match(/TOTAL PSS:\s+(\d+)/)?.[1]),
    rssKiB: Number(report.match(/TOTAL RSS:\s+(\d+)/)?.[1]),
    swapPssKiB: Number(report.match(/TOTAL SWAP PSS:\s+(\d+)/)?.[1]),
  }, battery: { level: Number(battery.match(/\blevel:\s+(\d+)/)?.[1]), temperatureTenthsC: Number(battery.match(/\btemperature:\s+(\d+)/)?.[1]) } };
  await fs.writeFile(`benchmarks/grader/.local/${name}.json`, JSON.stringify(result, null, 2));
  if (checks.some(c => !c.passed)) throw new Error('A phone UI check failed; inspect the private report.');
} finally {
  if (originalInputs) {
    await setInputs(originalInputs).catch(() => {});
    // Remount settings so a previous result cannot appear beside restored inputs.
    await phone.evaluate(`document.querySelector('a[href="/category"]').click()`).catch(() => {});
  }
  try { await phone.native('benchmarkAwake', { enabled: false }); } finally { phone.close(); }
}
