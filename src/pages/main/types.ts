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
  /** Actual file used to load this quiz. Runtime-only; never written into quiz JSON. */
  storagePath?: string;
  quizName: string;
  questionType: string;
  question: string;
  questionImage: string;
  webSearch: string;
  answerType: string;
  inputAnswer: string;
  category?: string;
  categoryId?: string;
  answers: unknown[];
}
