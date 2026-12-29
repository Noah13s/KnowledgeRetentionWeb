import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { applyQuizText, getQuizText } from './quizProposals';
import type { QuizChange, QuizListing } from './quizProposals';
import { getQuizCategoryOptions } from './quizCategories';
import { invalidateQuizFilesCache, loadCategoriesJson, loadQuizJsonFiles } from './quizFiles';
import { saveQuizToStorage } from './quizStorage';
import { getPermanentQuizId } from './quizIdentity';
import { withLibraryWrite } from './librarySync';
import { markBackupNeeded } from './backupStatus';
import { getQuizStatsKey, moveQuizHistory } from './quizStats';
import { resetPersistentState } from './usePersistentState';
import { invalidateQuizImageUsageCache } from '../pages/main/ImageLibrary';
import type { Category, Quiz } from '../pages/main/types';

interface LibraryRow extends QuizListing {
    quiz: Quiz;
    path: string;
    index: number;
}

const directory = Directory.External;
const io = {
    async exists(path: string) {
        try { await Filesystem.stat({ path, directory }); return true; }
        catch (error) {
            const details = error as { code?: string; message?: string };
            if (details.code === 'OS-PLUG-FILE-0008' || details.message === 'Entry does not exist.') return false;
            throw error;
        }
    },
    async write(path: string, data: unknown) {
        await Filesystem.writeFile({ path, directory, encoding: Encoding.UTF8, recursive: true, data: JSON.stringify(data, null, 2) });
    },
    async remove(path: string) { await Filesystem.deleteFile({ path, directory }); },
};

async function digest(value: string) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

export async function readAssistantLibrary() {
    invalidateQuizFilesCache();
    const [files, categoryData] = await Promise.all([
        loadQuizJsonFiles(),
        loadCategoriesJson().catch((error: { code?: string; message?: string }) => {
            if (error.code === 'OS-PLUG-FILE-0008' || error.message === 'File does not exist.' || error.message === 'Entry does not exist.') {
                return { categories: [] };
            }
            throw error;
        }),
    ]);
    const categories = getQuizCategoryOptions((categoryData as { categories?: Category[] })?.categories ?? []);
    const rows = await Promise.all(files.flatMap(({ path, data }) => {
        const entries: unknown[] = Array.isArray(data) ? data : [data];
        return entries.flatMap((item, index) => {
            const quiz = item as Quiz | null;
            if (!quiz || typeof quiz.quizName !== 'string' || typeof quiz.question !== 'string' || !Array.isArray(quiz.answers)) return [];
            return [(async (): Promise<LibraryRow> => ({
                ...getQuizText(quiz), quiz, path, index,
                id: await getPermanentQuizId(path, quiz),
                revision: await digest(JSON.stringify(quiz)),
                category: categories.find(category => category.id && category.id === quiz.categoryId)?.path ?? quiz.category ?? '',
                format: quiz.answerType,
            }))()];
        });
    }));
    return { files, categories, rows };
}

export function displayListing(row: LibraryRow): QuizListing {
    return { ...getQuizText(row.quiz), id: row.id, revision: row.revision, category: row.category, format: row.format };
}

export async function applyApprovedChange(change: QuizChange) {
    return withLibraryWrite(() => applyChange(change));
}

async function applyChange(change: QuizChange) {
    const { files, categories, rows } = await readAssistantLibrary();
    let savedId: string | null = null;
    if (change.action === 'create') {
        const category = categories.find(option => option.path === change.category);
        if (!category) throw new Error('The proposed category no longer exists.');
        const quiz = { ...applyQuizText(change.text), category: category.path, categoryId: category.id || undefined };
        const path = await saveQuizToStorage(files, quiz, null, getQuizStatsKey, io);
        savedId = await getPermanentQuizId(path, quiz);
    } else {
        const targets = rows.filter(row => row.id === change.id);
        const target = targets[0];
        if (targets.length !== 1 || target.revision !== change.revision) throw new Error('This quiz changed or is ambiguous. Review it again.');
        const file = files.find(item => item.path === target.path)!;
        const data = file.data;
        if (change.action === 'delete') {
            const neighbors = Array.isArray(data) ? data.filter((_, index) => index !== target.index) : [];
            try {
                if (neighbors.length) await io.write(file.path, neighbors);
                else await io.remove(file.path);
            } catch (error) {
                await io.write(file.path, data);
                throw error;
            }
            invalidateQuizImageUsageCache();
        } else {
            const edited = { ...applyQuizText(change.text, target.quiz), syncId: target.id };
            let path = file.path;
            if (edited.quizName !== target.quiz.quizName) {
                path = await saveQuizToStorage(files, edited, target.quiz, getQuizStatsKey, io);
            } else {
                const next = Array.isArray(data) ? data.map((item, index) => index === target.index ? edited : item) : edited;
                try { await io.write(file.path, next); }
                catch (error) { await io.write(file.path, data); throw error; }
            }
            moveQuizHistory(target.quiz, edited);
            savedId = await getPermanentQuizId(path, edited);
        }
    }
    invalidateQuizFilesCache();
    for (const key of ['quizzes', 'availableQuizzes', 'hasLoaded']) resetPersistentState(`categoryEditor.${key}`);
    markBackupNeeded();
    return savedId;
}
