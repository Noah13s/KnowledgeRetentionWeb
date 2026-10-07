import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon';
import { searchImages } from '../lib/imageSearch';
import type { ImageSearchResult } from '../lib/imageSearch';
import './WebImageSetup.css';

interface Props {
    query: string; onQueryChange: (query: string) => void;
    random?: boolean; pool?: ImageSearchResult[]; onPoolChange?: (pool: ImageSearchResult[]) => void;
    onUseImage: (url: string) => void;
}

/** Search is explicit in the editor; typing never sends a request. */
export default function WebImageSetup({ query, onQueryChange, random = false, pool = [], onPoolChange, onUseImage }: Props) {
    const id = useId();
    const [results, setResults] = useState<ImageSearchResult[]>(pool);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);

    async function search() {
        request.current?.abort();
        const controller = new AbortController(); request.current = controller;
        setLoading(true); setError('');
        try {
            const found = await searchImages(query, { signal: controller.signal, refresh: !!error });
            if (controller.signal.aborted) return;
            setResults(found);
            if (!found.length) setError('No photos found. Try a more specific name or English search terms.');
        } catch (failure) {
            if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Image search failed.');
        } finally { if (!controller.signal.aborted) setLoading(false); }
    }

    function toggle(photo: ImageSearchResult) {
        const selected = pool.some(item => item.image === photo.image);
        onPoolChange?.(selected ? pool.filter(item => item.image !== photo.image) : [...pool, photo]);
    }

    return <div className="web-image-setup">
        <label htmlFor={id}>Web image search</label>
        <div className="web-image-query">
            <input id={id} type="search" maxLength={200} autoCapitalize="none" value={query} placeholder="e.g. Eiffel Tower"
                onChange={event => { request.current?.abort(); setLoading(false); setResults([]); setError(''); onPoolChange?.([]); onQueryChange(event.target.value); }}
                onKeyDown={event => { if (event.key === 'Enter' && query.trim() && !loading) { event.preventDefault(); void search(); } }} />
            <button className="button-secondary button-with-icon" disabled={!query.trim() || loading} onClick={() => void search()}>
                <Icon name="search" size={17} />{loading ? 'Searching…' : 'Preview'}
            </button>
        </div>
        <small>Photos from Wikimedia Commons. Search terms stay hidden during the quiz. Web photos need an internet connection.</small>
        {random && <div className="web-image-policy">
            <strong>{pool.length ? `${pool.length} reviewed photo${pool.length === 1 ? '' : 's'} selected` : 'Random photo from fresh search results'}</strong>
            <small>{pool.length ? 'Only these photos are used for random selection and swiping. Select at least two for variety.' : 'Preview the results and select suitable photos to avoid unrelated pictures.'}</small>
            {!!pool.length && <button className="button-secondary" onClick={() => onPoolChange?.([])}>Use fresh search results instead</button>}
        </div>}
        {error && <p className="web-image-error" role="alert">{error}</p>}
        {!!results.length && <>
            <div className="web-image-results-heading"><span>{results.length} photos · preview before using</span>
                {random && <button onClick={() => onPoolChange?.(results)}>Select all shown</button>}
            </div>
            <div className="web-image-results">
                {results.map(photo => {
                    const selected = pool.some(item => item.image === photo.image);
                    return <article key={photo.image} className={`web-image-result ${selected && random ? 'selected' : ''}`}>
                        <button className="web-image-result-preview" aria-label={random ? `${selected ? 'Exclude' : 'Include'} ${photo.title}` : `Use ${photo.title}`} aria-pressed={random ? selected : undefined}
                            onClick={() => random ? toggle(photo) : onUseImage(photo.image)}>
                            <img src={photo.thumbnail} alt={photo.title} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                            {random && <span className="web-image-selection"><Icon name={selected ? 'check' : 'add'} size={17} /></span>}
                        </button>
                        <div className="web-image-result-copy"><span title={photo.title}>{photo.title}</span>
                            {photo.source && <a href={photo.source} target="_blank" rel="noopener noreferrer">Source{photo.license ? ` · ${photo.license}` : ''}</a>}
                            {random && <button onClick={() => onUseImage(photo.image)}>Use as web fallback</button>}
                        </div>
                    </article>;
                })}
            </div>
        </>}
    </div>;
}
