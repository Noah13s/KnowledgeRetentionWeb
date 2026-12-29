import type { ImageSearchResult } from '../../lib/imageSearch';

export interface Category {
  id: string;
  /** Exclude this category and its descendants from quiz selection. */
  disabled?: boolean;
  Name: string;
  Description: string;
  ImageFile: string;
  quizFiles: string[];
  subCategories: Category[];
}

export interface Quiz {
  /** Permanent identity retained when a quiz changes name or category. */
  syncId?: string;
  /** Actual file used to load this quiz. Runtime-only; never written into quiz JSON. */
  storagePath?: string;
  quizName: string;
  questionType: string;
  question: string;
  questionImage: string;
  webSearch: string;
  questionImageMode?: 'saved' | 'random';
  /** Optional reviewed set; otherwise random mode searches the query. */
  webImagePool?: ImageSearchResult[];
  answerType: string;
  inputAnswer: string;
  inputAnswerMode?: 'auto' | 'single' | 'list';
  /** Authoritative elements for an explicitly configured list answer. */
  inputAnswerItems?: string[];
  /** Optional explanation displayed only after answering. */
  explanation?: string;
  category?: string;
  categoryId?: string;
  answers: unknown[];
}
