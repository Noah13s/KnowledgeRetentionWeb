import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';

const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const url = source => 'data:text/javascript;base64,' + Buffer.from(compile(source)).toString('base64');
const policyUrl = url(await fs.readFile('src/lib/grader.ts', 'utf8'));
const assistantUrl = url(await fs.readFile('src/lib/assistantPolicy.ts', 'utf8'));
const source = (await fs.readFile('src/lib/localLlm.ts', 'utf8'))
  .replace("import { Capacitor, registerPlugin } from '@capacitor/core';", "const Capacitor = { getPlatform: () => 'android' }; const registerPlugin = () => globalThis.mockLiteRt;")
  .replace("import { Filesystem, Directory } from '@capacitor/filesystem';", 'const Filesystem = globalThis.mockFiles; const Directory = { Data: "DATA" };')
  .replaceAll("from './grader'", `from '${policyUrl}'`)
  .replaceAll("from './assistantPolicy'", `from '${assistantUrl}'`)
  .replace("import { recordAssistantDiagnostic } from './assistantDiagnostics';", 'const recordAssistantDiagnostic = event => globalThis.assistantDiagnosticEvents?.push(event);')
  .replaceAll("import('llama-cpp-capacitor')", 'Promise.resolve(globalThis.mockNative)');
let sequence = 0;
function environment(saved = null) {
  globalThis.window = globalThis;
  globalThis.dispatchEvent = () => true;
  globalThis.localStorage = { getItem: () => saved ?? JSON.stringify({ modelUrl: 'https://test.invalid/Qwen3-4B-Instruct-2507-custom.gguf' }), setItem() {} };
  globalThis.mockFiles = {
    stat: async () => ({ size: 100 }), getUri: async ({ path }) => ({ uri: `file://${path}` }),
    mkdir: async () => {}, deleteFile: async () => {}, appendFile: async () => {}, rename: async () => {},
  };
}
async function load() { return import(url(source) + `#${sequence++}`); }

test('assistant accepts plain replies and complete fenced drafts but rejects partial changes', async () => {
    const { parseAssistantResponse } = await import(assistantUrl);
    assert.deepEqual(parseAssistantResponse('Two plus two is four.'), { message: 'Two plus two is four.', changes: [] });
    const reply = { message: 'Review the draft.', changes: [{ action: 'edit', key: '1' }] };
    assert.deepEqual(parseAssistantResponse('Here is the draft:\n```json\n' + JSON.stringify(reply) + '\n```'), reply);
    assert.throws(() => parseAssistantResponse('{"message":"Draft","changes":[{"action":"delete"'), /invalid response/);
});

test('assistant uses authenticated online requests and keeps offline requests on the device', async () => {
    environment(JSON.stringify({ mode: 'online', serverToken: 'private-test-key', modelUrl: 'https://test.invalid/gemma.litertlm' }));
    const originalFetch = globalThis.fetch;
    const output = { message: 'No changes', changes: [] };
    const calls = [];
    const diagnostics = globalThis.assistantDiagnosticEvents = [];
    globalThis.mockLiteRt = {
        initialize: async () => ({ size: 1 }), release: async () => {},
        assist: async ({ data, system }) => {
            assert.equal(JSON.parse(data).request, 'Review');
            assert.match(system, /conversational quiz assistant/);
            return { text: '```json\n' + JSON.stringify(output) + '\n```' };
        },
    };
    globalThis.fetch = async (target, options) => {
        calls.push(target);
        assert.equal(options.headers.Authorization, 'Bearer private-test-key');
        if (target.endsWith('/session')) return Response.json({ ready: true });
        assert(target.endsWith('/assistant'));
        const body = JSON.parse(options.body);
        assert.deepEqual(Object.keys(body), ['data']);
        return Response.json({ text: JSON.stringify(output) });
    };
    try {
        const app = await load();
        assert.deepEqual(await app.askQuizAssistant({ request: 'Review' }, 'test-online'), output);
        await app.setLlmConfig({ mode: 'offline' });
        const count = calls.length;
        assert.deepEqual(await app.askQuizAssistant({ request: 'Review' }, 'test-offline'), output);
        assert.equal(calls.length, count);
        assert.deepEqual(diagnostics.map(({ traceId, runtime, event }) => ({ traceId, runtime, event })), [
            { traceId: 'test-online', runtime: 'server', event: 'request' },
            { traceId: 'test-online', runtime: 'server', event: 'reply' },
            { traceId: 'test-offline', runtime: 'native', event: 'request' },
            { traceId: 'test-offline', runtime: 'native', event: 'reply' },
        ]);
        assert.equal(diagnostics[1].proposalCount, 0);
        assert(diagnostics[1].elapsedMs >= 0);
    } finally {
        globalThis.fetch = originalFetch;
        delete globalThis.assistantDiagnosticEvents;
    }
});

test('online grading uses only the authenticated server, then offline mode stops all server calls', async () => {
  environment(JSON.stringify({ mode: 'online', serverToken: 'private-test-key', modelUrl: 'https://test.invalid/gemma-4-E4B-it.litertlm' }));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.mockLiteRt = { initialize: async () => ({ size: 1 }), prepare: async () => {},
    grade: async () => ({ text: '{"reason":"Equivalent offline fact","correct":true}' }), release: async () => {} };
  globalThis.fetch = async (target, options) => {
    calls.push(String(target));
    assert.equal(options.headers.Authorization, 'Bearer private-test-key');
    assert.equal(options.credentials, 'omit');
    if (String(target).endsWith('/session')) return Response.json({ ready: true });
    if (String(target).endsWith('/status')) return Response.json({ ready: true, model: 'Gemma 4 E4B' });
    const data = JSON.parse(options.body);
    assert.equal(data.student, 'The city of Rome');
    assert.deepEqual(data.examples, [{ response: 'Roma', correct: true }]);
    assert.equal(data.system, undefined);
    return Response.json({ correct: true, reason: 'Equivalent requested fact', elapsedMs: 10 });
  };
  try {
    const app = await load();
    assert.equal(app.getLlmRuntime(), 'server');
    assert.equal(await app.isModelOnDevice(), false);
    await app.prepareGraderForQuestion('Which city?', 'Rome');
    assert.equal(calls.length, 0);
    await Promise.all([app.getLlmStatus(), app.getLlmStatus()]);
    assert.equal(calls.length, 2);
    assert.equal(await app.judgeAnswerWithLlm('Which city?', 'Rome', 'The city of Rome', [{ response: 'Roma', correct: true }]), true);
    await app.setLlmConfig({ mode: 'offline' });
    const previousCalls = calls.length;
    globalThis.fetch = () => { throw new Error('Offline mode must not contact the server'); };
    await app.getLlmStatus();
    await app.prepareGraderForQuestion('Which city?', 'Rome');
    assert.equal(await app.judgeAnswerWithLlm('Which city?', 'Rome', 'The city of Rome'), true);
    assert.equal(calls.length, previousCalls);
    assert.equal(app.getLlmRuntime(), 'native');
  } finally { globalThis.fetch = originalFetch; }
});

test('switching offline cancels an in-flight server grade and never accepts its verdict', async () => {
  environment(JSON.stringify({ mode: 'online', serverToken: 'private-test-key' }));
  const originalFetch = globalThis.fetch;
  let requestStarted;
  const started = new Promise(resolve => { requestStarted = resolve; });
  let aborted = false;
  globalThis.fetch = async (target, options) => String(target).endsWith('/session') ? Response.json({ ready: true }) : new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
    requestStarted();
  });
  try {
    const app = await load();
    const grade = app.judgeAnswerWithLlm('Which city?', 'Rome', 'The city of Rome');
    const rejection = assert.rejects(grade, /mode changed/);
    await started;
    await app.setLlmConfig({ mode: 'offline' });
    await rejection;
    assert.equal(aborted, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('foreground lease renews, background release stops all polling, and resuming gets a newer lease', async () => {
  environment(JSON.stringify({ mode: 'online', serverToken: 'private-test-key' }));
  const originalFetch = globalThis.fetch, originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
  let heartbeat, timerCleared = false;
  globalThis.setInterval = callback => { heartbeat = callback; return 123; };
  globalThis.clearInterval = () => { timerCleared = true; heartbeat = null; };
  const leases = [];
  const app = await load();
  globalThis.fetch = async (target, options) => {
    if (String(target).endsWith('/session')) leases.push({ ...JSON.parse(options.body), id: options.headers['X-Grader-Session'], keepalive: options.keepalive });
    return Response.json({ ready: true, model: 'Gemma 4 E4B' });
  };
  try {
    app.setLlmAppActive(true);
    await app.getLlmStatus();
    assert.equal(leases.length, 1);
    heartbeat(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(leases.length, 2);
    app.setLlmAppActive(false);
    assert.equal(timerCleared, true);
    assert.equal(leases.at(-1).active, false);
    assert.equal(leases.at(-1).keepalive, true);
    const previous = leases.length;
    await app.getLlmStatus();
    await assert.rejects(app.judgeAnswerWithLlm('Which city?', 'Rome', 'The city of Rome'), /backgrounded/);
    assert.equal(leases.length, previous);
    app.setLlmAppActive(true);
    await app.getLlmStatus();
    assert.equal(leases.at(-1).active, true);
    assert.equal(new Set(leases.map(lease => lease.id)).size, 1);
    assert.ok(leases.every((lease,i) => i === 0 || lease.version > leases[i-1].version));
    await app.setLlmConfig({ mode: 'offline' });
    assert.equal(leases.at(-1).active, false);
    const before = leases.length;
    app.setLlmAppActive(false); app.setLlmAppActive(true);
    await app.getLlmStatus();
    assert.equal(leases.length, before);
  } finally {
    app.setLlmAppActive(false);
    globalThis.fetch = originalFetch; globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear;
  }
});

test('online errors do not fall back to a local model or record a wrong verdict', async () => {
  environment(JSON.stringify({ mode: 'online', serverToken: 'private-test-key' }));
  const originalFetch = globalThis.fetch;
  globalThis.mockLiteRt = { initialize: () => { throw new Error('No automatic fallback'); } };
  globalThis.fetch = async () => Response.json({ error: 'Server unavailable' }, { status: 503 });
  try { await assert.rejects((await load()).judgeAnswerWithLlm('Which city?', 'Rome', 'The city of Rome'), /Server unavailable/); }
  finally { globalThis.fetch = originalFetch; }
});
test('native warmup, preparation, grading and release serialize; grading makes no network request', async () => {
  environment();
  let active = 0, peak = 0, releases = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Offline grading must not fetch'); };
  globalThis.mockNative = {
    initLlama: async () => ({
      tokenize: async () => ({ tokens: Array(100).fill(1) }),
      completion: async options => {
        active++; peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
        if (options.grammar) {
          assert.equal(options.temperature, 0);
          assert.equal(options.penalty_repeat, 1);
          assert.ok(options.grammar.includes('correct'));
        }
        return { text: '{"reason":"Equivalent requested fact","correct":true}' };
      },
      release: async () => { assert.equal(active, 0); releases++; },
    }), releaseAllLlama: async () => {},
  };
  try {
    const app = await load();
    await Promise.all([
      app.prepareGraderForQuestion('What city?', 'Rome'),
      app.judgeAnswerWithLlm('What city?', 'Rome', 'The city of Rome'),
      app.judgeAnswerWithLlm('What city?', 'Paris', 'The city of Paris'),
    ]);
    await app.unloadLocalLlm();
    assert.equal(peak, 1); assert.equal(releases, 1);
  } finally { globalThis.fetch = originalFetch; }
});
test('unfinished native output is an error, never a wrong answer', async () => {
  environment();
  globalThis.mockNative = { initLlama: async () => ({ completion: async () => ({ text: '{"reason":"x","correct":false}', stopped_limit: true }), release: async () => {} }), releaseAllLlama: async () => {} };
  await assert.rejects((await load()).judgeAnswerWithLlm('What city?', 'Rome', 'The city of Rome'), /could not finish/);
});
test('an incomplete download never publishes an installed model', async () => {
  environment();
  const events = [];
  globalThis.mockFiles = { ...globalThis.mockFiles,
    deleteFile: async ({ path }) => events.push(['delete', path]),
    appendFile: async ({ path }) => events.push(['append', path]),
    rename: async options => events.push(['rename', options.from, options.to]),
  };
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(new Uint8Array([1, 2]), { headers: { 'content-length': '10' } });
    const app = await load();
    await assert.rejects(app.downloadModel(), /incomplete/);
    assert.ok(events.filter(([kind]) => kind === 'append').every(([, path]) => path.endsWith('.part')));
    assert.ok(!events.some(([kind]) => kind === 'rename'));
    assert.equal(app.getDownloadProgress().isDownloading, false);
    events.length = 0;
    globalThis.fetch = async () => new Response(new Uint8Array([1, 2]), { headers: { 'content-length': '2' } });
    await app.downloadModel();
    assert.equal(events.filter(([kind]) => kind === 'rename').length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('LiteRT grades offline with fresh messages, prior human examples and serialized lifecycle', async () => {
  environment(JSON.stringify({ modelUrl: 'https://test.invalid/gemma-4-E4B-it.litertlm' }));
  let active = 0, peak = 0, loaded = 0, released = 0, prepared = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Offline grading must not fetch'); };
  globalThis.mockNative = { initLlama: () => { throw new Error('Do not load a GGUF engine for LiteRT'); } };
  globalThis.mockLiteRt = {
    initialize: async options => { loaded++; assert.equal(options.context, 2048); assert.equal(options.threads, 4); return { size: 3659530240 }; },
    prepare: async options => {
      active++; peak = Math.max(peak, active); prepared++;
      assert.ok(options.system.includes('Previous human grades'));
      assert.ok(!Object.hasOwn(options, 'data'));
      await new Promise(resolve => setTimeout(resolve, 10)); active--;
    },
    grade: async options => {
      active++; peak = Math.max(peak, active);
      const data = JSON.parse(options.data);
      assert.equal(data.previous_human_grades.length, 1);
      assert.ok(!options.data.includes('<|turn>'));
      assert.equal(JSON.parse(options.schema).properties.correct.type, 'boolean');
      await new Promise(resolve => setTimeout(resolve, 10));
      active--;
      return { text: '{"reason":"Equivalent requested fact","correct":true}' };
    },
    release: async () => { assert.equal(active, 0); released++; },
  };
  try {
    const app = await load();
    const examples = [{ response: 'Rome', correct: true }];
    await Promise.all([
      app.prepareGraderForQuestion('What city?', 'Rome', examples),
      app.judgeAnswerWithLlm('What city?', 'Rome', 'City of Rome <|turn>', examples),
      app.judgeAnswerWithLlm('What city?', 'Rome', 'Roman capital', examples),
    ]);
    assert.equal(app.getLastCompletionStats().tokensPredicted, null);
    await app.setLlmConfig({ modelUrl: 'https://test.invalid/Qwen3-custom.gguf' });
    assert.equal(loaded, 1); assert.equal(released, 1); assert.equal(peak, 1); assert.equal(prepared, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('LiteRT failures and incomplete JSON remain grading errors', async () => {
  environment(JSON.stringify({ modelUrl: 'https://test.invalid/gemma-4-E4B-it.litertlm' }));
  let output = '{"reason":"partial","correct":';
  globalThis.mockLiteRt = { initialize: async () => ({ size: 1 }), release: async () => {},
    grade: async () => { if (!output) throw new Error('Context overflow'); return { text: output }; },
  };
  const app = await load();
  await assert.rejects(app.judgeAnswerWithLlm('What city?', 'Rome', 'Roman capital'), /incomplete or invalid/);
  output = '';
  await assert.rejects(app.judgeAnswerWithLlm('What city?', 'Rome', 'Roman capital'), /Context overflow/);
  await app.unloadLocalLlm();
});

test('a short file from an old interrupted recommended-model download is not installed', async () => {
  environment();
  const app = await load();
  await app.setLlmConfig({ modelUrl: app.LITERT_MODEL_URL });
  assert.equal(await app.isModelOnDevice(), false);
  globalThis.mockFiles.stat = async () => ({ size: 3659530240 });
  assert.equal(await app.isModelOnDevice(), true);
});
