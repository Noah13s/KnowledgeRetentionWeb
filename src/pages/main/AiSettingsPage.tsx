import { useEffect, useState } from 'react';
import {
    getLlmStatus, getLlmConfig, setLlmConfig, resetLlmConfig, downloadModel,
    deleteModelFromDevice, getDownloadProgress, getLastCompletionStats,
    getLlmRuntime, judgeAnswerWithLlm, prepareGraderForQuestion, preloadLocalLlm,
    unloadLocalLlm, warmupLocalLlmIfDownloaded,
    LITERT_MODEL_URL,
} from '../../lib/localLlm';
import type { LlmStatus, LlmConfig, DownloadProgress, CompletionStats } from '../../lib/localLlm';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import { getQuizReminderPermission, getQuizReminderSettings, setQuizReminderSettings } from '../../lib/quizReminders';
import type { QuizReminderSettings } from '../../lib/quizReminders';
import { showToast } from '../../lib/toast';
import { getSoundSettings, setSoundSettings, playSound } from '../../lib/sounds';
import './AiSettingsPage.css';

function formatBytes(bytes: number | null): string {
    if (!bytes) return '—';
    const gb = bytes / (1024 * 1024 * 1024);
    return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

export default function AiSettingsPage() {
    const runtime = getLlmRuntime();
    const [status, setStatus] = useState<LlmStatus>({
        runtime,
        serviceAvailable: runtime === 'ollama' ? false : null,
        error: null,
        isModelOnDevice: false, isLoaded: false, isLoading: false, modelDesc: null,
        modelSizeBytes: null, gpuEnabled: null, reasonNoGPU: null,
    });
    const [progress, setProgress] = useState<DownloadProgress>({ isDownloading: false, downloadedBytes: 0, totalBytes: null });
    const [config, setConfigState] = useState<LlmConfig>(getLlmConfig());
    const [isBusy, setIsBusy] = useState(false);
    const [testQuestion, setTestQuestion] = useState('What color is the sky?');
    const [testExpected, setTestExpected] = useState('Blue');
    const [testAnswer, setTestAnswer] = useState('blue');
    const [testResult, setTestResult] = useState<string | null>(null);
    const [testStats, setTestStats] = useState<CompletionStats | null>(null);
    const [isTesting, setIsTesting] = useState(false);
    const [reminderSettings, setReminderSettings] = useState<QuizReminderSettings>(getQuizReminderSettings());
    const [reminderPermission, setReminderPermission] = useState('checking');
    const [soundSettings, setSoundSettingsState] = useState(getSoundSettings);

    async function refresh() {
        setStatus(await getLlmStatus());
        setProgress(getDownloadProgress());
    }

    useEffect(() => {
        const initialRefresh = window.setTimeout(() => void refresh(), 0);
        void getQuizReminderPermission().then(setReminderPermission);
        const interval = window.setInterval(() => void refresh(), 1000);
        return () => {
            window.clearTimeout(initialRefresh);
            window.clearInterval(interval);
        };
    }, []);

    useEffect(() => {
        if (!status.isLoaded || !testQuestion.trim() || !testExpected.trim()) return;
        const timer = window.setTimeout(() => {
            void prepareGraderForQuestion(testQuestion, testExpected);
        }, 500);
        return () => window.clearTimeout(timer);
    }, [status.isLoaded, testExpected, testQuestion]);

    async function handleDownload() {
        setIsBusy(true);
        try {
            await downloadModel();
            if (await warmupLocalLlmIfDownloaded()) showToast('AI model is ready to use.');
        } catch (error) {
            console.error('Failed to download model:', error);
            showToast(runtime === 'ollama' ? 'Ollama could not pull the model' : 'Model download failed', 'error');
        } finally { setIsBusy(false); void refresh(); }
    }

    async function handleDeleteFromDevice() {
        const confirmation = runtime === 'ollama'
            ? `Delete ${config.ollamaModel} from Ollama on this computer?`
            : 'Delete the downloaded model file from this device?';
        if (!window.confirm(confirmation)) return;
        setIsBusy(true);
        try { await deleteModelFromDevice(); showToast('AI model deleted'); }
        catch (error) { console.error(error); showToast('Could not delete AI model', 'error'); }
        finally { setIsBusy(false); void refresh(); }
    }

    async function handleLoad() {
        setIsBusy(true);
        try { await preloadLocalLlm(); showToast('AI grader ready'); }
        catch (error) { console.error(error); showToast('Could not load AI model', 'error'); }
        finally { setIsBusy(false); void refresh(); }
    }

    async function handleUnload() {
        setIsBusy(true);
        try { await unloadLocalLlm(); showToast('AI model unloaded'); }
        finally { setIsBusy(false); void refresh(); }
    }

    async function handleSaveConfig() {
        setIsBusy(true);
        try { await setLlmConfig(config); showToast('Advanced AI settings saved'); }
        finally { setIsBusy(false); void refresh(); }
    }

    async function handleModeChange(mode: LlmConfig['mode']) {
        setIsBusy(true); setTestResult(null); setTestStats(null);
        try {
            await setLlmConfig({ mode });
            setConfigState(getLlmConfig());
            await refresh();
            showToast(mode === 'online' ? 'Online grading selected' : 'Offline grading selected');
        } finally { setIsBusy(false); }
    }

    async function handleResetConfig() {
        await resetLlmConfig(); setConfigState(getLlmConfig()); void refresh(); showToast('AI settings reset');
    }

    async function handleTest() {
        setIsTesting(true); setTestResult(null); setTestStats(null);
        try {
            setTestResult(await judgeAnswerWithLlm(testQuestion, testExpected, testAnswer) ? 'correct' : 'wrong');
            setTestStats(getLastCompletionStats());
        } catch (error) { console.error(error); setTestResult('error'); }
        finally { setIsTesting(false); }
    }

    async function saveReminderSettings(next: QuizReminderSettings) {
        setReminderSettings(next);
        try {
            const enabled = await setQuizReminderSettings(next);
            setReminderPermission(await getQuizReminderPermission());
            showToast(next.enabled && !enabled ? 'Notification permission was not granted' : 'Reminder settings saved', next.enabled && !enabled ? 'error' : 'success');
        } catch (error) { console.error(error); showToast('Could not save reminder settings', 'error'); }
    }

    const downloadPercent = progress.totalBytes && progress.totalBytes > 0
        ? Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100)) : null;
    const statusText = status.isLoading
        ? 'Loading model…'
        : status.isLoaded
            ? 'Ready to grade'
            : status.runtime === 'server'
                ? status.serviceAvailable ? 'Server grader starting…' : 'Server unavailable'
            : status.runtime === 'ollama' && status.serviceAvailable === false
                ? 'Ollama not reachable'
                : status.isModelOnDevice
                    ? status.runtime === 'ollama' ? 'Installed in Ollama' : 'Downloaded, not loaded'
                    : status.runtime === 'ollama' ? 'Model not installed in Ollama' : 'Model not downloaded';
    const origin = window.location.origin;

    return (
        <div className="screen settings-screen">
            <PageHeader title="Settings" subtitle="Sound, reminders and AI grading" />
            <div className="screen-scroll settings-scroll stack">
                <section className="card-panel settings-section">
                    <h2 className="section-title">Sound effects</h2>
                    <p className="section-copy">Answer feedback and soft sounds for taps and selections. Works offline.</p>
                    <label className="settings-row toggle-row" data-sound="none"><span><strong>Enable sounds</strong><small>Uses your device’s media volume.</small></span><input type="checkbox" checked={soundSettings.enabled} onChange={event => {
                        const next = { ...soundSettings, enabled: event.target.checked };
                        setSoundSettings(next); setSoundSettingsState(next); if (next.enabled) playSound('tap');
                    }} /></label>
                    <label className="settings-row"><span><strong>Sound volume</strong><small>{Math.round(soundSettings.volume * 100)}%</small></span><input aria-label="Sound volume" type="range" min="0" max="100" value={Math.round(soundSettings.volume * 100)} disabled={!soundSettings.enabled} onChange={event => {
                        const next = { ...soundSettings, volume: Number(event.target.value) / 100 };
                        setSoundSettings(next); setSoundSettingsState(next);
                    }} onPointerUp={() => playSound('tap')} /></label>
                    <div className="inline-actions" data-sound="none">
                        <button disabled={!soundSettings.enabled || soundSettings.volume === 0} onClick={() => playSound('correct')}>Preview correct</button>
                        <button disabled={!soundSettings.enabled || soundSettings.volume === 0} onClick={() => playSound('wrong')}>Preview wrong</button>
                    </div>
                </section>
                <section className="card-panel settings-section">
                    <div className="settings-section-heading"><div className="settings-section-icon"><Icon name="quiz" /></div><div><h2 className="section-title">Daily quiz reminder</h2><p className="section-copy">Build a small daily learning habit.</p></div></div>
                    <label className="settings-row toggle-row"><span><strong>Remind me every day</strong><small>{reminderPermission === 'granted' ? 'Notifications allowed' : reminderPermission === 'denied' ? 'Permission denied in Android settings' : 'Permission requested when enabled'}</small></span><input type="checkbox" checked={reminderSettings.enabled} onChange={(event) => void saveReminderSettings({ ...reminderSettings, enabled: event.target.checked })} /></label>
                    {reminderSettings.enabled && reminderPermission !== 'granted' && reminderPermission !== 'unavailable' && <button className="button-primary" onClick={() => void saveReminderSettings(reminderSettings)}>Allow notifications</button>}
                    <label className="settings-row"><span><strong>First reminder</strong><small>Further nudges arrive two and four hours later.</small></span><input type="time" value={reminderSettings.firstReminderTime} disabled={!reminderSettings.enabled} onChange={(event) => void saveReminderSettings({ ...reminderSettings, firstReminderTime: event.target.value })} /></label>
                    <label className="settings-row toggle-row"><span><strong>Ask me to do another</strong><small>One follow-up after your first quiz.</small></span><input type="checkbox" checked={reminderSettings.askForAnother} disabled={!reminderSettings.enabled} onChange={(event) => void saveReminderSettings({ ...reminderSettings, askForAnother: event.target.checked })} /></label>
                </section>

                <section className="card-panel settings-section ai-status-card">
                    <div className="settings-section-heading"><div className="settings-section-icon"><Icon name="brain" /></div><div><h2 className="section-title">AI answer grading</h2><p className="section-copy">{runtime === 'server' ? 'Gemma 4 E4B runs on your private server. Only the submitted quiz and grading examples are sent.' : runtime === 'ollama' ? 'Offline grading uses Ollama on this computer.' : 'Gemma 4 E4B runs on this phone. No connection to your server is made.'}</p></div></div>
                    <label>Grading mode<select aria-label="Grading mode" value={getLlmConfig().mode} disabled={isBusy || isTesting || progress.isDownloading} onChange={event => void handleModeChange(event.target.value as LlmConfig['mode'])}>
                        <option value="offline">Offline · on this device</option><option value="online">Online · private server</option>
                    </select></label>
                    {runtime === 'server' && <div className="stack">
                        <label>Server address<input type="url" autoCapitalize="none" value={config.serverUrl} onChange={event => setConfigState(prev => ({ ...prev, serverUrl: event.target.value }))} /></label>
                        <label>Server access key<input type="password" autoCapitalize="none" autoComplete="off" spellCheck={false} value={config.serverToken} onChange={event => setConfigState(prev => ({ ...prev, serverToken: event.target.value }))} /></label>
                        <button onClick={handleSaveConfig} disabled={isBusy || isTesting}>Save server connection</button>
                        <small className="muted-help">If the server cannot be reached, grading stops. Choose offline mode to grade locally.</small>
                    </div>}
                    {runtime === 'native' && !status.isModelOnDevice && /Qwen3-4B-Instruct-2507-Q4_K_M\.gguf/i.test(config.modelUrl) && <p className="section-copy">Download the recommended model once (2.5 GB). After setup, answer grading works fully offline.</p>}
                    {runtime === 'native' && !status.isModelOnDevice && config.modelUrl === LITERT_MODEL_URL && <p className="section-copy">Download the recommended Gemma 4 E4B model once (3.66 GB). After setup, answer grading works fully offline.</p>}
                    <div className={`status-pill ${status.isLoaded ? 'success' : status.isLoading ? 'warning' : status.serviceAvailable === false ? 'error' : 'muted'}`}>{statusText}</div>
                    {runtime === 'server' && status.error && <p role="status" className="section-copy">{status.error}</p>}
                    {runtime === 'ollama' && status.serviceAvailable === false && (
                        <div className="ollama-help" role="status">
                            <strong>Connect this site to Ollama</strong>
                            <span>Install and start Ollama, then allow this exact web origin and restart Ollama:</span>
                            <code>OLLAMA_ORIGINS={origin}</code>
                            <small>{status.error ?? `Expected Ollama at ${config.ollamaEndpoint}.`}</small>
                        </div>
                    )}
                    {progress.isDownloading && <div className="download-progress"><div className="download-progress__track"><div style={{ width: downloadPercent !== null ? `${downloadPercent}%` : '100%' }} /></div><small>{formatBytes(progress.downloadedBytes)}{progress.totalBytes ? ` / ${formatBytes(progress.totalBytes)} (${downloadPercent}%)` : ''}</small></div>}
                    {runtime !== 'server' && <div className="inline-actions">
                        <button className="button-primary" onClick={handleDownload} disabled={isBusy || progress.isDownloading || status.isModelOnDevice || status.serviceAvailable === false}>{progress.isDownloading ? runtime === 'ollama' ? 'Pulling…' : 'Downloading…' : status.isModelOnDevice ? runtime === 'ollama' ? 'Installed' : 'Downloaded' : runtime === 'ollama' ? 'Pull model' : 'Download model'}</button>
                        <button onClick={handleLoad} disabled={isBusy || status.isLoaded || status.isLoading || !status.isModelOnDevice}>{status.isLoading ? 'Loading…' : 'Load'}</button>
                        <button onClick={handleUnload} disabled={isBusy || !status.isLoaded}>Unload</button>
                        <button className="button-danger" onClick={handleDeleteFromDevice} disabled={isBusy || !status.isModelOnDevice}>Delete</button>
                    </div>}
                    {runtime === 'server' && status.isLoaded && <div className="model-meta">{status.modelDesc} · server model ready</div>}
                    {status.isModelOnDevice && <div className="model-meta">{status.modelDesc ?? 'Local model'} · {formatBytes(status.modelSizeBytes)}{runtime === 'ollama' ? ' · acceleration managed by Ollama' : ` · GPU ${status.gpuEnabled ? 'on' : 'off'}`}</div>}
                </section>

                <section className="card-panel settings-section grader-test-card">
                    <h2 className="section-title">Test the grader</h2><p className="section-copy">Check how the model judges an answer.</p>
                    <label>Question<input value={testQuestion} onChange={(e) => setTestQuestion(e.target.value)} /></label>
                    <div className="settings-field-grid"><label>Expected answer<input autoCapitalize="none" value={testExpected} onChange={(e) => setTestExpected(e.target.value)} /></label><label>Test answer<input autoCapitalize="none" value={testAnswer} onChange={(e) => setTestAnswer(e.target.value)} /></label></div>
                    <button className="button-primary" onClick={handleTest} disabled={isTesting || !status.isLoaded}>{isTesting ? 'Grading…' : 'Run test'}</button>
                    {!status.isLoaded && <small className="muted-help">Load the model before testing.</small>}
                    {testResult && <div className={`grader-result ${testResult}`}>{testResult === 'correct' ? 'Correct' : testResult === 'wrong' ? 'Wrong' : 'Grading failed'}</div>}
                    {testStats && <small className="muted-help">{testStats.tokensPredicted !== null ? `${testStats.tokensPredicted} output tokens in ` : ''}{testStats.elapsedMs.toFixed(0)} ms total, including prompt processing</small>}
                    {testStats?.reason && <p className="section-copy">{testStats.reason}</p>}
                </section>

                {runtime !== 'server' && <details className="disclosure">
                    <summary>Advanced AI settings</summary>
                    <div className="disclosure__content stack advanced-settings">
                        {runtime === 'ollama' ? (
                            <div className="settings-field-grid">
                                <label>Ollama endpoint<input value={config.ollamaEndpoint} onChange={(e) => setConfigState((prev) => ({ ...prev, ollamaEndpoint: e.target.value }))} /></label>
                                <label>Ollama model<input value={config.ollamaModel} onChange={(e) => setConfigState((prev) => ({ ...prev, ollamaModel: e.target.value }))} /></label>
                            </div>
                        ) : (
                            <label>Model URL<input value={config.modelUrl} onChange={(e) => setConfigState((prev) => ({ ...prev, modelUrl: e.target.value }))} /></label>
                        )}
                        <div className="settings-field-grid">
                            <label>Context size<input type="number" value={config.n_ctx} onChange={(e) => setConfigState((prev) => ({ ...prev, n_ctx: Number(e.target.value) }))} /></label>
                            <label>Threads<input type="number" value={config.n_threads} onChange={(e) => setConfigState((prev) => ({ ...prev, n_threads: Number(e.target.value) }))} /></label>
                            {runtime === 'native' && !/\.litertlm(?:\?|$)/i.test(config.modelUrl) && <label>GPU layers<input type="number" value={config.n_gpu_layers} onChange={(e) => setConfigState((prev) => ({ ...prev, n_gpu_layers: Number(e.target.value) }))} /></label>}
                        </div>
                        <p className="section-copy">Changing the endpoint, model, context, threads, or GPU layers unloads the current model when applicable.</p>
                        {!(runtime === 'native' && /\.litertlm(?:\?|$)/i.test(config.modelUrl)) && <label>Model chat format<select value={config.graderTemplate} onChange={(e) => setConfigState(prev => ({ ...prev, graderTemplate: e.target.value as LlmConfig['graderTemplate'] }))}>
                            <option value="auto">Detect from model name</option><option value="qwen3-instruct">Qwen3 Instruct 2507</option><option value="qwen3">Qwen3</option><option value="gemma3">Gemma 3</option><option value="lfm2">LFM2</option><option value="deepseek">DeepSeek R1</option>
                        </select></label>}
                        <small className="muted-help">The quiz grader uses deterministic sampling and a fixed output budget for consistent results.</small>
                        <div className="inline-actions"><button className="button-primary" onClick={handleSaveConfig} disabled={isBusy}>Save</button><button className="button-secondary" onClick={handleResetConfig} disabled={isBusy}>Reset defaults</button></div>
                    </div>
                </details>}
            </div>
        </div>
    );
}
