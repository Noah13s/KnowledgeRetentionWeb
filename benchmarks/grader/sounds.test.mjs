import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
const values = new Map();
globalThis.localStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
globalThis.document = { visibilityState: 'visible' };
const emitted = [];
let suspended = 0;
class FakeAudioContext {
    state = 'suspended'; currentTime = 0; destination = {};
    async resume() { this.state = 'running'; }
    async suspend() { suspended++; this.state = 'suspended'; }
    createOscillator() {
        const voice = { frequency: {}, connect() {}, disconnect() {}, start() { emitted.push(voice.frequency.value); }, stop() {} };
        return voice;
    }
    createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
}
globalThis.AudioContext = FakeAudioContext;
const compiled = ts.transpileModule(await fs.readFile('src/lib/sounds.ts', 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const sounds = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const settled = () => new Promise(resolve => setImmediate(resolve));

test('verdict cues differ, mute persists and background cannot play delayed feedback', async () => {
    sounds.playSound('correct'); await settled();
    const correct = emitted.splice(0);
    sounds.playSound('wrong'); await settled();
    assert.notDeepEqual(correct, emitted.splice(0));
    sounds.setSoundSettings({ enabled: false, volume: .4 });
    sounds.playSound('correct'); await settled();
    assert.equal(emitted.length, 0);
    assert.deepEqual(sounds.getSoundSettings(), { enabled: false, volume: .4 });
    sounds.setSoundSettings({ enabled: true, volume: .4 });
    sounds.playSound('correct'); sounds.setSoundAppActive(false); await settled();
    assert.equal(emitted.length, 0);
    assert.ok(suspended > 0);
    sounds.setSoundAppActive(true);
    document.visibilityState = 'hidden'; sounds.playSound('wrong'); await settled();
    assert.equal(emitted.length, 0);
    document.visibilityState = 'visible';
    sounds.setSoundSettings({ enabled: true, volume: 0 }); sounds.playSound('tap'); await settled();
    assert.equal(emitted.length, 0);
    sounds.setSoundAppActive(false);
});
