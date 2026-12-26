import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
const compiled = ts.transpileModule(await fs.readFile('src/lib/quizValidation.ts','utf8'), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {validateQuiz} = await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const base = {quizName:'Example',questionType:'Question',question:'Which month follows October?',questionImage:'',webSearch:'',answerType:'Input',inputAnswer:'November',answers:[]};
const choices=[{text:'November',correct:true},{text:'December',correct:false}];
const fields=q=>validateQuiz(q).map(issue=>issue.field);
const image = url => ({image:url,thumbnail:url,title:'',source:''});
test('valid text references include words, numbers and symbolic answers',()=>{
    for(const inputAnswer of ['November','0','-1','C++','hostname -I']) assert.deepEqual(validateQuiz({...base,inputAnswer}),[]);
});
test('required fields and supported question/answer types are checked',()=>{
    assert.deepEqual(fields({...base,quizName:' ',question:'\n',inputAnswer:' '}),['quizName','question','inputAnswer']);
    assert.deepEqual(fields({...base,questionType:'unknown',answerType:'unknown'}),['questionType','answerType']);
});
test('quiz names reject path traversal, control characters and oversized files while preserving punctuation',()=>{
    for(const quizName of ['../escape','folder/name','folder\\name','a\u0000b','a\nb','.', '..','x'.repeat(251),'é'.repeat(126)]) assert(fields({...base,quizName}).includes('quizName'),quizName);
    for(const quizName of ['Le côté bâbord','Version 1.0','What is this?','Colours: red','CON','é'.repeat(125)]) assert.deepEqual(validateQuiz({...base,quizName}),[]);
});
test('choices require at least two options and exactly one correct answer',()=>{
    assert.deepEqual(fields({...base,answerType:'Text select',answers:[]}),['answers']);
    assert(fields({...base,answerType:'Text select',answers:[choices[0]]}).includes('answers'));
    for(const answers of [choices.map(a=>({...a,correct:false})),choices.map(a=>({...a,correct:true}))]) assert(fields({...base,answerType:'Text select',answers}).includes('correctAnswer'));
    assert.deepEqual(validateQuiz({...base,answerType:'Text select',answers:choices}),[]);
});
test('blank and visually identical text choices are rejected; meaningful case and symbols remain distinct',()=>{
    assert(fields({...base,answerType:'Text select',answers:[choices[0],{text:' ',correct:false}]}).includes('answer-1-text'));
    for(const [a,b] of [['two  words',' two words '],['été','e\u0301te\u0301']]) assert(fields({...base,answerType:'Text select',answers:[{text:a,correct:true},{text:b,correct:false}]}).includes('answer-1-text'));
    for(const [a,b] of [['hostname -I','hostname -i'],['C++','C']]) assert.deepEqual(validateQuiz({...base,answerType:'Text select',answers:[{text:a,correct:true},{text:b,correct:false}]}),[]);
});
test('question images accept saved sources or web queries without requiring a network check',()=>{
    const q={...base,questionType:'Question + Image'};
    assert.deepEqual(fields(q),['questionImage']);
    for(const source of ['images/photo.jpg','file:///storage/emulated/0/photo.jpg','https://example.org/photo.jpg','data:image/png;base64,YQ==','blob:https://localhost/id']) assert.deepEqual(validateQuiz({...q,questionImage:source}),[]);
    assert.deepEqual(validateQuiz({...q,webSearch:'Eiffel Tower'}),[]);
    assert.deepEqual(validateQuiz({...q,webImagePool:[image('https://example.org/photo.jpg')]}),[]);
});
test('random mode needs a query or reviewed photos; a saved fallback alone is insufficient',()=>{
    const q={...base,questionType:'Question + Image',questionImageMode:'random',questionImage:'images/fallback.jpg'};
    assert.deepEqual(fields(q),['webSearch']);
    assert.deepEqual(validateQuiz({...q,webSearch:'Labrador retriever'}),[]);
    assert.deepEqual(validateQuiz({...q,webImagePool:[image('https://example.org/photo.jpg')]}),[]);
    assert(fields({...q,webImagePool:[image('javascript:bad')]}).includes('webSearch'));
});
test('unsafe or malformed image sources and oversized queries are rejected',()=>{
    for(const questionImage of ['javascript:alert(1)','https://','file:','blob:','data:text/html,test']) assert(fields({...base,questionType:'Question + Image',questionImage}).includes('questionImage'));
    assert(fields({...base,questionType:'Question + Image',webSearch:'x'.repeat(201)}).includes('webSearch'));
    assert(fields({...base,questionType:'Question + Image',questionImageMode:'unknown',questionImage:'images/photo.jpg'}).includes('imageMode'));
});
test('image choices need their own sources, with optional labels and unique images or queries',()=>{
    const q={...base,answerType:'Image select',answers:[{image:'images/a.jpg',correct:true},{image:'images/b.jpg',correct:false}]};
    assert.deepEqual(validateQuiz(q),[]);
    assert(fields({...q,answers:[q.answers[0],{correct:false}]}).includes('answer-1-image'));
    assert(fields({...q,answers:[q.answers[0],{...q.answers[0],correct:false}]}).includes('answer-1-image'));
    assert(fields({...q,answers:[{webSearch:'Labrador',correct:true},{webSearch:' labrador ',correct:false}]}).includes('answer-1-image'));
    assert(fields({...q,answers:[q.answers[0],{webSearch:'x'.repeat(201),correct:false}]}).includes('answer-1-webSearch'));
    assert.deepEqual(validateQuiz({...q,answers:[{webSearch:'Labrador',correct:true},{webSearch:'Poodle',correct:false}]}),[]);
});
test('only active fields are validated and validation never mutates the draft',()=>{
    const q={...base,questionImage:'javascript:bad',webSearch:'x'.repeat(201),answers:[{text:'',correct:false}]};
    const before=structuredClone(q);assert.deepEqual(validateQuiz(q),[]);assert.deepEqual(q,before);
    assert.deepEqual(validateQuiz({...base,inputAnswer:'',answerType:'Text select',answers:choices}),[]);
});
