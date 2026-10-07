import React, { useCallback, useEffect, useState } from "react";
import GridList from "../../components/GridList";
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { App as CapacitorApp } from '@capacitor/app';
import './ImageLibrary.css';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { resetPersistentState, usePersistentState } from '../../lib/usePersistentState';
import PromptModal from '../../components/PromptModal';
import { SocialLogin } from '@capgo/capacitor-social-login';
import JSZip from 'jszip';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import { showToast } from '../../lib/toast';
import { getBackupStatus, markBackupCurrent, markBackupNeeded, subscribeBackupStatus } from '../../lib/backupStatus';
import { exportQuizHistoryJson, importQuizHistoryJson } from '../../lib/quizStats';
import { invalidateCategoriesJsonCache, invalidateQuizFilesCache, loadCategoriesJson, loadQuizJsonFiles } from '../../lib/quizFiles';
import { ensureAppDataDirectories } from '../../lib/appData';
import { invalidateStoredImageIndex, normalizeStoredImageData, resolveStoredImageSource } from '../../lib/storedFiles';

export type GridItem = {
    id: string;
    title: string;
    path: string;
    filePath?: string;
    type: "file" | "directory";
    image?: string;
};

type ImageUsage = {
    quizId: string;
    quizFile: string;
    quizName: string;
    role: 'question' | 'answer';
};

type ImageUsageMap = Record<string, ImageUsage[]>;

interface ImageLibraryProps {
    mode?: 'browse' | 'picker';
    onPick?: (imagePath: string) => void;
    onCancel?: () => void;
}

// ---- Configure these for your project ----
const GOOGLE_WEB_CLIENT_ID = "530291476755-2kru5go0d5ic6tkcuum6e3n1v5hef2ke.apps.googleusercontent.com";
const GOOGLE_DRIVE_FILE_ID = "1idh6hNWI3I5r4CyGQsPyVrFp4sm0nmM1";
// -------------------------------------------

let socialLoginInitialized = false;
let googleIdentityScriptPromise: Promise<void> | null = null;

type GoogleTokenResponse = {
    access_token?: string;
    error?: string;
    error_description?: string;
};

type GoogleTokenClient = {
    requestAccessToken: (options?: { prompt?: string }) => void;
};

type GoogleIdentityServices = {
    accounts: {
        oauth2: {
            initTokenClient: (options: {
                client_id: string;
                scope: string;
                callback: (response: GoogleTokenResponse) => void;
                error_callback: (error: { type?: string; message?: string }) => void;
            }) => GoogleTokenClient;
        };
    };
};

type DriveBackupDownload = {
    data: ArrayBuffer;
    recoveredRevisionDate?: string;
};

function getGoogleIdentityServices(): GoogleIdentityServices | undefined {
    return (window as typeof window & { google?: GoogleIdentityServices }).google;
}

function loadGoogleIdentityServices(): Promise<void> {
    if (getGoogleIdentityServices()) return Promise.resolve();
    if (googleIdentityScriptPromise) return googleIdentityScriptPromise;

    googleIdentityScriptPromise = new Promise<void>((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>('script[data-google-identity-services]');
        const script = existing ?? document.createElement('script');

        const handleLoad = () => {
            if (getGoogleIdentityServices()) {
                resolve();
            } else {
                reject(new Error('Google sign-in loaded without its browser API.'));
            }
        };
        const handleError = () => reject(new Error('Could not load Google sign-in. Check your connection and try again.'));

        script.addEventListener('load', handleLoad, { once: true });
        script.addEventListener('error', handleError, { once: true });
        if (!existing) {
            script.src = 'https://accounts.google.com/gsi/client';
            script.async = true;
            script.dataset.googleIdentityServices = 'true';
            document.head.appendChild(script);
        }
    }).catch((error) => {
        googleIdentityScriptPromise = null;
        throw error;
    });

    return googleIdentityScriptPromise;
}

async function ensureSocialLoginInitialized() {
    if (socialLoginInitialized) return;
    await SocialLogin.initialize({
        google: {
            webClientId: GOOGLE_WEB_CLIENT_ID,
            mode: 'online',
        },
    });
    socialLoginInitialized = true;
}

async function getNativeGoogleAccessToken(): Promise<string> {
    await ensureSocialLoginInitialized();
    const result = await SocialLogin.login({
        provider: 'google',
        options: {
            scopes: [
                'profile',
                'email',
                'https://www.googleapis.com/auth/drive',
            ],
            style: 'bottom',
            filterByAuthorizedAccounts: false,
        },
    });
    const token = (result as unknown as { result?: { accessToken?: { token?: string } } })
        .result?.accessToken?.token;
    if (!token) {
        throw new Error("Couldn't get a Google access token. Please sign in again.");
    }
    return token;
}

async function getWebGoogleAccessToken(): Promise<string> {
    await loadGoogleIdentityServices();
    const google = getGoogleIdentityServices();
    if (!google) throw new Error('Google sign-in is unavailable.');

    return new Promise<string>((resolve, reject) => {
        const client = google.accounts.oauth2.initTokenClient({
            client_id: GOOGLE_WEB_CLIENT_ID,
            scope: [
                'openid',
                'profile',
                'email',
                'https://www.googleapis.com/auth/drive',
            ].join(' '),
            callback: (response) => {
                if (response.access_token) {
                    resolve(response.access_token);
                    return;
                }
                reject(new Error(response.error_description || response.error || 'Google sign-in did not return an access token.'));
            },
            error_callback: (error) => {
                const reason = error.message || error.type || 'The sign-in window was closed.';
                reject(new Error(`Google sign-in failed: ${reason}`));
            },
        });
        client.requestAccessToken({ prompt: '' });
    });
}

function getGoogleAccessToken(): Promise<string> {
    return Capacitor.isNativePlatform()
        ? getNativeGoogleAccessToken()
        : getWebGoogleAccessToken();
}

function isZipArchive(data: ArrayBuffer): boolean {
    if (data.byteLength < 4) return false;
    const bytes = new Uint8Array(data, 0, 4);
    return bytes[0] === 0x50
        && bytes[1] === 0x4b
        && ((bytes[2] === 0x03 && bytes[3] === 0x04)
            || (bytes[2] === 0x05 && bytes[3] === 0x06)
            || (bytes[2] === 0x07 && bytes[3] === 0x08));
}

async function inspectBackupImages(data: ArrayBuffer): Promise<{ total: number; readable: number }> {
    try {
        const zip = await JSZip.loadAsync(data);
        const images = Object.values(zip.files)
            .filter((entry) => !entry.dir && entry.name.startsWith('images/'));
        const samples = images.slice(0, 12);
        const readable = (await Promise.all(samples.map(async (entry) => {
            const archivedData = await entry.async('base64');
            return normalizeStoredImageData(archivedData, entry.name).recognized;
        }))).filter(Boolean).length;
        return { total: images.length, readable };
    } catch {
        return { total: 0, readable: 0 };
    }
}

async function findValidBackupRevision(accessToken: string): Promise<DriveBackupDownload | null> {
    const revisionsResponse = await fetch(
        `https://www.googleapis.com/drive/v3/files/${GOOGLE_DRIVE_FILE_ID}/revisions`
        + '?pageSize=100&fields=revisions(id%2CmodifiedTime%2Csize)',
        { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!revisionsResponse.ok) return null;

    const payload = await revisionsResponse.json() as {
        revisions?: Array<{ id?: string; modifiedTime?: string; size?: string }>;
    };
    const candidates = [...(payload.revisions ?? [])]
        .reverse()
        .filter((revision) => revision.id && (!revision.size || Number(revision.size) >= 4))
        .slice(0, 10);

    let fallback: DriveBackupDownload | null = null;
    for (const revision of candidates) {
        const response = await fetch(
            `https://www.googleapis.com/drive/v3/files/${GOOGLE_DRIVE_FILE_ID}`
            + `/revisions/${encodeURIComponent(revision.id!)}?alt=media`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (!response.ok) continue;

        const data = await response.arrayBuffer();
        if (!isZipArchive(data)) continue;
        const candidate = { data, recoveredRevisionDate: revision.modifiedTime };
        fallback ??= candidate;
        const imageHealth = await inspectBackupImages(data);
        if (imageHealth.total > 0 && imageHealth.readable > 0) return candidate;
    }
    return fallback;
}

async function downloadZipFromDrive(accessToken: string): Promise<DriveBackupDownload> {
    const response = await fetch(
        `https://www.googleapis.com/drive/v3/files/${GOOGLE_DRIVE_FILE_ID}?alt=media`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!response.ok) {
        throw new Error(`Drive download failed (${response.status}): ${await response.text()}`);
    }
    const data = await response.arrayBuffer();
    if (isZipArchive(data)) {
        const imageHealth = await inspectBackupImages(data);
        if (imageHealth.total > 0 && imageHealth.readable > 0) return { data };

        const recoveredRevision = await findValidBackupRevision(accessToken);
        return recoveredRevision ?? { data };
    }

    const recoveredRevision = await findValidBackupRevision(accessToken);
    if (recoveredRevision) return recoveredRevision;

    throw new Error(
        `The Google Drive backup is not a valid ZIP file (${data.byteLength} bytes), `
        + 'and no valid previous revision could be recovered. Upload a new backup from the device that holds your data.',
    );
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
}

function backupArchiveSize(archive: string | Uint8Array<ArrayBuffer>): number {
    if (archive instanceof Uint8Array) return archive.byteLength;
    const padding = archive.endsWith('==') ? 2 : archive.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((archive.length * 3) / 4) - padding);
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
    const binary = atob(base64);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}

async function uploadZipToDrive(
    accessToken: string,
    archive: string | Uint8Array<ArrayBuffer>,
): Promise<void> {
    const url = `https://www.googleapis.com/upload/drive/v3/files/${GOOGLE_DRIVE_FILE_ID}?uploadType=media`;
    const headers = {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/zip',
    };

    if (Capacitor.isNativePlatform()) {
        const base64 = typeof archive === 'string' ? archive : uint8ArrayToBase64(archive);
        const response = await CapacitorHttp.patch({
            url,
            headers,
            data: base64,
            dataType: 'file',
            responseType: 'text',
        });
        if (response.status < 200 || response.status >= 300) {
            throw new Error(`Drive upload failed (${response.status}): ${String(response.data)}`);
        }
        return;
    }

    const bytes = typeof archive === 'string' ? base64ToUint8Array(archive) : archive;
    const blob = new Blob([bytes], { type: "application/zip" });
    const response = await fetch(
        url,
        {
            method: 'PATCH',
            headers,
            body: blob,
        }
    );
    if (!response.ok) {
        throw new Error(`Drive upload failed (${response.status}): ${await response.text()}`);
    }
}

// Recursively reads a directory under Directory.External and returns
// every file found, with paths relative to the External root.
async function readDirRecursive(
    path: string,
    encoding?: Encoding,
): Promise<{ path: string; data: string; base64: boolean }[]> {
    const collected: { path: string; data: string; base64: boolean }[] = [];
    let dir;
    try {
        dir = await Filesystem.readdir({ path, directory: Directory.External });
    } catch (e) {
        console.warn(`Skipping "${path}" (not found):`, e);
        return collected;
    }
    for (const entry of dir.files) {
        const entryPath = `${path}/${entry.name}`;
        if (entry.type === "directory") {
            collected.push(...(await readDirRecursive(entryPath, encoding)));
        } else {
            const fileRes = await Filesystem.readFile({
                path: entryPath,
                directory: Directory.External,
                encoding,
            });
            collected.push({ path: entryPath, data: fileRes.data as string, base64: encoding === undefined });
        }
    }
    return collected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function normalizeImagePath(path: string): string {
    let normalized = path.trim().replaceAll('\\', '/');
    if (!normalized) return '';

    try {
        normalized = decodeURIComponent(normalized);
    } catch {
        // Keep the original path if it contains malformed URL escapes.
    }

    normalized = normalized.split(/[?#]/, 1)[0];
    normalized = normalized.replace(/^https?:\/\/localhost\/_capacitor_file_\/?/i, '/');
    normalized = normalized.replace(/^file:\/\/+?/i, '/');

    const imagesSegment = normalized.toLowerCase().lastIndexOf('/images/');
    if (imagesSegment !== -1) {
        return `images/${normalized.slice(imagesSegment + '/images/'.length)}`
            .replace(/\/{2,}/g, '/')
            .toLowerCase();
    }

    return normalized.replace(/^\/+/, '').replace(/\/{2,}/g, '/').toLowerCase();
}

function collectQuizImageUsage(value: unknown, quizFile: string, usageMap: ImageUsageMap): void {
    const quizzes = Array.isArray(value) ? value : [value];

    quizzes.forEach((quiz, quizIndex) => {
        if (!isRecord(quiz)) return;

        const fallbackName = quizFile.split('/').pop()?.replace(/\.json$/i, '') ?? `Quiz ${quizIndex + 1}`;
        const quizName = typeof quiz.quizName === 'string' && quiz.quizName.trim()
            ? quiz.quizName.trim()
            : fallbackName;
        const quizId = `${quizFile}#${quizIndex}`;

        const addUsage = (imagePath: unknown, role: ImageUsage['role']) => {
            if (typeof imagePath !== 'string') return;
            const key = normalizeImagePath(imagePath);
            if (!key.startsWith('images/')) return;

            const usage: ImageUsage = { quizId, quizFile, quizName, role };
            const existing = usageMap[key] ?? [];
            if (!existing.some((item) => item.quizId === quizId && item.role === role)) {
                usageMap[key] = [...existing, usage];
            }
        };

        addUsage(quiz.questionImage, 'question');
        if (Array.isArray(quiz.answers)) {
            quiz.answers.forEach((answer) => {
                if (isRecord(answer)) addUsage(answer.image, 'answer');
            });
        }
    });
}

async function scanQuizImageUsage(): Promise<ImageUsageMap> {
    const usageMap: ImageUsageMap = {};

    try {
        const quizFiles = await loadQuizJsonFiles();
        quizFiles.forEach((file) => collectQuizImageUsage(file.data, file.path, usageMap));
    } catch (error) {
        console.warn('Could not scan quizzes for image usage:', error);
    }
    return usageMap;
}

let cachedQuizImageUsage: ImageUsageMap | null = null;
let quizImageUsagePromise: Promise<ImageUsageMap> | null = null;
let quizImageUsageGeneration = 0;

// Also used by the quiz editor after it changes image references.
// eslint-disable-next-line react-refresh/only-export-components
export function invalidateQuizImageUsageCache(): void {
    quizImageUsageGeneration += 1;
    cachedQuizImageUsage = null;
    quizImageUsagePromise = null;
    invalidateQuizFilesCache();
    invalidateCategoriesJsonCache();
}

function loadQuizImageUsage(): Promise<ImageUsageMap> {
    if (cachedQuizImageUsage) return Promise.resolve(cachedQuizImageUsage);
    if (quizImageUsagePromise) return quizImageUsagePromise;

    const generation = quizImageUsageGeneration;
    quizImageUsagePromise = scanQuizImageUsage().then((usage) => {
        if (generation === quizImageUsageGeneration) {
            cachedQuizImageUsage = usage;
            quizImageUsagePromise = null;
        }
        return usage;
    });
    return quizImageUsagePromise;
}

function quizCount(usages: ImageUsage[]): number {
    return new Set(usages.map((usage) => usage.quizId)).size;
}

export default function ImagePage({ mode = 'browse', onPick, onCancel }: ImageLibraryProps) {
    const isPickerMode = mode === 'picker';
    const [items, setItems] = usePersistentState<GridItem[]>('imageLibrary.items', []);
    const [currentPath, setCurrentPath] = usePersistentState<string>('imageLibrary.currentPath', "images");
    const [isSelectionMode, setIsSelectionMode] = usePersistentState<boolean>('imageLibrary.isSelectionMode', false);
    const [selectedPaths, setSelectedPaths] = usePersistentState<string[]>('imageLibrary.selectedPaths', []);
    // Picker's picked file is intentionally NOT persisted globally — it's tied
    // to one picking session (see reset in handlePickerCancel/handlePickerOpen)
    const [pickedPath, setPickedPath] = usePersistentState<string | null>('imageLibrary.pickedPath', null);
    const [isExporting, setIsExporting] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [isLoadingImages, setIsLoadingImages] = useState(true);
    const [backupStatus, setBackupStatus] = useState(getBackupStatus);
    const [imageUsage, setImageUsage] = useState<ImageUsageMap>({});
    const [usageLoaded, setUsageLoaded] = useState(false);
    const [usageFilter, setUsageFilter] = useState<'all' | 'used' | 'unused'>('all');
    const [modalImage, setModalImage] = useState<{
        src: string;
        title: string;
        width?: number;
        height?: number;
        sizeBytes?: number;
        usages: ImageUsage[];
    } | null>(null);
    const [zoomLevel, setZoomLevel] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const pointerState = React.useRef<{
        pointers: Map<number, { x: number; y: number }>;
        startPan: { x: number; y: number };
        lastPan: { x: number; y: number };
        startDistance: number;
        initialZoom: number;
        startMidpoint: { x: number; y: number };
        lastMidpoint: { x: number; y: number };
    }>({
        pointers: new Map(),
        startPan: { x: 0, y: 0 },
        lastPan: { x: 0, y: 0 },
        startDistance: 0,
        initialZoom: 1,
        startMidpoint: { x: 0, y: 0 },
        lastMidpoint: { x: 0, y: 0 },
    });

    useEffect(() => subscribeBackupStatus(setBackupStatus), []);

    useEffect(() => {
        let active = true;

        void loadQuizImageUsage()
            .then((usage) => {
                if (active) setImageUsage(usage);
            })
            .finally(() => {
                if (active) setUsageLoaded(true);
            });

        return () => {
            active = false;
        };
    }, []);

    const loadImages = useCallback(async (path = currentPath) => {
        setIsLoadingImages(true);
        try {
            await ensureAppDataDirectories();
            const result = await Filesystem.readdir({
                path,
                directory: Directory.External,
            });
            const mappedItems: GridItem[] = await Promise.all(
                result.files.map(async (file, index) => {
                    let image: string | undefined = undefined;
                    const filePath = `${path}/${file.name}`;
                    if (file.type === "file") {
                        try {
                            image = await resolveStoredImageSource(file.uri ?? filePath);
                        } catch (error) {
                            console.warn(`Could not load image preview: ${filePath}`, error);
                        }
                    }
                    return {
                        id: String(index),
                        title: file.name,
                        path: file.uri ?? file.name,
                        filePath: file.type === "file" ? filePath : undefined,
                        type: file.type === "directory" ? "directory" : "file",
                        image,
                    };
                })
            );
            setItems(mappedItems);
        } catch (e) {
            console.error("Failed to load directory:", e);
        } finally {
            setIsLoadingImages(false);
        }
    }, [currentPath, setItems]);

    useEffect(() => {
        const timer = window.setTimeout(() => void loadImages(), 0);
        return () => window.clearTimeout(timer);
    }, [loadImages]);

    function getImageUsages(item: GridItem): ImageUsage[] {
        if (!item.filePath) return [];
        return imageUsage[normalizeImagePath(item.filePath)] ?? [];
    }

    const visibleItems = items.filter((item) => {
        if (item.type === 'directory' || usageFilter === 'all' || !usageLoaded) return true;
        const isUsed = getImageUsages(item).length > 0;
        return usageFilter === 'used' ? isUsed : !isUsed;
    });

    async function createFolder() {
        try {
            const folderName = window.prompt("Enter a new name:");
            if (!folderName) return;
            const targetPath = `${currentPath}/${folderName}`;
            console.log("Creating folder at:", targetPath);
            await Filesystem.mkdir({
                path: targetPath,
                directory: Directory.External,
                recursive: true
            });
            markBackupNeeded();
            await loadImages();
            showToast('Folder created');
        } catch (e) {
            console.error(e);
        }
    }

    async function importFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
            const base64 = (reader.result as string).split(",")[1];
            await Filesystem.writeFile({
                path: `${currentPath}/${file.name}`,
                directory: Directory.External,
                data: base64,
            });
            invalidateStoredImageIndex();
            markBackupNeeded();
            await loadImages();
            showToast('Image imported');
        };
        reader.readAsDataURL(file);
    }

    function handleItemLongPress(item: GridItem) {
        if (isPickerMode) return; // no multi-select long-press in picker mode
        if (!isSelectionMode) {
            setIsSelectionMode(true);
            setSelectedPaths([item.path]);
        }
    }

    function formatBytes(bytes: number) {
        if (bytes < 1024) return `${bytes} B`;
        const units = ["KB", "MB", "GB"];
        let value = bytes / 1024;
        let index = 0;
        while (value >= 1024 && index < units.length - 1) {
            value /= 1024;
            index += 1;
        }
        return `${value.toFixed(1)} ${units[index]}`;
    }

    async function openImageModal(item: GridItem) {
        if (!item.image) return;
        setZoomLevel(1);
        setPan({ x: 0, y: 0 });

        const image = new Image();
        image.src = item.image;
        const modalData: {
            src: string;
            title: string;
            width?: number;
            height?: number;
            sizeBytes?: number;
            usages: ImageUsage[];
        } = {
            src: item.image,
            title: item.title,
            usages: item.filePath ? imageUsage[normalizeImagePath(item.filePath)] ?? [] : [],
        };

        await new Promise<void>((resolve) => {
            if (image.complete) {
                modalData.width = image.naturalWidth;
                modalData.height = image.naturalHeight;
                resolve();
            } else {
                image.onload = () => {
                    modalData.width = image.naturalWidth;
                    modalData.height = image.naturalHeight;
                    resolve();
                };
                image.onerror = () => {
                    resolve();
                };
            }
        });

        if (item.filePath) {
            try {
                const stats = await Filesystem.stat({ path: item.filePath, directory: Directory.External });
                modalData.sizeBytes = Number(stats.size ?? 0);
            } catch (e) {
                console.warn("Unable to get file stats for image modal details:", e);
            }
        }

        setModalImage(modalData);
    }

    function closeModal() {
        setModalImage(null);
        setZoomLevel(1);
        setPan({ x: 0, y: 0 });
        pointerState.current.pointers.clear();
    }

    function adjustZoom(delta: number) {
        setZoomLevel((prev) => {
            const next = Math.max(0.5, Math.min(prev + delta, 4));
            if (next === 1) {
                setPan({ x: 0, y: 0 });
            }
            return next;
        });
    }

    function handleModalWheel(event: React.WheelEvent<HTMLDivElement>) {
        event.preventDefault();
        const delta = event.deltaY > 0 ? -0.1 : 0.1;
        adjustZoom(delta);
    }

    function getPointerDistance(a: { x: number; y: number }, b: { x: number; y: number }) {
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        return Math.sqrt(dx * dx + dy * dy);
    }

    function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
        const point = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
        pointerState.current.pointers.set(event.pointerId, point);

        if (pointerState.current.pointers.size === 1) {
            pointerState.current.startPan = point;
            pointerState.current.lastPan = pan;
        }

        if (pointerState.current.pointers.size === 2) {
            const coords = Array.from(pointerState.current.pointers.values());
            const midpoint = { x: (coords[0].x + coords[1].x) / 2, y: (coords[0].y + coords[1].y) / 2 };
            pointerState.current.startDistance = getPointerDistance(coords[0], coords[1]);
            pointerState.current.initialZoom = zoomLevel;
            pointerState.current.lastPan = pan;
            pointerState.current.startPan = point;
            pointerState.current.startMidpoint = midpoint;
            pointerState.current.lastMidpoint = midpoint;
        }
    }

    function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
        if (!pointerState.current.pointers.has(event.pointerId)) return;
        const point = { x: event.clientX, y: event.clientY };
        pointerState.current.pointers.set(event.pointerId, point);

        if (pointerState.current.pointers.size === 1) {
            const deltaX = point.x - pointerState.current.startPan.x;
            const deltaY = point.y - pointerState.current.startPan.y;
            setPan({ x: pointerState.current.lastPan.x + deltaX, y: pointerState.current.lastPan.y + deltaY });
            return;
        }

        if (pointerState.current.pointers.size === 2) {
            const coords = Array.from(pointerState.current.pointers.values());
            const distance = getPointerDistance(coords[0], coords[1]);
            const midpoint = { x: (coords[0].x + coords[1].x) / 2, y: (coords[0].y + coords[1].y) / 2 };
            const nextZoom = Math.max(0.5, Math.min(pointerState.current.initialZoom * (distance / Math.max(pointerState.current.startDistance, 1)), 4));

            const deltaMidpoint = {
                x: midpoint.x - pointerState.current.lastMidpoint.x,
                y: midpoint.y - pointerState.current.lastMidpoint.y,
            };

            const wrapper = event.currentTarget.getBoundingClientRect();
            const center = { x: wrapper.left + wrapper.width / 2, y: wrapper.top + wrapper.height / 2 };
            const zoomAdjustment = {
                x: (midpoint.x - center.x - pan.x) * (1 - nextZoom / zoomLevel),
                y: (midpoint.y - center.y - pan.y) * (1 - nextZoom / zoomLevel),
            };

            const nextPan = {
                x: pan.x + deltaMidpoint.x + zoomAdjustment.x,
                y: pan.y + deltaMidpoint.y + zoomAdjustment.y,
            };

            setZoomLevel(nextZoom);
            setPan(nextPan);
            pointerState.current.lastMidpoint = midpoint;
        }
    }

    function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
        pointerState.current.pointers.delete(event.pointerId);
        if (pointerState.current.pointers.size === 1) {
            const remaining = Array.from(pointerState.current.pointers.entries())[0];
            if (remaining) {
                const [, point] = remaining;
                pointerState.current.startPan = point;
                pointerState.current.lastPan = pan;
            }
        }
    }

    function handleItemClick(item: GridItem) {
        if (isPickerMode) {
            if (item.type === "directory") {
                setCurrentPath(`${currentPath}/${item.title}`);
                setPickedPath(null);
            } else {
                const portablePath = item.filePath ?? item.path;
                setPickedPath((prev) => (prev === portablePath ? null : portablePath));
            }
            return;
        }
        if (isSelectionMode) {
            setSelectedPaths(prev => {
                if (prev.includes(item.path)) {
                    return prev.filter(p => p !== item.path);
                } else {
                    return [...prev, item.path];
                }
            });
            return;
        }
        if (item.type === "directory") {
            setCurrentPath(`${currentPath}/${item.title}`);
        } else {
            openImageModal(item);
        }
    }

    async function handleDeleteSelected() {
        if (selectedPaths.length === 0) return;
        const confirmDelete = window.confirm(`Are you sure you want to delete these ${selectedPaths.length} items?`);
        if (!confirmDelete) return;
        try {
            for (const path of selectedPaths) {
                const targetItem = items.find(i => i.path === path);
                if (!targetItem) continue;
                const relativePath = `${currentPath}/${targetItem.title}`;
                if (targetItem.type === "directory") {
                    await Filesystem.rmdir({
                        path: relativePath,
                        directory: Directory.External,
                        recursive: true
                    });
                } else {
                    await Filesystem.deleteFile({
                        path: relativePath,
                        directory: Directory.External
                    });
                }
            }
            markBackupNeeded();
            invalidateStoredImageIndex();
            cancelSelection();
            await loadImages();
            showToast('Selected items deleted');
        } catch (e) {
            console.error("Error during deletion process:", e);
            alert("Failed to complete full deletion. Some items may be locked.");
        }
    }

    // Prompt modal state for renaming files/folders
    const [renameModalOpen, setRenameModalOpen] = useState(false);
    const [renameInitialValue, setRenameInitialValue] = useState('');
    const [renameSelectedPath, setRenameSelectedPath] = useState<string | null>(null);

    async function handleRenameSelected() {
        if (selectedPaths.length !== 1) return;
        const selectedPath = selectedPaths[0];
        const targetItem = items.find(i => i.path === selectedPath);
        if (!targetItem) return;
        setRenameInitialValue(targetItem.title);
        setRenameSelectedPath(selectedPath);
        setRenameModalOpen(true);
    }

    async function performRenameSelected(newNameRaw: string | null) {
        setRenameModalOpen(false);
        if (newNameRaw === null) return;
        const selectedPath = renameSelectedPath;
        setRenameSelectedPath(null);
        if (!selectedPath) return;
        const targetItem = items.find(i => i.path === selectedPath);
        if (!targetItem) return;
        const newName = newNameRaw.trim();
        if (newName === "") return;
        try {
            await Filesystem.rename({
                from: `${currentPath}/${targetItem.title}`,
                to: `${currentPath}/${newName}`,
                directory: Directory.External
            });
            markBackupNeeded();
            invalidateStoredImageIndex();
            cancelSelection();
            await loadImages();
            showToast('Item renamed');
        } catch (e) {
            console.error("Error during rename operations:", e);
            alert("Failed to rename item. Make sure the name is valid and unique.");
        }
    }

    const handleGoBack = useCallback(() => {
        if (modalImage) {
            setModalImage(null);
            setZoomLevel(1);
            setPan({ x: 0, y: 0 });
            pointerState.current.pointers.clear();
            return;
        }
        if (currentPath === "images") return;
        const pathParts = currentPath.split("/");
        pathParts.pop();
        setCurrentPath(pathParts.join("/"));
        setIsSelectionMode(false);
        setSelectedPaths([]);
        setPickedPath(null);
    }, [currentPath, modalImage, setCurrentPath, setIsSelectionMode, setSelectedPaths, setPickedPath, setZoomLevel, setPan]);

    useEffect(() => {
        if (currentPath === "images") return;
        const listenerPromise = CapacitorApp.addListener('backButton', handleGoBack);

        return () => {
            listenerPromise.then((listener) => listener.remove());
        };
    }, [currentPath, handleGoBack]);

    function cancelSelection() {
        setIsSelectionMode(false);
        setSelectedPaths([]);
    }

    function handlePickerCancel() {
        setPickedPath(null);
        cancelSelection();
        onCancel?.();
    }

    function handlePickerOpen() {
        if (!pickedPath) return;
        onPick?.(pickedPath);
    }

    // Prompt modal is rendered in the JSX below

    async function handleExportAll() {
        if (isExporting || isImporting) return;
        setIsExporting(true);
        try {
            const zip = new JSZip();

            const [imageFiles, quizFiles] = await Promise.all([
                readDirRecursive("images"),
                readDirRecursive("quizzes", Encoding.UTF8),
            ]);
            for (const f of [...imageFiles, ...quizFiles]) {
                zip.file(f.path, f.data, { base64: f.base64 });
            }

            try {
                const categoriesRes = await Filesystem.readFile({
                    path: "categories.json",
                    directory: Directory.External,
                    encoding: Encoding.UTF8,
                });
                zip.file("categories.json", categoriesRes.data as string);
            } catch (e) {
                console.warn("categories.json not found, skipping it in the export:", e);
            }

            zip.file("learning-history.json", exportQuizHistoryJson());

            const zipArchive = Capacitor.isNativePlatform()
                ? await zip.generateAsync({ type: 'base64' })
                : new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
            const archiveSizeBytes = backupArchiveSize(zipArchive);
            const accessToken = await getGoogleAccessToken();
            await uploadZipToDrive(accessToken, zipArchive);

            markBackupCurrent(archiveSizeBytes);
            showToast(`Backup uploaded · ${formatBytes(archiveSizeBytes)}`);
        } catch (e) {
            console.error("Export failed:", e);
            const message = e instanceof Error ? e.message : String(e);
            alert(`Failed to export data: ${message}`);
        } finally {
            setIsExporting(false);
        }
    }

    async function handleImportAll() {
        if (isExporting || isImporting) return;
        const confirmImport = window.confirm(
            "This will overwrite your local images, quizzes, and categories with the version stored on Google Drive. Continue?"
        );
        if (!confirmImport) return;

        setIsImporting(true);
        try {
            const accessToken = await getGoogleAccessToken();
            const backup = await downloadZipFromDrive(accessToken);
            const zip = await JSZip.loadAsync(backup.data);

            const dataEntries = Object.values(zip.files).filter((entry) => {
                if (entry.dir) return false;
                return entry.name === 'categories.json'
                    || entry.name === 'learning-history.json'
                    || entry.name.startsWith('images/')
                    || entry.name.startsWith('quizzes/');
            });
            if (dataEntries.length === 0) {
                throw new Error('The backup ZIP does not contain any Knowledge Retention data.');
            }

            const preparedFiles = await Promise.all(
                dataEntries
                    .filter((entry) => entry.name !== 'learning-history.json')
                    .map(async (entry) => {
                        const isJson = entry.name.toLowerCase().endsWith('.json');
                        const archivedData = isJson
                            ? await entry.async('string')
                            : await entry.async('base64');
                        const normalizedImage = isJson
                            ? null
                            : normalizeStoredImageData(archivedData, entry.name);
                        const data = normalizedImage?.base64 ?? archivedData;
                        if (isJson) JSON.parse(data);
                        return { path: entry.name, data, isJson, imageRecognized: normalizedImage?.recognized ?? false };
                    }),
            );

            const learningHistoryEntry = zip.file("learning-history.json");
            const learningHistory = learningHistoryEntry
                ? await learningHistoryEntry.async("string")
                : null;

            await ensureAppDataDirectories();
            for (const file of preparedFiles) {
                await Filesystem.writeFile({
                    path: file.path,
                    directory: Directory.External,
                    data: file.data,
                    encoding: file.isJson ? Encoding.UTF8 : undefined,
                    recursive: true,
                });
            }
            if (learningHistory !== null) importQuizHistoryJson(learningHistory);

            cancelSelection();
            setPickedPath(null);
            invalidateStoredImageIndex();
            invalidateQuizImageUsageCache();
            invalidateCategoriesJsonCache();
            invalidateQuizFilesCache();
            [
                'categoryEditor.externalBasePath',
                'categoryEditor.categories',
                'categoryEditor.quizzes',
                'categoryEditor.availableQuizzes',
                'categoryEditor.categoryPath',
                'categoryEditor.addedCategoryIds',
                'categoryEditor.hasLoaded',
            ].forEach(resetPersistentState);
            setCurrentPath('images');
            const [categoriesData, quizFiles, usage] = await Promise.all([
                loadCategoriesJson(),
                loadQuizJsonFiles(),
                loadQuizImageUsage(),
            ]);
            await loadImages('images');
            setImageUsage(usage);
            markBackupCurrent(backup.data.byteLength);
            const categoryCount = Array.isArray((categoriesData as { categories?: unknown[] })?.categories)
                ? (categoriesData as { categories: unknown[] }).categories.length
                : 0;
            const imageCount = preparedFiles.filter((file) => file.path.startsWith('images/')).length;
            const readableImageCount = preparedFiles.filter((file) => file.path.startsWith('images/') && file.imageRecognized).length;
            const imageSummary = readableImageCount === imageCount
                ? `${imageCount} images`
                : `${readableImageCount} of ${imageCount} readable images`;
            const summary = `${categoryCount} categories, ${quizFiles.length} quiz files, and ${imageSummary} restored`;
            showToast(backup.recoveredRevisionDate
                ? `${summary} from ${new Date(backup.recoveredRevisionDate).toLocaleString()}`
                : summary);
        } catch (e) {
            console.error("Import failed:", e);
            const message = e instanceof Error ? e.message : String(e);
            alert(`Failed to import data: ${message}`);
        } finally {
            setIsImporting(false);
        }
    }


    const pathLabel = currentPath === 'images'
        ? 'All images'
        : currentPath.replace(/^images\/?/, '').replaceAll('/', '  /  ');

    return (
        <div className="screen image-library-screen">
            <PageHeader
                title={isPickerMode ? 'Choose an image' : 'Images'}
                subtitle={pathLabel}
                onBack={currentPath !== 'images' ? handleGoBack : undefined}
                actions={isPickerMode ? (
                    <>
                        <button className="button-cancel" onClick={handlePickerCancel}>Cancel</button>
                        <button className="button-primary" onClick={handlePickerOpen} disabled={!pickedPath}>Choose</button>
                    </>
                ) : (
                    <>
                        <label className="icon-button file-input-button" htmlFor="filePicker" aria-label="Import image">
                            <Icon name="upload" /><span className="desktop-action-label">Import</span>
                        </label>
                        <input hidden type="file" id="filePicker" accept=".png,.jpg,.jpeg,.webp" onChange={importFile} />
                        <button className="icon-button" onClick={createFolder} aria-label="Add folder"><Icon name="folder" /><span className="desktop-action-label">New folder</span></button>
                        <button className="icon-button" onClick={() => setIsSelectionMode(true)} aria-label="Select items"><Icon name="check" /><span className="desktop-action-label">Select</span></button>
                    </>
                )}
            />

            {!isPickerMode && isSelectionMode ? (
                <div className="selection-toolbar">
                    <button className="button-cancel" onClick={cancelSelection}>Cancel</button>
                    <strong>{selectedPaths.length} selected</strong>
                    <button className="icon-button" disabled={selectedPaths.length !== 1} onClick={handleRenameSelected} aria-label="Rename"><Icon name="edit" /></button>
                    <button className="icon-button button-danger" disabled={selectedPaths.length === 0} onClick={handleDeleteSelected} aria-label="Delete"><Icon name="trash" /></button>
                </div>
            ) : !isPickerMode ? (
                <div className="image-filter-row">
                    <div className="segmented-control" aria-label="Filter images by quiz usage">
                        {(['all', 'used', 'unused'] as const).map((filter) => (
                            <button key={filter} className={usageFilter === filter ? 'active' : ''} onClick={() => setUsageFilter(filter)}>
                                {filter[0].toUpperCase() + filter.slice(1)}
                            </button>
                        ))}
                    </div>
                    {!usageLoaded && <span className="usage-scan-status">Scanning…</span>}
                </div>
            ) : null}

            <div className="image-library-grid-wrap">
                {isLoadingImages ? (
                    <div className="loading-state" role="status" aria-live="polite">
                        <span className="loading-spinner" aria-hidden="true" />
                        <strong>Loading images…</strong>
                    </div>
                ) : (
                <GridList
                    className="image-library-grid"
                    items={visibleItems}
                    getId={(item) => item.id}
                    getTitle={(item) => item.title}
                    isSelected={(item) => (isPickerMode
                        ? pickedPath === (item.filePath ?? item.path)
                        : selectedPaths.includes(item.path))}
                    onItemClick={handleItemClick}
                    onItemLongPress={isPickerMode ? undefined : handleItemLongPress}
                    renderVisual={(item) =>
                        item.type === "directory" ? (
                            <div className="folder"><Icon name="folder" size={54} /></div>
                        ) : (
                            <div className="image-library-thumbnail">
                                <img className="thumbnail" src={item.image} alt={item.title} />
                                <span
                                    className={`image-usage-badge ${getImageUsages(item).length > 0 ? 'used' : 'unused'}`}
                                    title={getImageUsages(item).length > 0
                                        ? `Used in: ${getImageUsages(item).map((usage) => usage.quizName).join(', ')}`
                                        : 'Not used in any quiz'}
                                >
                                    {!usageLoaded ? 'Checking…' : getImageUsages(item).length > 0
                                        ? `Used · ${quizCount(getImageUsages(item))}`
                                        : 'Unused'}
                                </span>
                            </div>
                        )
                    }
                />
                )}
            </div>
            {!isPickerMode && (
                <details className="image-backup-panel">
                    <summary>
                        <span className="image-backup-title"><Icon name="cloud" size={18} /> Data &amp; backup</span>
                        <span className={`image-backup-status ${backupStatus.needsBackup ? 'needed' : 'current'}`}>
                            <span aria-hidden="true" />{backupStatus.needsBackup ? 'Backup needed' : 'Up to date'}
                        </span>
                    </summary>
                    <div className="image-backup-actions">
                        <p>
                            {backupStatus.needsBackup
                                ? 'Local changes have not been backed up yet.'
                                : `Last backed up ${backupStatus.lastBackupAt ? new Date(backupStatus.lastBackupAt).toLocaleString() : 'just now'}.`}
                            <strong className="image-backup-size">
                                {backupStatus.archiveSizeBytes !== null
                                    ? `Archive size: ${formatBytes(backupStatus.archiveSizeBytes)}`
                                    : 'Archive size available after the next backup or restore.'}
                            </strong>
                        </p>
                        <button className="button-secondary" onClick={handleExportAll} disabled={isExporting || isImporting}>{isExporting ? "Backing up…" : "Back up now"}</button>
                        <button className="button-secondary" onClick={handleImportAll} disabled={isExporting || isImporting}>{isImporting ? "Restoring…" : "Restore backup"}</button>
                    </div>
                </details>
            )}
            {modalImage && (
               <div className="image-modal-overlay" onClick={closeModal}>
                   <div
                       className="image-modal-content"
                       onClick={(e) => e.stopPropagation()}
                   >
                       <div className="image-modal-toolbar">
                           <button
                               type="button"
                               onClick={() => {
                                   setZoomLevel(1);
                                   setPan({ x: 0, y: 0 });
                               }}
                           >
                               Reset zoom
                           </button>
                           <button type="button" onClick={closeModal}>Close</button>
                       </div>
                       <div
                           className="image-modal-image-wrapper"
                           onPointerDown={handlePointerDown}
                           onPointerMove={handlePointerMove}
                           onPointerUp={handlePointerUp}
                           onPointerCancel={handlePointerUp}
                           onWheel={handleModalWheel}
                           style={{ touchAction: 'none' }}
                       >
                           <img
                               className="image-modal-image"
                               src={modalImage.src}
                               alt={modalImage.title}
                               style={{
                                   transform: `scale(${zoomLevel}) translate(${pan.x}px, ${pan.y}px)`,
                                   transformOrigin: 'center center',
                               }}
                               draggable={false}
                           />
                       </div>
                       <div className="image-modal-caption">{modalImage.title}</div>
                        <div className="image-modal-details">
                           {modalImage.width && modalImage.height && (
                               <span>Resolution: {modalImage.width} × {modalImage.height}</span>
                           )}
                           {modalImage.sizeBytes !== undefined && (
                               <span>{modalImage.width && modalImage.height ? ' • ' : ''}Size: {formatBytes(modalImage.sizeBytes)}</span>
                            )}
                        </div>
                        <div className={`image-modal-usage ${modalImage.usages.length > 0 ? 'used' : 'unused'}`}>
                            {modalImage.usages.length > 0 ? (
                                <>
                                    <strong>
                                        Used in {quizCount(modalImage.usages)} {quizCount(modalImage.usages) === 1 ? 'quiz' : 'quizzes'}
                                    </strong>
                                    <ul>
                                        {modalImage.usages.map((usage) => (
                                            <li key={`${usage.quizId}:${usage.role}`}>
                                                {usage.quizName} ({usage.role})
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            ) : (
                                <strong>Not used in any quiz</strong>
                            )}
                        </div>
                    </div>
               </div>
            )}
            <PromptModal
                open={renameModalOpen}
                message={"Enter a new name:"}
                defaultValue={renameInitialValue}
                onConfirm={performRenameSelected}
            />
        </div>
    );
}
