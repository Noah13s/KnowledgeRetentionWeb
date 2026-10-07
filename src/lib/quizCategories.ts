import type { Category, Quiz } from '../pages/main/types';

export interface QuizCategoryOption { id: string; path: string; disabled: boolean }

export function getQuizCategoryOptions(categories: Category[]): QuizCategoryOption[] {
    const options: QuizCategoryOption[] = [{ id: '', path: '', disabled: false }];
    function visit(list: Category[], ancestors: string[] = [], inheritedDisabled = false) {
        for (const category of [...list].sort((a, b) => a.Name.localeCompare(b.Name))) {
            const parts = [...ancestors, category.Name];
            const disabled = inheritedDisabled || category.disabled === true;
            options.push({ id: category.id, path: parts.join('/'), disabled });
            visit(category.subCategories ?? [], parts, disabled);
        }
    }
    visit(categories);
    return options;
}

export function resolveQuizCategory(options: QuizCategoryOption[], quiz: Quiz | null, defaultPath: string): QuizCategoryOption {
    const path = quiz?.category ?? defaultPath;
    return options.find(option => !!quiz?.categoryId && option.id === quiz.categoryId)
        ?? options.find(option => option.path === path)
        // Preserve legacy metadata until the user explicitly chooses a destination.
        ?? { id: quiz?.categoryId ?? '', path, disabled: false };
}

export function quizCategoryChanged(before: QuizCategoryOption, after: QuizCategoryOption): boolean {
    return before.id !== after.id || before.path !== after.path;
}
