import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { adb, connectPhone } from './phone-cdp.mjs';

const serial = process.argv[2] ?? 'b18b1fa5';
const rows = [];
const cat = (id, children = []) => ({ id, Name: id, Description: '', ImageFile: '', quizFiles: [], subCategories: children });
const categories = [cat('SFX test', [cat('Included'), cat('Excluded', [cat('Excluded child')])])];
const quizzes = ['SFX test', 'Included', 'Excluded', 'Excluded child'].map(categoryId => ({
    categoryId, category: categoryId === 'SFX test' ? categoryId : `SFX test/${categoryId}`,
    quizName: categoryId, questionType: 'Question', question: `Test ${categoryId}`, questionImage: '', webSearch: '',
    answerType: 'Text select', inputAnswer: '', answers: [{ text: 'Yes', correct: true }, { text: 'No', correct: false }],
}));
// Native file calls and test progress are isolated in memory; user files are never written.
function injection(tree) {
    return `(() => {
        window.__fixture = { categories: ${JSON.stringify(tree)}, quizzes: ${JSON.stringify(quizzes)}, writes: [], sounds: [], contexts: [] };
        const store = new Map();
        const keys = new Set(['knowledgeRetention.learningHistory.v1', 'knowledgeRetention.backupStatus.v1', 'knowledgeRetention.sounds.v1', 'quizReminders.dailyProgress', 'quizReminders.lastSync']);
        const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
        Storage.prototype.getItem = function(key) { return keys.has(key) ? store.get(key) ?? null : get.call(this, key); };
        Storage.prototype.setItem = function(key, value) { if(keys.has(key)) store.set(key,value); else set.call(this,key,value); };
        const create = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function() {
            const voice = create.call(this), start = voice.start;
            if (!window.__fixture.contexts.includes(this)) window.__fixture.contexts.push(this);
            voice.start = (...args) => { window.__fixture.sounds.push({frequency:voice.frequency.value,state:this.state}); return start.apply(voice,args); };
            return voice;
        };
        function install() {
            if (!window.Capacitor?.nativePromise) return false;
            const native = window.Capacitor.nativePromise;
            window.Capacitor.nativePromise = function(plugin, method, args = {}) {
                if(plugin === 'LocalNotifications') return Promise.resolve(method === 'getPending' ? {notifications:[]} : {display:'granted'});
                if(plugin === 'Filesystem') {
                    if(method === 'writeFile' || method === 'mkdir' || method === 'deleteFile' || method === 'rmdir') {
                        window.__fixture.writes.push({method,path:args.path});
                        if(args.path === 'categories.json') window.__fixture.categories = JSON.parse(args.data).categories;
                        return Promise.resolve({uri:'memory://test'});
                    }
                    if(method === 'readFile' && args.path === 'categories.json') return Promise.resolve({data:JSON.stringify({categories:window.__fixture.categories})});
                    if(method === 'readdir' && args.path.startsWith('quizzes')) return Promise.resolve({files:args.path === 'quizzes' ? [{name:'sfx-fixture.json',type:'file'}] : []});
                    if(method === 'readFile' && args.path.startsWith('quizzes')) return Promise.resolve({data:JSON.stringify(window.__fixture.quizzes)});
                    if(method === 'stat' && ['images','quizzes'].includes(args.path)) return Promise.resolve({type:'directory'});
                }
                return native.call(this,plugin,method,args);
            };
            window.__fixture.installed = true;
            return true;
        }
        if(!install()) { const timer=setInterval(() => {if(install())clearInterval(timer);},1); }
    })();`;
}
const phone = await connectPhone(serial);
await phone.command('Page.enable');
let identifier;
async function waitFor(expression, timeout = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        if (await phone.evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw new Error(`Phone check timed out: ${expression}`);
}
async function act(expression) {
    const result = await phone.command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
}
async function button(label) {
    const quoted = JSON.stringify(label);
    await waitFor(`[...document.querySelectorAll('button')].some(b=>b.innerText===${quoted}&&!b.disabled)`);
    await act(`[...document.querySelectorAll('button')].find(b=>b.innerText===${quoted}).click()`);
}
async function card(label) {
    const selector = `.category-grid .card[aria-label=${JSON.stringify(label)}]`;
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    await act(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
async function selection(label) { await button('Select'); await card(label); }
function record(id) { rows.push({ id, passed: true }); console.log(`${id}: passed`); }
try {
    identifier = (await phone.command('Page.addScriptToEvaluateOnNewDocument', { source: injection(categories) })).identifier;
    await phone.command('Page.reload');
    await waitFor('Boolean(window.__fixture?.installed && document.querySelector(\'a[href="/category"]\'))');
    await act(`document.querySelector('a[href="/category"]').click()`);
    await card('SFX test'); await selection('Excluded'); await button('Deactivate');
    await waitFor(`document.querySelector('.category-grid [aria-label="Excluded"]')?.innerText.includes('Deactivated')`);
    assert.equal(await phone.evaluate('window.__fixture.categories[0].subCategories[1].disabled'), true);
    await act(`document.querySelector('button[aria-label="Go back"]').click()`);
    await selection('SFX test'); await button('Add quizzes');
    await waitFor(`document.querySelectorAll('.quiz-preview-grid .card').length===2`);
    record('parent-selection-excludes-deactivated-subtree');
    await card('SFX test'); await selection('Included'); await button('Deactivate');
    await waitFor(`document.querySelectorAll('.quiz-preview-grid .card').length===1`);
    record('deactivation-removes-existing-queued-quizzes');
    await selection('Included'); await button('Reactivate');
    await waitFor(`!document.querySelector('.category-grid [aria-label="Included"]').innerText.includes('Deactivated')`);
    await selection('Included'); await button('Add quizzes');
    await waitFor(`document.querySelectorAll('.quiz-preview-grid .card').length===2`);
    record('reactivation-can-add-quizzes-again');
    const persisted = await phone.evaluate('window.__fixture.categories');
    await phone.command('Page.removeScriptToEvaluateOnNewDocument', { identifier }); identifier = null;
    identifier = (await phone.command('Page.addScriptToEvaluateOnNewDocument', { source: injection(persisted) })).identifier;
    await phone.command('Page.reload');
    await waitFor('Boolean(window.__fixture?.installed && document.querySelector(\'a[href="/category"]\'))');
    await act(`document.querySelector('a[href="/category"]').click()`);
    await selection('SFX test'); await button('Add quizzes');
    await waitFor(`document.querySelectorAll('.quiz-preview-grid .card').length===2`);
    record('exclusion-survives-category-reload');
    await button('Start');
    await waitFor(`document.querySelectorAll('.quiz-text-answers button').length===2`);
    await phone.evaluate('window.__fixture.sounds.length=0');
    await act(`document.querySelector('.quiz-text-answers button').click()`); await button('Confirm answer');
    await waitFor('window.__fixture.sounds.some(s=>Math.abs(s.frequency-783.99)<.02&&s.state===\'running\')');
    record('correct-feedback-plays-on-phone-audio-context');
    await button('Next');
    await waitFor(`document.querySelectorAll('.quiz-text-answers button').length===2`);
    await phone.evaluate('window.__fixture.sounds.length=0');
    await act(`document.querySelectorAll('.quiz-text-answers button')[1].click()`); await button('Confirm answer');
    await waitFor('window.__fixture.sounds.some(s=>s.frequency===196&&s.state===\'running\')');
    record('wrong-feedback-plays-distinct-cue');
    await button('Next');
    await waitFor('window.__fixture.sounds.some(s=>s.frequency===1046.5)');
    record('completion-plays-finish-cue');
    await act(`document.querySelector('a[href="/ai"]').click()`);
    await waitFor(`Boolean(document.querySelector('[aria-label="Sound volume"]'))`);
    await act(`document.querySelector('[data-sound="none"] input[type="checkbox"]').click()`);
    await phone.evaluate('window.__fixture.sounds.length=0');
    await act(`document.querySelector('a[href="/category"]').click()`);
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.equal(await phone.evaluate('window.__fixture.sounds.length'), 0);
    record('mute-prevents-interaction-sounds');
    await act(`document.querySelector('a[href="/ai"]').click()`);
    await act(`document.querySelector('[data-sound="none"] input[type="checkbox"]').click()`);
    await button('Preview correct');
    await adb(serial, ['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
    await waitFor('window.__fixture.contexts.every(c=>c.state===\'suspended\')');
    record('background-suspends-audio');
    assert.ok(await phone.evaluate(`window.__fixture.writes.every(w=>w.method==='writeFile'&&w.path==='categories.json')`));
    record('fixture-writes-were-isolated-in-memory');
} finally {
    if (identifier) await phone.command('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(()=>{});
    await phone.command('Page.reload').catch(()=>{});
    phone.close();
    await fs.writeFile('benchmarks/grader/.local/category-sounds-phone.json', JSON.stringify({ checkedAt: new Date().toISOString(), rows }, null, 2));
}
