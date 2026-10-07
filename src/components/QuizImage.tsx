import { useEffect, useRef, useState } from 'react';
import StoredImage from './StoredImage';
import Icon from './Icon';
import { normalizeImageResults, preloadNeighbors, preloadWebImage, randomImageIndex, searchImages, swipeDirection } from '../lib/imageSearch';
import type { ImageSearchResult } from '../lib/imageSearch';
import './QuizImage.css';

interface Props {
    savedImage: string; query?: string; mode?: 'saved' | 'random'; pool?: ImageSearchResult[];
    externalBasePath: string; alt: string; fallbackName?: string; revealDetails?: boolean;
    onSelect?: () => void; onAvailabilityChange?: (ready: boolean) => void;
}
interface BrowseState { results: ImageSearchResult[]; index: number; loading: boolean; error: string }

async function loadCandidate(results: ImageSearchResult[], wanted: number, failed: Set<string>): Promise<number> {
    const order = results.map((_, offset) => (wanted + offset + results.length) % results.length)
        .filter(index => !failed.has(results[index].image)).slice(0, 4);
    for (const index of order) {
        try { await preloadWebImage(results[index].image); return index; }
        catch { failed.add(results[index].image); }
    }
    throw new Error('Photos could not load. Check your connection or try again.');
}

export default function QuizImage({ savedImage, query = '', mode = 'saved', pool, externalBasePath, alt,
    fallbackName = '', revealDetails = false, onSelect, onAvailabilityChange }: Props) {
    const [state, setState] = useState<BrowseState>({ results: [], index: -1, loading: !!query || !!pool?.length, error: '' });
    const [baseLoaded, setBaseLoaded] = useState(false);
    const [drag, setDrag] = useState(0);
    const [retry, setRetry] = useState(0);
    const failed = useRef(new Set<string>());
    const busy = useRef(false);
    const generation = useRef(0);
    const pointer = useRef<{ x: number; y: number } | null>(null);
    const ignoreClick = useRef(false);
    const photo = state.results[state.index];
    const browsingEnabled = !!query.trim() || !!pool?.length;
    const showSaved = !!savedImage && state.index === -1 && (mode !== 'random' || !state.loading);
    const available = !!photo || (showSaved && baseLoaded);

    useEffect(() => { onAvailabilityChange?.(available); }, [available, onAvailabilityChange]);
    useEffect(() => {
        const version = ++generation.current;
        const controller = new AbortController();
        failed.current.clear(); busy.current = true;
        async function load() {
            try {
                const reviewed = normalizeImageResults(pool);
                const results = reviewed.length ? reviewed : await searchImages(query, { signal: controller.signal, refresh: retry > 0 });
                if (controller.signal.aborted) return;
                if (!results.length && browsingEnabled) throw new Error('No photos found. Try a more specific query in the editor.');
                let index = -1;
                if (mode === 'random' || !savedImage) {
                    if (!results.length) throw new Error('Choose a saved image or set a web search query in the editor.');
                    index = await loadCandidate(results, randomImageIndex(results, -1, query), failed.current);
                }
                if (generation.current !== version || controller.signal.aborted) return;
                setState({ results, index, loading: false, error: '' });
                preloadNeighbors(results, index);
            } catch (error) {
                if (generation.current !== version || controller.signal.aborted) return;
                setState({ results: [], index: -1, loading: false, error: error instanceof Error ? error.message : 'Image search failed. Please retry.' });
            } finally { if (generation.current === version) busy.current = false; }
        }
        void load();
        return () => { controller.abort(); generation.current = version + 1; };
    }, [browsingEnabled, mode, pool, query, retry, savedImage]);

    async function navigate(direction: 'next' | 'prev' | 'random') {
        if (busy.current || !state.results.length) return;
        let wanted = direction === 'random' ? randomImageIndex(state.results, state.index, query)
            : state.index < 0 ? direction === 'next' ? 0 : state.results.length - 1
                : (state.index + (direction === 'next' ? 1 : -1) + state.results.length) % state.results.length;
        if (wanted === state.index && state.results.length === 1) return;
        if (wanted < 0) wanted = 0;
        const version = generation.current;
        busy.current = true; setState(previous => ({ ...previous, loading: true, error: '' }));
        try {
            const index = await loadCandidate(state.results, wanted, failed.current);
            if (generation.current !== version) return;
            setState(previous => ({ ...previous, index, loading: false }));
            preloadNeighbors(state.results, index);
        } catch (error) {
            if (generation.current === version) setState(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : 'Photo unavailable.' }));
        } finally { if (generation.current === version) busy.current = false; }
    }

    return <div className="quiz-image-browser">
        <div className="quiz-image-viewport" role={onSelect ? 'button' : 'region'} aria-label={alt} aria-disabled={onSelect ? !available : undefined} tabIndex={0}
            onKeyDown={event => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); void navigate(event.key === 'ArrowLeft' ? 'prev' : 'next'); }
                else if (onSelect && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); if (available) onSelect(); }
            }}
            onPointerDown={event => { if (!event.isPrimary || event.button !== 0) return; pointer.current = { x: event.clientX, y: event.clientY }; ignoreClick.current = false; }}
            onPointerMove={event => {
                if (!pointer.current) return;
                const dx = event.clientX - pointer.current.x, dy = event.clientY - pointer.current.y;
                if (browsingEnabled && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.25) {
                    event.currentTarget.setPointerCapture(event.pointerId); setDrag(Math.max(-60, Math.min(60, dx)));
                }
            }}
            onPointerUp={event => {
                if (!pointer.current) return;
                const end = { x: event.clientX, y: event.clientY };
                const direction = swipeDirection(pointer.current, end);
                ignoreClick.current = Math.hypot(end.x - pointer.current.x, end.y - pointer.current.y) > 8;
                pointer.current = null; setDrag(0);
                if (browsingEnabled && direction) void navigate(direction);
            }}
            onPointerCancel={() => { pointer.current = null; ignoreClick.current = true; setDrag(0); }}
            onClick={() => { if (!ignoreClick.current && available) onSelect?.(); ignoreClick.current = false; }}>
            <div className="quiz-image-content" style={{ transform: `translateX(${drag * .18}px)` }}>
                {photo ? <img key={photo.image} className="quiz-web-photo" src={photo.image} alt={alt} referrerPolicy="no-referrer" draggable={false}
                    onError={() => {
                        failed.current.add(photo.image);
                        setState(previous => ({ ...previous, index: -1, error: 'Photo unavailable. Try another photo or retry.' }));
                        void navigate('next');
                    }} />
                    : showSaved ? <StoredImage path={savedImage} alt={alt} externalBasePath={externalBasePath} fallbackName={fallbackName} draggable={false}
                        onLoad={() => setBaseLoaded(true)} onError={() => setBaseLoaded(false)} />
                        : <div className="quiz-image-empty"><Icon name="images" size={32} /><span>{state.loading ? 'Finding a photo…' : 'Photo unavailable'}</span></div>}
            </div>
            {state.loading && (photo || showSaved) && <span className="quiz-image-loading" role="status"><span className="loading-spinner" /> Loading photos…</span>}
        </div>
        {browsingEnabled && <div className="quiz-image-controls">
            <button className="icon-button" aria-label="Previous photo" disabled={state.loading || state.results.length < 2 && state.index >= 0 || !state.results.length} onClick={() => void navigate('prev')}><Icon name="back" size={18} /></button>
            <span className="quiz-image-position" aria-live="polite">{photo ? `Photo ${state.index + 1} / ${state.results.length}` : mode === 'random' && state.loading ? 'Random web photo' : savedImage ? 'Saved image' : 'Web photo'}</span>
            <button className="icon-button quiz-image-next" aria-label="Next photo" disabled={state.loading || state.results.length < 2 && state.index >= 0 || !state.results.length} onClick={() => void navigate('next')}><Icon name="back" size={18} /></button>
            <button className="icon-button" aria-label="Random photo" disabled={state.loading || state.results.length < 2} onClick={() => void navigate('random')}><Icon name="shuffle" size={18} /></button>
            {savedImage && photo && <button className="quiz-image-original" disabled={state.loading} onClick={() => setState(previous => ({ ...previous, index: -1, error: '' }))}>Saved</button>}
        </div>}
        {state.error && <div className="quiz-image-error" role="status"><span>{state.error}{showSaved ? ' Using the saved image.' : ''}</span>
            {browsingEnabled && <button onClick={() => { setState(previous => ({ ...previous, loading: true, error: '' })); setRetry(value => value + 1); }}>Retry</button>}
        </div>}
        {revealDetails && photo?.source && <div className="quiz-image-credit"><a href={photo.source} target="_blank" rel="noopener noreferrer">Photo source</a><span>{[photo.artist, photo.license].filter(Boolean).join(' · ')}</span></div>}
    </div>;
}
