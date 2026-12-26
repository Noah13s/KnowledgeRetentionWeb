import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { adb, connectPhone } from './phone-cdp.mjs';

const serial=process.argv[2]??'b18b1fa5';
await adb(serial,['shell','am','start','-n','com.knowledgeretention.app/.MainActivity']);
async function connectReady() {
    const started=Date.now();
    for (;;) {
        try { return await connectPhone(serial); }
        catch(error) { if(Date.now()-started>15000)throw error; await new Promise(resolve=>setTimeout(resolve,200)); }
    }
}
const phone=await connectReady(), checks=[];
const protectedKeys=['knowledgeRetention.learningHistory.v1','knowledgeRetention.backupStatus.v1','localLlm.config','knowledgeRetention.sounds.v1'];
const digest=`(async()=>{const data=JSON.stringify(${JSON.stringify(protectedKeys)}.map(key=>[key,localStorage.getItem(key)]));return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data)))].map(x=>x.toString(16).padStart(2,'0')).join('');})()`;
const before=await phone.evaluate(digest), originalPath=await phone.evaluate('location.pathname');
assert.equal(await phone.evaluate("!!document.querySelector('.quiz-editor-screen')||!!document.querySelector('.quiz-player-screen')"),false,'Leave any current quiz/editor before this developer check.');
let fixtureInstalled=false;
const injection=`(()=>{
    const categories=[{id:'validation-fixture',Name:'Validation checks',Description:'',ImageFile:'',quizFiles:[],subCategories:[]}];
    const files=new Map([['categories.json',JSON.stringify({categories})]]), storage=new Map();
    storage.set('localLlm.config',JSON.stringify({mode:'offline'}));
    storage.set('quizReminders.settings',JSON.stringify({enabled:false}));
    storage.set('knowledgeRetention.sounds.v1',JSON.stringify({enabled:false,volume:0}));
    window.__validationFixture={files,writes:[],installed:false};
    const get=Storage.prototype.getItem,set=Storage.prototype.setItem,remove=Storage.prototype.removeItem;
    Storage.prototype.getItem=function(key){return this===localStorage?storage.get(key)??null:get.call(this,key);};
    Storage.prototype.setItem=function(key,value){if(this===localStorage)storage.set(key,String(value));else set.call(this,key,value);};
    Storage.prototype.removeItem=function(key){if(this===localStorage)storage.delete(key);else remove.call(this,key);};
    const missing=()=>Promise.reject({code:'OS-PLUG-FILE-0008',message:'Entry does not exist.'});
    function install(){
        if(!window.Capacitor?.nativePromise)return false;
        const native=window.Capacitor.nativePromise;
        window.Capacitor.nativePromise=function(plugin,method,args={}){
            if(plugin==='LocalNotifications')return Promise.resolve(method==='getPending'?{notifications:[]}:{display:'denied'});
            if(plugin==='Filesystem'){
                const path=args.path??'';
                if(method==='getUri')return Promise.resolve({uri:'file:///validation-fixture/'+path});
                if(method==='readFile')return files.has(path)?Promise.resolve({data:files.get(path)}):missing();
                if(method==='stat'){
                    if(['images','quizzes'].includes(path)||[...files.keys()].some(key=>key.startsWith(path+'/')))return Promise.resolve({type:'directory',size:0});
                    return files.has(path)?Promise.resolve({type:'file',size:files.get(path).length}):missing();
                }
                if(method==='readdir'){
                    const entries=new Map();
                    for(const name of files.keys())if(name.startsWith(path+'/')){const tail=name.slice(path.length+1),child=tail.split('/')[0];entries.set(child,{name:child,type:tail.includes('/')?'directory':'file'});}
                    return Promise.resolve({files:[...entries.values()]});
                }
                if(['mkdir','writeFile','deleteFile','rmdir'].includes(method)){
                    window.__validationFixture.writes.push({method,path});
                    if(method==='writeFile')files.set(path,args.data);
                    if(method==='deleteFile')files.delete(path);
                    return Promise.resolve({uri:'file:///validation-fixture/'+path});
                }
                return Promise.reject(new Error('Unsupported fixture filesystem operation: '+method));
            }
            return native.call(this,plugin,method,args);
        };
        window.__validationFixture.installed=true;return true;
    }
    if(!install()){const timer=setInterval(()=>{if(install())clearInterval(timer);},1);}
})();`;
async function waitFor(expression,timeout=15000){
    const start=Date.now();
    while(Date.now()-start<timeout){if(await phone.evaluate(expression))return;await new Promise(resolve=>setTimeout(resolve,100));}
    const state=await phone.evaluate(`({path:location.pathname,header:document.querySelector('h1')?.textContent,visibility:document.visibilityState,fixture:window.__validationFixture?.installed,buttons:[...document.querySelectorAll('button')].map(e=>e.textContent.trim()).slice(0,12)})`,10000);
    throw new Error('Validation phone check timed out: '+expression+'; '+JSON.stringify(state));
}
async function act(expression){
    const result=await phone.command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
}
async function button(label){
    await waitFor(`[...document.querySelectorAll('button')].some(e=>e.textContent.trim()===${JSON.stringify(label)}&&!e.disabled)`);
    await act(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(label)}).click()`);
}
async function field(name,value){
    const selector=`[data-validation-field="${name}"]`;
    await waitFor(`!!document.querySelector(${JSON.stringify(selector)})`);
    await act(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});const prototype=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`);
}
async function noWrite(){assert.equal(await phone.evaluate("window.__validationFixture.writes.filter(x=>x.method==='writeFile'&&x.path.startsWith('quizzes/')).length"),0);}
const messages=()=>phone.evaluate("[...document.querySelectorAll('.quiz-validation-summary li')].map(e=>e.innerText)");
function record(id){checks.push({id,passed:true});console.log(id+': passed');}

try{
    // Patch the live bridge after Capacitor initializes; this WebView may replace
    // early document hooks while installing its own bridge. All writes are mocked.
    fixtureInstalled=true;
    await phone.evaluate(injection);
    await waitFor('window.__validationFixture?.installed');
    await waitFor('!!document.querySelector(\'a[href="/category"]\')');
    await act('document.querySelector(\'a[href="/category"]\').click()');
    await waitFor('!!document.querySelector(".category-screen")');
    await button('Quiz');
    await waitFor('!!document.querySelector("#quiz-name")');
    await button('Create');
    await waitFor('!!document.querySelector(".quiz-validation-summary")');
    assert.equal((await messages()).length,3);await noWrite();
    await waitFor('document.activeElement?.id==="quiz-name"');
    record('blank-form-blocked-and-first-field-focused');

    await act('[...document.querySelectorAll(".quiz-validation-summary button")].find(e=>e.innerText==="Enter the question.").click()');
    await waitFor('document.activeElement?.id==="quiz-question"');record('error-summary-focus-link');
    await act('(()=>{const e=document.querySelector(".quiz-validation-summary");e.tabIndex=-1;e.focus();document.querySelector(".quiz-editor-form").scrollTop=0;})()');
    await new Promise(resolve=>setTimeout(resolve,350));
    await adb(serial,['shell','screencap','-p','/sdcard/knowledge-validation-check.png']);
    await adb(serial,['pull','/sdcard/knowledge-validation-check.png','benchmarks/grader/.local/quiz-validation-phone.png']);
    await adb(serial,['shell','rm','/sdcard/knowledge-validation-check.png']);
    assert.equal(await phone.evaluate('document.documentElement.scrollWidth>innerWidth'),false);record('phone-layout-no-horizontal-overflow');

    await field('quizName','Validation example');await field('question','Which month follows October?');await field('answerType','Input');await button('Create');
    assert((await messages()).some(x=>x.includes('correct answer for the grader')));await noWrite();record('missing-grader-answer-blocked');
    await field('inputAnswer','November');await field('questionType','Question + Image');await button('Create');
    assert((await messages()).some(x=>x.includes('Choose a question image')));await noWrite();record('missing-question-image-blocked');
    await field('imageMode','random');await button('Create');
    assert((await messages()).some(x=>x.includes('reviewed photos for random images')));await noWrite();record('random-photo-query-required');
    await field('webSearch','Eiffel Tower');await waitFor('!document.querySelector(".quiz-validation-summary")');record('query-resolves-image-validation');

    await field('questionType','Question');await field('answerType','Text select');await button('Add answer');await button('Add answer');
    await field('answer-0-text','November');await field('answer-1-text','November');await button('Create');
    assert((await messages()).some(x=>x.includes('exactly one correct')));assert((await messages()).some(x=>x.includes('duplicates answer')));await noWrite();record('correct-choice-and-duplicates-enforced');
    await act('document.querySelectorAll(\'input[name="correctAnswer"]\')[0].click()');await field('answer-1-text','December');
    await waitFor('!document.querySelector(".quiz-validation-summary")');record('inline-errors-clear-as-fields-are-fixed');
    await act('document.querySelector(".quiz-editor-answer-row button").click()');await button('Create');
    assert((await messages()).some(x=>x.includes('at least two')));assert((await messages()).some(x=>x.includes('exactly one correct')));await noWrite();record('removing-correct-choice-requires-repair');
    await button('Add answer');await field('answer-1-text','November');await act('document.querySelectorAll(\'input[name="correctAnswer"]\')[1].click()');
    await field('answerType','Image select');await button('Create');
    assert((await messages()).filter(x=>x.includes('image or enter a search query for answer')).length===2);await noWrite();record('each-image-choice-needs-a-source');
    await field('answer-0-webSearch','Eiffel Tower');await field('answer-1-webSearch','Eiffel Tower');await button('Create');
    assert((await messages()).some(x=>x.includes('duplicates answer')));await noWrite();record('duplicate-image-queries-blocked');
    await field('answer-0-webSearch','Big Ben');await field('question','Which photo shows the Eiffel Tower?');
    await act(`(()=>{const inputs=[...document.querySelectorAll('input[placeholder="Answer label"]')];const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;['Big Ben','Eiffel Tower'].forEach((value,i)=>{set.call(inputs[i],value);inputs[i].dispatchEvent(new Event('input',{bubbles:true}));});})()`);
    await waitFor('!document.querySelector(".quiz-validation-summary")');await button('Create');await waitFor('!document.querySelector(".quiz-editor-screen")');
    const saved=await phone.evaluate(`(()=>{const f=window.__validationFixture;const writes=f.writes.filter(x=>x.method==='writeFile'&&x.path.startsWith('quizzes/'));const data=JSON.parse(f.files.get(writes[0].path));return {writes:writes.length,answerType:data.answerType,correct:data.answers.filter(a=>a.correct).length,queries:data.answers.map(a=>a.webSearch)};})()`);
    assert.deepEqual(saved,{writes:1,answerType:'Image select',correct:1,queries:['Big Ben','Eiffel Tower']});record('valid-quiz-saves-once-in-memory');
    await button('Quiz');await field('quizName','Validation example');await field('question','Which monument?');await field('answerType','Input');await field('inputAnswer','Eiffel Tower');await button('Create');
    await waitFor('!!document.querySelector(".quiz-editor-save-error")');
    assert((await phone.evaluate('document.querySelector(".quiz-editor-save-error").innerText')).includes('already exists'));
    assert.equal(await phone.evaluate("window.__validationFixture.writes.filter(x=>x.method==='writeFile'&&x.path.startsWith('quizzes/')).length"),1);record('existing-file-collision-preserved');
    await waitFor('document.activeElement?.id==="quiz-name"');
}finally{
    try {
        if(fixtureInstalled){await act(`history.replaceState(null,'',${JSON.stringify(originalPath)})`);await phone.command('Page.reload');await waitFor('!!document.querySelector("h1")');}
        assert.equal(await phone.evaluate(digest),before,'User history, model settings, backup flag and sound settings must remain intact');
    } finally { phone.close(); }
}
record('original-user-state-restored');
await fs.writeFile('benchmarks/grader/.local/validation-phone-results.json',JSON.stringify({checks},null,2));
