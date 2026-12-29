import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import './CategoryEditor.css';
import GridList from '../../components/GridList';
import ImagePage, { invalidateQuizImageUsageCache } from './ImageLibrary';
import { usePersistentState } from '../../lib/usePersistentState';
import QuizEditor from './QuizEditor';
import PromptModal from '../../components/PromptModal';
import QuizPlayer from './QuizPlayer';
import type { Quiz } from './types';
import type { Category } from './types';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import StoredImage from '../../components/StoredImage';
import { showToast } from '../../lib/toast';
import { markBackupNeeded } from '../../lib/backupStatus';
import { loadCategoriesJson, loadQuizJsonFiles, invalidateQuizFilesCache, readQuizFilesForSync } from '../../lib/quizFiles';
import { saveQuizToStorage } from '../../lib/quizStorage';
import { warmupLocalLlmIfDownloaded } from '../../lib/localLlm';
import { getQuizAnswerCounts, getQuizStatsKey, prioritizeDifficultQuizzes, moveQuizHistory } from '../../lib/quizStats';
import { getExcludedCategoryIds, getSelectableCategoryIds, setCategoriesDisabled } from '../../lib/categorySelection';
import { LIBRARY_REMOTE_CHANGE, withLibraryWrite } from '../../lib/librarySync';
import { libraryHash } from '../../lib/librarySyncPlan';

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cat_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function normalizeText(value: string) {
  return (value ?? '').trim();
}

function normalizeCategoryPath(value: string) {
  return (value ?? '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/');
}

function sameCategoryName(a: string, b: string) {
  return normalizeText(a).toLowerCase() === normalizeText(b).toLowerCase();
}

function isObject(value: any): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collectCategoryIds(category: Category): string[] {
  return [
    category.id,
    ...(category.subCategories ?? []).flatMap(collectCategoryIds),
  ];
}

function sanitizeCategoryTree(list: any[]): Category[] {
  return (Array.isArray(list) ? list : []).map((cat) => ({
    id: typeof cat?.id === 'string' && cat.id.trim() ? cat.id : makeId(),
    disabled: cat?.disabled === true,
    Name: normalizeText(cat?.Name ?? ''),
    Description: typeof cat?.Description === 'string' ? cat.Description : '',
    ImageFile: typeof cat?.ImageFile === 'string' ? cat.ImageFile : '',
    quizFiles: Array.isArray(cat?.quizFiles) ? cat.quizFiles : [],
    subCategories: sanitizeCategoryTree(cat?.subCategories ?? []),
  }));
}

function findCategoryById(categories: Category[], id: string): Category | null {
  for (const cat of categories) {
    if (cat.id === id) return cat;
    const found = findCategoryById(cat.subCategories ?? [], id);
    if (found) return found;
  }
  return null;
}

function getCategoryPathById(categories: Category[], id: string, currentPath: string[] = []): string | null {
  for (const cat of categories) {
    const nextPath = [...currentPath, cat.Name];
    if (cat.id === id) {
      return normalizeCategoryPath(nextPath.join('/'));
    }
    const found = getCategoryPathById(cat.subCategories ?? [], id, nextPath);
    if (found) return found;
  }
  return null;
}

function findCategoryByPath(categories: Category[], path: string): Category | null {
  const segments = normalizeCategoryPath(path)
    .split('/')
    .filter(Boolean);

  let currentList = categories;
  let current: Category | null = null;

  for (const segment of segments) {
    current = currentList.find((cat) => sameCategoryName(cat.Name, segment)) ?? null;
    if (!current) return null;
    currentList = current.subCategories ?? [];
  }

  return current;
}

function resolveCategoryIdFromPath(categories: Category[], path: string): string | null {
  return findCategoryByPath(categories, path)?.id ?? null;
}

function getQuizCategoryId(quiz: Quiz, categories: Category[]): string | null {
  if (quiz.categoryId) return quiz.categoryId;
  if (quiz.category) return resolveCategoryIdFromPath(categories, quiz.category);
  return null;
}

function migrateQuizObject<T>(data: T, categories: Category[]): T {
  if (!isObject(data)) return data;

  const quiz = data as any;
  const resolvedById =
    typeof quiz.categoryId === 'string' && quiz.categoryId
      ? getCategoryPathById(categories, quiz.categoryId)
      : null;
  const resolvedByPath =
    typeof quiz.category === 'string' && quiz.category
      ? resolveCategoryIdFromPath(categories, quiz.category)
      : null;

  const finalCategoryId =
    (typeof quiz.categoryId === 'string' && quiz.categoryId) ||
    resolvedByPath ||
    null;

  const finalCategoryPath =
    normalizeCategoryPath(
      quiz.category ??
      resolvedById ??
      ''
    ) || '';

  return {
    ...quiz,
    categoryId: finalCategoryId,
    category: finalCategoryPath,
  };
}

function migrateQuizPayload(data: any, categories: Category[]) {
  if (Array.isArray(data)) {
    return data.map((item) => migrateQuizObject(item, categories));
  }
  return migrateQuizObject(data, categories);
}

function extractQuizzes(data: any, storagePath?: string): Quiz[] {
  if (Array.isArray(data)) {
    return (data.filter(isObject) as Quiz[]).map((quiz) => ({ ...quiz, storagePath }));
  }
  if (isObject(data)) {
    return [{ ...(data as Quiz), storagePath }];
  }
  return [];
}

function stripQuizStoragePath(quiz: Quiz): Quiz {
  const portableQuiz = { ...quiz };
  delete portableQuiz.storagePath;
  return portableQuiz;
}

function collectDescendantIdsFromSelected(categories: Category[], selectedIds: string[]) {
  const result = new Set<string>();

  for (const id of selectedIds) {
    const category = findCategoryById(categories, id);
    if (!category) continue;

    for (const descendantId of collectCategoryIds(category)) {
      result.add(descendantId);
    }
  }

  return Array.from(result);
}

function updateCategoryNameById(
  list: Category[],
  targetId: string,
  newName: string
): Category[] {
  return list.map((cat) => {
    if (cat.id === targetId) {
      return { ...cat, Name: newName };
    }
    return {
      ...cat,
      subCategories: updateCategoryNameById(cat.subCategories ?? [], targetId, newName),
    };
  });
}

function removeCategoriesByIds(list: Category[], idsToRemove: Set<string>): Category[] {
  return list
    .filter((cat) => !idsToRemove.has(cat.id))
    .map((cat) => ({
      ...cat,
      subCategories: removeCategoriesByIds(cat.subCategories ?? [], idsToRemove),
    }));
}

export default function CategoryPage() {
  const [externalBasePath, setExternalBasePath] = usePersistentState<string>('categoryEditor.externalBasePath', '');
  const [categories, setCategories] = usePersistentState<Category[]>('categoryEditor.categories', []);
  const [quizzes, setQuizzes] = usePersistentState<Quiz[]>('categoryEditor.quizzes', []);
  const [availableQuizzes, setAvailableQuizzes] = usePersistentState<Quiz[]>('categoryEditor.availableQuizzes', []);
  const [selectedCategoryIds, setSelectedCategoryIds] = usePersistentState<string[]>('categoryEditor.selectedCategoryIds', []);
  const [isSelectionMode, setIsSelectionMode] = usePersistentState<boolean>('categoryEditor.isSelectionMode', false);
  const [categoryPath, setCategoryPath] = usePersistentState<string[]>('categoryEditor.categoryPath', []);
  const [addedCategoryIds, setAddedCategoryIds] = usePersistentState<string[]>('categoryEditor.addedCategoryIds', []);
  const [isPickingImage, setIsPickingImage] = usePersistentState<boolean>('categoryEditor.isPickingImage', false);
  const [hasLoaded, setHasLoaded] = usePersistentState<boolean>('categoryEditor.hasLoaded', false);
  const [isEditingQuiz, setIsEditingQuiz] = usePersistentState<boolean>('categoryEditor.isEditingQuiz', false);
  const [editingQuiz, setEditingQuiz] = usePersistentState<Quiz | null>('categoryEditor.editingQuiz', null);
  const [isPlayingQuiz, setIsPlayingQuiz] = usePersistentState<boolean>('categoryEditor.isPlayingQuiz', false);
  const [quizPlayCount, setQuizPlayCount] = usePersistentState<number | 'all'>('categoryEditor.quizPlayCount', 5);
  const [randomizeQuizzes, setRandomizeQuizzes] = usePersistentState<boolean>('categoryEditor.randomizeQuizzes', false);
  const [quizzesForPlayer, setQuizzesForPlayer] = usePersistentState<Quiz[]>('categoryEditor.quizzesForPlayer', []);
  const [sortOrder, setSortOrder] = useState<'az' | 'za'>('az');
  const [isLoadingData, setIsLoadingData] = useState(!hasLoaded);
  const [isLoadingQuizzes, setIsLoadingQuizzes] = useState(!hasLoaded);
  const [isStartingQuiz, setIsStartingQuiz] = useState(false);
  const [isSavingCategories, setIsSavingCategories] = useState(false);
  const addedCategoryIdsRef = useRef(addedCategoryIds);

  useEffect(() => {
    addedCategoryIdsRef.current = addedCategoryIds;
  }, [addedCategoryIds]);

  useEffect(() => {
    const refresh = () => {
      invalidateQuizImageUsageCache();
    };
    window.addEventListener(LIBRARY_REMOTE_CHANGE, refresh);
    return () => window.removeEventListener(LIBRARY_REMOTE_CHANGE, refresh);
  }, []);

  useEffect(() => {
    if (hasLoaded) return;

    const run = async () => {
      void Filesystem.getUri({
          path: '',
          directory: Directory.External,
        })
        .then((uriResult) => setExternalBasePath(uriResult.uri))
        .catch((error) => console.error('Failed to get external base path', error));

      let migratedCategories: Category[] = [];

      try {
        const parsedCategories = await loadCategoriesJson() as { categories?: unknown[] };
        const storedCategories = parsedCategories.categories ?? [];
        migratedCategories = sanitizeCategoryTree(storedCategories);
        setCategories(migratedCategories);

        if (JSON.stringify(storedCategories) !== JSON.stringify(migratedCategories)) {
          await Filesystem.writeFile({
            path: 'categories.json',
            directory: Directory.External,
            encoding: Encoding.UTF8,
            data: JSON.stringify({ categories: migratedCategories }, null, 2),
          });
        }
      } catch (err: any) {
        console.warn('categories.json not found, starting empty:', err);
        migratedCategories = [];
        setCategories([]);

        try {
          await Filesystem.writeFile({
            path: 'categories.json',
            directory: Directory.External,
            encoding: Encoding.UTF8,
            data: JSON.stringify({ categories: [] }, null, 2),
          });
          console.log('Created empty categories.json');
        } catch (createErr) {
          console.error('Failed to create categories.json:', createErr);
        }
      }

      // The category tree can be browsed immediately. Quiz files continue
      // loading independently alongside the model warm-up.
      setIsLoadingData(false);

      try {
        const quizFiles = await loadQuizJsonFiles();

        const migratedFiles = quizFiles.map((file) => ({
          ...file,
          data: migrateQuizPayload(file.data, migratedCategories),
        }));

        for (let i = 0; i < migratedFiles.length; i += 1) {
          const original = quizFiles[i];
          const migrated = migratedFiles[i];

          if (JSON.stringify(original.data) !== JSON.stringify(migrated.data)) {
            await Filesystem.writeFile({
              path: migrated.path,
              directory: Directory.External,
              encoding: Encoding.UTF8,
              data: JSON.stringify(migrated.data, null, 2),
              recursive: true,
            });
          }
        }

        const loadedQuizzes = migratedFiles.flatMap((file) => extractQuizzes(file.data, file.path));
        setQuizzes(loadedQuizzes);

        setAvailableQuizzes((prev) => {
          const selectedCategorySet = new Set(
            getSelectableCategoryIds(migratedCategories, addedCategoryIdsRef.current)
          );
          const selectedFromLoaded = loadedQuizzes.filter((quiz) => {
            const categoryId = getQuizCategoryId(quiz, migratedCategories);
            return categoryId ? selectedCategorySet.has(categoryId) : false;
          });
          const previous = prev.map((quiz) => migrateQuizObject(quiz, migratedCategories));
          const selectedKeys = new Set(previous.map(quiz => quiz.syncId ?? quizKey(quiz, migratedCategories)));
          const merged = [...loadedQuizzes.filter(quiz => selectedKeys.has(quiz.syncId ?? quizKey(quiz, migratedCategories)) ||
            selectedKeys.has(quizKey(quiz, migratedCategories))), ...selectedFromLoaded];
          const seen = new Set<string>();
          const excluded = getExcludedCategoryIds(migratedCategories);
          return merged.filter((quiz) => {
            if (excluded.has(getQuizCategoryId(quiz, migratedCategories) ?? '')) return false;
            const key = quizKey(quiz, migratedCategories);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        });
      } catch (err: any) {
        console.warn('No quizzes folder found, starting empty:', err);
        setQuizzes([]);

        try {
          await Filesystem.mkdir({
            path: 'quizzes',
            directory: Directory.External,
            recursive: true,
          });
          console.log('Created quizzes folder');
        } catch (mkdirErr) {
          console.error('Failed to create quizzes folder:', mkdirErr);
        }
      }

      setHasLoaded(true);
      setIsLoadingQuizzes(false);
    };

    void withLibraryWrite(run);
  }, [hasLoaded, setAvailableQuizzes, setCategories, setExternalBasePath, setHasLoaded, setQuizzes]);

  useEffect(() => {
    setSelectedCategoryIds([]);
    setIsSelectionMode(false);
  }, [categoryPath, setIsSelectionMode, setSelectedCategoryIds]);

  const currentCategories = (() => {
    let currentList = categories;
    for (const segment of categoryPath) {
      const found = currentList.find((cat) => sameCategoryName(cat.Name, segment));
      if (found) {
        currentList = found.subCategories ?? [];
      } else {
        break;
      }
    }
    return [...currentList].sort((a, b) => {
      const comparison = a.Name.localeCompare(b.Name, undefined, { sensitivity: 'base' });
      return sortOrder === 'az' ? comparison : -comparison;
    });
  })();

  const quizKeysByCategory = new Map<string, Set<string>>();
  for (const quiz of quizzes) {
    const categoryId = getQuizCategoryId(quiz, categories);
    if (!categoryId) continue;
    const keys = quizKeysByCategory.get(categoryId) ?? new Set<string>();
    keys.add(quizKey(quiz, categories));
    quizKeysByCategory.set(categoryId, keys);
  }
  const categoryQuizCounts = new Map<string, number>();
  const countCategoryQuizzes = (category: Category): Set<string> => {
    const keys = new Set(quizKeysByCategory.get(category.id) ?? []);
    for (const child of category.subCategories ?? []) {
      for (const key of countCategoryQuizzes(child)) keys.add(key);
    }
    categoryQuizCounts.set(category.id, keys.size);
    return keys;
  };
  categories.forEach(countCategoryQuizzes);
  const quizAnswerCounts = getQuizAnswerCounts();
  const excludedCategoryIds = getExcludedCategoryIds(categories);

  useEffect(() => {
    const excluded = getExcludedCategoryIds(categories);
    const filtered = availableQuizzes.filter(quiz => !excluded.has(getQuizCategoryId(quiz, categories) ?? ''));
    if (filtered.length !== availableQuizzes.length) setAvailableQuizzes(filtered);
    const added = addedCategoryIdsRef.current.filter(id => !excluded.has(id));
    if (added.length !== addedCategoryIdsRef.current.length) {
      addedCategoryIdsRef.current = added;
      setAddedCategoryIds(added);
    }
  }, [categories, availableQuizzes, setAvailableQuizzes, setAddedCategoryIds]);

  const selectedAreDisabled = selectedCategoryIds.length > 0 && selectedCategoryIds.every(id => findCategoryById(categories, id)?.disabled);
  async function toggleSelectedCategories() {
    if (!selectedCategoryIds.length || isSavingCategories) return;
    const disabled = !selectedAreDisabled;
    const updated = setCategoriesDisabled(categories, selectedCategoryIds, disabled);
    setIsSavingCategories(true);
    try {
      await Filesystem.writeFile({ path: 'categories.json', directory: Directory.External,
        encoding: Encoding.UTF8, data: JSON.stringify({ categories: updated }, null, 2) });
      setCategories(updated);
      markBackupNeeded();
      showToast(disabled ? 'Categories deactivated. Their quizzes are excluded.' : 'Categories reactivated. Use Add quizzes to include them.');
      cancelSelection();
    } catch (error) {
      console.error('Failed to save category activation:', error);
      showToast('Could not save category changes', 'error');
    } finally { setIsSavingCategories(false); }
  }

  const openCategory = (category: Category) => {
    setCategoryPath((prev) => [...prev, category.Name]);
  };

  const goBack = useCallback(() => {
    setCategoryPath((prev) => prev.slice(0, -1));
    setIsSelectionMode(false);
    setSelectedCategoryIds([]);
  }, [setCategoryPath, setIsSelectionMode, setSelectedCategoryIds]);

  useEffect(() => {
    if (categoryPath.length === 0 || isPickingImage || isEditingQuiz || isPlayingQuiz) return;

    const listenerPromise = CapacitorApp.addListener('backButton', goBack);
    return () => {
      listenerPromise.then((listener) => listener.remove());
    };
  }, [categoryPath, goBack, isPickingImage, isEditingQuiz, isPlayingQuiz]);

  const handleItemInteraction = (category: Category) => {
    if (isSelectionMode) {
      setSelectedCategoryIds((prev) =>
        prev.includes(category.id)
          ? prev.filter((id) => id !== category.id)
          : [...prev, category.id]
      );
    } else {
      openCategory(category);
    }
  };

  async function createCategory() {
    const categoryName = window.prompt('Enter a new name:');
    if (!categoryName) return;

    const cleanName = categoryName.trim();
    if (!cleanName) return;

    if (currentCategories.some((cat) => sameCategoryName(cat.Name, cleanName))) {
      alert('A category with this name already exists in this folder.');
      return;
    }

    const newCategory: Category = {
      id: makeId(),
      Name: cleanName,
      Description: '',
      ImageFile: '',
      quizFiles: [],
      subCategories: [],
    };

    const updateTree = (list: Category[], pathIndex: number): Category[] => {
      if (pathIndex >= categoryPath.length) {
        return [...list, newCategory];
      }

      const targetName = categoryPath[pathIndex];
      return list.map((cat) => {
        if (sameCategoryName(cat.Name, targetName)) {
          return {
            ...cat,
            subCategories: updateTree(cat.subCategories ?? [], pathIndex + 1),
          };
        }
        return cat;
      });
    };

    const updatedCategories = updateTree(categories, 0);
    setCategories(updatedCategories);

    try {
      await Filesystem.writeFile({
        path: 'categories.json',
        directory: Directory.External,
        encoding: Encoding.UTF8,
        data: JSON.stringify({ categories: updatedCategories }, null, 2),
      });
      markBackupNeeded();
      console.log('Successfully created and saved new category:', newCategory.Name);
      showToast('Category created');
    } catch (err) {
      console.error('Failed to write updated categories structure to disk:', err);
      alert('Could not save new category to device storage.');
    }
  }

  const handleLongPress = (category: Category) => {
    if (!isSelectionMode) {
      setIsSelectionMode(true);
      setSelectedCategoryIds([category.id]);
    }
  };

  function cancelSelection() {
    setIsSelectionMode(false);
    setSelectedCategoryIds([]);
  }

  async function deleteCategories() {
    if (selectedCategoryIds.length === 0) return;

    const confirmDelete = window.confirm(`Are you sure you want to delete the ${selectedCategoryIds.length} selected item(s)?`);
    if (!confirmDelete) return;

    const updatedCategories = removeCategoriesByIds(categories, new Set(selectedCategoryIds));
    setCategories(updatedCategories);
    cancelSelection();

    try {
      await Filesystem.writeFile({
        path: 'categories.json',
        directory: Directory.External,
        encoding: Encoding.UTF8,
        data: JSON.stringify({ categories: updatedCategories }, null, 2),
      });
      markBackupNeeded();
      console.log('Deleted successfully.');
      showToast('Categories deleted');
    } catch (err) {
      console.error('Failed to save changes after deletion:', err);
      alert('Could not save changes to storage.');
    }
  }

  // Prompt modal state for renaming categories
  const [renameModalOpen, setRenameModalOpen] = useState(false);
  const [renameInitialValue, setRenameInitialValue] = useState('');
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);

  async function renameCategory() {
    if (selectedCategoryIds.length !== 1) return;

    const selectedId = selectedCategoryIds[0];
    const selectedCategory = findCategoryById(categories, selectedId);
    if (!selectedCategory) return;

    setRenameInitialValue(selectedCategory.Name);
    setRenameTargetId(selectedId);
    setRenameModalOpen(true);
  }

  async function performRenameCategory(newNameRaw: string | null) {
    setRenameModalOpen(false);
    if (newNameRaw === null) return;

    const selectedId = renameTargetId;
    setRenameTargetId(null);
    if (!selectedId) return;

    const selectedCategory = findCategoryById(categories, selectedId);
    if (!selectedCategory) return;

    const oldName = selectedCategory.Name;
    const cleanNewName = normalizeText(newNameRaw);

    if (!cleanNewName || cleanNewName === oldName) {
      return;
    }

    const parentPath =
      getCategoryPathById(categories, selectedId)
        ?.split('/')
        .slice(0, -1)
        .join('/') ?? '';

    const siblings = parentPath
      ? findCategoryByPath(categories, parentPath)?.subCategories ?? []
      : categories;

    const duplicate = siblings.some(
      (cat) =>
        cat.id !== selectedId &&
        sameCategoryName(cat.Name, cleanNewName)
    );

    if (duplicate) {
      alert('A category with this name already exists in this folder.');
      return;
    }

    const updatedCategories = updateCategoryNameById(
      categories,
      selectedId,
      cleanNewName
    );

    setCategories(updatedCategories);

    // No quiz update needed.
    // Quizzes are linked using categoryId.

    try {
      await Filesystem.writeFile({
        path: 'categories.json',
        directory: Directory.External,
        encoding: Encoding.UTF8,
        data: JSON.stringify(
          { categories: updatedCategories },
          null,
          2
        ),
      });

      markBackupNeeded();
      console.log('Category renamed successfully.');
      showToast('Category renamed');
    } catch (err) {
      console.error('Failed to save renamed category:', err);
      alert('Could not save category changes.');
    }

    cancelSelection();
  }

  async function startQuiz() {
    if (isStartingQuiz) return;
    let list = availableQuizzes.filter(quiz => !excludedCategoryIds.has(getQuizCategoryId(quiz, categories) ?? ''));
    if (!list.length) return;
    const count = quizPlayCount === 'all' ? list.length : Math.min(quizPlayCount, list.length);
    if (randomizeQuizzes) {
      list = prioritizeDifficultQuizzes(list, count);
    }
    const selectedQuizzes = list.slice(0, count);

    if (selectedQuizzes.some((quiz) => quiz.answerType === 'Input')) {
      setIsStartingQuiz(true);
      try {
        await warmupLocalLlmIfDownloaded();
      } finally {
        setIsStartingQuiz(false);
      }
    }

    setQuizzesForPlayer(selectedQuizzes);
    setIsPlayingQuiz(true);
  }

  function selectQuizzesFromCategories() {
    if (selectedCategoryIds.length === 0) return;

    const selectedWithChildren = getSelectableCategoryIds(categories, selectedCategoryIds);
    if (!selectedWithChildren.length) {
      showToast('These categories are deactivated. Reactivate them first.');
      return;
    }

    const matched = quizzes.filter((quiz) => {
      const quizCategoryId = getQuizCategoryId(quiz, categories);
      return quizCategoryId ? selectedWithChildren.includes(quizCategoryId) : false;
    });

    setAvailableQuizzes((prev) => {
      const merged = [...prev, ...matched];
      const seen = new Set<string>();
      return merged.filter((q) => {
        const key = quizKey(q, categories);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });

    const nextAddedCategoryIds = Array.from(new Set([
      ...addedCategoryIdsRef.current,
      ...selectedWithChildren,
    ]));
    addedCategoryIdsRef.current = nextAddedCategoryIds;
    setAddedCategoryIds(nextAddedCategoryIds);
    if (isLoadingQuizzes) {
      showToast('Category selected. Its quizzes will appear when loading finishes.');
    }
    cancelSelection();
  }

  function deselectQuizzesFromCategories() {
    if (selectedCategoryIds.length === 0) return;

    const selectedWithChildren = collectDescendantIdsFromSelected(categories, selectedCategoryIds);

    const belongsToSelection = (quiz: Quiz) => {
      const quizCategoryId = getQuizCategoryId(quiz, categories);
      return quizCategoryId ? selectedWithChildren.includes(quizCategoryId) : false;
    };

    setAvailableQuizzes((prev) => prev.filter((q) => !belongsToSelection(q)));
    const nextAddedCategoryIds = addedCategoryIdsRef.current.filter(
      (id) => !selectedWithChildren.includes(id)
    );
    addedCategoryIdsRef.current = nextAddedCategoryIds;
    setAddedCategoryIds(nextAddedCategoryIds);
    cancelSelection();
  }

  function clearAllSelections() {
    setAvailableQuizzes([]);
    addedCategoryIdsRef.current = [];
    setAddedCategoryIds([]);
  }

  function quizKey(quiz: Quiz, currentCategories: Category[]) {
    const categoryId = getQuizCategoryId(quiz, currentCategories);
    const categoryPart = categoryId ?? normalizeCategoryPath(quiz.category ?? '');
    return `${categoryPart}::${quiz.quizName}`;
  }

  async function removeQuizFromStorage(targetQuiz: Quiz, exceptPath?: string): Promise<number> {
    const targetKey = quizKey(targetQuiz, categories);
    const quizFiles = await readQuizFilesForSync();
    await assertUnchangedQuiz(targetQuiz, quizFiles);
    let removedCount = 0;

    for (const file of quizFiles) {
      if (file.path === exceptPath) continue;

      const migratedPayload = migrateQuizPayload(file.data, categories);
      const fileQuizzes = extractQuizzes(migratedPayload, file.path);
      const matches = fileQuizzes.filter((quiz) => quizKey(quiz, categories) === targetKey);
      if (matches.length === 0) continue;

      removedCount += matches.length;
      const remaining = fileQuizzes
        .filter((quiz) => quizKey(quiz, categories) !== targetKey)
        .map(stripQuizStoragePath);

      if (remaining.length === 0) {
        await Filesystem.deleteFile({ path: file.path, directory: Directory.External });
      } else {
        await Filesystem.writeFile({
          path: file.path,
          directory: Directory.External,
          encoding: Encoding.UTF8,
          data: JSON.stringify(remaining, null, 2),
        });
      }
    }

    return removedCount;
  }

  async function assertUnchangedQuiz(original: Quiz, files: Awaited<ReturnType<typeof loadQuizJsonFiles>>) {
    const source = files.find(file => file.path === original.storagePath);
    const current = source && extractQuizzes(migrateQuizPayload(source.data, categories), source.path)
      .find(quiz => quizKey(quiz, categories) === quizKey(original, categories));
    const opened = migrateQuizObject(original, categories);
    if (!current || await libraryHash(stripQuizStoragePath(current)) !== await libraryHash(stripQuizStoragePath(opened))) {
      throw new Error('This quiz changed since you opened it. Reopen it to see the latest version.');
    }
  }

  const isDeselectMode =
    selectedCategoryIds.length > 0 &&
    selectedCategoryIds.every((id) => addedCategoryIds.includes(id));

  async function handleImagePicked(imagePath: string) {
    setIsPickingImage(false);
    if (selectedCategoryIds.length !== 1) return;

    const targetId = selectedCategoryIds[0];

    const updateTree = (list: Category[]): Category[] =>
      list.map((cat) => {
        if (cat.id === targetId) {
          return { ...cat, ImageFile: imagePath };
        }
        return {
          ...cat,
          subCategories: updateTree(cat.subCategories ?? []),
        };
      });

    const updatedCategories = updateTree(categories);
    setCategories(updatedCategories);
    cancelSelection();

    try {
      await Filesystem.writeFile({
        path: 'categories.json',
        directory: Directory.External,
        encoding: Encoding.UTF8,
        data: JSON.stringify({ categories: updatedCategories }, null, 2),
      });
      markBackupNeeded();
      console.log('Image set successfully.');
      showToast('Category image updated');
    } catch (err) {
      console.error('Failed to save changes after setting image:', err);
      alert('Could not save changes to storage.');
    }
  }

  function handleImagePickCancel() {
    setIsPickingImage(false);
  }

  function openQuizEditor(quiz: Quiz | null) {
    setEditingQuiz(quiz);
    setIsEditingQuiz(true);
  }

  function handleQuizEditorCancel() {
    setIsEditingQuiz(false);
    setEditingQuiz(null);
  }

  async function handleQuizEditorSave(quiz: Quiz, originalQuiz: Quiz | null) {
    try {
      const resolvedCategoryId =
        quiz.categoryId ??
        resolveCategoryIdFromPath(categories, quiz.category ?? '') ??
        null;

      const resolvedCategoryPath =
        normalizeCategoryPath(
          (resolvedCategoryId ? getCategoryPathById(categories, resolvedCategoryId) : null) ??
          quiz.category ?? ''
        );

      const quizToSave: Quiz = {
        ...quiz,
        categoryId: resolvedCategoryId ?? undefined,
        category: resolvedCategoryPath,
      };

      invalidateQuizFilesCache();
      const files = await readQuizFilesForSync();
      if (originalQuiz) await assertUnchangedQuiz(originalQuiz, files);
      const fileName = await saveQuizToStorage(files, quizToSave, originalQuiz, q => quizKey(q, categories), {
        exists: async path => {
          try { await Filesystem.stat({ path, directory: Directory.External }); return true; }
          catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
            const message = error instanceof Error ? error.message : '';
            if (code === 'OS-PLUG-FILE-0008' || message === 'Entry does not exist.') return false;
            throw error;
          }
        },
        write: async (path, data) => { await Filesystem.writeFile({ path, directory: Directory.External,
          encoding: Encoding.UTF8, data: JSON.stringify(data, null, 2), recursive: true }); },
        remove: async path => { await Filesystem.deleteFile({ path, directory: Directory.External }); },
      });
      invalidateQuizFilesCache();
      if (originalQuiz) moveQuizHistory(originalQuiz, quizToSave);
      invalidateQuizImageUsageCache();
      markBackupNeeded();

      const savedQuiz = { ...quizToSave, storagePath: fileName };

      const replaceInList = (list: Quiz[]) => {
        const withoutOld = originalQuiz
          ? list.filter((q) => quizKey(q, categories) !== quizKey(originalQuiz, categories))
          : list;

        return [...withoutOld, savedQuiz];
      };

      setQuizzes((prev) => replaceInList(prev));
      setAvailableQuizzes((prev) => replaceInList(prev));

      setIsEditingQuiz(false);
      setEditingQuiz(null);
      const moved = originalQuiz && getQuizCategoryId(originalQuiz, categories) !== resolvedCategoryId;
      showToast(moved ? 'Quiz moved' : originalQuiz ? 'Quiz updated' : 'Quiz created');
    } catch (err) {
      console.error('Failed to save quiz:', err);
      invalidateQuizFilesCache();
      throw err;
    }
  }

  async function handleQuizEditorDelete(quiz: Quiz) {
    const confirmDelete = window.confirm(`Delete "${quiz.quizName}"?`);
    if (!confirmDelete) return;

    try {
      const removedCount = await removeQuizFromStorage(quiz);
      if (removedCount === 0) {
        throw new Error(`The storage file for "${quiz.quizName}" could not be found.`);
      }
      invalidateQuizImageUsageCache();
      markBackupNeeded();
    } catch (e) {
      console.error('Could not delete quiz from storage:', e);
      alert('Could not delete this quiz from storage. It has not been removed from the list.');
      return;
    }

    setQuizzes((prev) => prev.filter((q) => quizKey(q, categories) !== quizKey(quiz, categories)));
    setAvailableQuizzes((prev) => prev.filter((q) => quizKey(q, categories) !== quizKey(quiz, categories)));
    setIsEditingQuiz(false);
    setEditingQuiz(null);
    showToast('Quiz deleted');
  }

  if (isPickingImage) {
    return (
      <ImagePage
        mode="picker"
        onPick={path => withLibraryWrite(() => handleImagePicked(path))}
        onCancel={handleImagePickCancel}
      />
    );
  }

  if (isEditingQuiz) {
    return (
      <QuizEditor
        categories={categories}
        initialQuiz={editingQuiz}
        defaultCategory={
          editingQuiz
            ? normalizeCategoryPath(
              editingQuiz.category ??
              (editingQuiz.categoryId
                ? getCategoryPathById(categories, editingQuiz.categoryId) ?? ''
                : categoryPath.join('/'))
            )
            : normalizeCategoryPath(categoryPath.join('/'))
        }
        externalBasePath={externalBasePath}
        onSave={(quiz, original) => withLibraryWrite(() => handleQuizEditorSave(quiz, original))}
        onDelete={editingQuiz ? quiz => withLibraryWrite(() => handleQuizEditorDelete(quiz)) : undefined}
        onCancel={handleQuizEditorCancel}
      />
    );
  }

  if (isPlayingQuiz) {
    return (
      <QuizPlayer
        quizzes={quizzesForPlayer}
        externalBasePath={externalBasePath}
        onExit={() => setIsPlayingQuiz(false)}
      />
    );
  }

  const categorySubtitle = categoryPath.length > 0 ? categoryPath.join('  /  ') : '';

  return (
    <div className="screen category-screen">
      <PageHeader
        title="Quiz"
        subtitle={categorySubtitle}
        onBack={categoryPath.length > 0 ? goBack : undefined}
        actions={!isSelectionMode ? (
          <>
            <button className="icon-button" onClick={() => void withLibraryWrite(createCategory)} aria-label="New category"><Icon name="folder" /><span className="desktop-action-label">New category</span></button>
            <button className="button-primary button-with-icon" onClick={() => openQuizEditor(null)}><Icon name="add" /> Quiz</button>
          </>
        ) : undefined}
      />

      {isSelectionMode ? (
        <div className="category-selection-toolbar">
          <button className="button-cancel" onClick={cancelSelection}>Cancel</button>
          <strong>{selectedCategoryIds.length} selected</strong>
          <button className="button-secondary" disabled={!selectedCategoryIds.length || isSavingCategories} onClick={() => void withLibraryWrite(toggleSelectedCategories)}>
            {isSavingCategories ? 'Saving…' : selectedAreDisabled ? 'Reactivate' : 'Deactivate'}
          </button>
          <button
            className={isDeselectMode ? 'button-secondary' : 'button-primary'}
            disabled={selectedCategoryIds.length === 0}
            onClick={isDeselectMode ? deselectQuizzesFromCategories : selectQuizzesFromCategories}
          >
            {isDeselectMode ? 'Remove quizzes' : 'Add quizzes'}
          </button>
          <button className="icon-button" disabled={selectedCategoryIds.length !== 1} onClick={renameCategory} aria-label="Rename"><Icon name="edit" /></button>
          <button className="icon-button" disabled={selectedCategoryIds.length !== 1} onClick={() => setIsPickingImage(true)} aria-label="Set image"><Icon name="images" /></button>
          <button className="icon-button button-danger" disabled={selectedCategoryIds.length === 0} onClick={() => void withLibraryWrite(deleteCategories)} aria-label="Delete"><Icon name="trash" /></button>
        </div>
      ) : (
        <div className="category-browse-toolbar">
          <button className="button-secondary" onClick={() => setIsSelectionMode(true)}>Select</button>
          <select value={sortOrder} onChange={(event) => setSortOrder(event.target.value as 'az' | 'za')} aria-label="Sort categories">
            <option value="az">A–Z</option>
            <option value="za">Z–A</option>
          </select>
        </div>
      )}

      <div className="category-content-scroll">
        {isLoadingData ? (
          <div className="loading-state" role="status" aria-live="polite">
            <span className="loading-spinner" aria-hidden="true" />
            <strong>Loading quizzes…</strong>
          </div>
        ) : currentCategories.length === 0 ? (
          <div className="empty-state"><strong>No categories here</strong></div>
        ) : (
        <GridList
          className="category-grid"
          items={currentCategories}
          getId={(cat) => cat.id}
          getTitle={(cat) => cat.Name}
          getSubtitle={(cat) => {
            const count = categoryQuizCounts.get(cat.id) ?? 0;
            return `${count} ${count === 1 ? 'quiz' : 'quizzes'}${excludedCategoryIds.has(cat.id) ? cat.disabled ? ' · Deactivated' : ' · Parent deactivated' : ''}`;
          }}
          isMuted={(cat) => excludedCategoryIds.has(cat.id)}
          isSelected={(cat) => selectedCategoryIds.includes(cat.id)}
          isConfirmed={(cat) => addedCategoryIds.includes(cat.id)}
          onItemClick={handleItemInteraction}
          onItemLongPress={handleLongPress}
          renderVisual={(category) =>
            category.ImageFile ? (
              <StoredImage
                className="thumbnail"
                path={category.ImageFile}
                externalBasePath={externalBasePath}
                fallbackName={category.Name}
                alt={category.Name}
              />
            ) : (
              <div className="placeholder-img"><Icon name="quiz" size={32} /></div>
            )
          }
        />
        )}

        {availableQuizzes.length > 0 && (
          <section className="selected-quizzes-section">
            <div className="selected-quizzes-heading">
              <div><strong>Selected quizzes</strong><span>{availableQuizzes.length} available</span></div>
              <button className="button-ghost" onClick={clearAllSelections}>Clear</button>
            </div>
          <GridList
            className="quiz-preview-grid"
            items={availableQuizzes}
            getId={(quiz) => quizKey(quiz, categories)}
            getTitle={(quiz) => quiz.quizName}
            getSubtitle={(quiz) => `Answered ${quizAnswerCounts[getQuizStatsKey(quiz)] ?? 0} times`}
            onItemClick={openQuizEditor}
            renderVisual={(quiz) =>
              quiz.questionImage ? (
                <StoredImage
                  className="thumbnail"
                  path={quiz.questionImage}
                  externalBasePath={externalBasePath}
                  fallbackName={quiz.quizName}
                  alt={quiz.quizName}
                />
              ) : (
                <div className="placeholder-img"><Icon name="quiz" size={32} /></div>
              )
            }
          />
          </section>
        )}
      </div>

      <div className="quiz-start-bar">
        <select
          value={quizPlayCount}
          onChange={(e) => setQuizPlayCount(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          disabled={availableQuizzes.length === 0}
          aria-label="Number of quizzes"
        >
          {[5, 10, 15, 20].filter((count) => count < availableQuizzes.length).map((count) => <option key={count} value={count}>{count}</option>)}
          <option value="all">All {availableQuizzes.length > 0 ? `(${availableQuizzes.length})` : ''}</option>
        </select>
        <button className={`shuffle-toggle ${randomizeQuizzes ? 'active' : ''}`} onClick={() => setRandomizeQuizzes((value) => !value)} aria-label="Smart shuffle" aria-pressed={randomizeQuizzes} disabled={availableQuizzes.length === 0}>
          <Icon name="shuffle" /> <span>Smart shuffle</span>
        </button>
        <button className="button-primary quiz-start-button" disabled={availableQuizzes.length === 0 || isLoadingQuizzes || isStartingQuiz} onClick={() => void startQuiz()}>
          {isLoadingQuizzes || isStartingQuiz ? <span className="loading-spinner quiz-start-spinner" aria-hidden="true" /> : <Icon name="play" />}
          {isLoadingQuizzes ? 'Loading quizzes…' : isStartingQuiz ? 'Preparing AI…' : 'Start'}
        </button>
      </div>
        <PromptModal
          open={renameModalOpen}
          message={'Enter a new name for this category:'}
          defaultValue={renameInitialValue}
          onConfirm={value => withLibraryWrite(() => performRenameCategory(value))}
        />
    </div>
  );
}
