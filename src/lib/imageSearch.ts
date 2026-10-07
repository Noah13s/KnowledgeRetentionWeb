export interface ImageSearchResult {
    thumbnail: string;
    image: string;
    title: string;
    source: string;
    artist?: string;
    license?: string;
}

const queries = new Map<string, { expires: number; results: Promise<ImageSearchResult[]> }>();
const images = new Map<string, { image: HTMLImageElement; loaded: Promise<string> }>();
const lastRandomImage = new Map<string, string>();

function httpsUrl(value: unknown): string {
    if (typeof value !== 'string') return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password) return '';
        for (const key of [...url.searchParams.keys()]) if (key.startsWith('utm_')) url.searchParams.delete(key);
        return url.href;
    } catch { return ''; }
}

function plainText(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim().slice(0, 240);
}

export function normalizeImageResults(value: unknown): ImageSearchResult[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    return value.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const image = httpsUrl(item.image);
        if (!image || seen.has(image)) return [];
        seen.add(image);
        return [{ image, thumbnail: httpsUrl(item.thumbnail) || image, source: httpsUrl(item.source),
            title: plainText(item.title), artist: plainText(item.artist), license: plainText(item.license) }];
    }).slice(0, 24);
}

interface CommonsPage {
    index?: number; title?: string;
    imageinfo?: { thumburl?: string; descriptionurl?: string; mime?: string;
        extmetadata?: Record<string, { value?: string }> }[];
}

export function parseCommonsImages(data: { query?: { pages?: Record<string, CommonsPage> } }): ImageSearchResult[] {
    return normalizeImageResults(Object.values(data.query?.pages ?? {})
        .sort((a, b) => (a.index ?? 999) - (b.index ?? 999))
        .flatMap(page => {
            const info = page.imageinfo?.[0];
            if (!info || !['image/jpeg', 'image/png', 'image/webp'].includes(info.mime ?? '')) return [];
            return [{ image: info.thumburl, thumbnail: info.thumburl, source: info.descriptionurl,
                title: page.title?.replace(/^File:/, ''), artist: info.extmetadata?.Artist?.value,
                license: info.extmetadata?.LicenseShortName?.value }];
        }));
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
    return new Promise((resolve, reject) => {
        const abort = () => reject(new DOMException('Cancelled', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

export function searchImages(query: string, options: { signal?: AbortSignal; refresh?: boolean } = {}): Promise<ImageSearchResult[]> {
    const trimmed = query.trim().replace(/\s+/g, ' ');
    if (!trimmed) return Promise.resolve([]);
    if (trimmed.length > 200) return Promise.reject(new Error('Use a search query of 200 characters or less.'));
    const key = trimmed.toLocaleLowerCase();
    const cached = queries.get(key);
    if (!options.refresh && cached && cached.expires > Date.now()) return withAbort(cached.results, options.signal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const params = new URLSearchParams({ action: 'query', generator: 'search', gsrnamespace: '6',
        gsrsearch: `${trimmed} filetype:bitmap`, gsrlimit: '24', prop: 'imageinfo',
        iiprop: 'url|mime|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName',
        iiurlwidth: '1280', iiurlheight: '1280', format: 'json', origin: '*' });
    const results = fetch(`https://commons.wikimedia.org/w/api.php?${params}`, {
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
    }).then(async response => {
        if (!response.ok) throw new Error(response.status === 429 ? 'Image search is busy. Try again shortly.' : 'Image search is unavailable. Try again.');
        const data = await response.json();
        if (data.error) throw new Error('Image search could not complete this query. Try simpler search terms.');
        return parseCommonsImages(data);
    }).catch(error => {
        if (queries.get(key)?.results === results) queries.delete(key);
        if (error instanceof Error && error.name === 'AbortError') throw new Error('Image search timed out. Check your connection and retry.');
        throw error;
    }).finally(() => clearTimeout(timer));
    queries.set(key, { expires: Date.now() + 30 * 60_000, results });
    while (queries.size > 16) queries.delete(queries.keys().next().value!);
    return withAbort(results, options.signal);
}

/** Cache decoded display-size images rather than full-resolution originals. */
export function preloadWebImage(url: string): Promise<string> {
    const cached = images.get(url);
    if (cached) { images.delete(url); images.set(url, cached); return cached.loaded; }
    const image = new Image();
    const promise = new Promise<string>((resolve, reject) => {
        let settled = false;
        image.decoding = 'async'; image.referrerPolicy = 'no-referrer';
        const done = (error?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer); image.onload = null; image.onerror = null;
            if (error) { image.src = ''; reject(error); } else resolve(url);
        };
        const timer = setTimeout(() => done(new Error('Photo loading timed out.')), 6000);
        image.onload = () => { void image.decode().then(() => done(), () => done(new Error('This photo could not be decoded.'))); };
        image.onerror = () => done(new Error('This photo could not be loaded.'));
        image.src = url;
    });
    images.set(url, { image, loaded: promise });
    void promise.catch(() => { if (images.get(url)?.loaded === promise) images.delete(url); });
    while (images.size > 12) images.delete(images.keys().next().value!);
    return promise;
}

export function randomImageIndex(results: ImageSearchResult[], current = -1, key = ''): number {
    const previous = current >= 0 ? results[current]?.image : lastRandomImage.get(key);
    const eligible = results.map((_, index) => index).filter(index => results.length === 1 || results[index].image !== previous);
    const index = eligible[Math.floor(Math.random() * eligible.length)] ?? -1;
    if (key && index >= 0) {
        lastRandomImage.delete(key); lastRandomImage.set(key, results[index].image);
        while (lastRandomImage.size > 16) lastRandomImage.delete(lastRandomImage.keys().next().value!);
    }
    return index;
}

export function preloadNeighbors(results: ImageSearchResult[], index: number) {
    if (!results.length) return;
    for (const offset of [-1, 1, 2]) {
        const next = index < 0 ? offset < 0 ? results.length - 1 : offset - 1 : (index + offset + results.length) % results.length;
        if (next >= 0 && results[next]) void preloadWebImage(results[next].image).catch(() => {});
    }
}

export function swipeDirection(start: { x: number; y: number }, end: { x: number; y: number }): 'next' | 'prev' | null {
    const dx = end.x - start.x, dy = end.y - start.y;
    return Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.25 ? dx < 0 ? 'next' : 'prev' : null;
}
