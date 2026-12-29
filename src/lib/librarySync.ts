import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { getLlmConfig } from './localLlm';
import { getBackupRevision, markBackupNeeded } from './backupStatus';
import { invalidateCategoriesJsonCache, invalidateQuizFilesCache, readQuizFilesForSync } from './quizFiles';
import { parseStoredJson } from './storedFiles';
import { updatePersistentState } from './usePersistentState';
import { getPermanentQuizId } from './quizIdentity';
import { moveQuizHistory } from './quizStats';
import type { Quiz } from '../pages/main/types';
import { libraryHash, planLibrarySync } from './librarySyncPlan';
import type { LibraryChange, LibraryConflict, LibraryEntry, LibraryFile } from './librarySyncPlan';

type SyncState = {
    status: 'Offline' | 'Pending' | 'Synced' | 'Needs review';
    conflicts: LibraryConflict[];
};
type Baseline = { cursor: number; files: [string, LibraryEntry][] };
type Connection = { url: string; token: string };
type Snapshot = { cursor: number; files: LibraryFile[] };

export const LIBRARY_SYNC_CHANGE = 'library-sync-change';
export const LIBRARY_REMOTE_CHANGE = 'library-remote-change';
const directory = Directory.External;
const ENCODING = Encoding.UTF8;
const INTERVAL = 15_000;
let state: SyncState = { status: 'Offline', conflicts: [] };
let syncTimer: number | undefined;
let running = false;
let currentRequest: AbortController | undefined;
let lastScanRevision = -1;
let lastScanUrl = '';
let appActive = true;
let localWrites: Promise<unknown> = Promise.resolve();

export function withLibraryWrite<T>(run: () => Promise<T>): Promise<T> {
    const result = localWrites.then(run);
    localWrites = result.catch(() => {});
    return result;
}

export function getLibrarySyncState() { return state; }

function update(status: SyncState['status'], conflicts: LibraryConflict[] = []) {
    if (status === state.status && conflicts.length === 0 && state.conflicts.length === 0) return;
    state = { status, conflicts };
    window.dispatchEvent(new Event(LIBRARY_SYNC_CHANGE));
}

function connection(): Connection | null {
    const config = getLlmConfig();
    if (config.mode !== 'online' || !config.serverToken.trim() || !navigator.onLine || !appActive) return null;
    try {
        const url = new URL('/api/library/sync', config.serverUrl.trim());
        if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
        return { url: url.href, token: config.serverToken.trim() };
    } catch { return null; }
}

function permissionChanged(expected: Connection) {
    const current = connection();
    return current?.url !== expected.url || current.token !== expected.token;
}

function keyFor(url: string) { return `knowledge.librarySync.v1:${url}`; }

function baselineFor(url: string): Baseline {
    const raw = localStorage.getItem(keyFor(url));
    return raw ? JSON.parse(raw) as Baseline : { cursor: 0, files: [] };
}

function storeBaseline(url: string, cursor: number, files: Map<string, LibraryEntry>) {
    localStorage.setItem(keyFor(url), JSON.stringify({ cursor, files: [...files] } satisfies Baseline));
}

async function request(config: Connection, since: number, changes: LibraryChange[] = []): Promise<Snapshot | null> {
    if (permissionChanged(config)) throw new Error('Library sync paused.');
    const controller = new AbortController();
    currentRequest = controller;
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    try {
        const response = await fetch(config.url, {
            method: 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ since, changes }), signal: controller.signal, credentials: 'omit',
        });
        if (response.status === 409) return null;
        if (!response.ok) throw new Error('Could not sync the library.');
        return await response.json() as Snapshot;
    } finally {
        window.clearTimeout(timer);
        if (currentRequest === controller) currentRequest = undefined;
    }
}

function missing(error: unknown) {
    const details = error as { code?: string; message?: string };
    return details.code === 'OS-PLUG-FILE-0008' || ['Entry does not exist.', 'File does not exist.'].includes(details.message ?? '');
}

async function localData(path: string): Promise<unknown> {
    try {
        const value = await Filesystem.readFile({ path, directory, encoding: ENCODING });
        return parseStoredJson(value.data as string);
    } catch (error) {
        if (missing(error)) return null;
        throw error;
    }
}

async function scanLocal() {
    const [files, categories] = await Promise.all([readQuizFilesForSync(), localData('categories.json')]);
    const result = new Map(files.map(file => [file.path, file.data]));
    // The app may create an empty category tree before the first sync.
    if (categories !== null) result.set('categories.json', categories);
    return result;
}

async function writeRemote({ path, data }: LibraryFile) {
    if (path !== 'categories.json' &&
        (!path.startsWith('quizzes/') || !/\.json$/i.test(path) || /[\\\u0000-\u001f]/u.test(path) ||
            path.split('/').some(part => !part || part === '.' || part === '..'))) {
        throw new Error('Invalid shared quiz path.');
    }
    if (data === null) {
        try { await Filesystem.deleteFile({ path, directory }); }
        catch (error) { if (!missing(error)) throw error; }
    } else {
        await Filesystem.writeFile({ path, directory, encoding: ENCODING, data: JSON.stringify(data, null, 2), recursive: true });
    }
}

function notifyRemote() {
    invalidateCategoriesJsonCache();
    invalidateQuizFilesCache();
    markBackupNeeded();
    updatePersistentState('categoryEditor.hasLoaded', false);
    window.dispatchEvent(new Event(LIBRARY_REMOTE_CHANGE));
}

function quizzesIn(data: unknown): Quiz[] {
    const records: unknown[] = Array.isArray(data) ? data : [data];
    return records.filter((record): record is Quiz => !!record && typeof record === 'object' &&
        'quizName' in record && typeof record.quizName === 'string' &&
        'question' in record && typeof record.question === 'string');
}

async function historyMoves(downloads: LibraryFile[], local: Map<string, unknown>) {
    const incoming = downloads.flatMap(file => quizzesIn(file.data)).filter(quiz => quiz.syncId);
    if (!incoming.length) return new Map<string, Quiz>();
    const originals = new Map<string, Quiz>();
    for (const file of downloads) {
        for (const quiz of quizzesIn(local.get(file.path))) originals.set(await getPermanentQuizId(file.path, quiz), quiz);
    }
    return originals;
}

async function sync() {
    const config = connection();
    if (!config) { update('Offline', state.conflicts); return; }
    if (running) { schedule(800); return; }
    running = true;
    try {
        const saved = baselineFor(config.url);
        const from = await request(config, saved.cursor);
        if (!from || permissionChanged(config)) return;
        if (!from.files.length && getBackupRevision() === lastScanRevision && config.url === lastScanUrl &&
            state.conflicts.length === 0) {
            update('Synced');
            return;
        }
        await withLibraryWrite(async () => {
            if (permissionChanged(config)) return;
            const localRevision = getBackupRevision();
            const local = await scanLocal();
            const baseline = new Map(saved.files);
            if (!saved.cursor && local.size === 1 && JSON.stringify(local.get('categories.json')) === '{"categories":[]}') {
                local.delete('categories.json');
            }
            const plan = await planLibrarySync(local, from.files, baseline);
            if (permissionChanged(config) || getBackupRevision() !== localRevision) { schedule(800); return; }
            if (plan.conflicts.length) {
                update('Needs review', plan.conflicts);
                return;
            }
            const uploaded = plan.uploads.length ? await request(config, from.cursor, plan.uploads) : undefined;
            if (uploaded === null) { schedule(800); return; }
            // Pull locally only after the whole outgoing batch succeeds. Record
            // each successful write so reconnecting after interruption is safe.
            const planned = new Map(plan.entries);
            if (uploaded) {
                for (const change of plan.uploads) {
                    const row = uploaded.files.find(file => file.path === change.path);
                    if (row && await libraryHash(row.data) === await libraryHash(change.data)) {
                        planned.set(row.path, { revision: row.revision, hash: await libraryHash(row.data) });
                    }
                }
            }
            let changed = false;
            const originals = await historyMoves(plan.downloads, local);
            try {
                for (const file of plan.downloads.sort((a, b) => Number(a.data === null) - Number(b.data === null))) {
                    if (permissionChanged(config) || getBackupRevision() !== localRevision) { schedule(800); return; }
                    await writeRemote(file);
                    changed = true;
                    for (const quiz of quizzesIn(file.data)) {
                        const original = quiz.syncId ? originals.get(quiz.syncId) : undefined;
                        if (original) moveQuizHistory(original, quiz);
                    }
                    baseline.set(file.path, planned.get(file.path)!);
                    storeBaseline(config.url, saved.cursor, baseline);
                }
                storeBaseline(config.url, from.cursor, planned);
            } finally { if (changed) notifyRemote(); }
            lastScanRevision = getBackupRevision();
            lastScanUrl = config.url;
            if (plan.uploads.length) {
                update('Pending');
                schedule(100);
            } else update('Synced');
        });
    } catch {
        update(connection() ? 'Pending' : 'Offline', state.conflicts);
    } finally {
        running = false;
    }
}

export async function resolveLibraryConflict(conflict: LibraryConflict, choice: 'local' | 'server') {
    const config = connection();
    if (!config) throw new Error('Go online to resolve this conflict.');
    await withLibraryWrite(async () => {
        const saved = baselineFor(config.url);
        const baseline = new Map(saved.files);
        const snapshot = await request(config, 0);
        const latest = snapshot?.files.find(file => file.path === conflict.path);
        if ((latest?.revision ?? null) !== conflict.server.revision ||
            await libraryHash(await localData(conflict.path)) !== conflict.localHash) {
            schedule(100);
            throw new Error('A version changed. Review it again.');
        }
        if (permissionChanged(config)) throw new Error('Go online to resolve this conflict.');
        if (choice === 'server' && latest) {
            await writeRemote(latest);
            notifyRemote();
        }
        // Choosing the device version records the server revision just seen.
        // The next sync then sends all pending files in one revision-checked batch.
        baseline.set(conflict.path, { revision: conflict.server.revision, hash: await libraryHash(conflict.server.data) });
        storeBaseline(config.url, saved.cursor, baseline);
    });
    schedule(100);
}

function schedule(delay = 600) {
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => { void sync(); }, delay);
}

export function setLibrarySyncActive(active: boolean) {
    appActive = active;
    if (!active) currentRequest?.abort();
    else schedule();
}

export function installLibrarySync() {
    const connected = () => schedule();
    const configChanged = () => {
        currentRequest?.abort();
        schedule();
    };
    window.addEventListener('online', connected);
    window.addEventListener('offline', configChanged);
    window.addEventListener('library-local-change', connected);
    window.addEventListener('library-config-change', configChanged);
    const interval = window.setInterval(() => { void sync(); }, INTERVAL);
    schedule();
    return () => {
        window.clearInterval(interval);
        window.clearTimeout(syncTimer);
        currentRequest?.abort();
        window.removeEventListener('online', connected);
        window.removeEventListener('offline', configChanged);
        window.removeEventListener('library-local-change', connected);
        window.removeEventListener('library-config-change', configChanged);
    };
}
