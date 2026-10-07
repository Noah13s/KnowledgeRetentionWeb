import { useState } from 'react';
import ImagePage from './ImageLibrary';
import type { Category, Quiz } from './types';
import { getQuizCategoryOptions, resolveQuizCategory, quizCategoryChanged } from '../../lib/quizCategories';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import StoredImage from '../../components/StoredImage';
import WebImageSetup from '../../components/WebImageSetup';
import { normalizeImageResults } from '../../lib/imageSearch';
import './QuizEditor.css';

interface QuizAnswer {
    text: string;
    image: string;
    correct: boolean;
    webSearch?: string;
}

interface QuizEditorProps {
    categories: Category[];
    initialQuiz?: Quiz | null;
    defaultCategory: string;
    externalBasePath: string;
    onSave: (quiz: Quiz, originalQuiz: Quiz | null) => Promise<void>;
    onDelete?: (quiz: Quiz) => void;
    onCancel: () => void;
}

const QUESTION_TYPES = ['Question', 'Question + Image'];
const ANSWER_TYPES = ['Text select', 'Input', 'Image select'];

function normalizeAnswers(raw: unknown): QuizAnswer[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((a) => {
        if (typeof a === 'string') return { text: a, image: '', correct: false };
        if (!a || typeof a !== 'object') return { text: '', image: '', correct: false };
        const answer = a as Partial<QuizAnswer>;
        return { text: answer.text ?? '', image: answer.image ?? '', correct: !!answer.correct, webSearch: answer.webSearch ?? '' };
    });
}

// Target of an in-progress image pick: the question image, or one answer's image by index.
type PickTarget = 'question' | number;

export default function QuizPage({ initialQuiz = null, categories, defaultCategory, externalBasePath, onSave, onDelete, onCancel }: QuizEditorProps) {
    const [quizName, setQuizName] = useState(initialQuiz?.quizName ?? '');
    const [questionType, setQuestionType] = useState(initialQuiz?.questionType ?? QUESTION_TYPES[0]);
    const [question, setQuestion] = useState(initialQuiz?.question ?? '');
    const [questionImage, setQuestionImage] = useState(initialQuiz?.questionImage ?? '');
    const [webSearch, setWebSearch] = useState(initialQuiz?.webSearch ?? '');
    const [imageMode, setImageMode] = useState<'saved' | 'random'>(initialQuiz?.questionImageMode ?? 'saved');
    const [imagePool, setImagePool] = useState(() => normalizeImageResults(initialQuiz?.webImagePool));
    const [answerType, setAnswerType] = useState(initialQuiz?.answerType ?? ANSWER_TYPES[0]);
    const [inputAnswer, setInputAnswer] = useState(initialQuiz?.inputAnswer ?? '');
    const [answers, setAnswers] = useState<QuizAnswer[]>(normalizeAnswers(initialQuiz?.answers ?? []));
    const [pickTarget, setPickTarget] = useState<PickTarget | null>(null);
    const categoryOptions = getQuizCategoryOptions(categories);
    const originalCategory = resolveQuizCategory(categoryOptions, initialQuiz, defaultCategory);
    const [destination, setDestination] = useState(originalCategory);
    const [isPickingCategory, setIsPickingCategory] = useState(false);
    const [categorySearch, setCategorySearch] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const category = destination.path;
    const isMoving = !!initialQuiz && quizCategoryChanged(originalCategory, destination);
    const visibleCategories = categoryOptions.filter(option =>
        (option.id || !originalCategory.path) &&
        (option.path || 'Uncategorized').toLocaleLowerCase().includes(categorySearch.trim().toLocaleLowerCase())
    );

    function handleClearAnswers() {
        setAnswers([]);
    }

    function handleAddAnswer() {
        setAnswers((prev) => [...prev, { text: '', image: '', correct: false }]);
    }

    function handleAnswerTextChange(index: number, value: string) {
        setAnswers((prev) => prev.map((a, i) => (i === index ? { ...a, text: value } : a)));
    }

    function handleAnswerCorrectChange(index: number) {
        setAnswers((prev) => prev.map((a, i) => ({ ...a, correct: i === index })));
    }

    function handleRemoveAnswer(index: number) {
        setAnswers((prev) => prev.filter((_, i) => i !== index));
    }

    function handlePickImageResult(path: string) {
        if (pickTarget === 'question') {
            setQuestionImage(path);
        } else if (typeof pickTarget === 'number') {
            const index = pickTarget;
            setAnswers((prev) => prev.map((a, i) => (i === index ? { ...a, image: path } : a)));
        }
        setPickTarget(null);
    }

    async function handleSubmit() {
        if (isSaving) return;
        if (!quizName.trim()) {
            alert('Please enter a quiz name.');
            return;
        }
        if (questionType === 'Question + Image' && imageMode === 'random' && !webSearch.trim() && !imagePool.length) {
            setSaveError('Enter a web image search query or select reviewed photos before saving.'); return;
        }
        const quiz: Quiz = {
            quizName: quizName.trim(),
            questionType,
            question,
            questionImage,
            webSearch: webSearch.trim(),
            questionImageMode: imageMode,
            webImagePool: imagePool.length ? imagePool : undefined,
            answerType,
            inputAnswer,
            category,
            categoryId: destination.id || undefined,
            answers: answerType === 'Input' ? [] : answers,
        };
        setIsSaving(true); setSaveError('');
        try { await onSave(quiz, initialQuiz); }
        catch (error) { setSaveError(error instanceof Error ? error.message : 'Could not save this quiz.'); }
        finally { setIsSaving(false); }
    }

    function handleDelete() {
        if (initialQuiz && onDelete) {
            onDelete(initialQuiz);
        }
    }

    if (pickTarget !== null) {
        return (
            <ImagePage
                mode="picker"
                onPick={handlePickImageResult}
                onCancel={() => setPickTarget(null)}
            />
        );
    }

    return (
        <div className="screen quiz-editor-screen">
            <PageHeader title={initialQuiz ? 'Edit quiz' : 'New quiz'} subtitle={initialQuiz ? 'Edit details or move to another category' : 'Create a quiz in the selected category'} onBack={isSaving ? undefined : onCancel} />
            <div className="quiz-editor-form">
                <section className="quiz-editor-field quiz-editor-category" aria-label="Quiz category">
                    <div className="quiz-category-heading">
                        <h3>{isMoving ? 'Move to category' : 'Category'}</h3>
                        <button className="button-secondary button-with-icon" disabled={isSaving} aria-expanded={isPickingCategory} aria-controls="quiz-category-picker" onClick={() => setIsPickingCategory(value => !value)}>
                            <Icon name="folder" /> {isPickingCategory ? 'Close picker' : 'Change category'}
                        </button>
                    </div>
                    <ol className="quiz-category-breadcrumb" aria-label="Full category path">
                        {(category ? category.split('/') : ['Uncategorized']).map((segment, index, segments) => (
                            <li key={index} aria-current={index === segments.length - 1 ? 'location' : undefined}>{segment}</li>
                        ))}
                    </ol>
                    {destination.disabled && <p className="quiz-category-notice">This category is deactivated. The quiz will be stored here but excluded from quiz selections.</p>}
                    {isMoving && <p className="quiz-category-notice">Currently in <strong>{originalCategory.path || 'Uncategorized'}</strong>. The quiz moves when you save.</p>}
                    {isPickingCategory && <div className="quiz-category-picker" id="quiz-category-picker">
                        <label htmlFor="quiz-category-search">Find a category</label>
                        <input id="quiz-category-search" type="search" autoCapitalize="none" value={categorySearch} onChange={event => setCategorySearch(event.target.value)} placeholder="Search the full category path" />
                        <div className="quiz-category-options" aria-label="Available categories">
                            {visibleCategories.map(option => {
                                const selected = option.id === destination.id && option.path === destination.path;
                                const segments = option.path.split('/');
                                return <button key={option.id} className={`quiz-category-option ${selected ? 'selected' : ''}`} aria-pressed={selected} disabled={isSaving} onClick={() => { setDestination(option); setIsPickingCategory(false); setCategorySearch(''); setSaveError(''); }}>
                                    <span className="quiz-category-option-copy"><strong>{segments.at(-1) || 'Uncategorized'}</strong><small>{segments.length > 1 ? segments.slice(0, -1).join(' › ') : option.path ? 'Top-level category' : 'Root · no category'}{option.disabled ? ' · Deactivated' : ''}</small></span>
                                    {selected && <Icon name="check" />}
                                </button>;
                            })}
                            {!visibleCategories.length && <p className="quiz-category-notice">No matching categories.</p>}
                        </div>
                    </div>}
                </section>
                <div className="quiz-editor-field">
                    <h3 style={{ margin: "0 0 4px" }}>Quiz name</h3>
                    <input style={{ width: "100%", boxSizing: "border-box" }} value={quizName} onChange={(e) => setQuizName(e.target.value)} />
                </div>

                <div className="quiz-editor-field">
                    <h3 style={{ margin: "0 0 4px" }}>Question type</h3>
                    <select style={{ width: "100%" }} value={questionType} onChange={(e) => setQuestionType(e.target.value)}>
                        {QUESTION_TYPES.map((type) => (
                            <option key={type} value={type}>{type}</option>
                        ))}
                    </select>
                </div>

                <div className="quiz-editor-field quiz-editor-question">
                    <h3>Question</h3>
                    <textarea
                        style={{ height: "15vh", width: "100%", boxSizing: "border-box", resize: "vertical" }}
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                    />
                </div>

                {questionType === 'Question + Image' && (
                    <section className="quiz-editor-field quiz-editor-media" aria-label="Question image setup">
                        <h3>Question image</h3>
                        <label htmlFor="quiz-image-mode">Image shown when the quiz starts</label>
                        <select id="quiz-image-mode" value={imageMode} onChange={event => setImageMode(event.target.value as 'saved' | 'random')}>
                            <option value="saved">Saved image · swipe for other photos</option>
                            <option value="random">Random web photo each time</option>
                        </select>
                        <p className="quiz-image-setup-help">{imageMode === 'random'
                            ? 'A different view each attempt. For “What is this monument?”, search for the monument, then review the photos.'
                            : 'Start with a chosen image. Add a web query to browse more views while answering.'}</p>
                        <div className="quiz-editor-saved-image">
                            <button className="quiz-editor-image-picker" aria-label={imageMode === 'random' ? 'Choose saved fallback image' : 'Choose saved question image'} onClick={() => setPickTarget('question')}>
                                {questionImage ? <StoredImage path={questionImage} externalBasePath={externalBasePath} fallbackName={quizName} alt="Saved question image" /> : <Icon name="images" size={32} />}
                            </button>
                            <div><strong>{imageMode === 'random' ? 'Fallback image (optional)' : 'Saved image'}</strong>
                                <p className="quiz-image-setup-help">{imageMode === 'random' ? 'Choose a library image to use when web photos cannot load.' : 'Choose from your image library or select a search result below.'}</p>
                                {/^https?:\/\//i.test(questionImage) && <p className="quiz-image-setup-help">This is a web photo. Choose a library image for offline access.</p>}
                                <button className="button-secondary" onClick={() => setPickTarget('question')}>Choose library image</button>
                                {questionImage && <button className="button-secondary" onClick={() => setQuestionImage('')}>Remove image</button>}
                            </div>
                        </div>
                        <WebImageSetup query={webSearch} onQueryChange={setWebSearch} random={imageMode === 'random'}
                            pool={imagePool} onPoolChange={setImagePool} onUseImage={setQuestionImage} />
                    </section>
                )}

                <div className="quiz-editor-field">
                    <h3 style={{ margin: "0 0 4px" }}>Answer type</h3>
                    <select style={{ width: "100%" }} value={answerType} onChange={(e) => setAnswerType(e.target.value)}>
                        {ANSWER_TYPES.map((type) => (
                            <option key={type} value={type}>{type}</option>
                        ))}
                    </select>
                </div>

                {answerType === 'Input' && (
                    <div className="quiz-editor-field quiz-editor-answers quiz-editor-input-answer">
                        <input
                            style={{ width: "100%", boxSizing: "border-box" }}
                            type="text"
                            value={inputAnswer}
                            onChange={(e) => setInputAnswer(e.target.value)}
                            placeholder="Correct answer"
                        />
                        <small className="quiz-editor-input-help">The answer keyboard is selected automatically for text, numbers, and dates.</small>
                    </div>
                )}

                {answerType === 'Text select' && (
                    <div className="quiz-editor-field quiz-editor-answers">
                        {answers.map((answer, index) => (
                            <div className="quiz-editor-answer-row" key={index}>
                                <input
                                    type="radio"
                                    name="correctAnswer"
                                    checked={answer.correct}
                                    onChange={() => handleAnswerCorrectChange(index)}
                                />
                                <input
                                    style={{ flex: 1, minWidth: 0 }}
                                    value={answer.text}
                                    onChange={(e) => handleAnswerTextChange(index, e.target.value)}
                                    placeholder="Answer text"
                                />
                                <button onClick={() => handleRemoveAnswer(index)}>Remove</button>
                            </div>
                        ))}
                    </div>
                )}

                {answerType === 'Image select' && (
                    <div className="quiz-editor-field quiz-editor-answers">
                        {answers.map((answer, index) => (
                            <div className="quiz-editor-image-answer" key={index}>
                            <div className="quiz-editor-answer-row">
                                <input
                                    type="radio"
                                    name="correctAnswer"
                                    checked={answer.correct}
                                    onChange={() => handleAnswerCorrectChange(index)}
                                />
                                <div
                                    className="quiz-editor-answer-image"
                                    onClick={() => setPickTarget(index)}
                                    style={{
                                        width: "60px",
                                        height: "60px",
                                        flexShrink: 0,
                                        border: "1px solid #ccc",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        cursor: "pointer",
                                        overflow: "hidden",
                                    }}
                                >
                                    {answer.image ? (
                                        <StoredImage
                                            path={answer.image}
                                            externalBasePath={externalBasePath}
                                            fallbackName={answer.text}
                                            alt="Answer"
                                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                                        />
                                    ) : (
                                        <span style={{ color: "white", opacity: 0.7, fontSize: "10px", textAlign: "center" }}>Tap for image</span>
                                    )}
                                </div>
                                <input
                                    style={{ flex: 1, minWidth: 0 }}
                                    value={answer.text}
                                    onChange={(e) => handleAnswerTextChange(index, e.target.value)}
                                    placeholder="Answer label"
                                />
                                <button onClick={() => handleRemoveAnswer(index)}>Remove</button>
                            </div>
                            <WebImageSetup query={answer.webSearch ?? ''}
                                onQueryChange={value => setAnswers(previous => previous.map((item, i) => i === index ? { ...item, webSearch: value } : item))}
                                onUseImage={image => setAnswers(previous => previous.map((item, i) => i === index ? { ...item, image } : item))} />
                            </div>
                        ))}
                    </div>
                )}

                {answerType !== 'Input' && (
                    <div className="quiz-editor-answer-controls">
                        <button onClick={handleClearAnswers}>Clear answers</button>
                        <button onClick={handleAddAnswer}>Add answer</button>
                    </div>
                )}

                {saveError && <div className="quiz-editor-save-error" role="alert">{saveError}</div>}
            </div>

            <div className="quiz-editor-actions">
                {initialQuiz && onDelete && (
                    <button className="button-danger button-with-icon" disabled={isSaving} onClick={handleDelete}>
                        <Icon name="trash" /> Delete
                    </button>
                )}
                <button className="button-primary" disabled={isSaving} onClick={() => void handleSubmit()}>
                    {isSaving ? 'Saving…' : isMoving ? 'Save & move' : initialQuiz ? 'Save' : 'Create'}
                </button>
            </div>
        </div>
    );
}
