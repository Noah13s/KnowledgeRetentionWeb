import test from 'node:test';
import assert from 'node:assert/strict';
import { history, review } from './load-quiz-stats.mjs';
const day = 86_400_000, now = Date.parse('2026-10-15T12:00:00Z');
const when = age => new Date(now + age * day).toISOString();
const event = (age, correct = true, extra = {}) => ({ quizKey:'quiz', answeredAt:when(age), correct, source:'ai', format:'Input', ...extra });
const quiz = (name = 'Example', type = 'Input') => ({ quizName:name, question:`Question ${name}`, categoryId:'test', answerType:type, inputAnswer:'Paris', answers:[{text:'Paris',correct:true},{text:'Rome',correct:false}] });
function storage(data) {
    const values = new Map(data ? [['knowledgeRetention.learningHistory.v1', JSON.stringify(data)]] : []);
    globalThis.window = { localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},dispatchEvent(){} };
}
const saved = () => JSON.parse(history.exportQuizHistoryJson());

test('successful spaced recall grows intervals but same-day or early drilling does not', () => {
    let state=review.nextReview(undefined,event(-10));
    assert.equal(state.intervalDays,1);
    state=review.nextReview(state,event(-9));assert.equal(state.intervalDays,3);
    const due=state.dueAt;
    state=review.nextReview(state,event(-8.9));assert.equal(state.intervalDays,3);assert.equal(state.dueAt,due);
    state=review.nextReview(state,event(-8));assert.equal(state.intervalDays,3,'early daily practice cannot inflate a long interval');
    state=review.nextReview(state,event(-6));assert.equal(state.intervalDays,8);
});

test('recognition grows cautiously and failures or shown answers require relearning', () => {
    let input,choice;
    for(const age of [-10,-9,-6]) {
        input=review.nextReview(input,event(age));
        choice=review.nextReview(choice,event(age,true,{format:'Text select',source:'choice'}));
    }
    assert(input.intervalDays>choice.intervalDays);
    const failed=review.nextReview(input,event(0,false));
    assert.equal(failed.intervalDays,0);assert.equal(failed.successfulDays,0);assert.equal(failed.lapses,1);
    const shown=review.nextReview(input,event(0,true,{source:'manual',assistance:'answer'}));
    assert.equal(shown.successfulDays,0);
    assert.equal(review.nextReview(failed,event(0,true,{retry:true})),failed,'retry cannot undo the original lapse or earn a day of recall');
});

test('reference edits reset progression and malformed or future dates do not create schedules', () => {
    let state=review.nextReview(undefined,event(-10,true,{reference:'old'}));
    state=review.nextReview(state,event(-9,true,{reference:'old'}));
    assert.equal(review.nextReview(state,event(0,true,{reference:'new'})).intervalDays,1);
    const states=review.replayReviews([event(0),event(1,false),{...event(0),answeredAt:'bad'}],now);
    assert.equal(states[review.reviewKey('quiz','Input')].successfulDays,1);
});

test('due reviews precede early reviews while still filling sessions and preserving All', () => {
    const due=quiz('due'),early=quiz('early'),fresh=quiz('fresh');
    const base={intervalDays:3,successfulDays:2,lapses:0,lastReviewedAt:when(-1),lastSuccessAt:when(-1)};
    storage({version:1,attempts:[],answerOverrides:{},answerCounts:{[history.getQuizStatsKey(due)]:10,[history.getQuizStatsKey(early)]:10},reviews:{
        [review.reviewKey(history.getQuizStatsKey(due),'Input')]:{...base,dueAt:when(-1)},
        [review.reviewKey(history.getQuizStatsKey(early),'Input')]:{...base,dueAt:when(2)},
    }});
    assert.equal(history.prioritizeDifficultQuizzes([early,due],1,{now,random:()=>.99})[0],due);
    const all=history.prioritizeDifficultQuizzes([early,due,fresh],3,{now,random:()=>.5});
    assert.equal(all.length,3);assert.equal(new Set(all).size,3);
    assert(all.indexOf(due)<all.indexOf(early));
});

test('attempt context, retry coverage counts and schedule survive backup round trips', () => {
    storage();const q=quiz();
    history.recordQuizAttempt(q,false,'ai','Rome',{sessionId:'session'});
    const original=saved().reviews;
    history.recordQuizAttempt(q,true,'ai','Paris',{retry:true,sessionId:'session'});
    assert.equal(history.getQuizAnswerCounts()[history.getQuizStatsKey(q)],1);
    assert.equal(history.getQuizAttempts()[1].retry,true);
    assert.equal(history.getQuizAttempts()[1].format,'Input');
    assert.equal(history.getQuizAttempts()[1].sessionId,'session');
    assert.deepEqual(saved().reviews,original);
    const backup=history.exportQuizHistoryJson();storage();history.importQuizHistoryJson(backup);
    assert.deepEqual(saved().reviews,original);assert.equal(history.getQuizAttempts().length,2);
});

test('grade corrections rebuild the schedule and preserve assisted status', () => {
    storage();const q=quiz();
    const id=history.recordQuizAttempt(q,false,'ai','Paris');
    history.recordQuizAttempt(q,true,'ai','Paris',{retry:true});
    history.overrideQuizAttempt(id,q,'Paris',true);
    assert.equal(Object.values(saved().reviews)[0].successfulDays,1);
    history.overrideQuizAttempt(id,q,'Paris',false);
    assert.equal(Object.values(saved().reviews)[0].successfulDays,0);
    const assisted=history.recordQuizAttempt(q,true,'manual','Paris',{assistance:'answer'});
    history.overrideQuizAttempt(assisted,q,'Paris',true);
    assert.equal(Object.values(saved().reviews)[0].successfulDays,0);
});

test('formats have independent schedules and a changed reference has no inherited long interval', () => {
    storage();const q=quiz();
    history.recordQuizAttempt(q,true,'ai','Paris');
    history.recordQuizAttempt({...q,answerType:'Text select'},false,'choice','Rome');
    assert.equal(Object.keys(saved().reviews).length,2);
    const moved={...q,categoryId:'elsewhere'};
    history.moveQuizHistory(q,moved);
    assert(Object.keys(saved().reviews).every(key=>key.startsWith(history.getQuizStatsKey(moved))));
    history.recordQuizAttempt({...moved,inputAnswer:'Berlin'},true,'ai','Berlin');
    assert.equal(saved().reviews[review.reviewKey(history.getQuizStatsKey(moved),'Input')].intervalDays,1);
});

test('schedule survives detailed history trimming and can still be corrected', () => {
    const q=quiz(), key=history.getQuizStatsKey(q), state=review.nextReview(undefined,event(-30));
    storage({version:1,attempts:[],answerOverrides:{},answerCounts:{[key]:500},reviews:{[review.reviewKey(key,'Input')]:state}});
    const id=history.recordQuizAttempt(q,true,'ai','Paris');
    assert.equal(saved().reviews[review.reviewKey(key,'Input')].successfulDays,2);
    history.overrideQuizAttempt(id,q,'Paris',false);
    assert.equal(saved().reviews[review.reviewKey(key,'Input')].successfulDays,0);
    assert.equal(history.getQuizAnswerCounts()[key],501);
});

test('retries require three intervening questions and are bounded per quiz and session', () => {
    const queue=Array.from({length:10},(_,quizIndex)=>({quizIndex,retry:false}));
    const once=review.insertRetry(queue,0,true);
    assert.deepEqual(once.slice(0,5).map(x=>x.quizIndex),[0,1,2,3,0]);
    assert.equal(once[4].retry,true);assert.equal(queue.length,10);
    assert.equal(review.insertRetry(once,0,true),once);
    const twice=review.insertRetry(once,1,true);
    assert.equal(twice.length,12);
    assert.equal(review.insertRetry(twice,2,true),twice,'10 original questions allow at most 2 retries');
    assert.equal(review.insertRetry(queue,8,true),queue,'no immediate repeats at session end');
    assert.equal(review.insertRetry(queue,0,false),queue);
    assert.equal(review.insertRetry(once,4,true),once,'retries cannot recursively repeat');
});

test('choice shuffling preserves option identity and leaves saved content unchanged', () => {
    const options=[{id:0,correct:false},{id:1,correct:true},{id:2,correct:false}];
    const result=review.shuffled(options,()=>0);
    assert.deepEqual(options.map(x=>x.id),[0,1,2]);assert.deepEqual(result.map(x=>x.id),[1,2,0]);
    assert.equal(result.find(x=>x.correct).id,1);
});
