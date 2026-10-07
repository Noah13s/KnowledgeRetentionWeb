import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
const [mode, serial] = process.argv.slice(2);
if (!serial || !['backup', 'upload'].includes(mode)) throw new Error('Usage: node benchmarks/grader/phone-setup.mjs backup|upload <ADB serial>');
const adb = `${process.env.ANDROID_HOME}/platform-tools/adb.exe`;
const app = 'com.knowledgeretention.app';
const local = 'benchmarks/grader/.local';
function call(args, options = {}) { return spawn(adb, ['-s', serial, ...args], { windowsHide: true, ...options }); }
function finished(child) { return new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`ADB exit ${code}`))); }); }
async function run(args) {
  const child = call(args); const result = finished(child); let output = '';
  child.stdout.on('data', data => output += data); child.stderr.on('data', data => process.stderr.write(data));
  await result; return output;
}
await fs.mkdir(local, { recursive: true });
if (mode === 'backup') {
  await run(['shell', 'am', 'force-stop', app]);
  const destination = `${local}/phone-app-data-${Date.now()}.tar`;
  const child = call(['exec-out', 'run-as', app, 'tar', '-cf', '-', '--exclude=files/models', 'app_webview', 'shared_prefs', 'files', 'no_backup']);
  child.stderr.on('data', data => process.stderr.write(data)); const result = finished(child);
  await pipeline(child.stdout, createWriteStream(destination)); await result;
  console.log(JSON.stringify({ destination, bytes: (await fs.stat(destination)).size }));
} else {
  const source = `${local}/gemma-4-E4B-it.litertlm`;
  const destination = 'files/models/gemma-4-E4B-it.litertlm';
  const part = `${destination}.part`;
  const expected = '0b2a8980ce155fd97673d8e820b4d29d9c7d99b8fa6806f425d969b145bd52e0';
  await run(['shell', 'run-as', app, 'mkdir', '-p', 'files/models']);
  const temporary = '/data/local/tmp/knowledge-gemma4-transfer.litertlm';
  const child = call(['push', source, temporary], { stdio: 'inherit' });
  await finished(child);
  await run(['shell', 'run-as', app, 'cp', temporary, part]);
  const sha = (await run(['shell', 'run-as', app, 'sha256sum', part])).trim().split(/\s+/)[0];
  if (sha !== expected) throw new Error('Device checksum mismatch; partial file was not published.');
  await run(['shell', 'run-as', app, 'mv', part, destination]);
  await run(['shell', 'rm', temporary]);
  const bytes = (await fs.stat(source)).size;
  console.log(JSON.stringify({ destination, bytes, sha256: sha }));
}
