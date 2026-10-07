import type { Category } from '../pages/main/types';

export function getExcludedCategoryIds(categories: Category[]): Set<string> {
    const excluded = new Set<string>();
    function visit(list: Category[], inherited = false) {
        for (const category of list) {
            const disabled = inherited || category.disabled === true;
            if (disabled) excluded.add(category.id);
            visit(category.subCategories ?? [], disabled);
        }
    }
    visit(categories);
    return excluded;
}

export function getSelectableCategoryIds(categories: Category[], selectedIds: string[]): string[] {
    const selected = new Set(selectedIds);
    const result = new Set<string>();
    function visit(list: Category[], included = false) {
        for (const category of list) {
            // Pruning also prevents explicitly selected descendants bypassing a disabled parent.
            if (category.disabled) continue;
            const include = included || selected.has(category.id);
            if (include) result.add(category.id);
            visit(category.subCategories ?? [], include);
        }
    }
    visit(categories);
    return [...result];
}

export function setCategoriesDisabled(categories: Category[], selectedIds: string[], disabled: boolean): Category[] {
    const selected = new Set(selectedIds);
    return categories.map(category => ({
        ...category,
        ...(selected.has(category.id) ? { disabled } : {}),
        subCategories: setCategoriesDisabled(category.subCategories ?? [], selectedIds, disabled),
    }));
}
