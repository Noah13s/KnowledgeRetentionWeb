import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const digest = value => createHash('sha256').update(value).digest('hex');
const revision = z.number().safe().int().positive();
const filePath = z.string().max(2048).refine(path => {
    if (path === 'categories.json') return true;
    if (!path.startsWith('quizzes/') || !/\.json$/i.test(path) || /[\\\u0000-\u001f]/u.test(path)) return false;
    return path.split('/').every(part => part && part !== '.' && part !== '..');
});
const object = z.record(z.string(), z.json());
const edits = z.array(z.object({
    path: filePath, expectedRevision: revision.nullable(),
    data: z.union([object, z.array(object), z.null()]),
})).max(5000).refine(rows => new Set(rows.map(row => row.path)).size === rows.length);

export function openLibrary(filename) {
    const db = new DatabaseSync(filename);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS files (
            path TEXT PRIMARY KEY, revision INTEGER NOT NULL UNIQUE, json TEXT
        );
        CREATE TABLE IF NOT EXISTS approvals (
            hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, edits TEXT NOT NULL, result TEXT
        );
    `);
    const clock = db.prepare('SELECT COALESCE(MAX(revision), 0) AS value FROM files');
    const read = db.prepare('SELECT path, revision, json FROM files WHERE path = ?');
    const write = db.prepare('INSERT INTO files VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET revision=excluded.revision, json=excluded.json');
    const list = db.prepare('SELECT path, revision, json FROM files WHERE revision > ? ORDER BY revision');
    const rowData = row => ({ path: row.path, revision: row.revision, data: row.json === null ? null : JSON.parse(row.json) });

    function transaction(run) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const result = run();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    function apply(changes) {
        const planned = edits.parse(changes).map(change => ({
            ...change, current: read.get(change.path), json: change.data === null ? null : JSON.stringify(change.data),
        }));
        const conflicts = planned.filter(({ current, expectedRevision, json }) =>
            (current?.revision ?? null) !== expectedRevision && (current?.json ?? null) !== json);
        if (conflicts.length) return { applied: false, conflicts: conflicts.map(({ path, current }) =>
            current ? rowData(current) : { path, revision: null, data: null }) };
        let next = clock.get().value;
        for (const { path, current, json } of planned) {
            if ((current?.json ?? null) !== json) write.run(path, ++next, json);
        }
        return { applied: true, files: planned.flatMap(({ path }) => {
            const row = read.get(path);
            return row ? [rowData(row)] : [];
        }) };
    }

    return {
        close: () => db.close(),
        read(since = 0) {
            const cursor = clock.get().value;
            return { cursor, files: list.all(since > cursor ? 0 : since).map(rowData) };
        },
        apply: changes => transaction(() => apply(changes)),
        preview(changes) {
            const token = randomBytes(32).toString('hex');
            const now = Date.now();
            db.prepare('DELETE FROM approvals WHERE expires <= ?').run(now);
            db.prepare('INSERT INTO approvals VALUES (?, ?, ?, NULL)')
                .run(digest(token), now + 15 * 60_000, JSON.stringify(edits.parse(changes)));
            return { token };
        },
        approve(token) {
            return transaction(() => {
                const hash = digest(token);
                const row = db.prepare('SELECT expires, edits, result FROM approvals WHERE hash = ?').get(hash);
                if (!row || row.expires <= Date.now()) return { applied: false, expired: true };
                if (row.result) return JSON.parse(row.result);
                const result = apply(JSON.parse(row.edits));
                const response = { applied: result.applied };
                db.prepare('UPDATE approvals SET result = ? WHERE hash = ?').run(JSON.stringify(response), hash);
                return response;
            });
        },
    };
}

export function libraryHttp(library, token, allowedOrigins = []) {
    const expected = Buffer.from(`Bearer ${token}`);
    return createServer(async (req, res) => {
        const send = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
        res.setHeader('Cache-Control', 'no-store');
        if (req.headers.origin) {
            if (!allowedOrigins.includes(req.headers.origin)) return send(403, {});
            res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
            res.setHeader('Vary', 'Origin');
        }
        if (req.method === 'OPTIONS' && req.url === '/sync') {
            return res.writeHead(204, {
                'Access-Control-Allow-Methods': 'POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            }).end();
        }
        const supplied = Buffer.from(req.headers.authorization ?? '');
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return send(401, {});
        if (req.method !== 'POST' || !['/sync', '/preview', '/approve'].includes(req.url)) return send(404, {});
        if (req.headers.origin && req.url !== '/sync') return send(403, {});
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 8_000_000) return send(413, {});
                chunks.push(chunk);
            }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (req.url === '/preview') return send(200, library.preview(body.changes));
            if (req.url === '/approve') return send(200, library.approve(z.string().regex(/^[a-f0-9]{64}$/).parse(body.token)));
            const since = z.number().safe().int().nonnegative().parse(body.since);
            if (body.changes?.length) {
                const result = library.apply(body.changes);
                if (!result.applied) return send(409, result);
            }
            return send(200, library.read(since));
        } catch (error) {
            if (error instanceof SyntaxError || error instanceof z.ZodError) return send(400, { error: 'Invalid library request.' });
            console.error('Library operation failed', error.code ?? error.name);
            return send(500, { error: 'Library operation failed.' });
        }
    });
}

async function main() {
    const [filename, option, backup] = process.argv.slice(2);
    if (!filename) throw new Error('Provide a library database path.');
    const library = openLibrary(filename);
    if (option === '--seed') {
        if (library.read().cursor) throw new Error('The library is already initialized.');
        const archive = JSON.parse(await readFile(backup, 'utf8'));
        const files = archive.files.map(entry => {
            const bytes = Buffer.from(entry.data, 'base64');
            if (bytes.length !== entry.bytes || digest(bytes) !== entry.hash) throw new Error('Backup integrity check failed.');
            const raw = bytes.toString('utf8');
            let data;
            try { data = JSON.parse(raw); }
            catch { data = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')); }
            return { path: entry.path, data, expectedRevision: null };
        });
        if (!files.some(file => file.path === 'categories.json')) throw new Error('Backup has no categories.');
        library.apply(files);
        library.close();
        console.log(`Seeded ${files.length} files from ${archive.name}.`);
        return;
    }
    const token = (await readFile(process.env.QUIZ_LIBRARY_KEY_FILE, 'utf8')).trim();
    if (token.length < 24) throw new Error('Provide a private library access key.');
    const origins = (process.env.QUIZ_LIBRARY_ORIGINS ?? 'https://knowledge.noah-work.com,https://localhost').split(',');
    libraryHttp(library, token, origins).listen(Number(process.env.QUIZ_LIBRARY_PORT ?? 18776), '127.0.0.1');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
