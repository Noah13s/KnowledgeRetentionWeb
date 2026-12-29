import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { App as CapacitorApp } from '@capacitor/app';
import BottomNav from "./components/BottomNav";
import CategoryPage from "./pages/main/CategoryEditor";
import ImagePage from "./pages/main/ImageLibrary";
import AiSettingsPage from './pages/main/AiSettingsPage';
import Dashboard from './pages/main/Dashboard';
import QuizAssistant from './pages/main/QuizAssistant';
import { ensureAppDataDirectories } from './lib/appData';
import { warmupLocalLlmIfDownloaded, getLlmRuntime, setLlmAppActive } from './lib/localLlm';
import { loadCategoriesJson, loadQuizJsonFiles } from './lib/quizFiles';
import { installInteractionSounds, setSoundAppActive } from './lib/sounds';
import { installLibrarySync, setLibrarySyncActive } from './lib/librarySync';
import type { ToastDetail } from './lib/toast';
import { showToast } from './lib/toast';
import {
  addQuizReminderActionListener,
  initializeQuizReminders,
  refreshQuizReminders,
} from './lib/quizReminders';

function QuizReminderManager() {
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    // Reminder maintenance can schedule hundreds of native alarms. Let the
    // first screen finish loading before doing that background work.
    const reminderTimer = window.setTimeout(() => {
      if (active) void initializeQuizReminders();
    }, 4000);
    let removeNotificationListener: (() => Promise<void>) | undefined;
    let removeAppListener: (() => Promise<void>) | undefined;
    addQuizReminderActionListener(() => navigate('/category')).then((listener) => {
      if (!listener) return;
      if (!active) {
        void listener.remove();
        return;
      }
      removeNotificationListener = listener.remove;
    });

    CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void refreshQuizReminders();
    }).then((listener) => {
      if (!active) {
        void listener.remove();
        return;
      }
      removeAppListener = listener.remove;
    });

    return () => {
      active = false;
      window.clearTimeout(reminderTimer);
      void removeNotificationListener?.();
      void removeAppListener?.();
    };
  }, [navigate]);

  return null;
}

export default function App() {
  const [toast, setToast] = useState<ToastDetail | null>(null);
  useEffect(() => installInteractionSounds(), []);
  useEffect(() => installLibrarySync(), []);
  const routerBase = import.meta.env.BASE_URL === '/'
    ? undefined
    : import.meta.env.BASE_URL.replace(/\/$/, '');

  useEffect(() => {
    let mounted = true;
    let nativeActive = true;
    let nativeEventReceived = false;
    let removeListener: (() => Promise<void>) | undefined;
    const setActive = (active: boolean) => { setLlmAppActive(active); setSoundAppActive(active); setLibrarySyncActive(active); };
    const update = () => setActive(nativeActive && document.visibilityState !== 'hidden');
    const hide = () => setActive(false);
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', update);
    void CapacitorApp.getState().then(({ isActive }) => {
      if (mounted && !nativeEventReceived) { nativeActive = isActive; update(); }
    }).catch(() => {});
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!mounted) return;
      nativeEventReceived = true; nativeActive = isActive; update();
    }).then(listener => {
      if (!mounted) void listener.remove(); else removeListener = listener.remove;
    });
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', update);
      void removeListener?.();
      hide();
    };
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const handleToast = (event: Event) => {
      const detail = (event as CustomEvent<ToastDetail>).detail;
      setToast(detail);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setToast(null), 3200);
    };
    window.addEventListener('app-toast', handleToast);
    return () => {
      window.removeEventListener('app-toast', handleToast);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;

    async function initializeAppDataAndModel() {
      // Start both independent startup jobs immediately. Category pages share
      // the data promise, while quiz grading shares the model warm-up promise.
      void ensureAppDataDirectories()
        .then(() => Promise.all([loadCategoriesJson(), loadQuizJsonFiles()]))
        .catch((error) => console.warn('Could not preload quiz data:', error));
      const warmed = await warmupLocalLlmIfDownloaded();
      if (!active || !warmed) return;

      const message = getLlmRuntime() === 'server' ? 'Server grader is ready to use.' : 'AI model is downloaded and ready to use.';
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('AI model ready', { body: message });
      }
      showToast(message);
    }

    void initializeAppDataAndModel();
    return () => {
      active = false;
    };
  }, []);

  return (
    <BrowserRouter basename={routerBase}>
      <QuizReminderManager />
      <div className="app-shell">
        <div className="app-content">
          <Routes>
            <Route path="/" element={<Navigate to="/image" replace />} />
            <Route path="/image" element={<ImagePage />} />
            <Route path="/ai" element={<AiSettingsPage />} />
            <Route path="/assistant" element={<QuizAssistant />} />
            <Route path="/category" element={<CategoryPage />} />
            <Route path="/dashboard" element={<Dashboard />} />
          </Routes>
        </div>

        {toast && <div className="toast-host"><div className={`toast ${toast.tone}`}>{toast.message}</div></div>}
        <BottomNav />
      </div>
    </BrowserRouter>
  );
}
