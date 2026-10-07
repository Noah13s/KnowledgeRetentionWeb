import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

function decodeBase64Utf8(value: string): string {
    const base64 = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
    const binary = atob(base64.replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

export function parseStoredJson(data: string): unknown {
    try {
        return JSON.parse(data);
    } catch (originalError) {
        try {
            return JSON.parse(decodeBase64Utf8(data));
        } catch {
            throw originalError;
        }
    }
}

function portableExternalPath(path: string): string {
    let normalized = path.replaceAll('\\', '/');
    try {
        normalized = decodeURIComponent(normalized);
    } catch {
        // Keep malformed URL escapes unchanged.
    }

    const imagesIndex = normalized.toLowerCase().lastIndexOf('/images/');
    if (imagesIndex >= 0) return `images/${normalized.slice(imagesIndex + '/images/'.length)}`;
    if (normalized.toLowerCase().startsWith('images/')) return `images/${normalized.slice('images/'.length)}`;

    const externalIndex = normalized.toLowerCase().indexOf('/external/');
    if (externalIndex >= 0) return normalized.slice(externalIndex + '/external/'.length);
    return normalized.replace(/^file:\/\/+?/i, '').replace(/^\/+/, '');
}

let externalImageIndexPromise: Promise<string[]> | null = null;

async function collectExternalImagePaths(path: string): Promise<string[]> {
    const listing = await Filesystem.readdir({ path, directory: Directory.External });
    const nested = await Promise.all(listing.files.map(async (entry) => {
        const entryPath = `${path}/${entry.name}`;
        if (entry.type === 'directory') return collectExternalImagePaths(entryPath);
        return [entryPath];
    }));
    return nested.flat();
}

function externalImageIndex(): Promise<string[]> {
    externalImageIndexPromise ??= collectExternalImagePaths('images').catch((error) => {
        externalImageIndexPromise = null;
        throw error;
    });
    return externalImageIndexPromise;
}

export function invalidateStoredImageIndex(): void {
    externalImageIndexPromise = null;
}

function fileNameWithoutExtension(path: string): string {
    const fileName = path.split('/').pop() ?? '';
    return fileName.replace(/\.[^.]+$/, '').trim().toLocaleLowerCase();
}

async function findLegacyImagePath(requestedPath: string, preferredName = ''): Promise<string | null> {
    const paths = await externalImageIndex();
    const requestedFileName = requestedPath.split('/').pop()?.toLocaleLowerCase() ?? '';
    const requestedStem = fileNameWithoutExtension(requestedPath);
    const preferredStem = preferredName.trim().toLocaleLowerCase();

    const byPreferredName = preferredStem
        ? paths.filter((candidate) => fileNameWithoutExtension(candidate) === preferredStem)
        : [];
    if (byPreferredName.length === 1) return byPreferredName[0];

    const byExactFileName = paths.filter((candidate) => (
        candidate.split('/').pop()?.toLocaleLowerCase() === requestedFileName
    ));
    if (byExactFileName.length === 1) return byExactFileName[0];

    const byRequestedStem = paths.filter((candidate) => fileNameWithoutExtension(candidate) === requestedStem);
    return byRequestedStem.length === 1 ? byRequestedStem[0] : null;
}

function imageMimeType(path: string): string {
    const extension = path.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase();
    if (extension === 'png') return 'image/png';
    if (extension === 'webp') return 'image/webp';
    if (extension === 'gif') return 'image/gif';
    if (extension === 'svg') return 'image/svg+xml';
    return 'image/jpeg';
}

function detectedImageMime(binary: string): string | null {
    const byte = (index: number) => binary.charCodeAt(index);
    if (byte(0) === 0x89 && binary.slice(1, 4) === 'PNG') return 'image/png';
    if (byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff) return 'image/jpeg';
    if (binary.slice(0, 4) === 'GIF8') return 'image/gif';
    if (binary.slice(0, 4) === 'RIFF' && binary.slice(8, 12) === 'WEBP') return 'image/webp';
    if (binary.slice(0, 2) === 'BM') return 'image/bmp';
    if (binary.slice(4, 12).includes('ftypavif')) return 'image/avif';
    const textStart = binary.slice(0, 512).trimStart().toLowerCase();
    if (textStart.startsWith('<svg') || (textStart.startsWith('<?xml') && textStart.includes('<svg'))) {
        return 'image/svg+xml';
    }
    return null;
}

function normalizeBase64(value: string): string {
    const unprefixed = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
    const compact = unprefixed.replace(/\s/g, '').replaceAll('-', '+').replaceAll('_', '/');
    return compact.padEnd(Math.ceil(compact.length / 4) * 4, '=');
}

export interface NormalizedStoredImage {
    base64: string;
    mimeType: string;
    recognized: boolean;
}

export function normalizeStoredImageData(value: string, path: string): NormalizedStoredImage {
    let base64 = normalizeBase64(value);

    // Older browser restores could save the Base64 text itself as file bytes.
    // Peel off those extra layers while preserving normal image data unchanged.
    for (let layer = 0; layer < 6; layer += 1) {
        let binary: string;
        try {
            binary = atob(base64);
        } catch {
            break;
        }
        const detectedMime = detectedImageMime(binary);
        if (detectedMime) return { base64, mimeType: detectedMime, recognized: true };

        let possibleInnerBase64 = binary.replace(/^\uFEFF/, '').trim();
        if (possibleInnerBase64.startsWith('data:') && possibleInnerBase64.includes(',')) {
            base64 = normalizeBase64(possibleInnerBase64);
            continue;
        }
        if (possibleInnerBase64.startsWith('"') && possibleInnerBase64.endsWith('"')) {
            try {
                const parsed = JSON.parse(possibleInnerBase64);
                if (typeof parsed === 'string') possibleInnerBase64 = parsed.trim();
            } catch {
                // It was not a JSON-wrapped legacy payload.
            }
        }
        if (!/^[A-Za-z0-9+/_=-]+$/.test(possibleInnerBase64) || possibleInnerBase64.length < 16) break;
        base64 = normalizeBase64(possibleInnerBase64);
    }

    return { base64, mimeType: imageMimeType(path), recognized: false };
}

function imageDataUrl(value: string, path: string): string {
    const normalized = normalizeStoredImageData(value, path);
    return `data:${normalized.mimeType};base64,${normalized.base64}`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('Could not read stored image.'));
        reader.readAsDataURL(blob);
    });
}

export async function resolveStoredImageSource(
    path: string,
    externalBasePath = '',
    preferredName = '',
): Promise<string> {
    if (!path) return '';
    if (path.startsWith('data:') || path.startsWith('blob:')) return path;

    if (Capacitor.isNativePlatform()) {
        if (path.startsWith('file://') || path.startsWith('http')) {
            return Capacitor.convertFileSrc(path);
        }
        return Capacitor.convertFileSrc(`${externalBasePath}/${path.replace(/^\//, '')}`);
    }

    if (/^https?:\/\//i.test(path) && !/localhost\/_capacitor_file_/i.test(path)) return path;

    let filePath = portableExternalPath(path);
    let result;
    try {
        result = await Filesystem.readFile({ path: filePath, directory: Directory.External });
    } catch (originalError) {
        const legacyPath = await findLegacyImagePath(filePath, preferredName);
        if (!legacyPath) throw originalError;
        filePath = legacyPath;
        result = await Filesystem.readFile({ path: filePath, directory: Directory.External });
    }
    if (result.data instanceof Blob) return blobToDataUrl(result.data);

    const data = String(result.data);
    if (data.startsWith('data:')) return data;
    return imageDataUrl(data, filePath);
}
