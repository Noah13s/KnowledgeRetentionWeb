import test from 'node:test';
import assert from 'node:assert/strict';
import { history as api } from './load-quiz-stats.mjs';
const now = Date.parse('2026-10-12T12:00:00Z'), day = 86_400_000;
const quiz = name => ({ quizName: name, categoryId: 'test', question: `Question ${name}`, inputAnswer: name });
const key = api.getQuizStatsKey;
const attempt = (q, ageDays = 20, correct = true, source = 'choice') => ({ quizKey: key(q), quizName: q.quizName, question: q.question, category: '', answeredAt: new Date(now - ageDays * day).toISOString(), correct, source });
function load(quizzes, counts, attempts = []) {
    const values = new Map([['knowledgeRetention.learningHistory.v1', JSON.stringify({version:1,attempts,answerOverrides:{},answerCounts:Object.fromEntries(quizzes.map((q,i)=>[key(q),counts[i]]))})]]);
    globalThis.window = { localStorage: {getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}, dispatchEvent() {} };
    return values;
}
function rng(seed = 1) { return () => { seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return seed / 4294967296; }; }
const pick = (quizzes, size, random = () => .5) => api.prioritizeDifficultQuizzes(quizzes, size, {now,random}).slice(0,size);

test('large imports cannot crowd out reviews in normal session sizes', () => {
    const old = Array.from({length:30},(_,i)=>quiz(`old ${i}`));
    const fresh = Array.from({length:1000},(_,i)=>quiz(`new ${i}`));
    const all=[...fresh,...old], values=load(all, all.map(q=>old.includes(q)?500:0), old.map(q=>attempt(q)));
    const before=JSON.stringify([...values]);
    for(const size of [5,10,15,20]) for(let seed=1;seed<=20;seed++) {
        const selected=pick(all,size,rng(seed));
        assert.equal(selected.filter(q=>fresh.includes(q)).length,size/5);
        assert.equal(new Set(selected).size,size);
    }
    assert.equal(JSON.stringify([...values]),before,'selection preserves history and lifetime totals');
});

test('three answers graduate a quiz without catching up to old lifetime counts', () => {
    const young=quiz('young'), old=quiz('old');
    load([young,old],[3,500],[attempt(young),attempt(old)]);
    assert.equal(pick([old,young],1)[0],old,'equal evidence produces equal weights, retaining stable ties');
    assert.equal(pick([young,old],1)[0],young);
});

test('recent practice suppresses repetition even with identical lifetime totals', () => {
    const repeated=quiz('repeated'), rested=quiz('rested');
    load([repeated,rested],[500,500],[...Array.from({length:8},()=>attempt(repeated,0)),attempt(rested,0)]);
    assert.equal(pick([repeated,rested],1)[0],rested);
});

test('recent mistakes and time since last seen each increase review priority', () => {
    const weak=quiz('weak'), strong=quiz('strong'), overdue=quiz('overdue');
    load([weak,strong,overdue],[500,3,500],[attempt(weak,2,false),attempt(strong,2),attempt(overdue,100)]);
    assert.equal(pick([strong,weak],1)[0],weak);
    assert.equal(pick([strong,overdue],1)[0],overdue);
});

test('old failures stop inflating difficulty after eight recent successes', () => {
    const recovered=quiz('recovered'), normal=quiz('normal');
    const successes=Array.from({length:8},()=>attempt(recovered,30));
    load([recovered,normal],[500,3],[...Array.from({length:30},()=>attempt(recovered,100,false)),...successes,...Array.from({length:8},()=>attempt(normal,30))]);
    assert.equal(pick([normal,recovered],1)[0],normal);
    assert.equal(pick([recovered,normal],1)[0],recovered);
});

test('a recently answered introductory quiz does not monopolize the new-material slot', () => {
    const repeated=quiz('intro repeated'), fresh=quiz('intro fresh');
    const old=Array.from({length:4},(_,i)=>quiz(`old ${i}`));
    load([repeated,fresh,...old],[1,0,10,10,10,10],[attempt(repeated,0),...old.map(q=>attempt(q))]);
    assert.equal(pick([repeated,fresh,...old],5).filter(q=>q===repeated||q===fresh)[0],fresh);
});

test('short sessions still introduce new quizzes over repeated draws', () => {
    const fresh=quiz('fresh'), old=Array.from({length:5},(_,i)=>quiz(`old ${i}`)), all=[fresh,...old];
    load(all,[0,...old.map(()=>100)],old.map(q=>attempt(q)));
    const random=rng(42);let introduced=0;
    for(let i=0;i<2000;i++) if(pick(all,1,random)[0]===fresh) introduced++;
    assert(introduced>300&&introduced<500,`expected about 20%, got ${introduced}/2000`);
});

test('small pools fill the requested batch and All preserves every quiz once', () => {
    const all=Array.from({length:8},(_,i)=>quiz(String(i)));
    for(const counts of [all.map(()=>0),all.map(()=>100),[100,100,0,0,0,0,0,0]]) {
        load(all,counts);
        assert.equal(pick(all,5).length,5);
        const ordered=api.prioritizeDifficultQuizzes(all,all.length,{now,random:rng()});
        assert.equal(ordered.length,all.length);assert.equal(new Set(ordered).size,all.length);
    }
    assert.deepEqual(api.prioritizeDifficultQuizzes([],5,{now}),[]);
});

test('legacy history migrates counts and ignores invalid or future practice timestamps', () => {
    const old=quiz('old'), fresh=quiz('fresh');
    load([old,fresh],[100,100],[attempt(old),attempt(fresh)]);
    const normal=pick([old,fresh],1);
    load([old,fresh],[100,100],[attempt(old),attempt(fresh),{...attempt(old),answeredAt:'invalid',correct:false},attempt(old,-30,false)]);
    assert.deepEqual(pick([old,fresh],1),normal);
    globalThis.window.localStorage.setItem('knowledgeRetention.learningHistory.v1',JSON.stringify({version:1,attempts:Array.from({length:3},()=>attempt(old)),answerOverrides:{}}));
    assert.equal(pick([fresh,old],1)[0],old,'legacy three-answer history is a review');
});
