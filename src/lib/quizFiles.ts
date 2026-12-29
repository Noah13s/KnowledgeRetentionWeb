import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { ensureAppDataDirectories } from './appData';
import { parseStoredJson } from './storedFiles';

export interface LoadedQuizJsonFile {
    path: string;
    data: unknown;
}

const READ_CONCURRENCY = 8;

let cachedFiles: LoadedQuizJsonFile[] | null = null;
let loadingFiles: Promise<LoadedQuizJsonFile[]> | null = null;
let cachedCategories: unknown | null = null;
let loadingCategories: Promise<unknown> | null = null;

async function collectJsonPaths(path: string): Promise<string[]> {
    const entries = await Filesystem.readdir({ path, directory: Directory.External });
    const nestedPaths = await Promise.all(entries.files.map(async (entry) => {
        const childPath = `${path}/${entry.name}`;
        if (entry.type === 'directory') return collectJsonPaths(childPath);
        return entry.name.toLowerCase().endsWith('.json') ? [childPath] : [];
    }));
    return nestedPaths.flat();
}

async function readJsonFiles(paths: string[], strict = false): Promise<LoadedQuizJsonFile[]> {
    const results: Array<LoadedQuizJsonFile | null> = new Array(paths.length).fill(null);
    let nextIndex = 0;

    async function worker(): Promise<void> {
        while (nextIndex < paths.length) {
            const index = nextIndex++;
            const path = paths[index];
            try {
                const file = await Filesystem.readFile({
                    path,
                    directory: Directory.External,
                    encoding: Encoding.UTF8,
                });
                results[index] = { path, data: parseStoredJson(file.data as string) };
            } catch (error) {
                if (strict) throw error;
                console.warn(`Skipping unreadable quiz file: ${path}`, error);
            }
        }
    }

    const workerCount = Math.min(READ_CONCURRENCY, paths.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results.filter((file): file is LoadedQuizJsonFile => file !== null);
}

export async function readQuizFilesForSync(): Promise<LoadedQuizJsonFile[]> {
    await ensureAppDataDirectories();
    return readJsonFiles(await collectJsonPaths('quizzes'), true);
}

export function loadQuizJsonFiles(): Promise<LoadedQuizJsonFile[]> {
    if (cachedFiles) return Promise.resolve(cachedFiles);
    if (loadingFiles) return loadingFiles;

    loadingFiles = ensureAppDataDirectories()
        .then(() => collectJsonPaths('quizzes'))
        .then(readJsonFiles)
        .then((files) => {
            cachedFiles = files;
            loadingFiles = null;
            return files;
        })
        .catch((error) => {
            loadingFiles = null;
            throw error;
        });

    return loadingFiles;
}

export function invalidateQuizFilesCache(): void {
    cachedFiles = null;
    loadingFiles = null;
}

export function loadCategoriesJson(): Promise<unknown> {
    if (cachedCategories !== null) return Promise.resolve(cachedCategories);
    if (loadingCategories) return loadingCategories;

    loadingCategories = Filesystem.readFile({
        path: 'categories.json',
        directory: Directory.External,
        encoding: Encoding.UTF8,
    })
        .then((file) => parseStoredJson(file.data as string))
        .then((categories) => {
            cachedCategories = categories;
            loadingCategories = null;
            return categories;
        })
        .catch((error) => {
            loadingCategories = null;
            throw error;
        });

    return loadingCategories;
}

export function invalidateCategoriesJsonCache(): void {
    cachedCategories = null;
    loadingCategories = null;
}
