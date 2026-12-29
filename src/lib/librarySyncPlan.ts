export type LibraryFile = { path: string; data: unknown; revision: number | null };
export type LibraryEntry = { revision: number | null; hash: string | null };
export type LibraryChange = { path: string; expectedRevision: number | null; data: unknown };
export type LibraryConflict = { path: string; local: unknown; server: LibraryFile; localHash: string | null };

export async function libraryHash(data: unknown): Promise<string | null> {
    if (data === null) return null;
    const canonical = JSON.stringify(data, (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
            : value);
    const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    return Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function planLibrarySync(
    local: Map<string, unknown>, remote: LibraryFile[], baseline: Map<string, LibraryEntry>,
) {
    const incoming = new Map(remote.map(file => [file.path, file]));
    const paths = new Set([...local.keys(), ...incoming.keys(), ...baseline.keys()]);
    const decisions = await Promise.all([...paths].map(async path => {
        const prior = baseline.get(path);
        const data = local.get(path) ?? null;
        const localHash = await libraryHash(data);
        const server = incoming.get(path);
        const serverHash = server ? await libraryHash(server.data) : prior?.hash ?? null;
        const revision = server ? server.revision : prior?.revision ?? null;
        const entry = { hash: serverHash, revision };
        if (localHash === serverHash) return { path, entry };
        const localChanged = prior ? prior.hash !== localHash : localHash !== null;
        const remoteChanged = server && (prior ? prior.revision !== server.revision : true);
        if (localChanged && remoteChanged) {
            return { path, conflict: { path, local: data, server, localHash } };
        }
        if (localChanged) return { path, entry, upload: { path, expectedRevision: revision, data } };
        return { path, entry, download: server };
    }));
    return {
        entries: decisions.flatMap(row => row.entry ? [[row.path, row.entry] as const] : []),
        conflicts: decisions.flatMap(row => row.conflict ? [row.conflict] : []),
        uploads: decisions.flatMap(row => row.upload ? [row.upload] : []),
        downloads: decisions.flatMap(row => row.download ? [row.download] : []),
    };
}
