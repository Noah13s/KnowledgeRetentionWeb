import { useRef, useState, useEffect } from 'react';
import { judgeAnswerWithLlm, prepareGraderForQuestion, getLlmRuntime } from '../../lib/localLlm';
import { recordQuizCompleted } from '../../lib/quizReminders';
import type { Quiz } from './types';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import StoredImage from '../../components/StoredImage';
import { searchImages } from '../../lib/imageSearch';
import type { ImageSearchResult } from '../../lib/imageSearch';
import {
    getRememberedGrade,
    getQuizGradingExamples,
    overrideQuizAttempt,
    recordQuizAttempt,
} from '../../lib/quizStats';
import type { AttemptSource } from '../../lib/quizStats';
import { inferAnswerInputKind } from '../../lib/answerInput';
import { playSound } from '../../lib/sounds';
import './QuizPlayer.css';


interface QuizAnswer {
    text: string;
    image: string;
    correct: boolean;
}

interface QuizPlayerProps {
    quizzes: Quiz[];
    externalBasePath: string;
    onExit: () => void;
}

function normalizeAnswers(raw: unknown): QuizAnswer[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((a) => {
        if (typeof a === 'string') return { text: a, image: '', correct: false };
        if (!a || typeof a !== 'object') return { text: '', image: '', correct: false };
        const answer = a as Partial<QuizAnswer>;
        return { text: answer.text ?? '', image: answer.image ?? '', correct: !!answer.correct };
    });
}

// Per-image swipe-browse state, purely for viewing extra reference pictures.
// index -1 means "showing the quiz's actual image"; index 0..N-1 means
// "showing candidates[index]" (a DuckDuckGo result, shown as a clue, never saved).
interface ImageBrowseState {
    candidates: ImageSearchResult[];
    index: number;
    loading: boolean;
    error: string | null;
}

const EMPTY_BROWSE_STATE: ImageBrowseState = { candidates: [], index: -1, loading: false, error: null };
const SWIPE_THRESHOLD_PX = 40;

// Target of an image slot: the question image, or one answer's image by index.
type ImageTarget = 'question' | number;

function targetKey(target: ImageTarget): string {
    return target === 'question' ? 'question' : `answer-${target}`;
}

function waitForUiPaint(): Promise<void> {
    return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

export default function QuizPlayer({ quizzes, externalBasePath, onExit }: QuizPlayerProps) {
    const [currentIndex, setCurrentIndex] = useState(0);
    const [selectedAnswerIndex, setSelectedAnswerIndex] = useState<number | null>(null);
    const [inputValue, setInputValue] = useState('');
    const [correctCount, setCorrectCount] = useState(0);
    const [isFinished, setIsFinished] = useState(false);
    const [isJudging, setIsJudging] = useState(false);
    const [isJudgingSlow, setIsJudgingSlow] = useState(false);
    const [gradingFailed, setGradingFailed] = useState(false);
    const [showResult, setShowResult] = useState(false);
    const [lastAnswerCorrect, setLastAnswerCorrect] = useState(false);
    const [showingAnswer, setShowingAnswer] = useState(false);
    const [revealedCorrectIndex, setRevealedCorrectIndex] = useState<number | null>(null);

    const [imageBrowse, setImageBrowse] = useState<Record<string, ImageBrowseState>>({});
    const dragStartXRef = useRef<number | null>(null);
    const recordedQuizIndexesRef = useRef<Set<number>>(new Set());
    const slowFeedbackTimerRef = useRef<number | null>(null);
    const currentAttemptIdRef = useRef<string | null>(null);

    const currentQuiz = quizzes[currentIndex];
    const answers = normalizeAnswers(currentQuiz?.answers ?? []);
    const searchQuery = currentQuiz?.webSearch?.trim() ?? '';
    const answerInputKind = inferAnswerInputKind(currentQuiz?.inputAnswer);

    useEffect(() => {
        return () => {
            if (slowFeedbackTimerRef.current !== null) window.clearTimeout(slowFeedbackTimerRef.current);
        };
    }, []);

    useEffect(() => {
        if (currentQuiz?.answerType !== 'Input' || !currentQuiz.inputAnswer?.trim()) return;
        void prepareGraderForQuestion(currentQuiz.question, currentQuiz.inputAnswer, getQuizGradingExamples(currentQuiz));
    }, [currentQuiz?.answerType, currentQuiz?.inputAnswer, currentQuiz?.question]);

    function resetForNextQuestion() {
        setSelectedAnswerIndex(null);
        setInputValue('');
        setShowingAnswer(false);
        setRevealedCorrectIndex(null);
        currentAttemptIdRef.current = null;
        setGradingFailed(false);
    }

    function isConfirmEnabled() {
        if (!currentQuiz) return false;
        if (currentQuiz.answerType === 'Input') {
            return inputValue.trim() !== '';
        }
        return selectedAnswerIndex !== null;
    }

    async function handleConfirm() {
        if (!currentQuiz || !isConfirmEnabled() || isJudging) return;
        setGradingFailed(false);

        let isCorrect = false;
        let source: AttemptSource = 'choice';
        let response = '';
        if (currentQuiz.answerType === 'Input') {
            response = inputValue.trim();
            const rememberedGrade = getRememberedGrade(currentQuiz, response);
            if (rememberedGrade !== null) {
                isCorrect = rememberedGrade;
                source = 'remembered';
            } else {
                source = 'ai';
                setIsJudging(true);
                setIsJudgingSlow(false);
                slowFeedbackTimerRef.current = window.setTimeout(() => setIsJudgingSlow(true), 3500);
                // Yield once so the acknowledgement is painted before native model work starts.
                await waitForUiPaint();
                try {
                    isCorrect = await judgeAnswerWithLlm(
                        currentQuiz.question,
                        currentQuiz.inputAnswer ?? '',
                        response,
                        getQuizGradingExamples(currentQuiz)
                    );
                } catch (e) {
                    console.error('AI judging failed:', e);
                    setGradingFailed(true);
                    playSound('error');
                    return;
                } finally {
                    if (slowFeedbackTimerRef.current !== null) window.clearTimeout(slowFeedbackTimerRef.current);
                    slowFeedbackTimerRef.current = null;
                    setIsJudging(false);
                    setIsJudgingSlow(false);
                }
            }
        } else if (selectedAnswerIndex !== null) {
            isCorrect = !!answers[selectedAnswerIndex]?.correct;
            response = answers[selectedAnswerIndex]?.text || `Choice ${selectedAnswerIndex + 1}`;
        }

        currentAttemptIdRef.current = recordQuizAttempt(currentQuiz, isCorrect, source, response);
        if (isCorrect) {
            setCorrectCount((prev) => prev + 1);
        }
        setLastAnswerCorrect(isCorrect);
        playSound(isCorrect ? 'correct' : 'wrong');
        setShowingAnswer(false);
        setShowResult(true);
    }

    function handleManualGrade(correct: boolean) {
        if (!currentQuiz) return;
        currentAttemptIdRef.current = recordQuizAttempt(currentQuiz, correct, 'manual', inputValue);
        if (correct) setCorrectCount((prev) => prev + 1);
        setLastAnswerCorrect(correct);
        playSound(correct ? 'correct' : 'wrong');
        setShowingAnswer(false);
        setGradingFailed(false);
        setShowResult(true);
    }

    function handleShowAnswer() {
        if (!currentQuiz || isJudging) return;
        const correctIndex = answers.findIndex((answer) => answer.correct);
        if (correctIndex !== -1 && currentQuiz.answerType !== 'Input') {
            setRevealedCorrectIndex(correctIndex);
        }
        setLastAnswerCorrect(false);
        setShowingAnswer(true);
        setShowResult(true);
        const response = currentQuiz.answerType === 'Input'
            ? inputValue.trim()
            : selectedAnswerIndex !== null
                ? answers[selectedAnswerIndex]?.text || `Choice ${selectedAnswerIndex + 1}`
                : '';
        currentAttemptIdRef.current = recordQuizAttempt(currentQuiz, false, 'revealed', response);
    }

    function handleOverrideResult() {
        const correctedResult = !lastAnswerCorrect;
        setCorrectCount((prev) => Math.max(0, prev + (correctedResult ? 1 : -1)));
        setLastAnswerCorrect(correctedResult);
        playSound(correctedResult ? 'correct' : 'wrong');
        if (currentAttemptIdRef.current) {
            overrideQuizAttempt(currentAttemptIdRef.current, currentQuiz, inputValue, correctedResult);
        }
    }

    function handleNext() {
        setShowResult(false);
        if (!recordedQuizIndexesRef.current.has(currentIndex)) {
            recordedQuizIndexesRef.current.add(currentIndex);
            void recordQuizCompleted();
        }
        if (currentIndex + 1 >= quizzes.length) {
            setIsFinished(true);
            playSound('complete');
        } else {
            setImageBrowse({});
            setCurrentIndex((prev) => prev + 1);
            resetForNextQuestion();
        }
    }

    function getBrowseState(key: string): ImageBrowseState {
        return imageBrowse[key] ?? EMPTY_BROWSE_STATE;
    }

    function updateBrowseState(key: string, updater: (prev: ImageBrowseState) => ImageBrowseState) {
        setImageBrowse((prevMap) => ({
            ...prevMap,
            [key]: updater(prevMap[key] ?? EMPTY_BROWSE_STATE),
        }));
    }

    async function handleSwipe(key: string, direction: 'next' | 'prev') {
        if (!searchQuery) return;
        const current = getBrowseState(key);
        if (current.loading) return;

        if (current.candidates.length === 0) {
            updateBrowseState(key, (prev) => ({ ...prev, loading: true, error: null }));
            try {
                const results = await searchImages(searchQuery);
                updateBrowseState(key, (prev) => ({
                    ...prev,
                    candidates: results,
                    index: results.length > 0 ? 0 : -1,
                    loading: false,
                    error: results.length === 0 ? 'No extra pictures found.' : null,
                }));
            } catch (e) {
                console.error('Image search failed:', e);
                updateBrowseState(key, (prev) => ({ ...prev, loading: false, error: 'Search failed. Check your connection.' }));
            }
            return;
        }

        updateBrowseState(key, (prev) => {
            let newIndex = prev.index + (direction === 'next' ? 1 : -1);
            if (newIndex < -1) newIndex = prev.candidates.length - 1;
            if (newIndex > prev.candidates.length - 1) newIndex = -1;
            return { ...prev, index: newIndex };
        });
    }

    function getEventX(e: React.TouchEvent | React.MouseEvent): number {
        if ('changedTouches' in e && e.changedTouches.length > 0) {
            return e.changedTouches[0].clientX;
        }
        return (e as React.MouseEvent).clientX;
    }

    function handleDragStart(e: React.TouchEvent | React.MouseEvent) {
        if (!searchQuery) return;
        dragStartXRef.current = getEventX(e);
    }

    function handleDragEnd(e: React.TouchEvent | React.MouseEvent, key: string) {
        if (!searchQuery || dragStartXRef.current === null) return;
        const delta = getEventX(e) - dragStartXRef.current;
        dragStartXRef.current = null;
        if (Math.abs(delta) < SWIPE_THRESHOLD_PX) return;
        void handleSwipe(key, delta < 0 ? 'next' : 'prev');
    }

    function renderImageOverlay(target: ImageTarget) {
        const key = targetKey(target);
        const state = getBrowseState(key);
        const browsingCandidate = state.index !== -1 && state.candidates[state.index];

        return (
            <>
                {state.loading && <div style={overlayCenterStyle}>Searching…</div>}
                {!state.loading && state.error && <div style={overlayCenterStyle}>{state.error}</div>}
                {browsingCandidate && !state.loading && (
                    <div style={{ position: "absolute", bottom: "4px", left: 0, right: 0, textAlign: "center" }}>
                        <span style={{ fontSize: "11px", color: "white", background: "rgba(0,0,0,0.6)", padding: "2px 6px", borderRadius: "4px" }}>
                            Extra picture {state.index + 1} / {state.candidates.length}
                        </span>
                    </div>
                )}
                {searchQuery && !state.loading && !browsingCandidate && !state.error && (
                    <div style={{ position: "absolute", bottom: "4px", left: 0, right: 0, textAlign: "center", fontSize: "11px", color: "rgba(255,255,255,0.7)" }}>
                        ↔ Swipe to see more pictures
                    </div>
                )}
            </>
        );
    }

    // Shows full-resolution candidate images (rather than thumbnails), since the
    // point here is spotting details/angles, not a fast picker — worth the extra load time.
    function getDisplayedSrc(target: ImageTarget, originalPath: string): string {
        const key = targetKey(target);
        const state = getBrowseState(key);
        if (state.index !== -1 && state.candidates[state.index]) {
            return state.candidates[state.index].image;
        }
        return originalPath;
    }

    if (quizzes.length === 0) {
        return (
            <div style={{ display: "flex", flexDirection: "column", flex: "1", gap: "10px", padding: "10px" }}>
                <div style={{ color: "white" }}>No quizzes to play.</div>
                <button onClick={onExit}>Exit</button>
            </div>
        );
    }

    if (isFinished) {
        return (
            <div className="quiz-complete-screen">
                <div className="quiz-complete-icon"><Icon name="check" size={34} /></div>
                <h2>Quiz complete</h2>
                <div className="quiz-score">{correctCount}<span>/ {quizzes.length}</span></div>
                <p>{Math.round((correctCount / quizzes.length) * 100)}% correct</p>
                <button className="button-primary" onClick={onExit}>Back to quizzes</button>
            </div>
        );
    }

    return (
        <div className="screen quiz-player-screen" aria-busy={isJudging}>
            <PageHeader title={`Question ${currentIndex + 1} of ${quizzes.length}`} onBack={onExit} />
            <div className="quiz-progress"><div style={{ width: `${((currentIndex + 1) / quizzes.length) * 100}%` }} /></div>

            <div className="quiz-question-wrap">
                <textarea
                    className="quiz-question"
                    readOnly
                    value={currentQuiz.question}
                />
            </div>

            {currentQuiz.questionType === 'Question + Image' && (
                <div className="quiz-question-image-wrap">
                    <div className="quiz-question-image">
                        <div style={{width:'100%',height:'100%'}} onTouchStart={handleDragStart} onTouchEnd={event => handleDragEnd(event, targetKey('question'))} onMouseDown={handleDragStart} onMouseUp={event => handleDragEnd(event,targetKey('question'))}>
                            <StoredImage path={getDisplayedSrc('question',currentQuiz.questionImage)} externalBasePath={externalBasePath} fallbackName={currentQuiz.quizName} alt="Question image" style={{width:'100%',height:'100%',objectFit:'contain'}} />
                            {renderImageOverlay('question')}
                        </div>
                    </div>
                </div>
            )}

            <div className="quiz-answer-area">
                {currentQuiz.answerType === 'Input' && (
                    <input
                        style={{ width: "100%", boxSizing: "border-box" }}
                        type={answerInputKind === 'number' ? 'number' : 'text'}
                        inputMode={answerInputKind === 'number' ? 'decimal' : answerInputKind === 'date' ? 'numeric' : 'text'}
                        autoCapitalize="none"
                        step={answerInputKind === 'number' ? 'any' : undefined}
                        value={inputValue}
                        onChange={(e) => setInputValue(e.target.value)}
                        placeholder={answerInputKind === 'date' ? 'Enter a year or date' : 'Your answer'}
                    />
                )}

                {currentQuiz.answerType === 'Text select' && (
                    <div className="quiz-text-answers">
                        {answers.map((answer, index) => {
                            const isCorrectReveal = revealedCorrectIndex === index;
                            return (
                                <button
                                    className={selectedAnswerIndex === index || isCorrectReveal ? 'selected' : ''}
                                    key={index}
                                    onClick={() => setSelectedAnswerIndex(index)}
                                >
                                    {answer.text}
                                </button>
                            );
                        })}
                    </div>
                )}

                {currentQuiz.answerType === 'Image select' && (
                    <div className="quiz-image-answers">
                        {answers.map((answer, index) => {
                            const isCorrectReveal = revealedCorrectIndex === index;
                            return (
                                <div
                                    className={`quiz-image-answer ${selectedAnswerIndex === index || isCorrectReveal ? 'selected' : ''}`}
                                    key={index}
                                >
                                    <div className="quiz-image-answer__visual">
                                        <div style={{width:'100%',height:'100%'}} onClick={() => setSelectedAnswerIndex(index)} onTouchStart={handleDragStart} onTouchEnd={event => handleDragEnd(event,targetKey(index))} onMouseDown={handleDragStart} onMouseUp={event => handleDragEnd(event,targetKey(index))}>
                                            <StoredImage path={getDisplayedSrc(index,answer.image)} externalBasePath={externalBasePath} fallbackName={answer.text} alt={answer.text} style={{width:'100%',height:'100%',objectFit:'contain'}} />
                                            {renderImageOverlay(index)}
                                        </div>
                                    </div>
                                    {answer.text && <div className="quiz-image-answer__label">{answer.text}</div>}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            <div className="quiz-player-footer">
                {isJudging && (
                    <div className={`quiz-judging-feedback ${isJudgingSlow ? 'slow' : ''}`} role="status" aria-live="polite">
                        <span className="loading-spinner quiz-judging-spinner" aria-hidden="true" />
                        <span>
                            <strong>{isJudgingSlow ? 'Still checking…' : 'Checking your answer…'}</strong>
                            <small>{getLlmRuntime() === 'server' ? 'Your private server is grading this answer.' : isJudgingSlow ? 'On-device AI can take a moment.' : 'The AI grader is working on this device.'}</small>
                        </span>
                    </div>
                )}
                {gradingFailed && !showResult && (
                    <div className="quiz-grading-error" role="alert">
                        The AI could not grade this answer. Compare it with the answer below and choose the result.
                        <div>Correct answer: {currentQuiz.inputAnswer}</div>
                        <div className="quiz-answer-actions">
                            <button data-sound="none" className="button-secondary quiz-answer-action" onClick={() => handleManualGrade(false)}>Mark wrong</button>
                            <button data-sound="none" className="button-primary quiz-answer-action" onClick={() => handleManualGrade(true)}>Mark correct</button>
                        </div>
                    </div>
                )}
                {showResult && (
                    <div style={{ color: lastAnswerCorrect ? "#2ecc71" : "#e74c3c", fontWeight: "bold" }}>
                        {showingAnswer ? 'Answer revealed' : lastAnswerCorrect ? 'Correct!' : 'Wrong'}
                        {currentQuiz.answerType === 'Input' && currentQuiz.inputAnswer && (
                            <div style={{ fontWeight: "normal", fontSize: "12px", color: "white", opacity: 0.8 }}>
                                Correct answer: {currentQuiz.inputAnswer}
                            </div>
                        )}
                        {showingAnswer && currentQuiz.answerType !== 'Input' && answers.find((answer) => answer.correct)?.text && (
                            <div style={{ fontWeight: "normal", fontSize: "12px", color: "white", opacity: 0.8 }}>
                                Correct answer: {answers.find((answer) => answer.correct)?.text}
                            </div>
                        )}
                    </div>
                )}
                {gradingFailed && !showResult ? null : showResult ? (
                    <div className="quiz-answer-actions">
                        {currentQuiz.answerType === 'Input' && !showingAnswer && (
                            <button data-sound="none" className="button-secondary quiz-answer-action" onClick={handleOverrideResult}>
                                {lastAnswerCorrect ? 'Mark wrong' : 'Mark correct'}
                            </button>
                        )}
                        <button className="button-primary quiz-answer-action" onClick={handleNext}>
                            Next
                        </button>
                    </div>
                ) : (
                    <div className="quiz-answer-actions">
                        <button
                            className="button-primary quiz-answer-action"
                            disabled={!isConfirmEnabled() || isJudging}
                            onClick={handleConfirm}
                        >
                            {isJudging ? 'Checking…' : 'Confirm answer'}
                        </button>
                        <button
                            className="button-secondary quiz-answer-action"
                            onClick={handleShowAnswer}
                            disabled={isJudging || (currentQuiz.answerType === 'Input' && !(currentQuiz.inputAnswer?.trim())) || (!answers.some((answer) => answer.correct) && currentQuiz.answerType !== 'Input')}
                        >
                            Show answer
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}

const overlayCenterStyle: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "rgba(0,0,0,0.5)",
    color: "white",
    fontSize: "12px",
    textAlign: "center",
    padding: "10px",
};
