export interface BackupStatus {
    needsBackup: boolean;
    lastBackupAt: string | null;
    archiveSizeBytes: number | null;
}

const STORAGE_KEY = 'knowledgeRetention.backupStatus.v1';
const CHANGE_EVENT = 'backup-status-change';
const DEFAULT_STATUS: BackupStatus = { needsBackup: true, lastBackupAt: null, archiveSizeBytes: null };
let revision = 0;

export function getBackupRevision(): number {
    return revision;
}

export function getBackupStatus(): BackupStatus {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<BackupStatus> | null;
        if (!parsed || typeof parsed.needsBackup !== 'boolean') return DEFAULT_STATUS;
        return {
            needsBackup: parsed.needsBackup,
            lastBackupAt: typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : null,
            archiveSizeBytes: typeof parsed.archiveSizeBytes === 'number' && Number.isFinite(parsed.archiveSizeBytes)
                ? parsed.archiveSizeBytes
                : null,
        };
    } catch {
        return DEFAULT_STATUS;
    }
}

function saveBackupStatus(status: BackupStatus): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(status));
    window.dispatchEvent(new CustomEvent<BackupStatus>(CHANGE_EVENT, { detail: status }));
}

export function markBackupNeeded(): void {
    revision++;
    window.dispatchEvent(new Event('library-local-change'));
    const current = getBackupStatus();
    if (current.needsBackup) return;
    saveBackupStatus({ ...current, needsBackup: true });
}

export function markBackupCurrent(archiveSizeBytes?: number): void {
    const current = getBackupStatus();
    saveBackupStatus({
        needsBackup: false,
        lastBackupAt: new Date().toISOString(),
        archiveSizeBytes: archiveSizeBytes ?? current.archiveSizeBytes,
    });
}

export function subscribeBackupStatus(listener: (status: BackupStatus) => void): () => void {
    const handleChange = (event: Event) => listener((event as CustomEvent<BackupStatus>).detail);
    window.addEventListener(CHANGE_EVENT, handleChange);
    return () => window.removeEventListener(CHANGE_EVENT, handleChange);
}
