import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' });
const page = await browser.newPage();
const cloud = [];
let uploads = 0;
let failNextManifest = false;
let corruptDownload;
const checksum = data => createHash('sha256').update(data).digest('hex');
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
await page.route(/https:\/\/www\.googleapis\.com\/(upload\/)?drive\/v3\/files/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const respond = (status, body) => route.fulfill({ status, headers: cors, body });
    const json = value => respond(200, JSON.stringify(value));
    if (request.method() === 'OPTIONS') return respond(204, '');
    if (request.method() === 'GET' && url.searchParams.has('q')) {
        const kind = url.searchParams.get('q').match(/value='([^']+)'/)[1];
        const matches = cloud.filter(file => file.appProperties.knowledgeRetentionBackup === kind).reverse();
        return json({ files: matches.slice(0, Number(url.searchParams.get('pageSize'))).map(({ data: _, ...file }) => file) });
    }
    if (request.method() === 'GET') {
        const id = url.pathname.split('/').at(-1);
        const file = cloud.find(item => item.id === id);
        return file ? respond(200, id === corruptDownload ? Buffer.from('invalid') : file.data) : respond(404, '');
    }
    let metadata, data;
    if (url.searchParams.get('uploadType') === 'multipart') {
        const buffer = request.postDataBuffer();
        const boundary = request.headers()['content-type'].split('boundary=')[1];
        const firstBody = buffer.indexOf('\r\n\r\n') + 4;
        const secondPart = buffer.indexOf(`\r\n--${boundary}\r\n`, firstBody);
        metadata = JSON.parse(buffer.subarray(firstBody, secondPart).toString());
        assert.equal(metadata.parents.length, 1);
        const mediaStart = buffer.indexOf('\r\n\r\n', secondPart) + 4;
        data = buffer.subarray(mediaStart, buffer.lastIndexOf(`\r\n--${boundary}--`));
        assert.equal(checksum(data), metadata.appProperties.hash);
        if (metadata.appProperties.knowledgeRetentionBackup === 'manifest' && failNextManifest) {
            failNextManifest = false;
            return respond(503, '');
        }
        uploads++;
    } else {
        metadata = JSON.parse(request.postData());
        data = Buffer.alloc(0);
    }
    const file = { id: `id-${cloud.length}`, size: String(data.length), sha256Checksum: checksum(data), appProperties: metadata.appProperties };
    cloud.push({ ...file, data });
    return json(file);
});

try {
    // Use the real Capacitor Web filesystem and history store in an isolated profile.
    const base = process.env.QUIZ_TEST_URL ?? 'http://127.0.0.1:5175';
    await page.route(base + '/backup-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Backup fixture</title>' }));
    await page.goto(base + '/backup-fixture');
    await page.evaluate(async () => {
        const api = await import('/src/lib/driveBackup.ts');
        const { Filesystem, Directory, Encoding } = await import('/node_modules/.vite/deps/@capacitor_filesystem.js');
        const { ensureAppDataDirectories } = await import('/src/lib/appData.ts');
        await ensureAppDataDirectories();
        const directory = Directory.External;
        window.fixture = {
            save: () => api.backUpToDrive('fixture', () => {}),
            restore: () => api.restoreDriveBackup('fixture', () => {}),
            write: (path, data) => Filesystem.writeFile({ path, data, directory, encoding: Encoding.UTF8 }),
            read: async path => (await Filesystem.readFile({ path, directory, encoding: Encoding.UTF8 })).data,
            writeImage: (path, data) => Filesystem.writeFile({ path, data, directory }),
        };
    });
    const evaluate = (method, ...args) => page.evaluate(({ method, args }) => window.fixture[method](...args), { method, args });
    await evaluate('write', 'quizzes/one.json', '{"question":"one"}');
    await evaluate('write', 'quizzes/two.json', '{"question":"two"}');
    const image = Buffer.alloc(1_048_576, 165).toString('base64');
    await evaluate('writeImage', 'images/photo.jpg', image);
    assert.equal((await evaluate('save')).uploaded, 4);
    assert.equal(uploads, 5, 'four objects and the manifest');
    assert.equal((await evaluate('save')).uploaded, 0);
    assert.equal(uploads, 5, 'an unchanged backup performs no uploads');
    await evaluate('write', 'quizzes/one.json', '{"question":"updated"}');
    failNextManifest = true;
    await assert.rejects(evaluate('save'), /503/);
    assert.equal(uploads, 6, 'changed object survived the failure');
    await evaluate('restore');
    assert.equal(await evaluate('read', 'quizzes/one.json'), '{"question":"one"}');
    await evaluate('write', 'quizzes/one.json', '{"question":"updated"}');
    assert.equal((await evaluate('save')).uploaded, 0, 'resume reuses the changed object');
    assert.equal(uploads, 7, 'only a new manifest was published');
    const manifest = JSON.parse(cloud.at(-1).data);
    await evaluate('write', 'quizzes/one.json', '{"question":"unsaved"}');
    await evaluate('write', 'quizzes/two.json', '{"question":"local"}');
    await evaluate('write', 'quizzes/extra.json', '{"question":"extra"}');
    corruptDownload = manifest.files.find(file => file.path === 'quizzes/two.json').id;
    await assert.rejects(evaluate('restore'), /checksum failed/);
    assert.equal(await evaluate('read', 'quizzes/one.json'), '{"question":"unsaved"}', 'verified files were staged before applying');
    corruptDownload = undefined;
    assert.equal((await evaluate('restore')).hasLocalExtras, true);
    assert.equal(await evaluate('read', 'quizzes/one.json'), '{"question":"updated"}');
    assert.equal(await evaluate('read', 'quizzes/extra.json'), '{"question":"extra"}');
    console.log('PASS first backup, no-op, incremental transfer, interrupted publish, resume, checksum rejection and restore');
} finally {
    await browser.close();
}
