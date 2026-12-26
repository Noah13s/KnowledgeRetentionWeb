import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { ensureAppDataDirectories } from './appData';
import { exportQuizHistoryJson, importQuizHistoryJson } from './quizStats';
import { getBackupRevision } from './backupStatus';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const TAG = 'knowledgeRetentionBackup';
const HISTORY = 'learning-history.json';
const encode = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });
const directory = Directory.External;

interface DriveFile {
    id: string;
    size?: string;
    sha256Checksum?: string;
    appProperties?: Record<string, string>;
}

interface Entry {
    path: string;
    id: string;
    hash: string;
    bytes: number;
}

interface Manifest {
    version: 1;
    files: Entry[];
}

type Progress = (done: number, total: number) => void;
const digestPattern = /^[a-f0-9]{64}$/;

export function isBackupPath(path: string): boolean {
    if (path === HISTORY || path === 'categories.json') return true;
    const parts = path.split('/');
    return parts.length > 1 && ['images', 'quizzes'].includes(parts[0])
        && parts.every(part => part && part !== '.' && part !== '..' && !part.includes('\\')
            && !Array.from(part).some(char => char.charCodeAt(0) < 32));
}

function validateManifest(value: unknown): Manifest {
    const manifest = value as Partial<Manifest> | null;
    if (manifest?.version !== 1 || !Array.isArray(manifest.files)) throw new Error('Invalid backup manifest.');
    const paths = new Set<string>();
    for (const file of manifest.files) {
        if (!file || typeof file.path !== 'string' || !isBackupPath(file.path) || paths.has(file.path)
            || typeof file.id !== 'string' || !/^[\w-]+$/.test(file.id)
            || !digestPattern.test(file.hash) || !Number.isSafeInteger(file.bytes) || file.bytes < 0) {
            throw new Error('Invalid file in backup manifest.');
        }
        paths.add(file.path);
    }
    for (const path of paths) {
        const parts = path.split('/');
        while (parts.length > 1) {
            parts.pop();
            if (paths.has(parts.join('/'))) throw new Error('Conflicting paths in backup manifest.');
        }
    }
    if (!paths.has(HISTORY)) throw new Error('Learning history is missing from the backup.');
    return { version: 1, files: manifest.files };
}

async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function fromBase64(data: string): Uint8Array<ArrayBuffer> {
    const text = atob(data);
    const bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
    return bytes;
}

function toBase64(bytes: Uint8Array<ArrayBuffer>): string {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32_768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
    }
    return btoa(binary);
}

function missing(error: unknown): boolean {
    const err = error as { code?: string; message?: string };
    return err?.code === 'OS-PLUG-FILE-0008' || /does not exist|not found|no such file/i.test(err?.message ?? '');
}

async function exists(path: string): Promise<boolean> {
    try {
        await Filesystem.stat({ path, directory });
        return true;
    } catch (error) {
        if (missing(error)) return false;
        throw error;
    }
}

async function inventory(path: string): Promise<string[]> {
    const { files } = await Filesystem.readdir({ path, directory });
    const result: string[] = [];
    for (const file of files) {
        const child = `${path}/${file.name}`;
        if (!isBackupPath(child)) throw new Error('A library file has an unsupported path.');
        if (file.type === 'directory') result.push(...await inventory(child));
        else result.push(child);
    }
    return result;
}

async function localFiles(): Promise<string[]> {
    await ensureAppDataDirectories();
    const files = [...await inventory('images'), ...await inventory('quizzes')];
    if (await exists('categories.json')) files.push('categories.json');
    return files.sort();
}

async function readBytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const isJson = path.toLowerCase().endsWith('.json');
    const { data } = await Filesystem.readFile({ path, directory, encoding: isJson ? Encoding.UTF8 : undefined });
    if (typeof data !== 'string') return new Uint8Array(await data.arrayBuffer());
    if (isJson) return encode.encode(data);
    return fromBase64(data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data);
}

async function writeBytes(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    const isJson = path.toLowerCase().endsWith('.json');
    await Filesystem.writeFile({
        path, directory, recursive: true,
        data: isJson ? decode.decode(bytes) : toBase64(bytes),
        encoding: isJson ? Encoding.UTF8 : undefined,
    });
}

function drive(token: string) {
    async function request(url: string, init: RequestInit = {}): Promise<Response> {
        const response = await fetch(url, {
            ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers },
            signal: AbortSignal.timeout(90_000),
        });
        if (!response.ok) throw new Error(`Google Drive returned ${response.status}.`);
        return response;
    }
    async function list(kind: string, newestOnly = false): Promise<DriveFile[]> {
        const params = new URLSearchParams({
            q: `trashed = false and 'me' in owners and appProperties has { key='${TAG}' and value='${kind}' }`,
            fields: 'nextPageToken,files(id,size,sha256Checksum,appProperties)',
            pageSize: newestOnly ? '1' : '1000',
        });
        if (newestOnly) params.set('orderBy', 'createdTime desc');
        const files: DriveFile[] = [];
        for (;;) {
            const response = await request(`${API}?${params}`);
            const page = await response.json() as { files?: DriveFile[]; nextPageToken?: string };
            files.push(...(page.files ?? []));
            if (!page.nextPageToken || (newestOnly && files.length)) return files;
            params.set('pageToken', page.nextPageToken);
        }
    }
    async function download(id: string): Promise<Uint8Array<ArrayBuffer>> {
        const response = await request(`${API}/${encodeURIComponent(id)}?alt=media`);
        return new Uint8Array(await response.arrayBuffer());
    }
    async function upload(kind: 'object' | 'manifest', checksum: string, bytes: Uint8Array<ArrayBuffer>, folder: string): Promise<string> {
        const boundary = `knowledge-${crypto.randomUUID()}`;
        const name = kind === 'manifest' ? `Backup ${new Date().toISOString()}.json` : checksum;
        const metadata = JSON.stringify({ name, parents: [folder], appProperties: { [TAG]: kind, hash: checksum } });
        const mime = kind === 'manifest' ? 'application/json' : 'application/octet-stream';
        const body = new Blob([
            `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
            `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
            bytes,
            `\r\n--${boundary}--\r\n`,
        ]);
        const response = await request(`${UPLOAD}?uploadType=multipart&fields=id,size,sha256Checksum`, {
            method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
        });
        const result = await response.json() as DriveFile;
        if (!result.id || Number(result.size) !== bytes.byteLength
            || (result.sha256Checksum && result.sha256Checksum !== checksum)) throw new Error('Drive could not verify an uploaded file.');
        return result.id;
    }
    async function folder(): Promise<string> {
        const [existing] = await list('folder', true);
        if (existing) return existing.id;
        const response = await request(`${API}?fields=id`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Knowledge Retention Backups', mimeType: 'application/vnd.google-apps.folder',
                appProperties: { [TAG]: 'folder' } }),
        });
        const result = await response.json() as DriveFile;
        if (!result.id) throw new Error('Drive did not create the backup folder.');
        return result.id;
    }
    return { list, download, upload, folder };
}

async function latestManifest(client: ReturnType<typeof drive>): Promise<Manifest | null> {
    const [file] = await client.list('manifest', true);
    if (!file) return null;
    const bytes = await client.download(file.id);
    if (file.appProperties?.hash !== await hash(bytes)) throw new Error('The backup manifest failed its checksum.');
    return validateManifest(JSON.parse(decode.decode(bytes)));
}

export async function backUpToDrive(token: string, progress: Progress) {
    const revision = getBackupRevision();
    const client = drive(token);
    const paths = [...await localFiles(), HISTORY].sort();
    const history = encode.encode(exportQuizHistoryJson());
    const [objects, previous] = await Promise.all([client.list('object'), latestManifest(client)]);
    let folder: Promise<string> | undefined;
    const uploads = new Map<string, Promise<string>>();
    for (const file of objects) {
        const checksum = file.appProperties?.hash;
        if (checksum && digestPattern.test(checksum) && (!file.sha256Checksum || file.sha256Checksum === checksum)) {
            uploads.set(`${checksum}:${file.size}`, Promise.resolve(file.id));
        }
    }
    let uploaded = 0;
    let uploadedBytes = 0;
    let cursor = 0;
    let done = 0;
    let stopped = false;
    const files: Entry[] = [];
    progress(0, paths.length);
    const results = await Promise.allSettled(Array.from({ length: 3 }, async () => {
        try {
            while (!stopped && cursor < paths.length) {
                const path = paths[cursor++];
                const bytes = path === HISTORY ? history : await readBytes(path);
                const checksum = await hash(bytes);
                const key = `${checksum}:${bytes.length}`;
                let upload = uploads.get(key);
                if (!upload) {
                    folder ??= client.folder();
                    upload = folder.then(id => client.upload('object', checksum, bytes, id));
                    uploads.set(key, upload);
                    uploaded++;
                    uploadedBytes += bytes.length;
                }
                files.push({ path, id: await upload, hash: checksum, bytes: bytes.length });
                progress(++done, paths.length);
            }
        } catch (error) {
            stopped = true;
            throw error;
        }
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    if (revision !== getBackupRevision()) throw new Error('The library changed during backup. Run backup again.');
    files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    const unchanged = previous?.files.length === files.length && previous.files.every((file, index) =>
        file.path === files[index].path && file.hash === files[index].hash && file.id === files[index].id);
    if (!unchanged) {
        const manifest: Manifest = { version: 1, files };
        const bytes = encode.encode(JSON.stringify(manifest));
        folder ??= client.folder();
        await client.upload('manifest', await hash(bytes), bytes, await folder);
    }
    return { uploaded, uploadedBytes, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
        current: revision === getBackupRevision() };
}

export async function restoreDriveBackup(token: string, progress: Progress) {
    const revision = getBackupRevision();
    const client = drive(token);
    const manifest = await latestManifest(client);
    if (!manifest) return null;
    const local = new Set(await localFiles());
    const staging = `.restore-${crypto.randomUUID()}`;
    const changes: { path: string; index: number; existed: boolean }[] = [];
    const applied: typeof changes = [];
    let history: string | undefined;
    let preserveStaging = false;
    await Filesystem.mkdir({ path: staging, directory });
    try {
        progress(0, manifest.files.length);
        for (const [index, file] of manifest.files.entries()) {
            const existed = local.delete(file.path);
            const current = file.path === HISTORY ? encode.encode(exportQuizHistoryJson())
                : existed ? await readBytes(file.path) : undefined;
            if (!current || current.length !== file.bytes || await hash(current) !== file.hash) {
                const bytes = await client.download(file.id);
                if (bytes.length !== file.bytes || await hash(bytes) !== file.hash) {
                    throw new Error(`Backup checksum failed for ${file.path}.`);
                }
                if (file.path === HISTORY) {
                    history = decode.decode(bytes);
                    const parsed = JSON.parse(history);
                    if (!Array.isArray(parsed?.attempts)) throw new Error('Invalid learning history in backup.');
                } else {
                    if (file.path.toLowerCase().endsWith('.json')) JSON.parse(decode.decode(bytes));
                    await writeBytes(`${staging}/new/${index}`, bytes);
                    if (existed && current) await writeBytes(`${staging}/old/${index}`, current);
                    changes.push({ path: file.path, index, existed });
                }
            }
            progress(index + 1, manifest.files.length);
        }
        if (revision !== getBackupRevision()) throw new Error('The library changed during restore. Run restore again.');
        for (const change of changes) {
            applied.push(change);
            await writeBytes(change.path, await readBytes(`${staging}/new/${change.index}`));
        }
        if (history !== undefined) importQuizHistoryJson(history, { strict: true });
        return { files: manifest.files.length, totalBytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0), hasLocalExtras: local.size > 0 };
    } catch (error) {
        for (const change of applied.reverse()) {
            try {
                if (change.existed) await writeBytes(change.path, await readBytes(`${staging}/old/${change.index}`));
                else if (await exists(change.path)) await Filesystem.deleteFile({ path: change.path, directory });
            } catch {
                preserveStaging = true;
            }
        }
        if (preserveStaging) throw new Error(`Restore rollback was incomplete. Recovery files are in ${staging}.`, { cause: error });
        throw error;
    } finally {
        if (!preserveStaging) await Filesystem.rmdir({ path: staging, directory, recursive: true }).catch(console.warn);
    }
}
