export type SoundCue = 'tap' | 'correct' | 'wrong' | 'complete' | 'error';
export interface SoundSettings { enabled: boolean; volume: number }
const STORAGE_KEY = 'knowledgeRetention.sounds.v1';
let context: AudioContext | null = null;
let foreground = true;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const voices = new Set<OscillatorNode>();

export function getSoundSettings(): SoundSettings {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
        return { enabled: saved.enabled !== false,
            volume: typeof saved.volume === 'number' && Number.isFinite(saved.volume) ? Math.max(0, Math.min(1, saved.volume)) : .55 };
    } catch { return { enabled: true, volume: .55 }; }
}

export function setSoundSettings(settings: SoundSettings) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: settings.enabled,
        volume: Math.max(0, Math.min(1, settings.volume)) }));
    if (!settings.enabled || settings.volume <= 0) stopSounds();
}

function stopSounds() {
    clearTimeout(idleTimer);
    for (const voice of voices) { try { voice.stop(); } catch { /* Already finished. */ } }
    voices.clear();
    if (context && context.state !== 'closed') void context.suspend().catch(() => {});
}

export function setSoundAppActive(active: boolean) {
    foreground = active;
    if (!active) stopSounds();
}

// Synthesized locally: no network, audio download, or continuously playing loop.
const notes: Record<SoundCue, [number, number, number][]> = {
    tap: [[780, 0, .035]],
    correct: [[523.25, 0, .1], [659.25, .08, .1], [783.99, .16, .19]],
    wrong: [[246.94, 0, .13], [196, .12, .2]],
    complete: [[523.25, 0, .1], [659.25, .1, .1], [783.99, .2, .1], [1046.5, .3, .25]],
    error: [[330, 0, .07], [330, .12, .07]],
};

export function playSound(cue: SoundCue = 'tap') {
    const settings = getSoundSettings();
    if (!foreground || !settings.enabled || settings.volume === 0 || document.visibilityState === 'hidden') return;
    try {
        context ??= new AudioContext();
        const audio = context;
        // Called during interactions to unlock audio; async grading can reuse this context.
        void audio.resume().then(() => {
            const current = getSoundSettings();
            if (!foreground || !current.enabled || current.volume === 0 || document.visibilityState === 'hidden') return;
            clearTimeout(idleTimer);
            const start = audio.currentTime + .005;
            for (const [frequency, offset, duration] of notes[cue]) {
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();
                oscillator.type = cue === 'wrong' ? 'triangle' : 'sine';
                oscillator.frequency.value = frequency;
                const time = start + offset;
                const amplitude = current.volume * (cue === 'tap' ? .055 : .14);
                gain.gain.setValueAtTime(0, time);
                gain.gain.linearRampToValueAtTime(amplitude, time + .008);
                gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
                oscillator.connect(gain); gain.connect(audio.destination);
                voices.add(oscillator);
                oscillator.onended = () => { voices.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
                oscillator.start(time); oscillator.stop(time + duration + .01);
            }
            idleTimer = setTimeout(() => { if (!voices.size) void audio.suspend().catch(() => {}); }, 700);
        }).catch(() => {});
    } catch { /* Sound support must never block an interaction or grading. */ }
}

export function installInteractionSounds(): () => void {
    const click = (event: Event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[data-sound="none"]')) return;
        const control = target?.closest('button, a[href], [role="button"]');
        if (!control || control.matches(':disabled, [aria-disabled="true"]')) return;
        playSound('tap');
    };
    const change = (event: Event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.matches('select, input[type="checkbox"], input[type="radio"]') && !target.closest('[data-sound="none"]')) playSound('tap');
    };
    document.addEventListener('click', click, true);
    document.addEventListener('change', change, true);
    return () => { document.removeEventListener('click', click, true); document.removeEventListener('change', change, true); stopSounds(); };
}
