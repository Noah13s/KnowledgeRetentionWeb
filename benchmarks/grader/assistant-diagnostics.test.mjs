import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = (await readFile('src/lib/assistantDiagnostics.ts', 'utf8'))
    .replace("import { Capacitor } from '@capacitor/core';", 'const Capacitor = { getPlatform: () => "android" };')
    .replace("import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';",
        'const { fileSystem: Filesystem } = globalThis.assistantDiagnosticsFixture; const Directory = { Data: "DATA" }; const Encoding = { UTF8: "utf8" };');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const url = 'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64');

test('developer diagnostics are opt-in, redact credentials and rotate across app starts', async () => {
    const files = new Map();
    const enabled = 'dev-diagnostics/assistant.enabled';
    const active = 'dev-diagnostics/assistant.jsonl';
    const previous = 'dev-diagnostics/assistant.previous.jsonl';
    const missing = () => Object.assign(new Error('File does not exist'), { code: 'OS-PLUG-FILE-0008' });
    const check = ({ path, directory }) => {
        assert.equal(directory, 'DATA');
        assert(path.startsWith('dev-diagnostics/'));
        return files.get(path);
    };
    globalThis.assistantDiagnosticsFixture = { fileSystem: {
        stat: async options => {
            const data = check(options);
            if (data === undefined) throw missing();
            return { size: Buffer.byteLength(data) };
        },
        writeFile: async options => { check(options); files.set(options.path, options.data); },
        appendFile: async options => { files.set(options.path, check(options) + options.data); },
        readFile: async options => ({ data: check(options) }),
    } };
    try {
        const { recordAssistantDiagnostic } = await import(url);
        await recordAssistantDiagnostic({ traceId: 'disabled', event: 'request', input: 'Should not be recorded.' });
        assert.equal(files.size, 0);
        files.set(enabled, '');
        const key = 'private-test-key';
        await recordAssistantDiagnostic({ traceId: 'credentials', event: 'request', input: `Known ${key}; Bearer another-secret; ${'a'.repeat(64)}` }, key);
        const first = JSON.parse(files.get(active));
        assert.equal(first.input, 'Known [redacted]; Bearer [redacted]; [redacted]');
        assert.equal(first.version, 1);
        const restarted = await import(url + '#restart');
        await restarted.recordAssistantDiagnostic({ traceId: 'restart', event: 'reply', output: 'The existing log survives.' });
        assert.equal(files.get(active).trim().split('\n').length, 2);

        const writes = Array.from({ length: 60 }, (_, index) => restarted.recordAssistantDiagnostic({
            traceId: `trace-${index}`, event: 'reply', output: '🧪'.repeat(5000), elapsedMs: index,
        }));
        await Promise.all(writes);
        const segments = [files.get(previous), files.get(active)];
        assert(segments.every(segment => Buffer.byteLength(segment) <= 128 * 1024));
        const rows = segments.flatMap(segment => segment.trim().split('\n').map(line => JSON.parse(line)));
        assert(!rows.some(row => row.traceId === 'credentials'));
        assert.equal(rows.at(-1).traceId, 'trace-59');
        assert.equal(rows.at(-1).elapsedMs, 59);
        assert(rows.at(-1).output.endsWith('…'));

        files.delete(enabled);
        await restarted.recordAssistantDiagnostic({ traceId: 'disabled-again', event: 'reply' });
        assert.equal(files.get(active), segments[1]);
    } finally {
        delete globalThis.assistantDiagnosticsFixture;
    }
});
