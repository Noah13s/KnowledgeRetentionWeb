import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
const source = await fs.readFile('src/lib/imageSearch.ts', 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const api = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const photos = Array.from({ length: 5 }, (_, index) => ({ image: `https://example.org/${index}.jpg`, thumbnail: '', title: '', source: '' }));

test('Commons parsing filters unsupported files, orders relevance, removes duplicate URLs and markup', () => {
    const page = (index, mime, thumburl) => ({ index, title: 'File:Photo', imageinfo: [{ mime, thumburl, descriptionurl: 'https://commons.wikimedia.org/wiki/File:Photo', extmetadata: { Artist: { value: '<b>Author &amp; friend</b>' } } }] });
    const result = api.parseCommonsImages({ query: { pages: { a: page(2, 'image/jpeg', photos[2].image), b: page(1, 'image/jpeg', photos[1].image + '?utm_source=commons'), c: page(3, 'image/svg+xml', photos[3].image), d: page(4, 'image/png', photos[1].image), e: page(5, 'image/jpeg', 'javascript:alert(1)') } } });
    assert.deepEqual(result.map(item => item.image), [photos[1].image, photos[2].image]);
    assert.equal(result[0].artist, 'Author & friend');
});

test('random selection varies across attempts and excludes the currently displayed photo', () => {
    const first = api.randomImageIndex(photos, -1, 'test');
    for (let i = 0; i < 20; i++) assert.notEqual(api.randomImageIndex(photos, first, 'test'), first);
    const second = api.randomImageIndex(photos, -1, 'repeated');
    assert.notEqual(api.randomImageIndex(photos, -1, 'repeated'), second);
    assert.equal(api.randomImageIndex([], -1), -1);
    assert.equal(api.randomImageIndex([photos[0]], 0), 0);
});

test('swipes ignore taps, small jitter and vertical scrolling', () => {
    assert.equal(api.swipeDirection({ x: 100, y: 100 }, { x: 40, y: 108 }), 'next');
    assert.equal(api.swipeDirection({ x: 100, y: 100 }, { x: 170, y: 108 }), 'prev');
    assert.equal(api.swipeDirection({ x: 100, y: 100 }, { x: 110, y: 103 }), null);
    assert.equal(api.swipeDirection({ x: 100, y: 100 }, { x: 150, y: 200 }), null);
});

test('query cache shares requests, caller cancellation is isolated and errors can retry', async () => {
    const original = globalThis.fetch;
    let resolve, calls = 0;
    globalThis.fetch = async () => { calls++; return new Promise(done => { resolve = done; }); };
    try {
        const abort = new AbortController();
        const cancelled = api.searchImages('cached query', { signal: abort.signal });
        const survivor = api.searchImages(' Cached   Query ');
        abort.abort(); await assert.rejects(cancelled, { name: 'AbortError' });
        resolve({ ok: true, json: async () => ({ query: {} }) });
        assert.deepEqual(await survivor, []); assert.equal(calls, 1);
        await api.searchImages('cached query'); assert.equal(calls, 1);
        globalThis.fetch = async () => ({ ok: false, status: 429 });
        await assert.rejects(api.searchImages('retry query'), /busy/);
        globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
        assert.deepEqual(await api.searchImages('retry query'), []);
    } finally { globalThis.fetch = original; }
});

test('neighbor preload decodes and caches previous and two next photos, including saved-image start', async () => {
    const original = globalThis.Image, loads = [];
    globalThis.Image = class {
        decode() { return Promise.resolve(); }
        set src(url) { if (url) { loads.push(url); queueMicrotask(() => this.onload?.()); } }
    };
    try {
        api.preloadNeighbors(photos, 2);
        await Promise.all([1, 3, 4].map(index => api.preloadWebImage(photos[index].image)));
        assert.deepEqual(loads, [photos[1].image, photos[3].image, photos[4].image]);
        api.preloadNeighbors(photos, -1);
        await Promise.all([0, 1, 4].map(index => api.preloadWebImage(photos[index].image)));
        assert.equal(loads.length, 4, 'already decoded neighbors do not load again');
    } finally { globalThis.Image = original; }
});
