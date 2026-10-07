import { useEffect, useMemo, useState } from 'react';
import Icon from '../../components/Icon';
import PageHeader from '../../components/PageHeader';
import {
  getQuizAttempts,
  getQuizPerformance,
  subscribeQuizHistory,
} from '../../lib/quizStats';
import './Dashboard.css';

function dayKey(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

function percentage(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function calculateStudyStreak(activeDays: Set<string>): number {
  if (activeDays.size === 0) return 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  if (!activeDays.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);

  let streak = 0;
  while (activeDays.has(dayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function shortDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(value));
}

export default function Dashboard() {
  const [savedAttempts, setSavedAttempts] = useState(() => getQuizAttempts());

  useEffect(() => subscribeQuizHistory(() => setSavedAttempts(getQuizAttempts())), []);

  const data = useMemo(() => {
    const attempts = [...savedAttempts].sort((a, b) => a.answeredAt.localeCompare(b.answeredAt));
    const performance = getQuizPerformance(attempts);
    const totalCorrect = attempts.filter((attempt) => attempt.correct).length;
    const activeDays = new Set(attempts.map((attempt) => dayKey(new Date(attempt.answeredAt))));
    const today = dayKey(new Date());
    const todayAttempts = attempts.filter((attempt) => dayKey(new Date(attempt.answeredAt)) === today);
    const mastered = performance.filter((quiz) => quiz.attempts >= 3 && quiz.accuracy >= 0.8 && quiz.lastCorrect).length;
    const difficult = performance
      .filter((quiz) => quiz.wrong > 0)
      .sort((a, b) => {
        if (a.accuracy !== b.accuracy) return a.accuracy - b.accuracy;
        if (a.consecutiveWrong !== b.consecutiveWrong) return b.consecutiveWrong - a.consecutiveWrong;
        return b.attempts - a.attempts;
      })
      .slice(0, 6);

    const recent = attempts.slice(-10);
    const previous = attempts.slice(-20, -10);
    const recentAccuracy = recent.length > 0
      ? recent.filter((attempt) => attempt.correct).length / recent.length
      : null;
    const previousAccuracy = previous.length > 0
      ? previous.filter((attempt) => attempt.correct).length / previous.length
      : null;
    const trend = recentAccuracy !== null && previousAccuracy !== null
      ? recentAccuracy - previousAccuracy
      : null;

    const activity = Array.from({ length: 14 }, (_, index) => {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (13 - index));
      const key = dayKey(date);
      const dayAttempts = attempts.filter((attempt) => dayKey(new Date(attempt.answeredAt)) === key);
      return {
        key,
        label: new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(date),
        total: dayAttempts.length,
        correct: dayAttempts.filter((attempt) => attempt.correct).length,
      };
    });
    const maxDaily = Math.max(1, ...activity.map((day) => day.total));

    return {
      attempts,
      performance,
      totalCorrect,
      todayAttempts,
      mastered,
      difficult,
      trend,
      activity,
      maxDaily,
      studyStreak: calculateStudyStreak(activeDays),
      correctedGrades: attempts.filter((attempt) => attempt.overridden).length,
    };
  }, [savedAttempts]);

  if (data.attempts.length === 0) {
    return (
      <div className="screen dashboard-screen">
        <PageHeader title="Progress" subtitle="Your learning at a glance" />
        <div className="dashboard-empty">
          <div className="dashboard-empty-icon"><Icon name="chart" size={34} /></div>
          <h2>Your progress starts here</h2>
          <p>Answer a few quizzes and this dashboard will reveal strengths, difficult topics, streaks, and improvement.</p>
        </div>
      </div>
    );
  }

  const overallAccuracy = data.totalCorrect / data.attempts.length;
  const todayCorrect = data.todayAttempts.filter((attempt) => attempt.correct).length;

  return (
    <div className="screen dashboard-screen">
      <PageHeader title="Progress" subtitle={`${data.todayAttempts.length} answered today`} />
      <main className="dashboard-scroll">
        <section className="dashboard-hero">
          <div>
            <span className="dashboard-eyebrow">Overall accuracy</span>
            <strong>{percentage(overallAccuracy)}</strong>
            <span>{data.totalCorrect} good · {data.attempts.length - data.totalCorrect} to revisit</span>
          </div>
          <div className="accuracy-ring" style={{ '--accuracy': `${overallAccuracy * 360}deg` } as React.CSSProperties}>
            <span>{data.attempts.length}</span>
            <small>answers</small>
          </div>
        </section>

        <section className="dashboard-stat-grid" aria-label="Learning summary">
          <article className="dashboard-stat-card">
            <span>Today</span><strong>{todayCorrect}/{data.todayAttempts.length}</strong><small>correct answers</small>
          </article>
          <article className="dashboard-stat-card">
            <span>Study streak</span><strong>{data.studyStreak}</strong><small>{data.studyStreak === 1 ? 'active day' : 'active days'}</small>
          </article>
          <article className="dashboard-stat-card">
            <span>Mastered</span><strong>{data.mastered}</strong><small>consistently strong</small>
          </article>
          <article className="dashboard-stat-card">
            <span>Corrections</span><strong>{data.correctedGrades}</strong><small>grader taught</small>
          </article>
        </section>

        <section className="card-panel dashboard-section">
          <div className="dashboard-section-heading">
            <div><h2>Last 14 days</h2><p>Correct and wrong answers by day</p></div>
            {data.trend !== null && (
              <span className={`trend-pill ${data.trend >= 0 ? 'positive' : 'negative'}`}>
                {data.trend >= 0 ? '↑' : '↓'} {Math.abs(Math.round(data.trend * 100))}%
              </span>
            )}
          </div>
          <div className="activity-chart" aria-label="Fourteen-day quiz activity">
            {data.activity.map((day, index) => {
              const correctHeight = day.total > 0 ? (day.correct / data.maxDaily) * 100 : 0;
              const wrongHeight = day.total > 0 ? ((day.total - day.correct) / data.maxDaily) * 100 : 0;
              return (
                <div className="activity-day" key={day.key} title={`${day.total} answered, ${day.correct} correct`}>
                  <div className="activity-value">{day.total || ''}</div>
                  <div className="activity-bar">
                    <span className="activity-wrong" style={{ height: `${wrongHeight}%` }} />
                    <span className="activity-correct" style={{ height: `${correctHeight}%` }} />
                  </div>
                  <small>{index % 2 === 1 || index === 13 ? day.label : ''}</small>
                </div>
              );
            })}
          </div>
          <div className="chart-legend"><span className="correct">Good</span><span className="wrong">Wrong</span></div>
        </section>

        <section className="card-panel dashboard-section">
          <div className="dashboard-section-heading">
            <div><h2>Needs practice</h2><p>Smart shuffle prioritizes difficult and overdue quizzes</p></div>
          </div>
          {data.difficult.length === 0 ? (
            <div className="dashboard-positive-state"><Icon name="check" /> No difficult quizzes yet.</div>
          ) : (
            <div className="difficulty-list">
              {data.difficult.map((quiz) => (
                <article className="difficulty-row" key={quiz.quizKey}>
                  <div className="difficulty-copy">
                    <strong>{quiz.quizName}</strong>
                    <span>{quiz.category || quiz.question}</span>
                  </div>
                  <div className="difficulty-score">
                    <strong>{percentage(quiz.accuracy)}</strong>
                    <span>{quiz.wrong} wrong · {quiz.attempts} tries</span>
                  </div>
                  <div className="difficulty-meter"><span style={{ width: percentage(quiz.accuracy) }} /></div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="card-panel dashboard-section">
          <div className="dashboard-section-heading">
            <div><h2>Recent answers</h2><p>Your latest results</p></div>
          </div>
          <div className="recent-answer-list">
            {data.attempts.slice(-6).reverse().map((attempt) => (
              <article className="recent-answer" key={attempt.id}>
                <span className={`recent-result ${attempt.correct ? 'correct' : 'wrong'}`}><Icon name={attempt.correct ? 'check' : 'close'} size={16} /></span>
                <div><strong>{attempt.quizName}</strong><span>{shortDate(attempt.answeredAt)}{attempt.overridden ? ' · manually corrected' : ''}</span></div>
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
