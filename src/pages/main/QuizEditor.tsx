import { useRef, useState } from 'react';
import ImagePage from './ImageLibrary';
import type { Category, Quiz } from './types';
import { getQuizCategoryOptions, resolveQuizCategory, quizCategoryChanged } from '../../lib/quizCategories';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import StoredImage from '../../components/StoredImage';
import WebImageSetup from '../../components/WebImageSetup';
import { normalizeImageResults } from '../../lib/imageSearch';
import { validateQuiz } from '../../lib/quizValidation';
import type { QuizValidationField } from '../../lib/quizValidation';
import { detectListAnswer, resolveInputAnswer, formatListAnswer } from '../../lib/answerInput';
import type { InputAnswerMode } from '../../lib/answerInput';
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
        const answer = a as Record<string, unknown>;
        return { text: typeof answer.text === 'string' ? answer.text : typeof answer.text === 'number' ? String(answer.text) : '',
            image: typeof answer.image === 'string' ? answer.image : '',
            correct: answer.correct === true || answer.correct === 1 || answer.correct === 'true',
            webSearch: typeof answer.webSearch === 'string' ? answer.webSearch : '' };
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
    const [inputAnswerMode, setInputAnswerMode] = useState<InputAnswerMode>(initialQuiz?.inputAnswerMode ?? 'auto');
    const [inputAnswerItems, setInputAnswerItems] = useState(() => {
        const initial = resolveInputAnswer(initialQuiz ?? undefined).items;
        return initial.length >= 2 ? initial : [initialQuiz?.inputAnswer ?? '', ''];
    });
    const [explanation, setExplanation] = useState(initialQuiz?.explanation ?? '');
    const [answers, setAnswers] = useState<QuizAnswer[]>(normalizeAnswers(initialQuiz?.answers ?? []));
    const [pickTarget, setPickTarget] = useState<PickTarget | null>(null);
    const categoryOptions = getQuizCategoryOptions(categories);
    const originalCategory = resolveQuizCategory(categoryOptions, initialQuiz, defaultCategory);
    const [destination, setDestination] = useState(originalCategory);
    const [isPickingCategory, setIsPickingCategory] = useState(false);
    const [categorySearch, setCategorySearch] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [hasSubmitted, setHasSubmitted] = useState(false);
    const formRef = useRef<HTMLDivElement>(null);
    const category = destination.path;
    const isMoving = !!initialQuiz && quizCategoryChanged(originalCategory, destination);
    const visibleCategories = categoryOptions.filter(option =>
        (option.id || !originalCategory.path) &&
        (option.path || 'Uncategorized').toLocaleLowerCase().includes(categorySearch.trim().toLocaleLowerCase())
    );
    const draft: Quiz = {
        quizName: quizName.trim(), questionType, question: question.trim(), questionImage,
        webSearch: webSearch.trim(), questionImageMode: imageMode,
        webImagePool: imagePool.length ? imagePool : undefined,
        answerType, inputAnswer: inputAnswerMode === 'list' ? formatListAnswer(inputAnswerItems) : inputAnswer.trim(), category,
        inputAnswerMode: answerType === 'Input' ? inputAnswerMode : undefined,
        inputAnswerItems: answerType === 'Input' && inputAnswerMode === 'list' ? inputAnswerItems.map(item => item.trim()) : undefined,
        explanation: explanation.trim() || undefined,
        categoryId: destination.id || undefined,
        answers: answerType === 'Input' ? [] : answers.map(answer => ({ ...answer,
            text: answer.text.trim(), webSearch: answer.webSearch?.trim() ?? '' })),
    };
    const issues = validateQuiz(draft);
    const errorFor = (field: QuizValidationField) => {
        if (!hasSubmitted) return '';
        const validation = issues.filter(issue => issue.field === field).map(issue => issue.message).join(' ');
        return validation || (field === 'quizName' && /already exists/i.test(saveError) ? saveError : '');
    };
    function renderError(field: QuizValidationField) {
        const message = errorFor(field);
        return message ? <p className="quiz-field-error" id={`quiz-error-${field}`}>{message}</p> : null;
    }
    function focusField(field: QuizValidationField) {
        const target = formRef.current?.querySelector<HTMLElement>(`[data-validation-field="${field}"]`);
        target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        target?.focus({ preventScroll: true });
    }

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
        setHasSubmitted(true); setSaveError('');
        if (issues.length) {
            window.requestAnimationFrame(() => focusField(issues[0].field));
            return;
        }
        setIsSaving(true); setSaveError('');
        try { await onSave(draft, initialQuiz); }
        catch (error) {
            const message = error instanceof Error ? error.message : 'Could not save this quiz.';
            setSaveError(message);
            if (/already exists/i.test(message)) window.requestAnimationFrame(() => focusField('quizName'));
        }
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
            <PageHeader title={initialQuiz ? 'Edit quiz' : 'New quiz'} onBack={isSaving ? undefined : onCancel} />
            <div className="quiz-editor-form" ref={formRef} onChangeCapture={() => setSaveError('')}>
                {hasSubmitted && !!issues.length && <div className="quiz-validation-summary" role="alert">
                    <strong>Fix {issues.length} {issues.length === 1 ? 'issue' : 'issues'} before {initialQuiz ? 'saving' : 'creating'} this quiz</strong>
                    <ul>{issues.map((issue, index) => <li key={index}><button onClick={() => focusField(issue.field)}>{issue.message}</button></li>)}</ul>
                </div>}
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
                    <label htmlFor="quiz-name">Quiz name</label>
                    <input id="quiz-name" data-validation-field="quizName" aria-invalid={!!errorFor('quizName')} aria-describedby={errorFor('quizName') ? 'quiz-error-quizName' : undefined}
                        style={{ width: "100%", boxSizing: "border-box" }} value={quizName} onChange={(e) => setQuizName(e.target.value)} />
                    {renderError('quizName')}
                </div>

                <div className="quiz-editor-field">
                    <label htmlFor="quiz-question-type">Question type</label>
                    <select id="quiz-question-type" data-validation-field="questionType" aria-invalid={!!errorFor('questionType')} style={{ width: "100%" }} value={questionType} onChange={(e) => setQuestionType(e.target.value)}>
                        {QUESTION_TYPES.map((type) => (
                            <option key={type} value={type}>{type}</option>
                        ))}
                    </select>
                    {renderError('questionType')}
                </div>

                <div className="quiz-editor-field quiz-editor-question">
                    <label htmlFor="quiz-question">Question</label>
                    <textarea
                        id="quiz-question" data-validation-field="question" aria-invalid={!!errorFor('question')} aria-describedby={errorFor('question') ? 'quiz-error-question' : undefined}
                        style={{ height: "15vh", width: "100%", boxSizing: "border-box", resize: "vertical" }}
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                    />
                    {renderError('question')}
                </div>

                {questionType === 'Question + Image' && (
                    <section className="quiz-editor-field quiz-editor-media" aria-label="Question image setup">
                        <h3>Question image</h3>
                        <label htmlFor="quiz-image-mode">Image shown when the quiz starts</label>
                        <select id="quiz-image-mode" data-validation-field="imageMode" aria-invalid={!!errorFor('imageMode')} value={imageMode} onChange={event => setImageMode(event.target.value as 'saved' | 'random')}>
                            <option value="saved">Saved image · swipe for other photos</option>
                            <option value="random">Random web photo each time</option>
                        </select>
                        {renderError('imageMode')}
                        <p className="quiz-image-setup-help">{imageMode === 'random'
                            ? 'A different view each attempt. For “What is this monument?”, search for the monument, then review the photos.'
                            : 'Start with a chosen image. Add a web query to browse more views while answering.'}</p>
                        <div className="quiz-editor-saved-image">
                            <button className="quiz-editor-image-picker" data-validation-field="questionImage" aria-invalid={!!errorFor('questionImage')} aria-describedby={errorFor('questionImage') ? 'quiz-error-questionImage' : undefined} aria-label={imageMode === 'random' ? 'Choose saved fallback image' : 'Choose saved question image'} onClick={() => setPickTarget('question')}>
                                {questionImage ? <StoredImage path={questionImage} externalBasePath={externalBasePath} fallbackName={quizName} alt="Saved question image" /> : <Icon name="images" size={32} />}
                            </button>
                            <div><strong>{imageMode === 'random' ? 'Fallback image (optional)' : 'Saved image'}</strong>
                                <p className="quiz-image-setup-help">{imageMode === 'random' ? 'Choose a library image to use when web photos cannot load.' : 'Choose from your image library or select a search result below.'}</p>
                                {/^https?:\/\//i.test(questionImage) && <p className="quiz-image-setup-help">This is a web photo. Choose a library image for offline access.</p>}
                                <button className="button-secondary" onClick={() => setPickTarget('question')}>Choose library image</button>
                                {questionImage && <button className="button-secondary" onClick={() => setQuestionImage('')}>Remove image</button>}
                            </div>
                        </div>
                        {renderError('questionImage')}
                        <WebImageSetup query={webSearch} onQueryChange={setWebSearch} random={imageMode === 'random'}
                            pool={imagePool} onPoolChange={setImagePool} onUseImage={setQuestionImage}
                            validationError={errorFor('webSearch')} validationField="webSearch" />
                    </section>
                )}

                <div className="quiz-editor-field">
                    <label htmlFor="quiz-answer-type">Answer type</label>
                    <select id="quiz-answer-type" data-validation-field="answerType" aria-invalid={!!errorFor('answerType')} style={{ width: "100%" }} value={answerType} onChange={(e) => setAnswerType(e.target.value)}>
                        {ANSWER_TYPES.map((type) => (
                            <option key={type} value={type}>{type}</option>
                        ))}
                    </select>
                    {renderError('answerType')}
                </div>

                {answerType === 'Input' && (
                    <div className="quiz-editor-field quiz-editor-answers quiz-editor-input-answer">
                        <label htmlFor="quiz-input-mode">Input layout</label>
                        <select id="quiz-input-mode" data-validation-field="inputAnswerMode" value={inputAnswerMode}
                            aria-invalid={!!errorFor('inputAnswerMode')}
                            onChange={event => {
                                const mode = event.target.value as InputAnswerMode;
                                if (mode === 'list' && inputAnswerMode !== 'list') {
                                    const parsed = detectListAnswer(inputAnswer, 'List the elements');
                                    setInputAnswerItems(parsed.length >= 2 ? parsed : [inputAnswer, '']);
                                } else if (inputAnswerMode === 'list') setInputAnswer(formatListAnswer(inputAnswerItems));
                                setInputAnswerMode(mode);
                            }}>
                            <option value="auto">Automatic</option>
                            <option value="single">Single answer</option>
                            <option value="list">List of elements</option>
                        </select>
                        {renderError('inputAnswerMode')}
                        {inputAnswerMode === 'list' ? <>
                            <div data-validation-field="inputAnswer" tabIndex={-1}>{renderError('inputAnswer')}</div>
                            {inputAnswerItems.map((item, index) => <div className="quiz-editor-list-item" key={index}>
                                <label htmlFor={`quiz-reference-item-${index}`}>Expected element {index + 1}</label>
                                <div className="quiz-editor-list-row">
                                    <input id={`quiz-reference-item-${index}`} data-validation-field={`inputAnswerItem-${index}`}
                                        value={item} autoCapitalize="none" aria-invalid={!!errorFor(`inputAnswerItem-${index}`)}
                                        aria-describedby={errorFor(`inputAnswerItem-${index}`) ? `quiz-error-inputAnswerItem-${index}` : undefined}
                                        onChange={event => setInputAnswerItems(previous => previous.map((value, itemIndex) => itemIndex === index ? event.target.value : value))} />
                                    <button type="button" className="icon-button" aria-label={`Remove expected element ${index + 1}`}
                                        onClick={() => setInputAnswerItems(previous => previous.filter((_, itemIndex) => itemIndex !== index))}><Icon name="trash" size={17} /></button>
                                </div>
                                {renderError(`inputAnswerItem-${index}`)}
                            </div>)}
                            <button type="button" onClick={() => setInputAnswerItems(previous => [...previous, ''])}>Add expected element</button>
                        </> : <>
                        <label htmlFor="quiz-correct-answer">Correct answer</label>
                        <textarea
                            id="quiz-correct-answer" data-validation-field="inputAnswer" autoCapitalize="none" aria-invalid={!!errorFor('inputAnswer')} aria-describedby={errorFor('inputAnswer') ? 'quiz-error-inputAnswer' : undefined}
                            style={{ width: "100%", boxSizing: "border-box" }}
                            value={inputAnswer}
                            onChange={(e) => setInputAnswer(e.target.value)}
                            placeholder="Correct answer"
                        />
                        {renderError('inputAnswer')}
                        {inputAnswerMode === 'auto' && detectListAnswer(inputAnswer, question).length >= 2 &&
                            <small className="quiz-editor-input-help">{detectListAnswer(inputAnswer, question).length} answer fields</small>}
                        </>}
                    </div>
                )}

                {answerType === 'Text select' && (
                    <div className="quiz-editor-field quiz-editor-answers" data-validation-field="answers" tabIndex={-1}>
                        <div data-validation-field="correctAnswer" tabIndex={-1}>{renderError('answers')}{renderError('correctAnswer')}</div>
                        {answers.map((answer, index) => (
                            <div className="quiz-editor-choice" key={index}>
                            <div className="quiz-editor-answer-row">
                                <input
                                    aria-label={`Mark answer ${index + 1} as correct`} aria-invalid={!!errorFor('correctAnswer')}
                                    type="radio"
                                    name="correctAnswer"
                                    checked={answer.correct}
                                    onChange={() => handleAnswerCorrectChange(index)}
                                />
                                <input
                                    aria-label={`Answer ${index + 1}`} data-validation-field={`answer-${index}-text`} autoCapitalize="none" aria-invalid={!!errorFor(`answer-${index}-text`)} aria-describedby={errorFor(`answer-${index}-text`) ? `quiz-error-answer-${index}-text` : undefined}
                                    style={{ flex: 1, minWidth: 0 }}
                                    value={answer.text}
                                    onChange={(e) => handleAnswerTextChange(index, e.target.value)}
                                    placeholder="Answer text"
                                />
                                <button onClick={() => handleRemoveAnswer(index)}>Remove</button>
                            </div>
                            {renderError(`answer-${index}-text`)}
                            </div>
                        ))}
                    </div>
                )}

                {answerType === 'Image select' && (
                    <div className="quiz-editor-field quiz-editor-answers" data-validation-field="answers" tabIndex={-1}>
                        <div data-validation-field="correctAnswer" tabIndex={-1}>{renderError('answers')}{renderError('correctAnswer')}</div>
                        {answers.map((answer, index) => (
                            <div className="quiz-editor-image-answer" key={index}>
                            <div className="quiz-editor-answer-row">
                                <input
                                    aria-label={`Mark answer ${index + 1} as correct`} aria-invalid={!!errorFor('correctAnswer')}
                                    type="radio"
                                    name="correctAnswer"
                                    checked={answer.correct}
                                    onChange={() => handleAnswerCorrectChange(index)}
                                />
                                <button
                                    className="quiz-editor-answer-image"
                                    aria-label={`Choose image for answer ${index + 1}`} data-validation-field={`answer-${index}-image`} aria-invalid={!!errorFor(`answer-${index}-image`)} aria-describedby={errorFor(`answer-${index}-image`) ? `quiz-error-answer-${index}-image` : undefined}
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
                                        padding: 0,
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
                                </button>
                                <input
                                    aria-label={`Label for answer ${index + 1}`} autoCapitalize="none"
                                    style={{ flex: 1, minWidth: 0 }}
                                    value={answer.text}
                                    onChange={(e) => handleAnswerTextChange(index, e.target.value)}
                                    placeholder="Answer label"
                                />
                                <button onClick={() => handleRemoveAnswer(index)}>Remove</button>
                            </div>
                            {renderError(`answer-${index}-image`)}
                            <WebImageSetup query={answer.webSearch ?? ''}
                                onQueryChange={value => setAnswers(previous => previous.map((item, i) => i === index ? { ...item, webSearch: value } : item))}
                                onUseImage={image => setAnswers(previous => previous.map((item, i) => i === index ? { ...item, image } : item))}
                                validationError={errorFor(`answer-${index}-webSearch`)} validationField={`answer-${index}-webSearch`} />
                            </div>
                        ))}
                    </div>
                )}

                <div>
                    <label htmlFor="quiz-explanation">Explanation (optional)</label>
                    <textarea id="quiz-explanation" value={explanation} onChange={event => setExplanation(event.target.value)}
                        placeholder="Explain the answer or a common confusion. Shown after answering." />
                </div>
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
