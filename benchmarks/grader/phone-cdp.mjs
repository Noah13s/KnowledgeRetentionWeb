import { spawn } from 'node:child_process';

export async function adb(serial, args) {
  const child = spawn(`${process.env.ANDROID_HOME}/platform-tools/adb.exe`, ['-s', serial, ...args], { windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => stdout += data); child.stderr.on('data', data => stderr += data);
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(stderr || `ADB exit ${code}`))); });
  return stdout.trim();
}

export async function connectPhone(serial) {
  const pid = await adb(serial, ['shell', 'pidof', 'com.knowledgeretention.app']);
  if (!/^\d+$/.test(pid)) throw new Error('Open the quiz app first.');
  const sockets = await adb(serial, ['shell', 'cat', '/proc/net/unix']);
  const socketName = `webview_devtools_remote_${pid}`;
  if (!sockets.includes(`@${socketName}`)) throw new Error('The installed app has no debugging WebView.');
  await adb(serial, ['forward', 'tcp:18773', `localabstract:${socketName}`]);
  const targets = await (await fetch('http://127.0.0.1:18773/json')).json();
  const target = targets.find(t => t.title === 'knowledgeretention' && new URL(t.url).hostname === 'localhost');
  if (!target) throw new Error('Could not find this quiz app WebView.');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  let sequence = 0; const pending = new Map();
  const observers = new Set();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data); const request = pending.get(message.id);
    if (message.method) for (const observer of observers) observer(message);
    if (request) { pending.delete(message.id); clearTimeout(request.timer); message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result); }
  });
  ws.addEventListener('close', () => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Phone WebView disconnected.')); } pending.clear(); });
  async function evaluate(expression, timeout = 300000) {
    const id = ++sequence;
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Phone evaluation timed out')); }, timeout);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  }
  return { pid, evaluate, close: () => ws.close(),
    observe: callback => { observers.add(callback); return () => observers.delete(callback); },
    command: (method, params = {}) => {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Phone command timed out')); }, 10000);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    native: (method, options = {}) => evaluate(`window.Capacitor.nativePromise('OfflineGrader', ${JSON.stringify(method)}, ${JSON.stringify(options)})`),
  };
}
