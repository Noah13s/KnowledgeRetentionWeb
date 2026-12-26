import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
import { answerInput as api, history } from './load-quiz-stats.mjs';
const compiled=ts.transpileModule(await fs.readFile('src/lib/quizValidation.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {validateQuiz}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const base={quizName:'Colours',questionType:'Question',question:'Name three primary colours',questionImage:'',webSearch:'',answerType:'Input',inputAnswer:'red, blue, yellow',categoryId:'test',answers:[]};
const fields=q=>validateQuiz(q).map(issue=>issue.field);
test('existing numbered, bulleted and clearly requested lists get one field per item',()=>{
    for(const inputAnswer of ['1. red\n2. blue\n3. yellow','- red\n- blue\n- yellow','red, blue, yellow','red; blue; yellow','red\nblue\nyellow']) {
        const config=api.resolveInputAnswer({...base,inputAnswer});
        assert.equal(config.mode,'list',inputAnswer);assert.deepEqual(config.items,['red','blue','yellow']);
        assert.equal(config.reference,inputAnswer,'legacy reference/corrections remain unchanged');
    }
    assert.deepEqual(api.detectListAnswer('rouge, bleu, jaune','Quels sont les éléments ?'),['rouge','bleu','jaune']);
});
test('ordinary prose, decimal commas, dates and incomplete lists stay single',()=>{
    for(const inputAnswer of ['November','3,14','12/10/2026','A process that converts light, water and carbon dioxide.','Paris, France']) {
        assert.equal(api.resolveInputAnswer({...base,question:'What is this?',inputAnswer}).mode,'single',inputAnswer);
    }
    assert.deepEqual(api.detectListAnswer('red,,blue','List the colours'),[]);
    assert.deepEqual(api.detectListAnswer('3,14','List the values'),[]);
    assert.deepEqual(api.detectListAnswer('First paragraph. It explains a process.\nAnother paragraph.','List the causes'),[]);
});
test('parenthesised and quoted commas do not create extra expected elements',()=>{
    assert.deepEqual(api.detectListAnswer('red (rouge, vermilion), blue, yellow','List the colours'),['red (rouge, vermilion)','blue','yellow']);
    assert.deepEqual(api.detectListAnswer('"Paris, France"; London; Rome','List the places'),['"Paris, France"','London','Rome']);
});
test('explicit overrides support ambiguous elements and preserve compatibility reference text',()=>{
    assert.equal(api.resolveInputAnswer({...base,inputAnswerMode:'single'}).mode,'single');
    const configured={...base,inputAnswerMode:'list',inputAnswerItems:[' Paris, France ','London'],inputAnswer:'stale reference'};
    assert.deepEqual(api.resolveInputAnswer(configured),{mode:'list',items:['Paris, France','London'],reference:'1. Paris, France\n2. London'});
    assert.equal(api.formatListAnswer([' blue ','red','yellow']),'1. blue\n2. red\n3. yellow');
});
test('storage validation rejects incomplete list setups, blank elements and duplicates',()=>{
    assert(fields({...base,inputAnswerMode:'wrong'}).includes('inputAnswerMode'));
    assert(fields({...base,inputAnswerMode:'list',inputAnswerItems:['red']}).includes('inputAnswer'));
    assert(fields({...base,inputAnswerMode:'list',inputAnswerItems:['red',' ']}).includes('inputAnswerItem-1'));
    assert(fields({...base,inputAnswerMode:'list',inputAnswerItems:['red',' red ']}).includes('inputAnswerItem-1'));
    assert.deepEqual(validateQuiz({...base,inputAnswer:'',inputAnswerMode:'list',inputAnswerItems:['red','blue']}),[]);
    assert.deepEqual(validateQuiz({...base,inputAnswerMode:'list',inputAnswerItems:['hostname -I','hostname -i']}),[]);
});
test('combined responses are stored once and corrections expire if any expected element changes',()=>{
    const values=new Map();globalThis.window={localStorage:{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)},dispatchEvent(){}};
    const q={...base,inputAnswerMode:'list',inputAnswerItems:['red','blue','yellow']};
    const response=api.formatListAnswer(['bleu','rouge','jaune']);
    const id=history.recordQuizAttempt(q,false,'ai',response);
    history.overrideQuizAttempt(id,q,response,true);
    assert.equal(history.getRememberedGrade(q,response),true);
    assert.equal(history.getQuizAttempts().length,1);assert.equal(history.getQuizAttempts()[0].response,response);
    assert.equal(history.getQuizAnswerCounts()[history.getQuizStatsKey(q)],1);
    assert.equal(history.getRememberedGrade({...q,inputAnswerItems:['red','blue','green']},response),null);
    const backup=history.exportQuizHistoryJson();values.clear();history.importQuizHistoryJson(backup);
    assert.equal(history.getRememberedGrade(q,response),true);
});
