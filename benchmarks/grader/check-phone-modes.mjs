import fs from 'node:fs/promises';
import { connectPhone } from './phone-cdp.mjs';
const phone = await connectPhone(process.argv[2] ?? 'b18b1fa5');
const checks = [];
async function wait(expression, timeout = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await phone.evaluate(expression);
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Mode UI check timed out.');
}
async function mode(value) {
  await phone.evaluate(`(() => { const select=document.querySelector('[aria-label="Grading mode"]');
    const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
    setter.call(select, ${JSON.stringify(value)}); select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await wait(`document.querySelector('[aria-label="Grading mode"]')?.disabled === false && JSON.parse(localStorage.getItem('localLlm.config')).mode === ${JSON.stringify(value)}`);
}
async function grade(values, expected) {
  await phone.evaluate(`(() => { const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    [...document.querySelectorAll('.grader-test-card input')].forEach((input,i)=>{
      setter.call(input,${JSON.stringify(values)}[i]); input.dispatchEvent(new Event('input',{bubbles:true})); }); })()`);
  await wait(`document.querySelector('.grader-test-card button')?.disabled === false`);
  const start = Date.now();
  await phone.evaluate(`document.querySelector('.grader-test-card button').click()`);
  const verdict = await wait(`document.querySelector('.grader-test-card button')?.disabled === false && document.querySelector('.grader-result')?.innerText`);
  return { passed: verdict === expected, verdict, elapsedSinceClickMs: Date.now() - start };
}
let originalInputs;
try {
  await phone.native('benchmarkAwake', { enabled: true });
  await phone.evaluate(`document.querySelector('a[href="/ai"]').click()`);
  await wait(`Boolean(document.querySelector('[aria-label="Grading mode"]'))`);
  originalInputs = await phone.evaluate(`[...document.querySelectorAll('.grader-test-card input')].map(input=>input.value)`);
  const historyBefore = await phone.evaluate(`localStorage.getItem('knowledgeRetention.learningHistory.v1')`);
  await phone.evaluate(`(() => {
    window.modeCheck={server:[],native:[],fetch:window.fetch,nativePromise:window.Capacitor.nativePromise};
    window.fetch=(target,options)=>{if(String(target).startsWith('https://knowledge.noah-work.com/')) window.modeCheck.server.push(String(target)); return window.modeCheck.fetch.call(window,target,options);};
    window.Capacitor.nativePromise=function(plugin,method,options){if(plugin==='OfflineGrader')window.modeCheck.native.push(method);return window.modeCheck.nativePromise.call(this,plugin,method,options);};
  })()`);
  await mode('online');
  await wait(`document.querySelector('.ai-status-card .status-pill')?.innerText === 'Ready to grade'`);
  await phone.evaluate(`window.modeCheck.server=[];window.modeCheck.native=[]`);
  checks.push({ id:'online-month', ...await grade(['Which month follows October?','November','novembre'],'Correct') });
  const online = await phone.evaluate(`({server:window.modeCheck.server.length,native:window.modeCheck.native})`);
  checks.push({ id:'online-route', passed:online.server >= 1 && online.native.length === 0, ...online });
  await mode('offline');
  await phone.evaluate(`window.modeCheck.server=[];window.modeCheck.native=[]`);
  await phone.evaluate(`document.querySelector('.ai-status-card .inline-actions button:nth-child(2)')?.click()`);
  await wait(`document.querySelector('.ai-status-card .status-pill')?.innerText === 'Ready to grade'`);
  checks.push({ id:'offline-month', ...await grade(['Which month follows October?','November','novembre'],'Correct') });
  const offline = await phone.evaluate(`({server:window.modeCheck.server.length,native:window.modeCheck.native})`);
  checks.push({ id:'offline-route', passed:offline.server === 0 && offline.native.includes('grade'), ...offline });
  checks.push({ id:'history-unchanged', passed: historyBefore === await phone.evaluate(`localStorage.getItem('knowledgeRetention.learningHistory.v1')`) });
  await phone.evaluate(`location.reload()`);
  await wait(`Boolean(document.querySelector('a[href="/ai"]'))`);
  await phone.evaluate(`document.querySelector('a[href="/ai"]').click()`);
  checks.push({ id:'offline-persisted', passed:await wait(`document.querySelector('[aria-label="Grading mode"]')?.value === 'offline'`) });
  await fs.writeFile('benchmarks/grader/.local/phone-modes.json', JSON.stringify({checks},null,2));
  console.log(JSON.stringify({checks}));
  if (checks.some(check=>!check.passed)) throw new Error('A grading mode check failed.');
} finally {
  await phone.evaluate(`(() => {if(window.modeCheck){window.fetch=window.modeCheck.fetch;window.Capacitor.nativePromise=window.modeCheck.nativePromise;delete window.modeCheck;}})()`).catch(()=>{});
  if (originalInputs) await phone.evaluate(`(() => {const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; [...document.querySelectorAll('.grader-test-card input')].forEach((input,i)=>{setter.call(input,${JSON.stringify(originalInputs)}[i]);input.dispatchEvent(new Event('input',{bubbles:true}));});})()`).catch(()=>{});
  await phone.evaluate(`document.querySelector('a[href="/category"]').click()`).catch(()=>{});
  try {await phone.native('benchmarkAwake',{enabled:false});} finally {phone.close();}
}
