import { useRef, useState, useEffect, useCallback } from 'react';
import { judgeAnswerWithLlm, prepareGraderForQuestion, getLlmRuntime } from '../../lib/localLlm';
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
import { inferAnswerInputKind } from '../../lib/answerInput';
import { playSound } from '../../lib/sounds';
import './QuizPlayer.css';


interface QuizAnswer {
    text: string;
    image: string;
    correct: boolean;
    webSearch?: string;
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
        return { text: answer.text ?? '', image: answer.image ?? '', correct: !!answer.correct, webSearch: answer.webSearch ?? '' };
    });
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

    const [imageAvailability, setImageAvailability] = useState({ index: -1, ready: false });
    const onImageAvailability = useCallback((ready: boolean) => setImageAvailability({ index: currentIndex, ready }), [currentIndex]);
    const recordedQuizIndexesRef = useRef<Set<number>>(new Set());
    const slowFeedbackTimerRef = useRef<number | null>(null);
    const currentAttemptIdRef = useRef<string | null>(null);

    const currentQuiz = quizzes[currentIndex];
    const answers = normalizeAnswers(currentQuiz?.answers ?? []);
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
        if (currentQuiz.questionType === 'Question + Image' && currentQuiz.questionImageMode === 'random' &&
            (imageAvailability.index !== currentIndex || !imageAvailability.ready)) return false;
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
                        <QuizImage key={`${currentIndex}-question`} savedImage={currentQuiz.questionImage}
                            query={currentQuiz.webSearch} mode={currentQuiz.questionImageMode} pool={currentQuiz.webImagePool}
                            externalBasePath={externalBasePath} fallbackName={currentQuiz.quizName} alt="Question image"
                            revealDetails={showResult} onAvailabilityChange={onImageAvailability} />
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
                                        <QuizImage key={`${currentIndex}-answer-${index}`} savedImage={answer.image} query={answer.webSearch}
                                            externalBasePath={externalBasePath} fallbackName={answer.text} alt={`Answer image ${index + 1}`}
                                            revealDetails={showResult} onSelect={() => setSelectedAnswerIndex(index)} />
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
