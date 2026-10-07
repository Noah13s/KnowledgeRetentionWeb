import { Directory, Filesystem } from '@capacitor/filesystem';

const APP_DIRECTORIES = ['images', 'quizzes'] as const;

let initializationPromise: Promise<void> | null = null;

async function ensureDirectory(path: string): Promise<void> {
    try {
        const entry = await Filesystem.stat({ path, directory: Directory.External });
        if (entry.type !== 'directory') {
            throw new Error(`Expected "${path}" to be a directory.`);
        }
        return;
    } catch {
        // Missing folders are normal on a fresh web install.
    }

    try {
        await Filesystem.mkdir({
            path,
            directory: Directory.External,
            recursive: true,
        });
    } catch (error) {
        // Another startup task may have created it at the same time. Confirm
        // the final state before treating the mkdir failure as fatal.
        try {
            const entry = await Filesystem.stat({ path, directory: Directory.External });
            if (entry.type === 'directory') return;
        } catch {
            // Preserve the original, more useful mkdir error below.
        }
        throw error;
    }
}

export function ensureAppDataDirectories(): Promise<void> {
    if (!initializationPromise) {
        initializationPromise = Promise.all(APP_DIRECTORIES.map(ensureDirectory))
            .then(() => undefined)
            .catch((error) => {
                initializationPromise = null;
                throw error;
            });
    }
    return initializationPromise;
}
