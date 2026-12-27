import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import PageHeader from '../../components/PageHeader';
import { askQuizAssistant } from '../../lib/localLlm';
import { applyApprovedChange, displayListing, readAssistantLibrary } from '../../lib/quizAssistantStorage';
import { applyQuizText, getQuizText, parseQuizText, readProposalFile, searchLibrary } from '../../lib/quizProposals';
import type { QuizChange, QuizListing, QuizText } from '../../lib/quizProposals';
import { usePersistentState } from '../../lib/usePersistentState';
import './QuizAssistant.css';

type Library = Awaited<ReturnType<typeof readAssistantLibrary>>;
type Task = 'search' | 'grammar' | 'changes';
type Preview = { change: QuizChange; before?: QuizText; after?: QuizText; category: string };
const reviewSize = 2;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

function preparePreview(change: QuizChange, library: Library): Preview {
    if (change.action === 'create') {
        if (!library.categories.some(option => option.path === change.category)) throw new Error('Choose an existing category.');
        return { change, after: getQuizText(applyQuizText(change.text)), category: change.category };
    }
    const row = library.rows.find(item => item.id === change.id);
    if (!row || row.revision !== change.revision) throw new Error('A proposed quiz has changed. Generate a fresh proposal.');
    const before = getQuizText(row.quiz);
    return {
        change, before, category: row.category,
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
    const [task, setTask] = useState<Task>('search');
    const [category, setCategory] = useState<string | null>(null);
    const [request, setRequest] = useState('');
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = usePersistentState('quizAssistant.busy', false);
    const [matches, setMatches] = useState<QuizListing[]>([]);
    const [proposals, setProposals] = usePersistentState<Preview[]>('quizAssistant.proposals', []);
    const [batch, setPage] = useState(0);

    useEffect(() => {
        let mounted = true;
        void readAssistantLibrary().then(result => { if (mounted) setLibrary(result); })
            .catch(reason => { if (mounted) setError(describe(reason)); });
        return () => { mounted = false; };
    }, []);

    const scoped = library?.rows.filter(row => category === null || row.category === category ||
        (category !== '' && row.category.startsWith(category + '/'))) ?? [];
    const pages = Math.ceil(scoped.length / reviewSize);
    const page = Math.min(batch, Math.max(0, pages - 1));

    async function run() {
        if (!library || busy || (task !== 'grammar' && !request.trim())) return;
        setBusy(true);
        setMessage('');
        setError('');
        setMatches([]);
        try {
            const found = task === 'grammar' ? scoped.slice(page * reviewSize, (page + 1) * reviewSize)
                : searchLibrary(scoped, request, task === 'search' ? 8 : 3);
            if (task === 'search' && !found.length) {
                setMessage('No quizzes matched. Try a topic or a quiz title.');
                return;
            }
            if (task === 'search') setMatches(found.map(displayListing));
            const candidates = found.slice(0, task === 'search' ? 3 : found.length);
            const result = await askQuizAssistant({
                task, request: task === 'grammar' ? `Review the grammar of these quizzes. ${request.trim()}`.trim() : request.trim(),
                category: category ?? '', quizzes: candidates.map((row, index) => ({
                    key: String(index + 1), format: row.format, ...getQuizText(row.quiz),
                })),
            }) as { message?: unknown; changes?: unknown };
            if (typeof result?.message !== 'string' || !Array.isArray(result.changes) || result.changes.length > 3) {
                throw new Error('The model returned an invalid response. Try a smaller request.');
            }
            const previews: Preview[] = [];
            const invalid: string[] = [];
            if (task !== 'search') for (const change of result.changes) {
                try {
                    if (task === 'grammar' && change?.action !== 'edit') throw new Error('Grammar review only supports edits.');
                    if (change?.action === 'create') {
                        previews.push(preparePreview({ action: 'create', category: category ?? '', text: parseQuizText(change) }, library));
                        continue;
                    }
                    if (!/^[1-3]$/.test(change?.key ?? '')) throw new Error('The model did not identify a quiz.');
                    const row = candidates[Number(change.key) - 1];
                    if (!row) throw new Error('The model selected a quiz outside the current results.');
                    const target = { id: row.id, revision: row.revision };
                    const text = change.action === 'edit' ? parseQuizText(change) : null;
                    if (change.action === 'delete') previews.push(preparePreview({ action: 'delete', ...target }, library));
                    else if (text) {
                        const original = getQuizText(row.quiz);
                        if (task === 'grammar') text.name = original.name;
                        if (JSON.stringify(text) !== JSON.stringify(original)) {
                            previews.push(preparePreview({ action: 'edit', ...target, text }, library));
                        }
                    } else throw new Error('Unknown proposed change.');
                } catch (reason) { invalid.push(describe(reason)); }
            }
            if (invalid.length) setError(`${invalid.length} invalid proposals skipped. ${invalid[0]}`);
            setMessage(result.message.slice(0, 1200));
            setProposals(previous => [...previous, ...previews]);
        } catch (reason) {
            setError(describe(reason));
        } finally { setBusy(false); }
    }

    async function approve(index: number) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await applyApprovedChange(proposals[index].change);
            setProposals(previous => previous.filter((_, position) => position !== index));
            setMessage('Change applied.');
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
                setMessage(`Saved Documents/${path}.`);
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
        setError('');
        try {
            if (file.size > 1_000_000) throw new Error('The proposal file is too large.');
            const changes = readProposalFile(await file.text());
            const current = await readAssistantLibrary();
            setLibrary(current);
            const next = changes.map(change => preparePreview(change, current));
            setProposals(previous => [...previous, ...next]);
            setMessage(`${next.length} changes ready for review.`);
        } catch (reason) { setError(describe(reason)); }
    }

    return <div className="screen">
        <PageHeader title="Quiz assistant" />
        <main className="screen-scroll assistant-page">
            <section className="card-panel stack">
                <div className="segmented-control" aria-label="Assistant task">
                    {([['search', 'Find quizzes'], ['grammar', 'Review grammar'], ['changes', 'Make changes']] as const).map(([id, label]) =>
                        <button key={id} disabled={busy} className={task === id ? 'active' : ''} aria-pressed={task === id}
                            onClick={() => { setTask(id); setPage(0); }}>{label}</button>)}
                </div>
                <label htmlFor="assistant-category">Category</label>
                <select id="assistant-category" disabled={busy} value={category ?? '*'}
                    onChange={event => { setCategory(event.target.value === '*' ? null : event.target.value); setPage(0); }}>
                    <option value="*">All categories</option>
                    {library?.categories.map(option => <option key={option.path} value={option.path}>{option.path || 'Uncategorized'}</option>)}
                </select>
                <label htmlFor="assistant-request">{task === 'search' ? 'Topic or quiz title' : task === 'grammar' ? 'Instructions (optional)' : 'What should change?'}</label>
                <textarea id="assistant-request" rows={3} maxLength={1000} value={request} disabled={busy} onChange={event => setRequest(event.target.value)} />
                <div className="inline-actions">
                    <button className="button-primary" disabled={busy || !library || (task === 'grammar' ? !pages : !request.trim())}
                        onClick={() => void run()}>{busy ? 'Working…' : task === 'search' ? 'Search' : task === 'grammar' ? 'Review batch' : 'Preview changes'}</button>
                    {task === 'grammar' && pages > 0 && <>
                        <button type="button" disabled={busy || page <= 0} onClick={() => setPage(page - 1)}>Previous</button>
                        <span>Batch {page + 1} of {pages}</span>
                        <button type="button" disabled={busy || page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
                    </>}
                </div>
            </section>
            {error && <p className="assistant-error" role="alert">{error}</p>}
            {message && <p role="status">{message}</p>}
            {!!matches.length && <section className="card-panel">
                <h2 className="section-title">Matches</h2>
                <ul>{matches.map(row => <li key={row.id}><strong>{row.name}</strong> · {row.category || 'Uncategorized'}<br />{row.question}</li>)}</ul>
            </section>}
            {proposals.map((preview, index) => <article className="card-panel stack" key={index}>
                <h2 className="section-title">{preview.change.action === 'create' ? 'Add quiz' : preview.change.action === 'delete' ? 'Remove quiz' : 'Edit quiz'} · {preview.category || 'Uncategorized'}</h2>
                <div className="assistant-comparison">
                    {preview.before && <QuizTextPreview label="Current" text={preview.before} />}
                    {preview.after && <QuizTextPreview label="Proposed" text={preview.after} />}
                </div>
                <div className="inline-actions">
                    <button disabled={busy} className={preview.change.action === 'delete' ? 'button-danger' : 'button-primary'}
                        onClick={() => void approve(index)}>{preview.change.action === 'delete' ? 'Approve removal' : 'Apply change'}</button>
                    <button disabled={busy} onClick={() => setProposals(previous => previous.filter((_, position) => position !== index))}>Discard</button>
                </div>
            </article>)}
            <details className="disclosure">
                <summary>External assistant</summary>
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
        </main>
    </div>;
}
