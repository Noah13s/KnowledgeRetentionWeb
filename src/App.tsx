import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { App as CapacitorApp } from '@capacitor/app';
import BottomNav from "./components/BottomNav";
import CategoryPage from "./pages/main/CategoryEditor";
import ImagePage from "./pages/main/ImageLibrary";
import AiSettingsPage from './pages/main/AiSettingsPage';
import { warmupLocalLlmIfDownloaded, getLlmRuntime, setLlmAppActive } from './lib/localLlm';
import type { ToastDetail } from './lib/toast';
import { showToast } from './lib/toast';
export default function App() {
  const [toast, setToast] = useState<ToastDetail | null>(null);
  const routerBase = import.meta.env.BASE_URL === '/'
    ? undefined
    : import.meta.env.BASE_URL.replace(/\/$/, '');

  useEffect(() => {
    let mounted = true;
    let nativeActive = true;
    let nativeEventReceived = false;
    let removeListener: (() => Promise<void>) | undefined;
    const setActive = (active: boolean) => { setLlmAppActive(active); };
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

    async function initializeModel() {
      const warmed = await warmupLocalLlmIfDownloaded();
      if (!active || !warmed) return;

      const message = getLlmRuntime() === 'server' ? 'Server grader is ready to use.' : 'AI model is downloaded and ready to use.';
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('AI model ready', { body: message });
      }
      showToast(message);
    }

    void initializeModel();
    return () => {
      active = false;
    };
  }, []);

  return (
    <BrowserRouter basename={routerBase}>
      <div className="app-shell">
        <div className="app-content">
          <Routes>
            <Route path="/" element={<Navigate to="/image" replace />} />
            <Route path="/image" element={<ImagePage />} />
            <Route path="/ai" element={<AiSettingsPage />} />
            <Route path="/category" element={<CategoryPage />} />
          </Routes>
        </div>

        {toast && <div className="toast-host"><div className={`toast ${toast.tone}`}>{toast.message}</div></div>}
        <BottomNav />
      </div>
    </BrowserRouter>
  );
}
