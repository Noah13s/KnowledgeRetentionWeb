import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
const source = await fs.readFile('src/lib/categorySelection.ts', 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { getSelectableCategoryIds, getExcludedCategoryIds, setCategoriesDisabled } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const category = (id, children = [], disabled = false) => ({ id, Name: id, subCategories: children, disabled });
const tree = [category('general', [category('science', [category('physics')]), category('history')]), category('other')];

test('parent additions skip disabled branches even if a descendant is explicitly selected', () => {
    const disabled = setCategoriesDisabled(tree, ['science'], true);
    assert.deepEqual(getSelectableCategoryIds(disabled, ['general', 'physics', 'other']), ['general', 'history', 'other']);
    assert.deepEqual([...getExcludedCategoryIds(disabled)], ['science', 'physics']);
    assert.deepEqual(getSelectableCategoryIds(disabled, ['physics']), []);
    assert.equal(tree[0].subCategories[0].disabled, false, 'original tree is not modified');
});

test('deactivation survives JSON backup and reactivation preserves independently disabled children', () => {
    const disabled = setCategoriesDisabled(setCategoriesDisabled(tree, ['physics'], true), ['science'], true);
    const restored = JSON.parse(JSON.stringify(disabled));
    const reactivated = setCategoriesDisabled(restored, ['science'], false);
    assert.deepEqual(getSelectableCategoryIds(reactivated, ['general']), ['general', 'science', 'history']);
    const allActive = setCategoriesDisabled(reactivated, ['physics'], false);
    assert.deepEqual(getSelectableCategoryIds(allActive, ['general']), ['general', 'science', 'physics', 'history']);
});

test('disabling multiple roots excludes their entire trees and missing selection IDs are ignored', () => {
    const disabled = setCategoriesDisabled(tree, ['general', 'other'], true);
    assert.deepEqual(getSelectableCategoryIds(disabled, ['general', 'physics', 'other', 'deleted']), []);
    assert.deepEqual(getSelectableCategoryIds(tree, ['deleted']), []);
});
