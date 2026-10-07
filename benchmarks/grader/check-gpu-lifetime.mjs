import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { adb, connectPhone } from './phone-cdp.mjs';
const token=(await fs.readFile('benchmarks/grader/.local/server-access-key','utf8')).trim();
const base='https://knowledge.noah-work.com/api/grader/';
const rows=[];
const clients=[{id:crypto.randomUUID(),version:0},{id:crypto.randomUUID(),version:0}];
async function api(path, client, body) {
  const response=await fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${token}`,...(client?{'X-Grader-Session':client.id}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error??`HTTP ${response.status}`);
  return data;
}
async function lease(client,active){return api('session',client,{active,version:++client.version});}
async function waitFor(test,timeout=60000){const start=Date.now();while(Date.now()-start<timeout){const value=await test();if(value)return value;await new Promise(resolve=>setTimeout(resolve,300));}throw new Error('Lifecycle check timed out.');}
async function gpu(){
  const child=spawn('ssh',['-i','C:/Users/Noah/.ssh/debian_llm','-o','BatchMode=yes','codex@noah-work.com',
    'nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader; nvidia-smi --query-gpu=memory.used,pstate,power.draw --format=csv,noheader'],{windowsHide:true});
  let output='';child.stdout.on('data',chunk=>output+=chunk);
  await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>code?reject(new Error('GPU read failed')):resolve());});
  return output.trim();
}
function record(row){rows.push(row);console.log(JSON.stringify(row));}
let phone;
let originalInputs;
try{
  phone=await connectPhone(process.argv[2]??'b18b1fa5');
  await phone.evaluate(`document.querySelector('a[href="/ai"]').click()`);
  await waitFor(async()=>await phone.evaluate(`Boolean(document.querySelector('[aria-label="Grading mode"]'))`));
  if(await phone.evaluate(`document.querySelector('[aria-label="Grading mode"]').value`) !== 'online') throw new Error('Select online mode for this lifecycle check.');
  await waitFor(async()=>await phone.evaluate(`document.querySelector('.ai-status-card .status-pill')?.innerText === 'Ready to grade'`));
  originalInputs=await phone.evaluate(`[...document.querySelectorAll('.grader-test-card input')].map(input=>input.value)`);
  const history=await phone.evaluate(`localStorage.getItem('knowledgeRetention.learningHistory.v1')`);
  await phone.evaluate(`(()=>{const values=['Which month follows October?','November','novembre'];const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;[...document.querySelectorAll('.grader-test-card input')].forEach((input,i)=>{setter.call(input,values[i]);input.dispatchEvent(new Event('input',{bubbles:true}));});})()`);
  await waitFor(async()=>await phone.evaluate(`document.querySelector('.grader-test-card button')?.disabled === false`));
  const gradeStart=Date.now();
  await phone.evaluate(`document.querySelector('.grader-test-card button').click()`);
  await waitFor(async()=>await phone.evaluate(`document.querySelector('.grader-test-card button')?.disabled === false && document.querySelector('.grader-result')?.innerText === 'Correct'`));
  record({id:'foreground-warm-grade',passed:true,elapsedMs:Date.now()-gradeStart,gpu:await gpu()});
  record({id:'history-unchanged',passed:history===await phone.evaluate(`localStorage.getItem('knowledgeRetention.learningHistory.v1')`)});
  await phone.evaluate(`(()=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;[...document.querySelectorAll('.grader-test-card input')].forEach((input,i)=>{setter.call(input,${JSON.stringify(originalInputs)}[i]);input.dispatchEvent(new Event('input',{bubbles:true}));});})()`);
  await phone.evaluate(`document.querySelector('a[href="/category"]').click()`);
  originalInputs=null;
  const closeStart=Date.now();
  await adb(process.argv[2]??'b18b1fa5',['shell','input','keyevent','KEYCODE_HOME']);
  await waitFor(async()=>{const status=await api('status');return status.activeSessions===0&&!status.ready;},10000);
  record({id:'phone-background-releases-gpu',passed:true,elapsedMs:Date.now()-closeStart,gpu:await gpu()});
  const acquired=Date.now();
  await lease(clients[0],true);await lease(clients[1],true);
  await waitFor(async()=>{const status=await api('status');return status.activeSessions===2&&status.ready;});
  await lease(clients[0],false);
  const remaining=await api('status');
  record({id:'second-client-keeps-worker',passed:remaining.activeSessions===1&&remaining.ready,gpu:await gpu()});
  // No heartbeat from the remaining synthetic client: simulate a hard crash.
  await waitFor(async()=>{const status=await api('status');return status.activeSessions===0&&!status.ready;},60000);
  record({id:'crashed-client-expiry',passed:true,elapsedSinceAcquireMs:Date.now()-acquired,gpu:await gpu()});
  if(rows.some(row=>!row.passed))throw new Error('Lifecycle verification failed.');
}finally{
  for(const client of clients)await lease(client,false).catch(()=>{});
  if(phone&&originalInputs)await phone.evaluate(`(()=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;[...document.querySelectorAll('.grader-test-card input')].forEach((input,i)=>{setter.call(input,${JSON.stringify(originalInputs)}[i]);input.dispatchEvent(new Event('input',{bubbles:true}));});})()`).catch(()=>{});
  phone?.close();
  await fs.writeFile('benchmarks/grader/.local/gpu-lifetime.json',JSON.stringify({checkedAt:new Date().toISOString(),rows},null,2));
}
