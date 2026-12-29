import type { Quiz } from '../pages/main/types';

export function getQuizStoragePath(quiz: Quiz): string {
    const parts = (quiz.category ?? '').split('/').filter(Boolean);
    if (!quiz.quizName.trim() || /[\\/]/.test(quiz.quizName) || [quiz.quizName, ...parts].some(part => part === '.' || part === '..' || part.includes('\\'))) {
        throw new Error('Quiz and category names cannot contain path separators or . / .. components.');
    }
    return ['quizzes', ...parts, `${quiz.quizName}.json`].join('/');
}
