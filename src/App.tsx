import { useEffect, useState } from 'react';
import type { AuthSession, ThemeId } from './types';
import { apiRequest } from './utils/api';
import { LoginView } from './components/LoginView';
import { MasterAdminView } from './components/MasterAdminView';
import { OfficeDashboard } from './components/OfficeDashboard';

interface ToastItem {
  id: string;
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
}

export default function App() {
  const [theme, setTheme] = useState<ThemeId>('conciliacore');
  const [session, setSession] = useState<AuthSession | null>(null);
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    document.body.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    void apiRequest<{ adminConfigured: boolean }>('/api/auth/bootstrap-status')
      .then((res) => setAdminConfigured(res.adminConfigured))
      .catch(() => setAdminConfigured(true));
  }, []);

  function showToast(
    message: string,
    type: 'success' | 'error' | 'warning' | 'info' = 'info'
  ) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }

  function handleLogout() {
    setSession(null);
    showToast('Sessão encerrada com segurança.', 'info');
  }

  const toastStyles = {
    success: 'bg-emerald-600 text-white border-emerald-500',
    error: 'bg-rose-600 text-white border-rose-500',
    warning: 'bg-amber-500 text-slate-950 border-amber-400',
    info: 'bg-slate-900 text-white border-slate-700',
  };

  return (
    <>
      {!session ? (
        <LoginView
          theme={theme}
          onChangeTheme={setTheme}
          adminConfigured={adminConfigured}
          onAdminClaimed={(newSession) => {
            setAdminConfigured(true);
            setSession(newSession);
          }}
          onLoginSuccess={(newSession) => {
            setSession(newSession);
            showToast(
              newSession.user.role === 'super_admin'
                ? 'Painel administrativo autenticado.'
                : `Ambiente isolado aberto: ${newSession.user.organizationName || 'Escritório'}`,
              'success'
            );
          }}
          onToast={showToast}
        />
      ) : session.user.role === 'super_admin' ? (
        <MasterAdminView
          token={session.token}
          adminEmail={session.user.email}
          theme={theme}
          onChangeTheme={setTheme}
          onLogout={handleLogout}
          onToast={showToast}
        />
      ) : (
        <OfficeDashboard
          token={session.token}
          theme={theme}
          onChangeTheme={setTheme}
          onLogout={handleLogout}
          onToast={showToast}
        />
      )}

      {/* Toasts */}
      <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto px-4 py-3 rounded-xl border shadow-xl text-xs font-semibold flex items-center justify-between gap-3 ${toastStyles[t.type]}`}
          >
            <span>{t.message}</span>
            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
              className="opacity-80 hover:opacity-100 font-bold"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
