import type { Quiz } from '../pages/main/types';
import type { LoadedQuizJsonFile } from './quizFiles';
import { validateQuiz } from './quizValidation';

interface QuizStorageIO {
    exists: (path: string) => Promise<boolean>;
    write: (path: string, data: unknown) => Promise<void>;
    remove: (path: string) => Promise<void>;
}

function isQuiz(value: unknown): value is Quiz {
    return !!value && typeof value === 'object' && 'quizName' in value && typeof value.quizName === 'string';
}

export function getQuizStoragePath(quiz: Quiz): string {
    const parts = (quiz.category ?? '').split('/').filter(Boolean);
    if (!quiz.quizName.trim() || /[\\/]/.test(quiz.quizName) || [quiz.quizName, ...parts].some(part => part === '.' || part === '..' || part.includes('\\'))) {
        throw new Error('Quiz and category names cannot contain path separators or . / .. components.');
    }
    return ['quizzes', ...parts, `${quiz.quizName}.json`].join('/');
}

/** Write the destination before removing old copies; preserve neighboring legacy quizzes. */
export async function saveQuizToStorage(
    files: LoadedQuizJsonFile[], quiz: Quiz, original: Quiz | null,
    identity: (quiz: Quiz) => string, io: QuizStorageIO,
): Promise<string> {
    const issues = validateQuiz(quiz);
    if (issues.length) throw new Error(issues.map(issue => issue.message).join(' '));
    const path = getQuizStoragePath(quiz);
    const originalKey = original ? identity(original) : null;
    const newKey = identity(quiz);
    const portable = { ...quiz };
    delete portable.storagePath;
    const items = (file: LoadedQuizJsonFile): unknown[] => Array.isArray(file.data) ? file.data : [file.data];
    const belongsToOriginal = (item: unknown) => originalKey !== null && isQuiz(item) && identity(item) === originalKey;
    if (original && !files.some(file => items(file).some(belongsToOriginal))) {
        throw new Error('The original quiz could not be found. Reload your quizzes before trying again.');
    }
    const collision = files.some(file => items(file).some(item => isQuiz(item) && identity(item) === newKey && !belongsToOriginal(item)));
    const destination = files.find(file => file.path === path);
    if (collision || (destination && !items(destination).some(belongsToOriginal)) || (!destination && await io.exists(path))) {
        throw new Error('A quiz or file with this name already exists in the destination. Choose another category or quiz name.');
    }
    const neighbors = destination ? items(destination).filter(item => !belongsToOriginal(item)) : [];
    const destinationData = neighbors.length || Array.isArray(destination?.data) ? [...neighbors, portable] : portable;
    const cleanup = original ? files.filter(file => file.path !== path && items(file).some(belongsToOriginal)) : [];
    const attempted: LoadedQuizJsonFile[] = [];
    try {
        await io.write(path, destinationData);
        for (const file of cleanup) {
            attempted.push(file);
            const remaining = items(file).filter(item => !belongsToOriginal(item));
            if (remaining.length) await io.write(file.path, remaining);
            else await io.remove(file.path);
        }
        return path;
    } catch (error) {
        // Include a failed operation: a native write may have changed the file before failing.
        const rollbackErrors: string[] = [];
        for (const file of attempted) {
            try { await io.write(file.path, file.data); } catch { rollbackErrors.push(file.path); }
        }
        try {
            if (destination) await io.write(path, destination.data);
            else if (await io.exists(path)) await io.remove(path);
        } catch { rollbackErrors.push(path); }
        if (rollbackErrors.length) throw new Error(`Saving failed and some files could not be restored: ${rollbackErrors.join(', ')}. Check your storage before retrying.`, { cause: error });
        throw new Error('Saving failed. The original files were restored.', { cause: error });
    }
}
