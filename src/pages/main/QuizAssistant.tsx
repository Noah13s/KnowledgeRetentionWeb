import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import PageHeader from '../../components/PageHeader';
import LibrarySyncStatus from '../../components/LibrarySyncStatus';
import { LIBRARY_REMOTE_CHANGE } from '../../lib/librarySync';
import { recordAssistantDiagnostic } from '../../lib/assistantDiagnostics';
import { askQuizAssistant } from '../../lib/localLlm';
import { applyApprovedChange, displayListing, readAssistantLibrary } from '../../lib/quizAssistantStorage';
import { buildAssistantContext } from '../../lib/quizAssistantContext';
import type { ChatLine } from '../../lib/quizAssistantContext';
import { applyQuizText, getQuizText, parseQuizText, readProposalFile } from '../../lib/quizProposals';
import type { QuizChange, QuizText } from '../../lib/quizProposals';
import { usePersistentState } from '../../lib/usePersistentState';
import './QuizAssistant.css';

type Library = Awaited<ReturnType<typeof readAssistantLibrary>>;
type Preview = { change: QuizChange; before?: QuizText; after?: QuizText; category: string; status?: 'Applied' | 'Discarded' };
type Message = ChatLine & { previews?: Preview[]; traceId?: string };
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

function preparePreview(change: QuizChange, library: Library): Preview {
    if (change.action === 'create') {
        if (!library.categories.some(option => option.path === change.category)) throw new Error('The proposed category was not found.');
        return { change, after: getQuizText(applyQuizText(change.text)), category: change.category };
    }
    const row = library.rows.find(item => item.id === change.id);
    if (!row || row.revision !== change.revision) throw new Error('The quiz has changed. Ask for a fresh proposal.');
    return {
        change, before: getQuizText(row.quiz), category: row.category,
        ...(change.action === 'edit' ? { after: getQuizText(applyQuizText(change.text, row.quiz)) } : {}),
    };
}

function QuizTextPreview({ label, text }: { label: string; text: QuizText }) {
    return <section className="assistant-version" aria-label={label}>
        <h3>{label}</h3>
        <strong>{text.name}</strong>
        <p>{text.question}</p>
        {text.items.length ? <ol>{text.items.map((item, index) => <li key={index}>{item || '(No label)'}</li>)}</ol>
            : text.answer && <p>{text.answer}</p>}
        {text.explanation && <p>{text.explanation}</p>}
    </section>;
}

export default function QuizAssistant() {
    const [library, setLibrary] = useState<Library | null>(null);
    const [draft, setDraft] = usePersistentState('quizAssistant.draft', '');
    const [messages, setMessages] = usePersistentState<Message[]>('quizAssistant.chat', []);
    const [recentQuizIds, setRecentQuizIds] = usePersistentState<string[]>('quizAssistant.recentQuizzes', []);
    const [busy, setBusy] = usePersistentState('quizAssistant.busy', false);
    const [thinking, setThinking] = usePersistentState('quizAssistant.thinking', false);
    const [error, setError] = useState('');
    const end = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let mounted = true;
        const refresh = () => {
            void readAssistantLibrary().then(result => { if (mounted) setLibrary(result); })
                .catch(reason => { if (mounted) setError(describe(reason)); });
        };
        refresh();
        window.addEventListener(LIBRARY_REMOTE_CHANGE, refresh);
        return () => { mounted = false; window.removeEventListener(LIBRARY_REMOTE_CHANGE, refresh); };
    }, []);

    useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [messages.length, thinking]);

    async function send() {
        const request = draft.trim();
        if (!request || !library || busy) return;
        setBusy(true);
        setThinking(true);
        setDraft('');
        setError('');
        setMessages(previous => [...previous, { role: 'user', text: request }]);
        const traceId = crypto.randomUUID();
        try {
            const { payload, candidates } = buildAssistantContext(request, messages, library.rows,
                library.categories.map(option => option.path), recentQuizIds);
            const result = await askQuizAssistant(payload, traceId);
            const previews: Preview[] = [];
            const addPreview = (change: QuizChange, sourceIndex: number) => {
                const proposalIndex = previews.length;
                previews.push(preparePreview(change, library));
                void recordAssistantDiagnostic({
                    traceId, event: 'proposal', outcome: 'ready', action: change.action, proposalIndex, sourceIndex,
                });
            };
            for (const [sourceIndex, value] of result.changes.entries()) {
                try {
                    if (!value || typeof value !== 'object') throw new Error('The assistant returned an invalid proposal.');
                    const change = value as Record<string, unknown>;
                    if (change.action === 'create') {
                        const category = typeof change.category === 'string' && change.category ? change.category : payload.category;
                        if (!payload.categories.includes(category)) throw new Error('The proposed category was not found.');
                        addPreview({ action: 'create', category, text: parseQuizText(change) }, sourceIndex);
                        continue;
                    }
                    const row = candidates.find((_, index) => change.key === String(index + 1));
                    if (!row) throw new Error('The assistant could not identify a quiz for this change.');
                    const target = { id: row.id, revision: row.revision };
                    if (change.action === 'delete') addPreview({ action: 'delete', ...target }, sourceIndex);
                    else if (change.action === 'edit') {
                        const text = parseQuizText(change);
                        if (JSON.stringify(text) !== JSON.stringify(getQuizText(row.quiz))) {
                            addPreview({ action: 'edit', ...target, text }, sourceIndex);
                        }
                    } else throw new Error('The assistant proposed an unsupported change.');
                } catch (reason) {
                    const error = describe(reason);
                    void recordAssistantDiagnostic({ traceId, event: 'proposal', outcome: 'invalid', sourceIndex, error });
                    setError(error);
                }
            }
            const quizIds = previews.flatMap(({ change }) => change.action === 'create' ? [] : [change.id]);
            const mentioned = quizIds.length ? quizIds : candidates.slice(0, payload.matchCount).map(row => row.id);
            if (mentioned.length) setRecentQuizIds(mentioned);
            const reply = result.message.trim().slice(0, 3600);
            setMessages(previous => [...previous, {
                role: 'assistant', text: reply || (previews.length ? 'Review the proposed changes below.' : 'I didn’t get a reply. Try asking again.'),
                previews, traceId,
            }]);
        } catch (reason) {
            setError(describe(reason));
            setDraft(request);
        } finally { setBusy(false); setThinking(false); }
    }

    function updatePreview(messageIndex: number, previewIndex: number, status: Preview['status']) {
        setMessages(previous => previous.map((entry, index) => index === messageIndex ? {
            ...entry, previews: entry.previews?.map((preview, position) => position === previewIndex ? { ...preview, status } : preview),
        } : entry));
    }

    function recordDecision(messageIndex: number, proposalIndex: number, outcome: 'applied' | 'discarded' | 'apply_failed', error?: string) {
        const message = messages[messageIndex];
        const action = message.previews?.[proposalIndex]?.change.action;
        if (message.traceId && action) {
            void recordAssistantDiagnostic({ traceId: message.traceId, event: 'proposal', proposalIndex, action, outcome, error });
        }
    }

    async function approve(messageIndex: number, previewIndex: number) {
        const preview = messages[messageIndex].previews?.[previewIndex];
        if (busy || !preview || preview.status) return;
        setBusy(true);
        setError('');
        try {
            const id = await applyApprovedChange(preview.change).catch(reason => {
                recordDecision(messageIndex, previewIndex, 'apply_failed', describe(reason));
                throw reason;
            });
            if (id) setRecentQuizIds([id]);
            else if (preview.change.action === 'delete') {
                const removedId = preview.change.id;
                setRecentQuizIds(ids => ids.filter(id => id !== removedId));
            }
            updatePreview(messageIndex, previewIndex, 'Applied');
            recordDecision(messageIndex, previewIndex, 'applied');
            setLibrary(await readAssistantLibrary());
        } catch (reason) { setError(describe(reason)); }
        finally { setBusy(false); }
    }

    async function exportLibrary() {
        if (!library || busy) return;
        setError('');
        try {
            const data = JSON.stringify({ version: 1, categories: library.categories.map(item => item.path),
                quizzes: library.rows.map(displayListing) }, null, 2);
            const path = 'knowledge-quiz-library.json';
            if (Capacitor.isNativePlatform()) {
                await Filesystem.writeFile({ path, data, directory: Directory.Documents, encoding: Encoding.UTF8 });
                setMessages(previous => [...previous, { role: 'assistant', text: `Saved Documents/${path}.` }]);
            } else {
                const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
                const link = document.createElement('a');
                link.href = url;
                link.download = path;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
        } catch (reason) { setError(describe(reason)); }
    }

    async function importProposals(file?: File) {
        if (!file || !library || busy) return;
        const traceId = crypto.randomUUID();
        setBusy(true);
        setError('');
        try {
            if (file.size > 1_000_000) throw new Error('The proposal file is too large.');
            const changes = readProposalFile(await file.text());
            const current = await readAssistantLibrary();
            setLibrary(current);
            const previews = changes.map(change => preparePreview(change, current));
            previews.forEach(({ change }, proposalIndex) => {
                void recordAssistantDiagnostic({
                    traceId, event: 'proposal', source: 'import', outcome: 'ready', action: change.action, proposalIndex,
                });
            });
            setMessages(previous => [...previous, { role: 'assistant', text: 'Imported proposals', previews, traceId }]);
        } catch (reason) {
            const error = describe(reason);
            void recordAssistantDiagnostic({ traceId, event: 'proposal', source: 'import', outcome: 'invalid', error });
            setError(error);
        }
        finally { setBusy(false); }
    }

    return <div className="screen">
        <PageHeader title="Quiz assistant" />
        <div className="assistant-page">
            <LibrarySyncStatus />
            <details className="disclosure assistant-mcp">
                <summary>Import or export</summary>
                <div className="disclosure__content stack">
                    <button disabled={busy || !library} onClick={() => void exportLibrary()}>Export quiz text for MCP</button>
                    <label htmlFor="assistant-import">Import proposed changes</label>
                    <input id="assistant-import" disabled={busy || !library} type="file" accept=".json,application/json" onChange={event => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        void importProposals(file);
                    }} />
                </div>
            </details>
            <main className="screen-scroll assistant-chat" aria-label="Conversation">
                {!messages.length && <p className="assistant-empty">Ask about your quizzes or tell me what you’d like to change.</p>}
                {messages.map((entry, messageIndex) => <div key={messageIndex} className={`assistant-turn assistant-turn--${entry.role}`}>
                    <p className="assistant-bubble" aria-label={entry.role === 'user' ? 'You' : 'Assistant'}>{entry.text}</p>
                    {entry.previews?.map((preview, previewIndex) => <article className="card-panel stack" key={previewIndex}>
                        <h2 className="section-title">{preview.change.action === 'create' ? 'Add quiz' : preview.change.action === 'delete' ? 'Remove quiz' : 'Edit quiz'} · {preview.category || 'Uncategorized'}</h2>
                        <div className="assistant-comparison">
                            {preview.before && <QuizTextPreview label="Current" text={preview.before} />}
                            {preview.after && <QuizTextPreview label="Proposed" text={preview.after} />}
                        </div>
                        {preview.status ? <p role="status">{preview.status}</p> : <div className="inline-actions">
                            <button disabled={busy} className={preview.change.action === 'delete' ? 'button-danger' : 'button-primary'}
                                onClick={() => void approve(messageIndex, previewIndex)}>{preview.change.action === 'delete' ? 'Approve removal' : 'Apply change'}</button>
                            <button disabled={busy} onClick={() => {
                                updatePreview(messageIndex, previewIndex, 'Discarded');
                                recordDecision(messageIndex, previewIndex, 'discarded');
                            }}>Discard</button>
                        </div>}
                    </article>)}
                </div>)}
                {thinking && <p role="status">Thinking…</p>}
                <div ref={end} />
            </main>
            {error && <p className="assistant-error" role="alert">{error}</p>}
            <form className="assistant-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
                <textarea aria-label="Message" placeholder="Message the assistant" rows={2} maxLength={1000} value={draft}
                    onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            void send();
                        }
                    }} />
                <button className="button-primary" disabled={busy || !library || !draft.trim()}>Send</button>
            </form>
        </div>
    </div>;
}
