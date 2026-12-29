import { useState, useSyncExternalStore } from 'react';
import { getLibrarySyncState, LIBRARY_SYNC_CHANGE, resolveLibraryConflict } from '../lib/librarySync';
import type { LibraryConflict } from '../lib/librarySyncPlan';
import { getQuizText } from '../lib/quizProposals';
import type { Quiz } from '../pages/main/types';

function subscribe(listener: () => void) {
    window.addEventListener(LIBRARY_SYNC_CHANGE, listener);
    return () => window.removeEventListener(LIBRARY_SYNC_CHANGE, listener);
}

function version(data: unknown): string {
    if (data === null) return 'Removed';
    const quiz = data as Partial<Quiz>;
    if (typeof quiz.quizName === 'string' && Array.isArray(quiz.answers) && typeof quiz.question === 'string') {
        const text = getQuizText(quiz as Quiz);
        return [text.name, text.question, text.answer, ...text.items, text.explanation].filter(Boolean).join('\n\n');
    }
    return JSON.stringify(data, null, 2);
}

export default function LibrarySyncStatus() {
    const { status, conflicts } = useSyncExternalStore(subscribe, getLibrarySyncState);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    async function resolve(conflict: LibraryConflict, choice: 'local' | 'server') {
        setBusy(true);
        setError('');
        try { await resolveLibraryConflict(conflict, choice); }
        catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not resolve the conflict.'); }
        finally { setBusy(false); }
    }

    if (!conflicts.length) return <p className="library-sync-status" role="status">Library · {status}</p>;
    return <details className="disclosure library-sync-status">
        <summary>Library · {conflicts.length} {conflicts.length === 1 ? 'conflict' : 'conflicts'} to review</summary>
        <div className="disclosure__content stack library-sync-conflicts">
            {conflicts.map(conflict => <details className="card-panel" key={conflict.path}>
                <summary>{conflict.path === 'categories.json' ? 'Category tree' : conflict.path.slice('quizzes/'.length, -'.json'.length)}</summary>
                <div className="assistant-comparison">
                    <section><h3>On this device</h3><pre>{version(conflict.local)}</pre></section>
                    <section><h3>On the server</h3><pre>{version(conflict.server.data)}</pre></section>
                </div>
                <div className="inline-actions">
                    <button disabled={busy || status === 'Offline'} onClick={() => void resolve(conflict, 'local')}>Keep device version</button>
                    <button disabled={busy || status === 'Offline'} onClick={() => void resolve(conflict, 'server')}>Use server version</button>
                </div>
            </details>)}
            {error && <p role="alert">{error}</p>}
        </div>
    </details>;
}
