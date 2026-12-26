import { useRef, useState, useEffect, useCallback } from 'react';
import { judgeAnswerWithLlm, prepareGraderForQuestion } from '../../lib/localLlm';
import { recordQuizCompleted } from '../../lib/quizReminders';
import type { Quiz } from './types';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import QuizImage from '../../components/QuizImage';
import {
    getRememberedGrade,
    getQuizGradingExamples,
    overrideQuizAttempt,
    recordQuizAttempt,
} from '../../lib/quizStats';
import type { AttemptSource } from '../../lib/quizStats';
import { inferAnswerInputKind, resolveInputAnswer, formatListAnswer } from '../../lib/answerInput';
import ListAnswerInputs from '../../components/ListAnswerInputs';
import { playSound } from '../../lib/sounds';
import { insertRetry, shuffled } from '../../lib/quizReview';
import './QuizPlayer.css';


interface QuizAnswer {
    text: string;
    image: string;
    correct: boolean;
    webSearch?: string;
    originalIndex: number;
}

interface QuizPlayerProps {
    quizzes: Quiz[];
    externalBasePath: string;
    onExit: () => void;
}

function normalizeAnswers(raw: unknown): QuizAnswer[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((a, originalIndex) => {
        if (typeof a === 'string') return { text: a, image: '', correct: false, originalIndex };
        if (!a || typeof a !== 'object') return { text: '', image: '', correct: false, originalIndex };
        const answer = a as Partial<QuizAnswer>;
        return { text: typeof answer.text === 'string' ? answer.text : '', image: answer.image ?? '',
            correct: answer.correct === true || (answer.correct as unknown) === 1 || (answer.correct as unknown) === 'true',
            webSearch: answer.webSearch ?? '', originalIndex };
    });
}

function waitForUiPaint(): Promise<void> {
    return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

export default function QuizPlayer({ quizzes, externalBasePath, onExit }: QuizPlayerProps) {
    const [queue, setQueue] = useState(() => quizzes.map((_, quizIndex) => ({ quizIndex, retry: false })));
    const [answerOrders] = useState(() => quizzes.map(quiz => ({
        initial: shuffled(normalizeAnswers(quiz.answers)), retry: shuffled(normalizeAnswers(quiz.answers)),
    })));
    const [sessionId] = useState(() => crypto.randomUUID());
    const [currentIndex, setCurrentIndex] = useState(0);
    const [selectedAnswerIndex, setSelectedAnswerIndex] = useState<number | null>(null);
    const [inputValue, setInputValue] = useState('');
    const [inputItems, setInputItems] = useState<string[]>([]);
    const [correctCount, setCorrectCount] = useState(0);
    const [retryCorrectCount, setRetryCorrectCount] = useState(0);
    const [answerWasShown, setAnswerWasShown] = useState(false);
    const [isFinished, setIsFinished] = useState(false);
    const [isJudging, setIsJudging] = useState(false);
    const [isJudgingSlow, setIsJudgingSlow] = useState(false);
    const [gradingFailed, setGradingFailed] = useState(false);
    const [showResult, setShowResult] = useState(false);
    const [lastAnswerCorrect, setLastAnswerCorrect] = useState(false);
    const [showingAnswer, setShowingAnswer] = useState(false);
    const [revealedCorrectIndex, setRevealedCorrectIndex] = useState<number | null>(null);

    const [imageAvailability, setImageAvailability] = useState({ index: -1, ready: false });
    const onImageAvailability = useCallback((ready: boolean) => setImageAvailability({ index: currentIndex, ready }), [currentIndex]);
    const recordedQuizIndexesRef = useRef<Set<number>>(new Set());
    const slowFeedbackTimerRef = useRef<number | null>(null);
    const currentAttemptIdRef = useRef<string | null>(null);
    const playerRef = useRef<HTMLDivElement>(null);

    const entry = queue[currentIndex];
    const currentQuiz = quizzes[entry?.quizIndex];
    const answers = answerOrders[entry?.quizIndex]?.[entry?.retry ? 'retry' : 'initial'] ?? [];
    const attemptContext = { sessionId, retry: entry?.retry ?? false, assistance: answerWasShown ? 'answer' as const : 'none' as const };
    const answerInputKind = inferAnswerInputKind(currentQuiz?.inputAnswer);
    const inputConfig = resolveInputAnswer(currentQuiz);
    const isFreeText = currentQuiz?.answerType === 'Input' && inputConfig.mode === 'single' && answerInputKind === 'text';
    const reviewFreeText = isFreeText && (showResult || gradingFailed);
    const verdict = showingAnswer ? 'Answer revealed' : lastAnswerCorrect ? 'Correct!' : 'Wrong';
    const inputResponse = inputConfig.mode === 'list'
        ? formatListAnswer(inputConfig.items.map((_, index) => inputItems[index] ?? '')) : inputValue.trim();
    const submissionLocked = useRef(false);

    function changeScore(delta: number) {
        const update = entry?.retry ? setRetryCorrectCount : setCorrectCount;
        update(value => Math.max(0, value + delta));
    }

    useEffect(() => {
        return () => {
            if (slowFeedbackTimerRef.current !== null) window.clearTimeout(slowFeedbackTimerRef.current);
        };
    }, []);

    useEffect(() => {
        if (currentQuiz?.answerType !== 'Input' || !inputConfig.reference.trim()) return;
        void prepareGraderForQuestion(currentQuiz.question, inputConfig.reference, getQuizGradingExamples(currentQuiz));
    }, [currentQuiz, inputConfig.reference]);

    useEffect(() => {
        const player = playerRef.current;
        const viewport = window.visualViewport;
        if (!player || !viewport) return;

        // Android can shrink the visible area without resizing the page itself.
        // Keep the controls above the keyboard while leaving pinch zoom alone.
        const update = () => {
            if (viewport.scale !== 1) {
                player.style.removeProperty('--quiz-viewport-height');
                player.style.removeProperty('--quiz-viewport-top');
                return;
            }
            player.style.setProperty('--quiz-viewport-height', `${viewport.height}px`);
            player.style.setProperty('--quiz-viewport-top', `${viewport.offsetTop}px`);
        };
        update();
        viewport.addEventListener('resize', update);
        viewport.addEventListener('scroll', update);
        return () => {
            viewport.removeEventListener('resize', update);
            viewport.removeEventListener('scroll', update);
        };
    }, []);

    function resetForNextQuestion() {
        setSelectedAnswerIndex(null);
        setInputValue('');
        setInputItems([]);
        setShowingAnswer(false);
        setRevealedCorrectIndex(null);
        currentAttemptIdRef.current = null;
        setGradingFailed(false);
        setAnswerWasShown(false);
        submissionLocked.current = false;
    }

    function isConfirmEnabled() {
        if (!currentQuiz || showResult || isJudging) return false;
        if (currentQuiz.questionType === 'Question + Image' && currentQuiz.questionImageMode === 'random' &&
            (imageAvailability.index !== currentIndex || !imageAvailability.ready)) return false;
        if (currentQuiz.answerType === 'Input') {
            if (inputConfig.mode === 'list') return inputConfig.items.length >= 2 && inputConfig.items.every((_, index) => !!inputItems[index]?.trim());
            return inputValue.trim() !== '';
        }
        return selectedAnswerIndex !== null;
    }

    async function handleConfirm() {
        if (!currentQuiz || !isConfirmEnabled() || submissionLocked.current) return;
        submissionLocked.current = true;
        setGradingFailed(false);

        let isCorrect = false;
        let source: AttemptSource = 'choice';
        let response = '';
        if (currentQuiz.answerType === 'Input') {
            response = inputResponse;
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
                        inputConfig.reference,
                        response,
                        getQuizGradingExamples(currentQuiz)
                    );
                } catch (e) {
                    console.error('AI judging failed:', e);
                    setGradingFailed(true);
                    setAnswerWasShown(true);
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
            response = answers[selectedAnswerIndex]?.text || `Choice ${(answers[selectedAnswerIndex]?.originalIndex ?? selectedAnswerIndex) + 1}`;
        }

        currentAttemptIdRef.current = recordQuizAttempt(currentQuiz, isCorrect, source, response, attemptContext);
        if (isCorrect) {
            changeScore(1);
        }
        setRevealedCorrectIndex(answers.findIndex(answer => answer.correct));
        setLastAnswerCorrect(isCorrect);
        playSound(isCorrect ? 'correct' : 'wrong');
        setShowingAnswer(false);
        setShowResult(true);
    }

    function handleManualGrade(correct: boolean) {
        if (!currentQuiz || currentAttemptIdRef.current) return;
        currentAttemptIdRef.current = recordQuizAttempt(currentQuiz, correct, 'manual', inputResponse, { ...attemptContext, assistance: 'answer' });
        if (correct) changeScore(1);
        setLastAnswerCorrect(correct);
        playSound(correct ? 'correct' : 'wrong');
        setShowingAnswer(false);
        setGradingFailed(false);
        setShowResult(true);
    }

    function handleShowAnswer() {
        if (!currentQuiz || submissionLocked.current || showResult) return;
        submissionLocked.current = true;
        const correctIndex = answers.findIndex((answer) => answer.correct);
        if (correctIndex !== -1 && currentQuiz.answerType !== 'Input') {
            setRevealedCorrectIndex(correctIndex);
        }
        setLastAnswerCorrect(false);
        setShowingAnswer(true);
        setShowResult(true);
        const response = currentQuiz.answerType === 'Input'
            ? inputResponse
            : selectedAnswerIndex !== null
                ? answers[selectedAnswerIndex]?.text || `Choice ${(answers[selectedAnswerIndex]?.originalIndex ?? selectedAnswerIndex) + 1}`
                : '';
        currentAttemptIdRef.current = recordQuizAttempt(currentQuiz, false, 'revealed', response, attemptContext);
    }

    function handleOverrideResult() {
        const correctedResult = !lastAnswerCorrect;
        changeScore(correctedResult ? 1 : -1);
        setLastAnswerCorrect(correctedResult);
        playSound(correctedResult ? 'correct' : 'wrong');
        if (currentAttemptIdRef.current) {
            overrideQuizAttempt(currentAttemptIdRef.current, currentQuiz, inputResponse, correctedResult);
        }
    }

    function handleNext() {
        if (!showResult || recordedQuizIndexesRef.current.has(currentIndex)) return;
        setShowResult(false);
        if (!recordedQuizIndexesRef.current.has(currentIndex)) {
            recordedQuizIndexesRef.current.add(currentIndex);
            if (!entry.retry) void recordQuizCompleted();
        }
        const nextQueue = insertRetry(queue, currentIndex, !lastAnswerCorrect || answerWasShown);
        setQueue(nextQueue);
        if (currentIndex + 1 >= nextQueue.length) {
            setIsFinished(true);
            playSound('complete');
        } else {
            setCurrentIndex((prev) => prev + 1);
            resetForNextQuestion();
        }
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
                <p>First attempts</p>
                {queue.some(item => item.retry) && <p>{retryCorrectCount} / {queue.filter(item => item.retry).length} retries correct</p>}
                <button className="button-primary" onClick={onExit}>Back to quizzes</button>
            </div>
        );
    }

    return (
        <div ref={playerRef} className="screen quiz-player-screen" aria-busy={isJudging}>
            <PageHeader title={`${entry.retry ? 'Retry' : 'Question'} ${currentIndex + 1} of ${queue.length}`} subtitle={currentQuiz.category?.trim().split('/').filter(Boolean).join(' / ') || 'Uncategorized'} onBack={onExit} />
            <div className="quiz-progress"><div style={{ width: `${((currentIndex + 1) / queue.length) * 100}%` }} /></div>

            <div className="quiz-player-body" key={currentIndex}>
                <div className="quiz-question-wrap">
                    <p className="quiz-question">{currentQuiz.question}</p>
                </div>

                {currentQuiz.questionType === 'Question + Image' && (
                    <div className="quiz-question-image-wrap">
                        <div className="quiz-question-image">
                            <QuizImage key={`${currentIndex}-question`} savedImage={currentQuiz.questionImage}
                                query={currentQuiz.webSearch} mode={currentQuiz.questionImageMode} pool={currentQuiz.webImagePool}
                                externalBasePath={externalBasePath} fallbackName={currentQuiz.quizName} alt="Question image"
                                revealDetails={showResult} onAvailabilityChange={onImageAvailability} />
                        </div>
                    </div>
                )}

                <div className="quiz-answer-area">
                    {currentQuiz.answerType === 'Input' && inputConfig.mode === 'list' && (
                        <ListAnswerInputs expected={inputConfig.items} values={inputItems}
                            disabled={showResult || isJudging || gradingFailed}
                            onChange={(index, value) => setInputItems(previous => inputConfig.items.map((_, item) => item === index ? value : previous[item] ?? ''))}
                            onConfirm={() => void handleConfirm()} />
                    )}
                    {isFreeText && !reviewFreeText && (
                        <div className="quiz-text-entry">
                            <div aria-hidden="true" className="quiz-text-entry-measure">{inputValue}{'\u200b'}</div>
                            <textarea aria-label="Your answer" placeholder="Your answer" rows={1} wrap="soft"
                                autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false}
                                disabled={isJudging} value={inputValue}
                                onChange={event => setInputValue(event.target.value)} />
                        </div>
                    )}
                    {reviewFreeText && (
                        <section className="quiz-text-review" aria-label="Answer review">
                            {showResult && <strong role="status" className={lastAnswerCorrect ? 'quiz-verdict-correct' : 'quiz-verdict-wrong'}>{verdict}</strong>}
                            <dl>
                                {inputValue.trim() && <div><dt>Your answer</dt><dd>{inputValue}</dd></div>}
                                {inputConfig.reference && <div><dt>Correct answer</dt><dd>{inputConfig.reference}</dd></div>}
                            </dl>
                            {showResult && currentQuiz.explanation && <p className="quiz-explanation">{currentQuiz.explanation}</p>}
                        </section>
                    )}
                    {currentQuiz.answerType === 'Input' && inputConfig.mode === 'single' && !isFreeText && (
                        <input
                            style={{ width: "100%", boxSizing: "border-box" }}
                            type={answerInputKind === 'number' ? 'number' : 'text'}
                            inputMode={answerInputKind === 'number' ? 'decimal' : answerInputKind === 'date' ? 'numeric' : 'text'}
                            autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false}
                            disabled={showResult || isJudging || gradingFailed}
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
                                        className={showResult ? (isCorrectReveal ? 'answer-correct' : selectedAnswerIndex === index ? 'answer-wrong' : '') : selectedAnswerIndex === index ? 'selected' : ''}
                                        key={index}
                                        disabled={showResult || isJudging}
                                        onClick={() => setSelectedAnswerIndex(index)}
                                    >
                                        {answer.text}
                                        {showResult && isCorrectReveal && <span className="quiz-choice-status">Correct answer</span>}
                                        {showResult && selectedAnswerIndex === index && !isCorrectReveal && <span className="quiz-choice-status">Your answer · incorrect</span>}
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
                                        className={`quiz-image-answer ${showResult ? (isCorrectReveal ? 'answer-correct' : selectedAnswerIndex === index ? 'answer-wrong' : '') : selectedAnswerIndex === index ? 'selected' : ''}`}
                                        key={index}
                                    >
                                        <div className="quiz-image-answer__visual">
                                            <QuizImage key={`${currentIndex}-answer-${index}`} savedImage={answer.image} query={answer.webSearch}
                                                externalBasePath={externalBasePath} fallbackName={answer.text} alt={`Answer image ${index + 1}`}
                                                revealDetails={showResult} onSelect={() => { if (!showResult && !isJudging) setSelectedAnswerIndex(index); }} />
                                        </div>
                                        {answer.text && <div className="quiz-image-answer__label">{answer.text}</div>}
                                        {showResult && isCorrectReveal && <span className="quiz-choice-status">Correct answer</span>}
                                        {showResult && selectedAnswerIndex === index && !isCorrectReveal && <span className="quiz-choice-status">Your answer · incorrect</span>}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            <div className="quiz-player-footer">
                {isJudging && (
                    <div className={`quiz-judging-feedback ${isJudgingSlow ? 'slow' : ''}`} role="status" aria-live="polite">
                        <span className="loading-spinner quiz-judging-spinner" aria-hidden="true" />
                        <span>
                            <strong>{isJudgingSlow ? 'Still checking…' : 'Checking your answer…'}</strong>
                        </span>
                    </div>
                )}
                {gradingFailed && !showResult && (
                    <div className="quiz-grading-error" role="alert">
                        The AI could not grade this answer. Compare it with the answer below and choose the result.
                        {!reviewFreeText && <div className="quiz-reference-answer">Correct answer: {inputConfig.reference}</div>}
                        <div className="quiz-answer-actions">
                            <button data-sound="none" className="button-secondary quiz-answer-action" onClick={() => handleManualGrade(false)}>Mark wrong</button>
                            <button data-sound="none" className="button-primary quiz-answer-action" onClick={() => handleManualGrade(true)}>Mark correct</button>
                        </div>
                    </div>
                )}
                {showResult && !reviewFreeText && (
                    <div style={{ color: lastAnswerCorrect ? "#2ecc71" : "#e74c3c", fontWeight: "bold" }}>
                        {verdict}
                        {currentQuiz.answerType === 'Input' && inputConfig.reference && (
                            <div className="quiz-reference-answer" style={{ fontWeight: "normal", fontSize: "12px", color: "white", opacity: 0.8 }}>
                                Correct answer: {inputConfig.reference}
                            </div>
                        )}
                        {currentQuiz.answerType !== 'Input' && answers.find((answer) => answer.correct)?.text && (
                            <div style={{ fontWeight: "normal", fontSize: "12px", color: "white", opacity: 0.8 }}>
                                Correct answer: {answers.find((answer) => answer.correct)?.text}
                            </div>
                        )}
                        {currentQuiz.explanation && <p className="quiz-explanation">{currentQuiz.explanation}</p>}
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
                            disabled={isJudging || (currentQuiz.answerType === 'Input' && !inputConfig.reference.trim()) || (!answers.some((answer) => answer.correct) && currentQuiz.answerType !== 'Input')}
                        >
                            Show answer
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
