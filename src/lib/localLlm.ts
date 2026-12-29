import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { buildGraderPrompt, buildGraderMessages, formatChatPrompt, gradeLiteralAnswer, parseGraderResult, GRADER_OUTPUT_TOKEN_BUDGET, GRADER_GRAMMAR, GRADER_JSON_SCHEMA } from './grader';
import type { GraderTemplate, GradingExample } from './grader';
import { ASSISTANT_SCHEMA, ASSISTANT_SYSTEM, ASSISTANT_TOKEN_BUDGET, parseAssistantResponse, serializeAssistantRequest } from './assistantPolicy';
import { recordAssistantDiagnostic } from './assistantDiagnostics';

type NativeLlamaModule = typeof import('llama-cpp-capacitor');

let nativeLlamaModulePromise: Promise<NativeLlamaModule> | null = null;
interface OfflineGraderApi {
    initialize(options: { path: string; context: number; threads: number }): Promise<{ size: number }>;
    prepare(options: { system: string }): Promise<void>;
    grade(options: { system: string; data: string; schema: string }): Promise<{ text: string }>;
    assist(options: { system: string; data: string }): Promise<{ text: string }>;
    release(): Promise<void>;
}
const OfflineGrader = registerPlugin<OfflineGraderApi>('OfflineGrader');

export function usesLiteRtModel(): boolean {
    return !isWebRuntime() && /\.litertlm$/i.test(getModelFileName(currentConfig.modelUrl));
}

function isWebRuntime(): boolean {
    return Capacitor.getPlatform() === 'web';
}

export function getLlmRuntime(): 'server' | 'ollama' | 'native' {
    return currentConfig.mode === 'online' ? 'server' : isWebRuntime() ? 'ollama' : 'native';
}

function getNativeLlamaModule(): Promise<NativeLlamaModule> {
    if (!nativeLlamaModulePromise) {
        nativeLlamaModulePromise = import('llama-cpp-capacitor');
    }
    return nativeLlamaModulePromise;
}

// ---- Configuration ----

export interface LlmConfig {
    mode: 'online' | 'offline';
    serverUrl: string;
    serverToken: string;
    modelUrl: string;
    ollamaEndpoint: string;
    ollamaModel: string;
    n_ctx: number;
    n_threads: number;
    n_gpu_layers: number;
    temperature: number;
    n_predict: number;
    graderTemplate: GraderTemplate | 'auto';
}

const CONFIG_STORAGE_KEY = 'localLlm.config';
export const LITERT_MODEL_URL = 'https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm/resolve/2eee7ac325f20eb8c9ac1d0e972f7c84663062da/gemma-4-E4B-it.litertlm';
const PINNED_MODEL_SIZES: Record<string, number> = {
    [LITERT_MODEL_URL]: 3659530240,
    'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf': 2497281120,
};

const DEFAULT_CONFIG: LlmConfig = {
    mode: isWebRuntime() ? 'online' : 'offline',
    serverUrl: 'https://knowledge.noah-work.com',
    serverToken: '',
    modelUrl: LITERT_MODEL_URL,
    ollamaEndpoint: 'http://127.0.0.1:11434',
    ollamaModel: 'hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M',
    n_ctx: 2048,
    n_threads: 4,
    n_gpu_layers: 0,
    temperature: 0,
    n_predict: 160,
    graderTemplate: 'auto',
};

const GRADER_WARMUP_TOKEN_BUDGET = 1;
const LEGACY_MODEL_URL = 'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/cc27747d7419139e44ba97777c2f2fd5dca92ee1/Qwen3-1.7B-Q4_K_M.gguf';

function getGraderTemplate(): GraderTemplate {
    if (currentConfig.graderTemplate && currentConfig.graderTemplate !== 'auto') return currentConfig.graderTemplate;
    const name = isWebRuntime() ? currentConfig.ollamaModel : currentConfig.modelUrl;
    if (/gemma.?3/i.test(name)) return 'gemma3';
    if (/lfm2/i.test(name)) return 'lfm2';
    if (/deepseek/i.test(name)) return 'deepseek';
    if (/qwen3/i.test(name)) return /instruct.?2507/i.test(name) ? 'qwen3-instruct' : 'qwen3';
    throw new Error('Select a supported grading model or set its chat template in AI settings.');
}

function loadConfig(): LlmConfig {
    try {
        const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_CONFIG };
        const saved = JSON.parse(raw) as Partial<LlmConfig>;
        // Upgrade the previous bundled grader, preserving custom model choices.
        if (saved.modelUrl === LEGACY_MODEL_URL) {
            saved.modelUrl = DEFAULT_CONFIG.modelUrl;
            saved.n_ctx = Math.max(2048, saved.n_ctx ?? 2048);
        }
        if (saved.ollamaModel === 'qwen3:1.7b') saved.ollamaModel = DEFAULT_CONFIG.ollamaModel;
        return { ...DEFAULT_CONFIG, ...saved, mode: saved.mode === 'online' ? 'online' : saved.mode === 'offline' ? 'offline' : DEFAULT_CONFIG.mode };
    } catch {
        return { ...DEFAULT_CONFIG };
    }
}

function saveConfig(config: LlmConfig) {
    try {
        localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch (error) {
        console.error('Failed to persist local LLM config:', error);
    }
}

let currentConfig: LlmConfig = loadConfig();

export function getLlmConfig(): LlmConfig {
    return { ...currentConfig };
}

// Grading uses fixed deterministic sampling and a bounded output budget.
export async function setLlmConfig(partial: Partial<LlmConfig>): Promise<void> {
    // Cancel requests immediately, before waiting for the native lifecycle queue.
    const changesServer = (['mode', 'serverUrl', 'serverToken'] as const).some(key => partial[key] !== undefined && partial[key] !== currentConfig[key]);
    if (changesServer) {
        stopServerSession(true);
        serverChangesPending++;
        serverGeneration++;
        for (const controller of serverRequests) controller.abort();
        serverStatusCache = null;
        serverStatusPromise = null;
    }
    try { await serializeLlmOperation(async () => {
        const keys: (keyof LlmConfig)[] = ['mode', 'serverUrl', 'serverToken', 'modelUrl', 'ollamaEndpoint', 'ollamaModel', 'n_ctx', 'n_threads', 'n_gpu_layers', 'graderTemplate'];
        const needsReload = keys.some(key => partial[key] !== undefined && partial[key] !== currentConfig[key]);
        if (needsReload && (contextPromise || lastContext)) await releaseContext();
        currentConfig = { ...currentConfig, ...partial };
        graderPreparation = null;
        graderWarmupPromise = null;
        saveConfig(currentConfig);
        if (changesServer) window.dispatchEvent(new Event('library-config-change'));
        if (changesServer && appLifecycleManaged && serverAppActive && currentConfig.mode === 'online') {
            // Start after the configuration queue has settled.
            window.setTimeout(() => { void ensureServerSession().catch(() => {}); }, 0);
        }
    }); } finally { if (changesServer) serverChangesPending--; }
}

export async function resetLlmConfig(): Promise<void> {
    await setLlmConfig({ ...DEFAULT_CONFIG, mode: currentConfig.mode,
        serverUrl: currentConfig.serverUrl, serverToken: currentConfig.serverToken });
}

interface OllamaModelInfo {
    name: string;
    model: string;
    size: number;
    details?: {
        parameter_size?: string;
        quantization_level?: string;
    };
}

interface OllamaTagsResponse {
    models?: OllamaModelInfo[];
}

interface OllamaGenerateResponse {
    response?: string;
    error?: string;
    prompt_eval_count?: number;
    eval_count?: number;
    prompt_eval_duration?: number;
    eval_duration?: number;
    done_reason?: string;
}

interface OllamaPullProgress {
    status?: string;
    digest?: string;
    total?: number;
    completed?: number;
    error?: string;
}

let lastOllamaError: string | null = null;

const serverRequests = new Set<AbortController>();
let serverGeneration = 0;
let serverChangesPending = 0;
let serverStatusCache: { until: number; status: LlmStatus } | null = null;
let serverStatusPromise: Promise<LlmStatus> | null = null;
let serverAppActive = true;
let appLifecycleManaged = false;
let serverHeartbeat: number | null = null;
let serverSession: { id: string; version: number; origin: string; token: string; active: boolean } | null = null;
let serverSessionPromise: Promise<void> | null = null;

/** Called by native foreground/background and browser page lifecycle events. */
export function setLlmAppActive(active: boolean): void {
    appLifecycleManaged = true;
    serverAppActive = active;
    if (!active) {
        stopServerSession(false);
        serverGeneration++;
        for (const controller of serverRequests) controller.abort();
        serverStatusCache = null; serverStatusPromise = null;
    } else if (currentConfig.mode === 'online') {
        void ensureServerSession().catch(() => {});
    }
}

function stopServerSession(reset: boolean): void {
    if (serverHeartbeat !== null) window.clearInterval(serverHeartbeat);
    serverHeartbeat = null;
    const session = serverSession;
    serverSessionPromise = null;
    if (session?.active) {
        session.active = false;
        // This final release is sent while the previous online session still owns
        // its connection. Offline/background status polling cannot renew it.
        void fetch(`${session.origin}/api/grader/session`, {
            method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store', keepalive: true,
            headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json', 'X-Grader-Session': session.id },
            body: JSON.stringify({ active: false, version: ++session.version }),
        }).catch(() => {});
    }
    if (reset) serverSession = null;
}

async function ensureServerSession(renew = false): Promise<void> {
    if (!serverAppActive || currentConfig.mode !== 'online' || serverChangesPending > 0) throw new Error('The online grader is paused.');
    if (serverSessionPromise) return serverSessionPromise;
    if (serverSession?.active && !renew) return;
    if (!serverSession) {
        const base = new URL(currentConfig.serverUrl.trim());
        if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('The grading server must use an HTTPS address.');
        serverSession = { id: crypto.randomUUID(), version: 0, origin: base.origin, token: currentConfig.serverToken.trim(), active: false };
    }
    const session = serverSession;
    session.active = true;
    const version = ++session.version;
    if (appLifecycleManaged && serverHeartbeat === null) {
        // Keep retrying foreground connection loss; a failed first request must
        // not leave the app cold after connectivity returns.
        serverHeartbeat = window.setInterval(() => { void ensureServerSession(true).catch(() => {}); }, 15000);
    }
    const promise = (async () => {
        try {
            await serverFetch('session', { active: true, version });
            if (session !== serverSession || version !== session.version || !serverAppActive || currentConfig.mode !== 'online') return;
        } catch (error) {
            if (version === session.version) session.active = false;
            throw error;
        }
    })();
    serverSessionPromise = promise;
    try { await promise; } finally { if (serverSessionPromise === promise) serverSessionPromise = null; }
}

async function serverFetch(path: 'status' | 'grade' | 'session' | 'assistant', body?: unknown): Promise<Record<string, unknown>> {
    if (!serverAppActive || serverChangesPending > 0 || currentConfig.mode !== 'online') throw new Error('Server access is disabled while offline, backgrounded or changing mode.');
    if (!currentConfig.serverToken.trim()) throw new Error('Enter your server access key in Settings.');
    const base = new URL(currentConfig.serverUrl.trim());
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
        throw new Error('The grading server must use an HTTPS address.');
    }
    const generation = serverGeneration;
    if (path !== 'session') await ensureServerSession(path === 'grade' || path === 'assistant');
    if (generation !== serverGeneration || !serverAppActive || currentConfig.mode !== 'online') throw new Error('Grading mode changed.');
    const controller = new AbortController();
    serverRequests.add(controller);
    const timeout = window.setTimeout(() => controller.abort(), path === 'assistant' ? 120000 : path === 'grade' ? 60000 : 5000);
    try {
        const response = await fetch(`${base.origin}/api/grader/${path}`, {
            method: body ? 'POST' : 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store',
            headers: { Authorization: `Bearer ${currentConfig.serverToken.trim()}`, 'X-Grader-Session': serverSession!.id, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal,
        });
        if (generation !== serverGeneration || currentConfig.mode !== 'online') throw new Error('Grading mode changed.');
        const result = await response.json() as Record<string, unknown>;
        if (generation !== serverGeneration || currentConfig.mode !== 'online') throw new Error('Grading mode changed.');
        if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : `Server returned HTTP ${response.status}.`);
        return result;
    } catch (error) {
        if (generation !== serverGeneration) throw new Error('Grading mode changed.', { cause: error });
        if (error instanceof Error && error.name === 'AbortError') throw new Error('The grading server timed out.', { cause: error });
        if (error instanceof TypeError) throw new Error('Cannot reach the grading server. Check your connection or choose offline mode.', { cause: error });
        throw error;
    } finally {
        window.clearTimeout(timeout);
        serverRequests.delete(controller);
    }
}

async function getServerStatus(): Promise<LlmStatus> {
    if (currentConfig.mode !== 'online') return getLlmStatus();
    if (!serverAppActive) return { runtime: 'server', serviceAvailable: null, error: null, isModelOnDevice: false,
        isLoaded: false, isLoading: false, modelDesc: null, modelSizeBytes: null, gpuEnabled: null, reasonNoGPU: null };
    if (serverStatusCache && Date.now() < serverStatusCache.until) return serverStatusCache.status;
    if (serverStatusPromise) return serverStatusPromise;
    const generation = serverGeneration;
    const promise = (async (): Promise<LlmStatus> => {
        const base: LlmStatus = { runtime: 'server', serviceAvailable: false, error: null, isModelOnDevice: false,
            isLoaded: false, isLoading: false, modelDesc: null, modelSizeBytes: null, gpuEnabled: null, reasonNoGPU: null };
        let status: LlmStatus;
        try {
            const result = await serverFetch('status');
            status = { ...base, serviceAvailable: true, isLoaded: result.ready === true, isLoading: result.ready !== true,
                modelDesc: typeof result.model === 'string' ? result.model : 'Server grader' };
        } catch (error) { status = { ...base, error: error instanceof Error ? error.message : String(error) }; }
        if (generation === serverGeneration) serverStatusCache = { until: Date.now() + (status.isLoading ? 1000 : 10000), status };
        return status;
    })();
    serverStatusPromise = promise;
    try { return await promise; }
    finally { if (serverStatusPromise === promise) serverStatusPromise = null; }
}

function normalizeOllamaEndpoint(endpoint: string): string {
    return endpoint.trim().replace(/\/+$/, '') || DEFAULT_CONFIG.ollamaEndpoint;
}

function canonicalOllamaModelName(name: string): string {
    return name.trim().toLocaleLowerCase().replace(/:latest$/, '');
}

function findConfiguredOllamaModel(models: OllamaModelInfo[]): OllamaModelInfo | undefined {
    const configured = canonicalOllamaModelName(currentConfig.ollamaModel);
    return models.find((model) =>
        canonicalOllamaModelName(model.name) === configured ||
        canonicalOllamaModelName(model.model) === configured
    );
}

function ollamaConnectionError(error: unknown): Error {
    const detail = error instanceof Error && error.name === 'AbortError'
        ? 'The request timed out.'
        : 'The service may be stopped, blocked by the browser, or missing this site in OLLAMA_ORIGINS.';
    return new Error(`Cannot reach Ollama at ${normalizeOllamaEndpoint(currentConfig.ollamaEndpoint)}. ${detail}`);
}

async function ollamaFetch(
    path: string,
    init: RequestInit = {},
    timeoutMs = 0,
): Promise<Response> {
    const endpoint = normalizeOllamaEndpoint(currentConfig.ollamaEndpoint);
    const url = new URL(path.replace(/^\//, ''), `${endpoint}/`);
    if (currentConfig.mode !== 'offline' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        throw new Error('Offline web grading only supports Ollama on this computer.');
    }
    const controller = new AbortController();
    const timeout = timeoutMs > 0
        ? window.setTimeout(() => controller.abort(), timeoutMs)
        : undefined;
    const targetAddressSpace = ['localhost', '127.0.0.1', '::1'].includes(url.hostname)
        ? 'loopback'
        : 'local';

    try {
        const response = await fetch(url, {
            ...init,
            mode: 'cors',
            credentials: 'omit',
            signal: controller.signal,
            targetAddressSpace,
        } as RequestInit);
        if (!response.ok) {
            const body = await response.text().catch(() => '');
            throw new Error(body || `Ollama returned HTTP ${response.status}.`);
        }
        lastOllamaError = null;
        return response;
    } catch (error) {
        const connectionError = error instanceof TypeError || (error instanceof Error && error.name === 'AbortError')
            ? ollamaConnectionError(error)
            : error instanceof Error ? error : new Error(String(error));
        lastOllamaError = connectionError.message;
        throw connectionError;
    } finally {
        if (timeout !== undefined) window.clearTimeout(timeout);
    }
}

async function getOllamaModels(): Promise<OllamaModelInfo[]> {
    const response = await ollamaFetch('/api/tags', {}, 3000);
    const result = await response.json() as OllamaTagsResponse;
    return Array.isArray(result.models) ? result.models : [];
}

async function postOllamaJson<T>(path: string, body: unknown): Promise<T> {
    const response = await ollamaFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return response.json() as Promise<T>;
}

// ---- Model file management (download-on-demand, never bundled) ----

function getModelFileName(url: string): string {
    try {
        const parts = new URL(url).pathname.split('/');
        return decodeURIComponent(parts[parts.length - 1]) || 'model.gguf';
    } catch {
        return 'model.gguf';
    }
}

function getModelDevicePath(): string {
    return `models/${getModelFileName(currentConfig.modelUrl)}`;
}

function arrayBufferToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

export interface DownloadProgress {
    isDownloading: boolean;
    downloadedBytes: number;
    totalBytes: number | null;
}

let downloadProgress: DownloadProgress = {
    isDownloading: false,
    downloadedBytes: 0,
    totalBytes: null,
};

export function getDownloadProgress(): DownloadProgress {
    return { ...downloadProgress };
}

export async function isModelOnDevice(): Promise<boolean> {
    if (currentConfig.mode === 'online') return false;
    if (isWebRuntime()) {
        try {
            return Boolean(findConfiguredOllamaModel(await getOllamaModels()));
        } catch {
            return false;
        }
    }

    try {
        const stat = await Filesystem.stat({ path: getModelDevicePath(), directory: Directory.Data });
        const expected = PINNED_MODEL_SIZES[currentConfig.modelUrl];
        return expected ? stat.size === expected : stat.size > 0;
    } catch {
        return false;
    }
}

let downloadPromise: Promise<void> | null = null;

// Explicit, user-triggered download — never called automatically from getContext(),
// since this is a large remote file the user should choose when to fetch.
export async function downloadModel(): Promise<void> {
    if (currentConfig.mode === 'online') throw new Error('The server model is managed on the server. Select offline mode to download a device model.');
    if (downloadPromise) return downloadPromise;

    downloadPromise = (async () => {
        const devicePath = getModelDevicePath();
        const partialPath = `${devicePath}.part`;
        const modelUrl = currentConfig.modelUrl;
        downloadProgress = { isDownloading: true, downloadedBytes: 0, totalBytes: null };

        try {
            if (isWebRuntime()) {
                const response = await ollamaFetch('/api/pull', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model: currentConfig.ollamaModel, stream: true }),
                });
                if (!response.body) throw new Error('Ollama returned no download progress stream.');

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let pending = '';

                const processLine = (line: string) => {
                    if (!line.trim()) return;
                    const progress = JSON.parse(line) as OllamaPullProgress;
                    if (progress.error) throw new Error(progress.error);
                    if (typeof progress.completed === 'number') {
                        downloadProgress.downloadedBytes = progress.completed;
                    }
                    if (typeof progress.total === 'number' && progress.total > 0) {
                        downloadProgress.totalBytes = progress.total;
                    }
                };

                while (true) {
                    const { done, value } = await reader.read();
                    pending += decoder.decode(value, { stream: !done });
                    const lines = pending.split('\n');
                    pending = lines.pop() ?? '';
                    lines.forEach(processLine);
                    if (done) break;
                }
                processLine(pending);
                return;
            }

            try {
                await Filesystem.mkdir({ path: 'models', directory: Directory.Data, recursive: true });
            } catch {
                // Directory already exists — fine.
            }
            try {
                await Filesystem.deleteFile({ path: partialPath, directory: Directory.Data });
            } catch {
                // Nothing to delete — fine.
            }

            const response = await fetch(modelUrl);
            if (!response.ok || !response.body) {
                throw new Error(`Failed to download model: HTTP ${response.status}`);
            }

            const contentLength = response.headers.get('content-length');
            const totalBytes = contentLength ? Number(contentLength) : 0;
            downloadProgress.totalBytes = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : PINNED_MODEL_SIZES[modelUrl] ?? null;

            const reader = response.body.getReader();
            const FLUSH_THRESHOLD = 4 * 1024 * 1024;
            let buffered: Uint8Array[] = [];
            let bufferedBytes = 0;

            async function flush() {
                if (bufferedBytes === 0) return;
                const merged = new Uint8Array(bufferedBytes);
                let offset = 0;
                for (const chunk of buffered) {
                    merged.set(chunk, offset);
                    offset += chunk.length;
                }
                await Filesystem.appendFile({
                    path: partialPath,
                    directory: Directory.Data,
                    data: arrayBufferToBase64(merged),
                });
                buffered = [];
                bufferedBytes = 0;
            }

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    buffered.push(value);
                    bufferedBytes += value.length;
                    downloadProgress.downloadedBytes += value.length;
                    if (bufferedBytes >= FLUSH_THRESHOLD) {
                        await flush();
                    }
                }
            }
            await flush();
            const expected = PINNED_MODEL_SIZES[modelUrl];
            if (!downloadProgress.downloadedBytes || (downloadProgress.totalBytes !== null && downloadProgress.downloadedBytes !== downloadProgress.totalBytes) ||
                (expected && downloadProgress.downloadedBytes !== expected)) {
                throw new Error('The model download is incomplete. Please retry.');
            }
            // Publish only a complete file; a failed transfer must never look installed.
            await Filesystem.rename({ from: partialPath, to: devicePath, directory: Directory.Data });
        } finally {
            if (!isWebRuntime()) {
                await Filesystem.deleteFile({ path: partialPath, directory: Directory.Data }).catch(() => undefined);
            }
            downloadProgress.isDownloading = false;
            downloadPromise = null;
        }
    })();

    return downloadPromise;
}

export async function deleteModelFromDevice(): Promise<void> {
    if (currentConfig.mode === 'online') throw new Error('The server model cannot be deleted from the mobile app.');
    if (lastContext || contextPromise) {
        await unloadLocalLlm();
    }
    if (isWebRuntime()) {
        await ollamaFetch('/api/delete', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: currentConfig.ollamaModel }),
        });
        return;
    }

    try {
        await Filesystem.deleteFile({ path: getModelDevicePath(), directory: Directory.Data });
    } catch {
        // Nothing to delete — fine.
    }
}

// ---- Context lifecycle ----

let llmOperationTail: Promise<unknown> = Promise.resolve();
function serializeLlmOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = llmOperationTail.then(operation);
    llmOperationTail = result.catch(() => undefined);
    return result;
}
export function unloadLocalLlm(): Promise<void> {
    return serializeLlmOperation(releaseContext);
}



interface LlmCompletionOptions {
    prompt: string;
    chat?: { system: string; data: string };
    n_predict?: number;
    temperature?: number;
    stop?: string[];
    grammar?: string;
    schema?: object;
    seed?: number;
    penalty_repeat?: number;
}

interface LlmCompletionResult {
    text?: string;
    content?: string;
    tokens_predicted?: number;
    tokens_evaluated?: number;
    truncated?: boolean;
    context_full?: boolean;
    interrupted?: boolean;
    stopped_limit?: boolean;
}

interface LlmContext {
    completion(options: LlmCompletionOptions): Promise<LlmCompletionResult>;
    release(): Promise<void>;
    tokenize?(text: string): Promise<{ tokens: number[] }>;
    model?: { desc?: string; size?: number };
    gpu?: boolean | null;
    reasonNoGPU?: string | null;
}

async function createOllamaContext(model: OllamaModelInfo): Promise<LlmContext> {
    // An empty generation asks Ollama to load the model without producing
    // tokens. Keeping it resident makes the later quiz grading call immediate.
    await postOllamaJson<OllamaGenerateResponse>('/api/generate', {
        model: currentConfig.ollamaModel,
        prompt: '',
        stream: false,
        keep_alive: '30m',
        options: {
            num_ctx: currentConfig.n_ctx,
            num_thread: currentConfig.n_threads,
        },
    });

    return {
        model: {
            desc: `${model.name}${model.details?.parameter_size ? ` · ${model.details.parameter_size}` : ''}${model.details?.quantization_level ? ` · ${model.details.quantization_level}` : ''}`,
            size: model.size,
        },
        gpu: null,
        reasonNoGPU: 'Hardware acceleration is managed by Ollama.',
        async completion(options) {
            const result = await postOllamaJson<OllamaGenerateResponse>('/api/generate', {
                model: currentConfig.ollamaModel,
                prompt: options.prompt,
                raw: true,
                ...(options.schema ? { format: options.schema } : options.grammar ? { format: GRADER_JSON_SCHEMA } : {}),
                stream: false,
                keep_alive: '30m',
                options: {
                    num_ctx: currentConfig.n_ctx,
                    num_thread: currentConfig.n_threads,
                    num_predict: options.n_predict ?? currentConfig.n_predict,
                    temperature: options.temperature ?? currentConfig.temperature,
                    stop: options.stop,
                    repeat_penalty: options.penalty_repeat ?? 1,
                    seed: options.seed ?? 42,
                },
            });
            if (result.error) throw new Error(result.error);
            return {
                text: result.response ?? '',
                tokens_predicted: result.eval_count ?? 0,
                tokens_evaluated: result.prompt_eval_count ?? 0,
                stopped_limit: result.done_reason === 'length',
            };
        },
        async release() {
            await postOllamaJson<OllamaGenerateResponse>('/api/generate', {
                model: currentConfig.ollamaModel,
                prompt: '',
                stream: false,
                keep_alive: 0,
            });
        },
    };
}

let contextPromise: Promise<LlmContext> | null = null;
let lastContext: LlmContext | null = null;
let graderWarmupPromise: Promise<boolean> | null = null;
let graderPreparation: { key: string; promise: Promise<boolean> } | null = null;

function getContext() {
    if (currentConfig.mode === 'online') throw new Error('Device inference is disabled in online mode.');
    if (!contextPromise) {
        contextPromise = (async () => {
            try {
                if (isWebRuntime()) {
                    const model = findConfiguredOllamaModel(await getOllamaModels());
                    if (!model) {
                        throw new Error(`Ollama model "${currentConfig.ollamaModel}" is not installed.`);
                    }
                    const context = await createOllamaContext(model);
                    lastContext = context;
                    return context;
                }

                const onDevice = await isModelOnDevice();
                if (!onDevice) {
                    throw new Error('Model is not downloaded yet. Download it from the AI settings page first.');
                }

                const uri = await Filesystem.getUri({ path: getModelDevicePath(), directory: Directory.Data });
                const modelPath = uri.uri.replace(/^file:\/\//, '');
                if (usesLiteRtModel()) {
                    const loaded = await OfflineGrader.initialize({ path: modelPath, context: currentConfig.n_ctx, threads: currentConfig.n_threads });
                    const context: LlmContext = {
                        model: { desc: getModelFileName(currentConfig.modelUrl), size: loaded.size },
                        gpu: false, reasonNoGPU: 'Offline grading uses the CPU.',
                        completion: async options => {
                            if (!options.chat) throw new Error('Missing grading messages.');
                            return OfflineGrader.grade({ ...options.chat, schema: JSON.stringify(GRADER_JSON_SCHEMA) });
                        },
                        release: () => OfflineGrader.release(),
                    };
                    lastContext = context;
                    return context;
                }
                const nativeLlama = await getNativeLlamaModule();
                const nativeContext = await nativeLlama.initLlama({
                    model: modelPath,
                    n_ctx: currentConfig.n_ctx,
                    n_batch: 512,
                    n_ubatch: 128,
                    n_threads: currentConfig.n_threads,
                    n_gpu_layers: currentConfig.n_gpu_layers,
                    use_mlock: false,
                    use_mmap: true,
                    embedding: false,
                });
                const context = nativeContext as unknown as LlmContext;
                lastContext = context;
                return context;
            } catch (error) {
                if (!lastContext) {
                    contextPromise = null;
                }
                throw error;
            }
        })();
    }
    return contextPromise;
}

export async function preloadLocalLlm() {
    if (currentConfig.mode === 'online') {
        const status = await getServerStatus();
        if (!status.isLoaded) throw new Error(status.error ?? 'The server grader is starting.');
        return;
    }
    await serializeLlmOperation(async () => { await getContext(); });
}

export async function warmupLocalLlmIfDownloaded(): Promise<boolean> {
    if (currentConfig.mode === 'online') return (await getServerStatus()).isLoaded;
    if (!graderWarmupPromise) {
        graderWarmupPromise = (async () => {
            const onDevice = await isModelOnDevice();
            if (!onDevice) return false;

            try {
                await serializeLlmOperation(async () => {
                    const context = await getContext();
                    // LiteRT initializes the shared engine here. Each grade gets a fresh conversation.
                    if (usesLiteRtModel()) return;
                    await context.completion({
                        prompt: buildGraderPrompt('Warm-up question', 'warm-up answer', 'different answer', getGraderTemplate()),
                        n_predict: GRADER_WARMUP_TOKEN_BUDGET,
                        temperature: 0,
                    });
                });
                return true;
            } catch (warmupError) {
                console.warn('Local LLM grader warmup failed:', warmupError);
                return false;
            }
        })();
    }

    const warmed = await graderWarmupPromise;
    if (!warmed) graderWarmupPromise = null;
    return warmed;
}

async function releaseContext() {
    if (contextPromise) {
        try {
            const context = await contextPromise;
            await context.release();
        } catch (e) {
            console.error('Failed to release Llama context:', e);
        }
        contextPromise = null;
        lastContext = null;
        graderWarmupPromise = null;
        graderPreparation = null;
    }
    if (!isWebRuntime() && nativeLlamaModulePromise) {
        const nativeLlama = await getNativeLlamaModule();
        await nativeLlama.releaseAllLlama();
    }
}

// ---- Grading ----

export interface CompletionStats {
    tokensPredicted: number | null;
    tokensEvaluated: number | null;
    elapsedMs: number;
    tokensPerSecond: number | null;
    reason?: string;
}

let lastCompletionStats: CompletionStats | null = null;

export function getLastCompletionStats(): CompletionStats | null {
    return lastCompletionStats;
}

function getGraderPreparationKey(question: string, correctAnswer: string, examples: GradingExample[]): string {
    return JSON.stringify([question, correctAnswer, examples]);
}

export function prepareGraderForQuestion(question: string, correctAnswer: string, examples: GradingExample[] = []): Promise<boolean> {
    // The resident server model needs no per-question preparation or quiz upload.
    if (currentConfig.mode === 'online') return Promise.resolve(true);
    const key = getGraderPreparationKey(question, correctAnswer, examples);
    if (graderPreparation?.key === key) return graderPreparation.promise;

    const previousPreparation = graderPreparation?.promise;
    const promise = (async () => {
        if (previousPreparation) await previousPreparation.catch(() => false);
        const warmed = await warmupLocalLlmIfDownloaded();
        if (!warmed) return false;

        try {
            await serializeLlmOperation(async () => {
                const context = await getContext();
                if (usesLiteRtModel()) {
                    const { system } = buildGraderMessages(question, correctAnswer, 'answer pending', examples);
                    await OfflineGrader.prepare({ system });
                    return;
                }
                const prompt = buildGraderPrompt(question, correctAnswer, 'answer pending', getGraderTemplate(), examples);
                if (context.tokenize && (await context.tokenize(prompt)).tokens.length + GRADER_OUTPUT_TOKEN_BUDGET >= currentConfig.n_ctx) {
                    throw new Error('This quiz exceeds the grading context window.');
                }
                await context.completion({ prompt, n_predict: GRADER_WARMUP_TOKEN_BUDGET, temperature: 0 });
            });
            return true;
        } catch (error) {
            console.warn('Could not prepare AI grader for question:', error);
            return false;
        }
    })();

    graderPreparation = { key, promise };
    return promise;
}

export async function judgeAnswerWithLlm(
    question: string, correctAnswer: string, userAnswer: string,
    examples: GradingExample[] = [],
): Promise<boolean> {
    const literal = gradeLiteralAnswer(question, correctAnswer, userAnswer);
    lastCompletionStats = null;
    if (literal !== null) return literal;
    if (!correctAnswer.trim()) throw new Error('This quiz has no reference answer.');
    if (currentConfig.mode === 'online') {
        const startedAt = performance.now();
        const messages = JSON.parse(buildGraderMessages(question, correctAnswer, userAnswer, examples).data) as { previous_human_grades?: GradingExample[] };
        const result = await serverFetch('grade', { question, reference: correctAnswer, student: userAnswer, examples: messages.previous_human_grades ?? [] });
        const grade = parseGraderResult(JSON.stringify({ reason: result.reason, correct: result.correct }));
        const elapsedMs = performance.now() - startedAt;
        lastCompletionStats = { elapsedMs, reason: grade.reason,
            tokensPredicted: typeof result.tokensPredicted === 'number' ? result.tokensPredicted : null,
            tokensEvaluated: typeof result.tokensEvaluated === 'number' ? result.tokensEvaluated : null,
            tokensPerSecond: null };
        return grade.correct;
    }
    const preparationKey = getGraderPreparationKey(question, correctAnswer, examples);
    if (graderPreparation?.key === preparationKey) await graderPreparation.promise;
    else await warmupLocalLlmIfDownloaded();
    return serializeLlmOperation(async () => {
        const context = await getContext();
        const chat = usesLiteRtModel() ? buildGraderMessages(question, correctAnswer, userAnswer, examples) : undefined;
        const prompt = chat?.data ?? buildGraderPrompt(question, correctAnswer, userAnswer, getGraderTemplate(), examples);
        if (context.tokenize) {
            const tokenized = await context.tokenize(prompt);
            if (tokenized.tokens.length + GRADER_OUTPUT_TOKEN_BUDGET >= currentConfig.n_ctx) {
                throw new Error('This question and answer exceed the grading context window.');
            }
        }
        const startedAt = performance.now();
        const result = await context.completion({
            prompt, chat, n_predict: GRADER_OUTPUT_TOKEN_BUDGET, temperature: 0,
            penalty_repeat: 1, seed: 42, grammar: GRADER_GRAMMAR,
            stop: ['<|im_end|>', '<|im_start|>', '<end_of_turn>', '<｜end▁of▁sentence｜>'],
        });
        const elapsedMs = performance.now() - startedAt;
        const tokensPredicted = result.tokens_predicted ?? null;
        lastCompletionStats = { tokensPredicted, tokensEvaluated: result.tokens_evaluated ?? null, elapsedMs,
            tokensPerSecond: elapsedMs > 0 && tokensPredicted !== null ? tokensPredicted * 1000 / elapsedMs : null };
        if (result.truncated || result.context_full || result.interrupted || result.stopped_limit) {
            throw new Error('The grader could not finish evaluating this answer.');
        }
        const grade = parseGraderResult(result.text ?? result.content ?? '');
        lastCompletionStats.reason = grade.reason;
        return grade.correct;
    });
}

// ---- Quiz assistant ----

async function generateAssistantReply(data: string) {
    if (data.length > 4200) throw new Error('Review fewer quizzes or shorten the request.');
    if (currentConfig.mode === 'online') {
        const result = await serverFetch('assistant', { data });
        if (typeof result.text !== 'string') throw new Error('The server returned an invalid assistant response.');
        return result.text;
    }
    return serializeLlmOperation(async () => {
        const context = await getContext();
        if (usesLiteRtModel()) {
            const result = await OfflineGrader.assist({ system: ASSISTANT_SYSTEM, data });
            return result.text;
        }
        const prompt = formatChatPrompt(ASSISTANT_SYSTEM, data, getGraderTemplate());
        if (context.tokenize && (await context.tokenize(prompt)).tokens.length + ASSISTANT_TOKEN_BUDGET >= currentConfig.n_ctx) {
            throw new Error('Review fewer quizzes or shorten the request.');
        }
        const result = await context.completion({
            prompt, schema: ASSISTANT_SCHEMA, n_predict: ASSISTANT_TOKEN_BUDGET, temperature: 0,
            stop: ['<|im_end|>', '<end_of_turn>', '<｜end▁of▁sentence｜>'],
        });
        if (result.truncated || result.context_full || result.interrupted || result.stopped_limit) {
            throw new Error('The assistant could not finish. Try reviewing fewer quizzes.');
        }
        return result.text ?? result.content ?? '';
    });
}

export async function askQuizAssistant(request: object, traceId = crypto.randomUUID()) {
    const data = serializeAssistantRequest(request);
    const runtime = getLlmRuntime();
    const model = runtime === 'server' ? 'Gemma 4 E4B' :
        runtime === 'ollama' ? currentConfig.ollamaModel : getModelFileName(currentConfig.modelUrl);
    const secret = currentConfig.serverToken.trim();
    const started = performance.now();
    const trace = { traceId, runtime, model };
    void recordAssistantDiagnostic({ ...trace, event: 'request', input: data }, secret);
    let output: string | undefined;
    try {
        output = await generateAssistantReply(data);
        const reply = parseAssistantResponse(output);
        void recordAssistantDiagnostic({
            ...trace, event: 'reply', output, elapsedMs: Math.round(performance.now() - started), proposalCount: reply.changes.length,
        }, secret);
        return reply;
    } catch (reason) {
        void recordAssistantDiagnostic({
            ...trace, event: 'request_failed', output, elapsedMs: Math.round(performance.now() - started),
            error: reason instanceof Error ? reason.message : String(reason),
        }, secret);
        throw reason;
    }
}

// ---- Status (for the AI settings page) ----

export interface LlmStatus {
    runtime: 'server' | 'ollama' | 'native';
    serviceAvailable: boolean | null;
    error: string | null;
    isModelOnDevice: boolean;
    isLoaded: boolean;
    isLoading: boolean;
    modelDesc: string | null;
    modelSizeBytes: number | null;
    gpuEnabled: boolean | null;
    reasonNoGPU: string | null;
}

export async function getLlmStatus(): Promise<LlmStatus> {
    if (currentConfig.mode === 'online') return getServerStatus();
    if (isWebRuntime()) {
        let model: OllamaModelInfo | undefined;
        try {
            model = findConfiguredOllamaModel(await getOllamaModels());
        } catch {
            return {
                runtime: 'ollama',
                serviceAvailable: false,
                error: lastOllamaError,
                isModelOnDevice: false,
                isLoaded: false,
                isLoading: false,
                modelDesc: null,
                modelSizeBytes: null,
                gpuEnabled: null,
                reasonNoGPU: null,
            };
        }

        const base = {
            runtime: 'ollama' as const,
            serviceAvailable: true,
            error: null,
            isModelOnDevice: Boolean(model),
            modelDesc: model
                ? `${model.name}${model.details?.parameter_size ? ` · ${model.details.parameter_size}` : ''}${model.details?.quantization_level ? ` · ${model.details.quantization_level}` : ''}`
                : null,
            modelSizeBytes: model?.size ?? null,
            gpuEnabled: null,
            reasonNoGPU: 'Hardware acceleration is managed by Ollama.',
        };
        if (contextPromise && !lastContext) {
            return { ...base, isLoaded: false, isLoading: true };
        }
        return { ...base, isLoaded: Boolean(lastContext), isLoading: false };
    }

    const onDevice = await isModelOnDevice();

    if (contextPromise && !lastContext) {
        return { runtime: 'native', serviceAvailable: null, error: null, isModelOnDevice: onDevice, isLoaded: false, isLoading: true, modelDesc: null, modelSizeBytes: null, gpuEnabled: null, reasonNoGPU: null };
    }
    if (!lastContext) {
        return { runtime: 'native', serviceAvailable: null, error: null, isModelOnDevice: onDevice, isLoaded: false, isLoading: false, modelDesc: null, modelSizeBytes: null, gpuEnabled: null, reasonNoGPU: null };
    }
    return {
        runtime: 'native',
        serviceAvailable: null,
        error: null,
        isModelOnDevice: onDevice,
        isLoaded: true,
        isLoading: false,
        modelDesc: lastContext.model?.desc ?? null,
        modelSizeBytes: lastContext.model?.size ?? null,
        gpuEnabled: lastContext.gpu ?? null,
        reasonNoGPU: lastContext.reasonNoGPU ?? null,
    };
}
