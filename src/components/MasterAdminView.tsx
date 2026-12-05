import React, { useEffect, useState } from 'react';
import { KeyRound, LogOut, Plus, Search, Trash2, Check, Ban, X } from 'lucide-react';
import type { OfficeStatus, ThemeId } from '../types';
import { apiRequest, ApiError } from '../utils/api';

interface AdminOrganizationRow {
  id: string;
  name: string;
  cnpj: string;
  contactEmail: string;
  plan: string;
  status: OfficeStatus;
  createdAt: string;
  clientsCount: number;
}

interface MasterAdminViewProps {
  token: string;
  adminEmail: string;
  theme: ThemeId;
  onChangeTheme: (t: ThemeId) => void;
  onLogout: () => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export const MasterAdminView: React.FC<MasterAdminViewProps> = ({
  token,
  adminEmail,
  theme,
  onChangeTheme,
  onLogout,
  onToast,
}) => {
  const [organizations, setOrganizations] = useState<AdminOrganizationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OfficeStatus>('all');

  const [showNewModal, setShowNewModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCnpj, setNewCnpj] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPlan, setNewPlan] = useState('Plano Profissional (60 empresas)');
  const [newStatus, setNewStatus] = useState<OfficeStatus>('active');

  const [resetTarget, setResetTarget] = useState<AdminOrganizationRow | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');

  async function loadOrganizations() {
    setLoading(true);
    try {
      const res = await apiRequest<{ organizations: AdminOrganizationRow[] }>(
        '/api/admin/organizations',
        { token }
      );
      setOrganizations(res.organizations);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao carregar escritórios.';
      onToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadOrganizations();
  }, []);

  async function handleCreateOffice(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{ organization: AdminOrganizationRow }>(
        '/api/admin/organizations',
        {
          method: 'POST',
          token,
          body: {
            name: newName,
            cnpj: newCnpj,
            email: newEmail,
            password: newPassword,
            plan: newPlan,
            status: newStatus,
          },
        }
      );
      setOrganizations((prev) => [res.organization, ...prev]);
      setShowNewModal(false);
      setNewName('');
      setNewCnpj('');
      setNewEmail('');
      setNewPassword('');
      onToast(`Escritório "${res.organization.name}" criado e credencial pronta para entrega!`, 'success');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao criar escritório.';
      onToast(msg, 'error');
    }
  }

  async function handlePatchOffice(
    id: string,
    patch: Partial<{ status: OfficeStatus; plan: string; contactEmail: string; newPassword: string }>,
    successMsg: string
  ) {
    try {
      const res = await apiRequest<{ organization: AdminOrganizationRow }>(
        `/api/admin/organizations/${id}`,
        {
          method: 'PATCH',
          token,
          body: patch,
        }
      );
      setOrganizations((prev) => prev.map((o) => (o.id === id ? res.organization : o)));
      onToast(successMsg, 'success');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao atualizar escritório.';
      onToast(msg, 'error');
    }
  }

  async function handleDeleteOffice(org: AdminOrganizationRow) {
    try {
      await apiRequest(`/api/admin/organizations/${org.id}`, {
        method: 'DELETE',
        token,
      });
      setOrganizations((prev) => prev.filter((o) => o.id !== org.id));
      onToast(`Escritório "${org.name}" removido.`, 'info');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Erro ao remover escritório.';
      onToast(msg, 'error');
    }
  }

  async function handleResetPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    await handlePatchOffice(
      resetTarget.id,
      { newPassword: resetPasswordValue },
      `Nova senha definida para ${resetTarget.contactEmail}`
    );
    setResetTarget(null);
    setResetPasswordValue('');
  }

  const filtered = organizations.filter((o) => {
    if (statusFilter !== 'all' && o.status !== statusFilter) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      o.name.toLowerCase().includes(q) ||
      o.cnpj.toLowerCase().includes(q) ||
      o.contactEmail.toLowerCase().includes(q)
    );
  });

  const activeCount = organizations.filter((o) => o.status === 'active').length;
  const blockedCount = organizations.filter((o) => o.status === 'blocked').length;
  const totalClientsCount = organizations.reduce((acc, o) => acc + o.clientsCount, 0);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="theme-sidebar text-white px-6 py-4 flex items-center justify-between gap-8 border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-display-brand font-bold text-lg whitespace-nowrap shrink-0">
            ConciliaCore
          </span>
          <span className="text-xs text-slate-300 hidden sm:inline truncate">
            Painel Administrativo · {adminEmail}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <select
            value={theme}
            onChange={(e) => onChangeTheme(e.target.value as ThemeId)}
            className="bg-white/10 border border-white/15 text-white text-xs rounded-lg px-3 py-2 font-medium"
          >
            <option value="conciliacore" className="text-slate-900">ConciliaCore</option>
            <option value="contabia" className="text-slate-900">Contabia Pro</option>
            <option value="auditflux" className="text-slate-900">AuditFlux</option>
          </select>
          <button
            type="button"
            onClick={onLogout}
            className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sair</span>
          </button>
        </div>
      </header>

      <main className="max-w-7xl w-full mx-auto p-6 space-y-6">
        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Escritórios Cadastrados</p>
            <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
              {organizations.length}
            </p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Licenças Ativas</p>
            <p className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
              {activeCount}
            </p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Aguardando / Bloqueados</p>
            <p className="text-2xl font-bold text-rose-700 font-mono tabular-nums mt-1">
              {blockedCount}
            </p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Empresas Clientes na Base</p>
            <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
              {totalClientsCount}
            </p>
          </div>
        </div>

        {/* Main Table Container */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-lg font-bold text-slate-900">
                Controle Exclusivo de Licenças e Acessos
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Crie contas com e-mail e senha para quem adquirir o sistema ou libere solicitações pendentes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>Cadastrar e Liberar Escritório</span>
            </button>
          </div>

          {/* Search & Filter */}
          <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por nome, CNPJ ou e-mail..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg text-xs font-medium">
              {(['all', 'active', 'blocked', 'trial'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-md transition whitespace-nowrap ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-sm font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'all' ? 'Todos' : st === 'active' ? 'Ativos' : st === 'blocked' ? 'Bloqueados' : 'Trial'}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="px-5 py-3">Escritório · CNPJ</th>
                  <th className="px-5 py-3">E-mail de Login</th>
                  <th className="px-5 py-3">Plano</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                      Carregando escritórios...
                    </td>
                  </tr>
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-10 text-center text-slate-500">
                      Nenhum escritório cadastrado ainda. Clique em "Cadastrar e Liberar Escritório" para criar o primeiro acesso.
                    </td>
                  </tr>
                ) : (
                  filtered.map((org) => (
                    <tr key={org.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-5 py-3.5">
                        <p className="font-semibold text-slate-900 text-sm">{org.name}</p>
                        <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                          {org.cnpj} · {org.clientsCount} empresa(s)
                        </p>
                      </td>
                      <td className="px-5 py-3.5">
                        <input
                          type="email"
                          defaultValue={org.contactEmail}
                          onBlur={(e) => {
                            const val = e.target.value.trim().toLowerCase();
                            if (val && val !== org.contactEmail) {
                              void handlePatchOffice(org.id, { contactEmail: val }, 'E-mail de login atualizado.');
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 font-mono text-xs w-56 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </td>
                      <td className="px-5 py-3.5">
                        <select
                          value={org.plan}
                          onChange={(e) =>
                            void handlePatchOffice(org.id, { plan: e.target.value }, 'Plano atualizado.')
                          }
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-800"
                        >
                          <option value="Plano Starter (15 empresas)">Plano Starter (15 empresas)</option>
                          <option value="Plano Profissional (60 empresas)">Plano Profissional (60 empresas)</option>
                          <option value="Plano Escala (Ilimitado)">Plano Escala (Ilimitado)</option>
                        </select>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`font-semibold ${
                            org.status === 'active'
                              ? 'text-emerald-700'
                              : org.status === 'trial'
                              ? 'text-amber-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {org.status === 'active'
                            ? 'Ativo · Liberado'
                            : org.status === 'trial'
                            ? 'Trial Ativo'
                            : 'Bloqueado / Pendente'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              void handlePatchOffice(
                                org.id,
                                { status: org.status === 'active' ? 'blocked' : 'active' },
                                org.status === 'active'
                                  ? `Acesso de "${org.name}" bloqueado.`
                                  : `Acesso de "${org.name}" liberado!`
                              )
                            }
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition ${
                              org.status !== 'active'
                                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                : 'border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700'
                            }`}
                          >
                            {org.status !== 'active' ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>Liberar Acesso</span>
                              </>
                            ) : (
                              <>
                                <Ban className="w-3.5 h-3.5" />
                                <span>Bloquear</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setResetTarget(org);
                              setResetPasswordValue('');
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium inline-flex items-center gap-1"
                            title="Definir ou alterar senha de login"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Senha</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleDeleteOffice(org)}
                            className="p-1.5 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-700 text-slate-500"
                            title="Remover escritório"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Modal Criar & Liberar Escritório */}
      {showNewModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full p-6 border border-slate-200 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">
                Cadastrar e Liberar Novo Escritório
              </h3>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateOffice} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome do Escritório Contábil
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: Almeida & Souza Contabilidade"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  CNPJ
                </label>
                <input
                  type="text"
                  required
                  value={newCnpj}
                  onChange={(e) => setNewCnpj(e.target.value)}
                  placeholder="00.000.000/0001-00"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  E-mail de Login do Comprador
                </label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="contador@escritorio.com.br"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Senha Inicial de Acesso (mín. 6 caracteres)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Defina a senha para entregar ao comprador"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Plano</label>
                  <select
                    value={newPlan}
                    onChange={(e) => setNewPlan(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                  >
                    <option value="Plano Starter (15 empresas)">Starter (15)</option>
                    <option value="Plano Profissional (60 empresas)">Profissional (60)</option>
                    <option value="Plano Escala (Ilimitado)">Escala (Ilimitado)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status Inicial</label>
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value as OfficeStatus)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                  >
                    <option value="active">Ativo (Liberado)</option>
                    <option value="trial">Trial</option>
                    <option value="blocked">Bloqueado</option>
                  </select>
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  Criar e Liberar Acesso
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Redefinir Senha */}
      {resetTarget && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-6 border border-slate-200 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Definir Nova Senha</h3>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 mb-4">
              Alterar senha de acesso para <strong>{resetTarget.name}</strong> ({resetTarget.contactEmail}).
            </p>
            <form onSubmit={handleResetPasswordSubmit} className="space-y-3">
              <input
                type="password"
                required
                minLength={6}
                value={resetPasswordValue}
                onChange={(e) => setResetPasswordValue(e.target.value)}
                placeholder="Nova senha (mín. 6 caracteres)"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  Salvar Senha
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
