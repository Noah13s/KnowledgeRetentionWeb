import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';

type DiagnosticEvent = {
    traceId: string;
    event: 'request' | 'reply' | 'request_failed' | 'proposal';
    runtime?: 'server' | 'ollama' | 'native';
    model?: string;
    elapsedMs?: number;
    proposalCount?: number;
    proposalIndex?: number;
    sourceIndex?: number;
    source?: 'import';
    action?: 'create' | 'edit' | 'delete';
    outcome?: 'ready' | 'invalid' | 'applied' | 'discarded' | 'apply_failed';
    input?: string;
    output?: string;
    error?: string;
};

const root = 'dev-diagnostics';
const activeFile = 'assistant.jsonl';
const previousFile = 'assistant.previous.jsonl';
const segmentLimit = 128 * 1024;
const encoder = new TextEncoder();
const file = (name: string) => ({ path: `${root}/${name}`, directory: Directory.Data, encoding: Encoding.UTF8 });
const storageKey = (name: string) => `knowledgeRetention.dev.${name}`;
let pending = Promise.resolve();

function redact(text: string | undefined, secret: string) {
    if (text === undefined) return undefined;
    const safe = secret ? text.replaceAll(secret, '[redacted]') : text;
    return safe
        .replace(/\bBearer\s+[\w.+/=-]+/gi, 'Bearer [redacted]')
        .replace(/\bsk-[a-z0-9_-]{12,}\b/gi, '[redacted]')
        .replace(/\b[0-9a-f]{64}\b/gi, '[redacted]')
        .replace(/\b(password|api[ _-]?key|access[ _-]?key|token)\s*[:=]\s*["']?[\w.+/=-]{8,}/gi, '$1=[redacted]');
}

function clip(text: string | undefined, length: number, secret: string) {
    const safe = redact(text, secret);
    if (safe === undefined || safe.length <= length) return safe;
    return safe.slice(0, length) + '…';
}

async function writeNative(line: string, length: number) {
    try { await Filesystem.stat(file('assistant.enabled')); }
    catch { return; }
    const current = file(activeFile);
    let size: number;
    try { size = (await Filesystem.stat(current)).size; }
    catch (error) {
        const detail = error as { code?: string; message?: string };
        if (detail.code !== 'OS-PLUG-FILE-0008' && !/not found|does not exist|no such file/i.test(detail.message ?? '')) {
            throw error;
        }
        await Filesystem.writeFile({ ...current, data: line });
        return;
    }
    if (size + length <= segmentLimit) {
        await Filesystem.appendFile({ ...current, data: line });
        return;
    }
    // Keep the previous segment before resetting the active file.
    if (size <= segmentLimit) {
        const { data } = await Filesystem.readFile(current);
        if (typeof data === 'string') await Filesystem.writeFile({ ...file(previousFile), data });
    }
    await Filesystem.writeFile({ ...current, data: line });
}

function writeWeb(line: string) {
    const key = storageKey(activeFile);
    const current = localStorage.getItem(key) ?? '';
    const length = encoder.encode(current).length;
    if (length + encoder.encode(line).length <= segmentLimit) {
        localStorage.setItem(key, current + line);
        return;
    }
    if (length <= segmentLimit) localStorage.setItem(storageKey(previousFile), current);
    localStorage.setItem(key, line);
}

export function recordAssistantDiagnostic(event: DiagnosticEvent, secret = '') {
    const native = Capacitor.getPlatform() === 'android';
    if (!native && (!import.meta.env.DEV || import.meta.env.VITE_ASSISTANT_DIAGNOSTICS !== '1')) return;
    const time = new Date().toISOString();
    const record = {
        version: 1, time, ...event,
        model: clip(event.model, 160, secret),
        input: clip(event.input, 4200, secret),
        output: clip(event.output, 4400, secret),
        error: clip(event.error, 600, secret),
    };
    const line = JSON.stringify(record) + '\n';
    pending = pending.then(() => {
        if (native) return writeNative(line, encoder.encode(line).length);
        writeWeb(line);
    }).catch(() => undefined);
    return pending;
}
