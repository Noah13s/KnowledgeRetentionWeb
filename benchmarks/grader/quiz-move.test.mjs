import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
async function module(file) {
    let source = await fs.readFile(file, 'utf8');
    if (file.endsWith('quizStorage.ts')) {
        for (const name of ['quizValidation', 'quizStoragePath', 'quizIdentity']) {
            const dependency = ts.transpileModule(await fs.readFile(`src/lib/${name}.ts`, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
            source = source.replaceAll(`from './${name}'`, `from 'data:text/javascript;base64,${Buffer.from(dependency).toString('base64')}'`);
        }
    }
    const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
    return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}
const { getQuizCategoryOptions, resolveQuizCategory } = await module('src/lib/quizCategories.ts');
const { saveQuizToStorage, getQuizStoragePath } = await module('src/lib/quizStorage.ts');
const original = { quizName: 'Example', categoryId: 'old', category: 'General/Old', question: 'What city?', questionType:'Question', answerType:'Input', inputAnswer:'Paris', questionImage:'', webSearch:'', answers:[], storagePath:'quizzes/legacy.json' };
const moved = { ...original, categoryId: 'new', category: 'General/New' };
const other = { ...original, quizName: 'Neighbor' };
const identity = quiz => `${quiz.categoryId}::${quiz.quizName}`;
function fixture(files, fail) {
    const disk = new Map(files.map(file => [file.path, structuredClone(file.data)]));
    const operations = [];
    return { disk, operations, io: {
        exists: async path => disk.has(path),
        write: async (path, data) => { operations.push(['write', path]); disk.set(path, structuredClone(data)); fail?.('write', path); },
        remove: async path => { operations.push(['remove', path]); disk.delete(path); fail?.('remove', path); },
    } };
}
test('incomplete quizzes are rejected before checking or writing storage', async () => {
    const f = fixture([]); let checked = false;
    f.io.exists = async () => { checked = true; return false; };
    await assert.rejects(saveQuizToStorage([], { ...original, question: ' ', inputAnswer: '' }, null, identity, f.io), /Enter the question/);
    assert.equal(checked, false); assert.equal(f.operations.length, 0); assert.equal(f.disk.size, 0);
});
test('moving a legacy-array quiz writes its destination first and preserves neighbors', async () => {
    const files = [{ path: 'quizzes/legacy.json', data: [original, other] }, { path: 'quizzes/old-copy.json', data: original }];
    const f = fixture(files);
    const path = await saveQuizToStorage(files, moved, original, identity, f.io);
    assert.equal(path, 'quizzes/General/New/Example.json');
    assert.deepEqual(f.operations[0], ['write', path]);
    assert.deepEqual(f.disk.get('quizzes/legacy.json'), [other]);
    assert.equal(f.disk.has('quizzes/old-copy.json'), false);
    assert.equal(f.disk.get(path).categoryId, 'new');
    assert.equal(f.disk.get(path).storagePath, undefined);
    assert.match(f.disk.get(path).syncId, /^[0-9a-f]{64}$/);
});
test('occupied destination or same identity is rejected before changing any files', async () => {
    for (const target of [moved, { ...other, category: moved.category }]) {
        const files = [{ path: 'quizzes/legacy.json', data: original }, { path: getQuizStoragePath(moved), data: target }];
        const f = fixture(files);
        await assert.rejects(saveQuizToStorage(files, moved, original, identity, f.io), /already exists/);
        assert.equal(f.operations.length, 0);
    }
});
test('an unreadable destination omitted from parsed files is never overwritten', async () => {
    const files = [{ path: 'quizzes/legacy.json', data: original }];
    const f = fixture(files); f.disk.set(getQuizStoragePath(moved), 'not-json');
    await assert.rejects(saveQuizToStorage(files, moved, original, identity, f.io), /already exists/);
    assert.equal(f.operations.length, 0);
});
test('failed removal restores the source and removes the new destination', async () => {
    const files = [{ path: 'quizzes/legacy.json', data: original }];
    let failed = false;
    const f = fixture(files, (op, path) => { if (!failed && op === 'remove' && path === 'quizzes/legacy.json') { failed = true; throw Error('Disk failure'); } });
    await assert.rejects(saveQuizToStorage(files, moved, original, identity, f.io), /original files were restored/);
    assert.deepEqual([...f.disk], files.map(file => [file.path, file.data]));
});
test('a partially failed destination write leaves the original quiz intact', async () => {
    const files = [{ path: 'quizzes/legacy.json', data: original }];
    let failed = false;
    const f = fixture(files, op => { if (!failed && op === 'write') { failed = true; throw Error('Write failure'); } });
    await assert.rejects(saveQuizToStorage(files, moved, original, identity, f.io), /original files were restored/);
    assert.deepEqual([...f.disk], files.map(file => [file.path, file.data]));
});
test('editing a quiz at its canonical path preserves other quizzes in the same array', async () => {
    const path = getQuizStoragePath(original);
    const files = [{ path, data: [original, other] }];
    const f = fixture(files);
    await saveQuizToStorage(files, { ...original, question: 'Updated' }, original, identity, f.io);
    assert.equal(f.disk.get(path).length, 2);
    assert.deepEqual(f.disk.get(path)[0], other);
    assert.equal(f.disk.get(path)[1].question, 'Updated');
});
test('root destination clears the old category and unsafe paths are rejected', async () => {
    const root = { ...moved, categoryId: undefined, category: '' };
    const files = [{ path: 'quizzes/legacy.json', data: original }];
    const f = fixture(files);
    assert.equal(await saveQuizToStorage(files, root, original, identity, f.io), 'quizzes/Example.json');
    assert.equal(f.disk.get('quizzes/Example.json').categoryId, undefined);
    assert.throws(() => getQuizStoragePath({ ...moved, category: '../outside' }), /path/);
});
test('category picker uses full paths, stable IDs and inherited deactivation', () => {
    const tree = [{ id: 'root', Name: 'General', subCategories: [
        { id: 'a', Name: 'A', disabled: true, subCategories: [{ id: 'b', Name: 'B', subCategories: [] }] },
    ] }];
    const options = getQuizCategoryOptions(tree);
    assert.deepEqual(options.at(-1), { id: 'b', path: 'General/A/B', disabled: true });
    assert.equal(resolveQuizCategory(options, { categoryId: 'b', category: 'stale' }, '').path, 'General/A/B');
    assert.equal(resolveQuizCategory(options, { category: 'General/A' }, '').id, 'a');
    assert.equal(resolveQuizCategory(options, null, '').path, '');
});
