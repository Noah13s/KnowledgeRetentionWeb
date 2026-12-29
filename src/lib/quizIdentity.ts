import type { Quiz } from '../pages/main/types';

export async function getPermanentQuizId(path: string, quiz: Quiz): Promise<string> {
    if (quiz.syncId) return quiz.syncId;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([path, quiz.quizName, quiz.question])));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
