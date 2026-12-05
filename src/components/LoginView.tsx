import React, { useState } from 'react';
import { Lock, ShieldCheck, ArrowRight, Eye, EyeOff } from 'lucide-react';
import type { AuthSession, ThemeId } from '../types';
import { apiRequest, ApiError } from '../utils/api';

interface LoginViewProps {
  theme: ThemeId;
  onChangeTheme: (t: ThemeId) => void;
  adminConfigured: boolean;
  onAdminClaimed: (session: AuthSession) => void;
  onLoginSuccess: (session: AuthSession) => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

const THEME_LABELS: Record<ThemeId, { name: string; tagline: string }> = {
  conciliacore: { name: 'ConciliaCore', tagline: 'Contabilidade Autônoma' },
  contabia: { name: 'Contabia Pro', tagline: 'Gestão Contábil Executiva' },
  auditflux: { name: 'AuditFlux', tagline: 'Auditoria e Conciliação Fiscal' },
};

export const LoginView: React.FC<LoginViewProps> = ({
  theme,
  onChangeTheme,
  adminConfigured,
  onAdminClaimed,
  onLoginSuccess,
  onToast,
}) => {
  const [authTab, setAuthTab] = useState<'login' | 'signup'>('login');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPass, setShowLoginPass] = useState(false);

  const [signupOffice, setSignupOffice] = useState('');
  const [signupCnpj, setSignupCnpj] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupPlan, setSignupPlan] = useState('Plano Profissional (60 empresas)');

  const [claimEmail, setClaimEmail] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [claimName, setClaimName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const brand = THEME_LABELS[theme];
  const isLightHero = theme === 'contabia';

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const session = await apiRequest<AuthSession>('/api/auth/login', {
        method: 'POST',
        body: { email: loginEmail, password: loginPassword },
      });
      onLoginSuccess(session);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao autenticar.';
      onToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignup(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/signup', {
        method: 'POST',
        body: {
          officeName: signupOffice,
          cnpj: signupCnpj,
          email: signupEmail,
          password: signupPassword,
          plan: signupPlan,
        },
      });
      onToast(res.message, 'success');
      setLoginEmail(signupEmail);
      setSignupOffice('');
      setSignupCnpj('');
      setSignupPassword('');
      setAuthTab('login');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao criar conta.';
      onToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClaimAdmin(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const session = await apiRequest<AuthSession>('/api/auth/claim-admin', {
        method: 'POST',
        body: {
          email: claimEmail,
          password: claimPassword,
          fullName: claimName || 'Administrador Principal',
        },
      });
      onToast('Acesso do proprietário configurado com sucesso.', 'success');
      onAdminClaimed(session);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao configurar acesso.';
      onToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="hero-surface min-h-screen flex flex-col justify-between px-6 py-5 lg:px-10">
      {/* Top Bar: 3 clean zones */}
      <header className="max-w-7xl w-full mx-auto flex items-center justify-between gap-8 pb-4 border-b border-current/10">
        <span className="font-display-brand text-xl font-extrabold tracking-tight whitespace-nowrap shrink-0">
          {brand.name}
        </span>

        <nav className="hidden md:flex items-center gap-6 text-xs font-medium opacity-85">
          {(['conciliacore', 'contabia', 'auditflux'] as ThemeId[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => onChangeTheme(t)}
              className={`whitespace-nowrap shrink-0 transition-opacity hover:opacity-100 pb-0.5 ${
                theme === t ? 'opacity-100 font-bold border-b-2 border-current' : 'opacity-70'
              }`}
            >
              {THEME_LABELS[t].name}
            </button>
          ))}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setAuthTab(authTab === 'login' ? 'signup' : 'login')}
            className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0"
          >
            {authTab === 'login' ? 'Solicitar Acesso' : 'Acessar Conta'}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl w-full mx-auto my-auto py-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-center space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium opacity-80">
            <span>{brand.tagline}</span>
            <span aria-hidden="true">·</span>
            <span>Isolamento por Escritório</span>
            <span aria-hidden="true">·</span>
            <span>APIs Fiscais e Bancárias Gratuitas</span>
          </div>

          <h1
            className="font-display-brand text-3xl sm:text-4xl lg:text-[2.75rem] font-extrabold tracking-tight leading-[1.1] max-w-2xl"
            style={{ textWrap: 'balance' }}
          >
            Conciliação bancária e fiscal em segundos.
          </h1>

          <p className="hero-subtext text-base sm:text-lg max-w-xl leading-relaxed">
            Conecte seus bancos, baixe notas da SEFAZ de graça e feche seu caixa sem planilhas.
          </p>

          <div
            className={`w-full max-w-2xl aspect-video rounded-xl overflow-hidden border ${
              isLightHero
                ? 'border-slate-300/90 bg-[#0b132b] shadow-lg'
                : 'border-white/15 bg-[#0b132b]'
            }`}
          >
            {heroImgFailed ? (
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-slate-200 bg-gradient-to-br from-[#0b132b] via-[#111d3a] to-[#0b132b]">
                <span className="text-sm font-bold tracking-tight">
                  Extrato Bancário ↔ NF-e e NFS-e SEFAZ
                </span>
                <span className="text-xs text-slate-400 mt-1">
                  Conciliação automática por valor e data em tempo real
                </span>
              </div>
            ) : (
              <img
                src="/assets/aistudio/image_7152700c.png"
                alt="Fluxo de conciliação automática entre extrato bancário e notas fiscais digitais"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="w-full h-full object-cover"
              />
            )}
          </div>

          <div
            className={`grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t max-w-2xl ${
              isLightHero ? 'border-slate-300/80' : 'border-white/10'
            }`}
          >
            <div className="space-y-1">
              <p className="text-xs font-bold tracking-wide opacity-75">SEFAZ e Receita Grátis</p>
              <p className="text-sm font-medium leading-snug opacity-95">
                Baixe NF-e e NFS-e direto da SEFAZ e consulte CNPJ ao vivo sem custo por requisição.
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-bold tracking-wide opacity-75">Bancos e Open Finance</p>
              <p className="text-sm font-medium leading-snug opacity-95">
                Puxe extratos do Inter, Asaas e Cora e cruze pagamentos com as notas automaticamente.
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-bold tracking-wide opacity-75">Cofre por Escritório</p>
              <p className="text-sm font-medium leading-snug opacity-95">
                Cada escritório acessa exclusivamente suas próprias empresas, credenciais e auditorias.
              </p>
            </div>
          </div>
        </div>

        {/* Auth Card */}
        <div className="lg:col-span-5 flex flex-col justify-center gap-4">
          {!adminConfigured && (
            <div className="bg-amber-50 border border-amber-300 text-slate-900 rounded-xl p-5 shadow-lg space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Primeiro Acesso do Proprietário
                  </h2>
                  <p className="text-xs text-slate-700 mt-0.5 leading-relaxed">
                    Defina seu e-mail e senha exclusivos para gerenciar e liberar escritórios. Esta tela desaparece permanentemente após o cadastro.
                  </p>
                </div>
              </div>
              <form onSubmit={handleClaimAdmin} className="space-y-2.5">
                <input
                  type="text"
                  value={claimName}
                  onChange={(e) => setClaimName(e.target.value)}
                  placeholder="Seu nome (opcional)"
                  className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-600"
                />
                <input
                  type="email"
                  required
                  value={claimEmail}
                  onChange={(e) => setClaimEmail(e.target.value)}
                  placeholder="Seu e-mail exclusivo de administrador"
                  className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-600"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={claimPassword}
                  onChange={(e) => setClaimPassword(e.target.value)}
                  placeholder="Crie sua senha master (mín. 6 caracteres)"
                  className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-600"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition disabled:opacity-60"
                >
                  {submitting ? 'Configurando...' : 'Definir Acesso do Proprietário'}
                </button>
              </form>
            </div>
          )}

          <div className="bg-white text-slate-900 rounded-xl p-6 sm:p-7 border border-slate-200 shadow-xl">
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-6 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setAuthTab('login')}
                className={`py-2 px-3 rounded-md transition whitespace-nowrap ${
                  authTab === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Já tenho conta
              </button>
              <button
                type="button"
                onClick={() => setAuthTab('signup')}
                className={`py-2 px-3 rounded-md transition whitespace-nowrap ${
                  authTab === 'signup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Solicitar Acesso
              </button>
            </div>

            {authTab === 'login' ? (
              <div>
                <div className="mb-5">
                  <h2 className="text-xl font-bold text-slate-900">Acessar Plataforma</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Entre com seu e-mail e senha para acessar o ambiente do seu escritório.
                  </p>
                </div>

                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      E-mail de Acesso
                    </label>
                    <input
                      type="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      placeholder="contato@escritorio.com.br"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Senha
                    </label>
                    <div className="relative">
                      <input
                        type={showLoginPass ? 'text' : 'password'}
                        required
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        className="w-full px-3.5 py-2.5 pr-10 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                        placeholder="••••••••"
                      />
                      <button
                        type="button"
                        onClick={() => setShowLoginPass((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                        aria-label="Mostrar ou ocultar senha"
                      >
                        {showLoginPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="brand-btn-primary w-full py-3 px-4 rounded-lg font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{submitting ? 'Autenticando...' : 'Entrar no Sistema'}</span>
                  </button>
                </form>
              </div>
            ) : (
              <div>
                <div className="mb-4">
                  <h2 className="text-xl font-bold text-slate-900">Solicitar Acesso do Escritório</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Cadastre seu escritório e defina sua senha. O acesso é liberado após aprovação.
                  </p>
                </div>

                <form onSubmit={handleSignup} className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Nome do Escritório Contábil
                    </label>
                    <input
                      type="text"
                      required
                      value={signupOffice}
                      onChange={(e) => setSignupOffice(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                      placeholder="Ex: Rezende Contabilidade Ltda"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      CNPJ
                    </label>
                    <input
                      type="text"
                      required
                      value={signupCnpj}
                      onChange={(e) => setSignupCnpj(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
                      placeholder="00.000.000/0001-00"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Seu E-mail de Login
                    </label>
                    <input
                      type="email"
                      required
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                      placeholder="contato@escritorio.com.br"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Crie sua Senha (mín. 6 caracteres)
                    </label>
                    <input
                      type="password"
                      minLength={6}
                      required
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                      placeholder="••••••••"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Plano Desejado
                    </label>
                    <select
                      value={signupPlan}
                      onChange={(e) => setSignupPlan(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                    >
                      <option value="Plano Starter (15 empresas)">Plano Starter (até 15 empresas)</option>
                      <option value="Plano Profissional (60 empresas)">Plano Profissional (até 60 empresas)</option>
                      <option value="Plano Escala (Ilimitado)">Plano Escala (Empresas Ilimitadas)</option>
                    </select>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="brand-btn-primary w-full py-2.5 px-4 rounded-lg font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <span>{submitting ? 'Enviando...' : 'Criar Conta e Solicitar Liberação'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="max-w-7xl w-full mx-auto text-center text-xs opacity-60 pt-4 border-t border-current/10">
        {brand.name} · Arquitetura Multi-Escritório com Isolamento de Dados
      </footer>
    </div>
  );
};
