import React, { useEffect, useState } from 'react';
import {
  Bot,
  Building2,
  ClipboardList,
  Download,
  Landmark,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  Analyst,
  AuditLog,
  ClientCompany,
  CnpjLookupResult,
  OfficeSettings,
  Organization,
  ThemeId,
} from '../types';
import { apiRequest, ApiError } from '../utils/api';
import { parseBulkClientsCsv } from '../utils/parsers';
import { ClientWorkspace } from './ClientWorkspace';
import { FreeBankApiHub, FreeGovApiHub } from './FreeApisHub';

interface WorkspaceResponse {
  organization: Organization;
  clients: ClientCompany[];
  logs: AuditLog[];
}

interface OfficeDashboardProps {
  token: string;
  theme: ThemeId;
  onChangeTheme: (t: ThemeId) => void;
  onLogout: () => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

type OfficeTab = 'clients' | 'register' | 'ai' | 'gov' | 'bank' | 'audit' | 'workspace';

export const OfficeDashboard: React.FC<OfficeDashboardProps> = ({
  token,
  theme,
  onChangeTheme,
  onLogout,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<OfficeTab>('clients');
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [clients, setClients] = useState<ClientCompany[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeClientId, setActiveClientId] = useState<string | null>(null);

  // Clients list state
  const [searchQuery, setSearchQuery] = useState('');
  const [showSingleModal, setShowSingleModal] = useState(false);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientCnpj, setNewClientCnpj] = useState('');
  const [newClientRegime, setNewClientRegime] = useState('Simples Nacional');
  const [newClientPartners, setNewClientPartners] = useState<string[]>(['Sócio Administrador']);
  const [lookingUpCnpj, setLookingUpCnpj] = useState(false);
  const [clientToDelete, setClientToDelete] = useState<ClientCompany | null>(null);
  const [deletingClient, setDeletingClient] = useState(false);

  // Register & analysts
  const [officeName, setOfficeName] = useState('');
  const [officeCnpj, setOfficeCnpj] = useState('');
  const [newAnalystName, setNewAnalystName] = useState('');
  const [newAnalystScope, setNewAnalystScope] = useState('Todas as Empresas');

  // AI settings
  const [aiProvider, setAiProvider] = useState('Google Gemini');
  const [aiKey, setAiKey] = useState('');

  async function loadWorkspace() {
    setLoading(true);
    try {
      const res = await apiRequest<WorkspaceResponse>('/api/office/workspace', { token });
      setOrganization(res.organization);
      setClients(res.clients);
      setLogs(res.logs);
      setOfficeName(res.organization.name);
      setOfficeCnpj(res.organization.cnpj);
      setAiProvider(res.organization.officeSettings.aiProvider || 'Google Gemini');
      setAiKey(res.organization.officeSettings.aiKey || '');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao carregar cofre do escritório.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadWorkspace();
  }, []);

  async function handleSaveSettings(
    partialSettings: Partial<OfficeSettings>,
    auditMessage: string,
    extra?: { name?: string; cnpj?: string; analysts?: Analyst[] }
  ) {
    if (!organization) return;
    try {
      const res = await apiRequest<{ organization: Organization; logs: AuditLog[] }>(
        '/api/office/settings',
        {
          method: 'PUT',
          token,
          body: {
            name: extra?.name ?? officeName,
            cnpj: extra?.cnpj ?? officeCnpj,
            analysts: extra?.analysts ?? organization.analysts,
            officeSettings: {
              ...organization.officeSettings,
              ...partialSettings,
            },
            auditMessage,
          },
        }
      );
      setOrganization(res.organization);
      setLogs(res.logs);
      onToast(auditMessage, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao salvar configurações.', 'error');
    }
  }

  async function handleLookupNewClientCnpj() {
    if (!newClientCnpj.trim()) {
      return onToast('Informe o CNPJ primeiro para consultar na Receita Federal.', 'warning');
    }
    setLookingUpCnpj(true);
    try {
      const res = await apiRequest<{ company: CnpjLookupResult }>(
        `/api/gov/cnpj/${encodeURIComponent(newClientCnpj)}`,
        { token }
      );
      setNewClientName(res.company.razaoSocial);
      setNewClientRegime(res.company.regimeSugerido);
      setNewClientPartners(res.company.partners);
      onToast(`Dados preenchidos via ${res.company.source}!`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Não foi possível consultar este CNPJ.', 'error');
    } finally {
      setLookingUpCnpj(false);
    }
  }

  async function handleCreateClient(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{ client: ClientCompany; logs: AuditLog[] }>(
        '/api/office/clients',
        {
          method: 'POST',
          token,
          body: {
            name: newClientName,
            cnpj: newClientCnpj,
            regime: newClientRegime,
            partners: newClientPartners,
          },
        }
      );
      setClients((prev) => [res.client, ...prev]);
      setLogs(res.logs);
      setShowSingleModal(false);
      setNewClientName('');
      setNewClientCnpj('');
      setNewClientPartners(['Sócio Administrador']);
      onToast(`Empresa "${res.client.name}" salva no cofre do escritório!`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao cadastrar empresa.', 'error');
    }
  }

  async function handleQuickAddFromGovLookup(company: CnpjLookupResult) {
    try {
      const res = await apiRequest<{ client: ClientCompany; logs: AuditLog[] }>(
        '/api/office/clients',
        {
          method: 'POST',
          token,
          body: {
            name: company.razaoSocial,
            cnpj: company.cnpj,
            regime: company.regimeSugerido,
            partners: company.partners,
          },
        }
      );
      setClients((prev) => [res.client, ...prev]);
      setLogs(res.logs);
      onToast(`"${company.razaoSocial}" cadastrada na sua carteira de clientes!`, 'success');
      setActiveTab('clients');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao adicionar empresa.', 'error');
    }
  }

  async function handleBulkCsvUpload(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    const rows = parseBulkClientsCsv(text);
    if (rows.length === 0) {
      onToast('Nenhuma linha válida encontrada no CSV (formato: CNPJ;Razao_Social;Regime;Socios).', 'warning');
      return;
    }

    let createdCount = 0;
    for (const row of rows) {
      try {
        const res = await apiRequest<{ client: ClientCompany; logs: AuditLog[] }>(
          '/api/office/clients',
          {
            method: 'POST',
            token,
            body: row,
          }
        );
        setClients((prev) => [res.client, ...prev]);
        setLogs(res.logs);
        createdCount++;
      } catch {
        // Continue remaining rows
      }
    }
    setShowBulkModal(false);
    onToast(`${createdCount} empresa(s) importada(s) para o cofre do escritório!`, 'success');
  }

  function handleDownloadTemplate() {
    const csv =
      'CNPJ;Razao_Social;Regime_Tributario;Socios\n12.345.678/0001-90;Exemplo Comercio Ltda;Simples Nacional;Joao Silva | Maria Silva\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'modelo_importacao_clientes.csv';
    link.click();
    onToast('Planilha modelo .CSV baixada.', 'success');
  }

  async function handleUpdateClient(
    nextClient: ClientCompany,
    auditAction?: string,
    competence?: string
  ) {
    try {
      const res = await apiRequest<{ client: ClientCompany; logs: AuditLog[] }>(
        `/api/office/clients/${nextClient.id}`,
        {
          method: 'PUT',
          token,
          body: {
            ...nextClient,
            auditAction,
            competence,
          },
        }
      );
      setClients((prev) => prev.map((c) => (c.id === res.client.id ? res.client : c)));
      setLogs(res.logs);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao atualizar cliente.', 'error');
    }
  }

  async function handleConfirmDeleteClient() {
    if (!clientToDelete) return;
    setDeletingClient(true);
    try {
      const res = await apiRequest<{ deletedId: string; logs: AuditLog[] }>(
        `/api/office/clients/${clientToDelete.id}`,
        {
          method: 'DELETE',
          token,
        }
      );
      setClients((prev) => prev.filter((c) => c.id !== res.deletedId));
      setLogs(res.logs);
      if (activeClientId === res.deletedId) {
        setActiveClientId(null);
      }
      onToast(`Empresa "${clientToDelete.name}" excluída.`, 'success');
      setClientToDelete(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao excluir empresa.', 'error');
    } finally {
      setDeletingClient(false);
    }
  }

  async function handleLogAction(actionType: string, summary: string, competence = '-') {
    try {
      const res = await apiRequest<{ logs: AuditLog[] }>('/api/office/logs', {
        method: 'POST',
        token,
        body: { actionType, summary, competence, clientId: activeClientId },
      });
      setLogs(res.logs);
    } catch {
      // Non-blocking
    }
  }

  const activeClient = clients.find((c) => c.id === activeClientId) || null;
  const filteredClients = clients.filter((c) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const digits = q.replace(/\D/g, '');
    return (
      c.name.toLowerCase().includes(q) ||
      c.cnpj.toLowerCase().includes(q) ||
      (digits.length > 0 && c.cnpj.replace(/\D/g, '').includes(digits))
    );
  });

  const navItems: Array<{ id: OfficeTab; label: string; icon: React.ReactNode }> = [
    { id: 'clients', label: 'Meus Clientes', icon: <Building2 className="w-4 h-4" /> },
    { id: 'register', label: 'Cadastro e Equipe', icon: <Users className="w-4 h-4" /> },
    { id: 'ai', label: 'IA Própria (BYOK)', icon: <Bot className="w-4 h-4" /> },
    { id: 'gov', label: 'APIs Governo / SEFAZ', icon: <ShieldCheck className="w-4 h-4" /> },
    { id: 'bank', label: 'APIs Bancos / Open Finance', icon: <Landmark className="w-4 h-4" /> },
    { id: 'audit', label: 'Histórico e Logs', icon: <ClipboardList className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50">
      {/* Sidebar */}
      <aside className="theme-sidebar text-white w-full lg:w-68 shrink-0 flex flex-col justify-between p-5 border-r border-white/10">
        <div className="space-y-6">
          <div className="pb-4 border-b border-white/10">
            <p className="font-display-brand font-bold text-base truncate">
              {theme === 'contabia'
                ? 'Contabia Pro'
                : theme === 'auditflux'
                ? 'AuditFlux'
                : 'ConciliaCore'}
            </p>
            <p className="text-xs text-slate-300 truncate mt-0.5">
              {organization?.name || 'Carregando...'}
            </p>
          </div>

          <nav className="space-y-1 text-xs">
            {navItems.map((item) => {
              const isActive =
                activeTab === item.id || (activeTab === 'workspace' && item.id === 'clients');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full text-left px-3.5 py-2.5 rounded-lg flex items-center gap-2.5 transition whitespace-nowrap ${
                    isActive
                      ? 'brand-nav-active font-semibold'
                      : 'text-slate-300 hover:bg-white/10 font-medium'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pt-5 border-t border-white/10 space-y-2.5">
          <select
            value={theme}
            onChange={(e) => onChangeTheme(e.target.value as ThemeId)}
            className="w-full bg-white/10 border border-white/15 text-white text-xs rounded-lg px-3 py-2 font-medium"
          >
            <option value="conciliacore" className="text-slate-900">Visual: ConciliaCore</option>
            <option value="contabia" className="text-slate-900">Visual: Contabia Pro</option>
            <option value="auditflux" className="text-slate-900">Visual: AuditFlux</option>
          </select>
          <button
            type="button"
            onClick={onLogout}
            className="w-full px-3 py-2 rounded-lg bg-rose-600/90 hover:bg-rose-600 text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Encerrar Sessão</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 overflow-y-auto">
        {loading ? (
          <div className="max-w-5xl mx-auto py-16 text-center text-sm text-slate-500">
            Carregando ambiente do escritório...
          </div>
        ) : (
          <>
            {/* TAB 1: CLIENTS */}
            {activeTab === 'clients' && (
              <div className="max-w-6xl mx-auto space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h1 className="text-2xl font-bold text-slate-900">Carteira de Empresas Clientes</h1>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Todos os lançamentos, certificados e regras ficam isolados no cofre deste escritório.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDownloadTemplate}
                      className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Planilha Modelo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowBulkModal(true)}
                      className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Importar CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSingleModal(true)}
                      className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Novo Cliente</span>
                    </button>
                  </div>
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="relative flex-1 min-w-[240px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Pesquisar cliente por CNPJ ou Razão Social..."
                      className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <span className="text-xs font-mono tabular-nums font-semibold text-slate-600 px-2">
                    {filteredClients.length}{' '}
                    {filteredClients.length === 1 ? 'empresa ativa' : 'empresas ativas'}
                  </span>
                </div>

                {filteredClients.length === 0 ? (
                  <div className="bg-white p-10 rounded-xl border border-slate-200 text-center space-y-3">
                    <p className="text-sm font-bold text-slate-900">
                      Nenhuma empresa encontrada
                    </p>
                    <p className="text-xs text-slate-500">
                      Cadastre um cliente pelo CNPJ com busca gratuita na Receita Federal ou importe sua planilha CSV.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowSingleModal(true)}
                      className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
                    >
                      Cadastrar Primeiro Cliente
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {filteredClients.map((client) => {
                      const pendingRev = client.revisorItems.filter(
                        (r) => r.status !== 'approved'
                      ).length;
                      const pendingDiv = client.divergences.filter(
                        (d) => d.status !== 'resolved'
                      ).length;

                      return (
                        <div
                          key={client.id}
                          className="bg-white p-5 rounded-xl border border-slate-200 hover:border-slate-300 transition flex flex-col justify-between gap-4"
                        >
                          <div className="space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h3 className="text-base font-bold text-slate-900 truncate">
                                  {client.name}
                                </h3>
                                <p className="text-xs font-mono tabular-nums text-slate-500 mt-0.5">
                                  {client.cnpj} · {client.regime}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setClientToDelete(client)}
                                title="Excluir empresa"
                                aria-label={`Excluir ${client.name}`}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition shrink-0"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 pt-1">
                              <span>{client.certStatus}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-blue-700 tabular-nums">
                                Revisor: {pendingRev} pendente(s)
                              </span>
                              <span aria-hidden="true">·</span>
                              <span
                                className={`font-semibold tabular-nums ${
                                  pendingDiv > 0 ? 'text-rose-700' : 'text-emerald-700'
                                }`}
                              >
                                Sócios: {pendingDiv}
                              </span>
                            </div>
                          </div>

                          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                            <span className="text-xs text-slate-500 font-mono tabular-nums">
                              {client.partners.length} sócio(s)
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveClientId(client.id);
                                setActiveTab('workspace');
                              }}
                              className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
                            >
                              Abrir Workspace
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: REGISTER & TEAM */}
            {activeTab === 'register' && organization && (
              <div className="max-w-4xl mx-auto space-y-6">
                <div>
                  <h1 className="text-2xl font-bold text-slate-900">Cadastro do Escritório e Equipe</h1>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Dados cadastrais e analistas vinculados exclusivamente a este escritório.
                  </p>
                </div>

                <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Razão Social do Escritório
                      </label>
                      <input
                        type="text"
                        value={officeName}
                        onChange={(e) => setOfficeName(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">CNPJ</label>
                      <input
                        type="text"
                        value={officeCnpj}
                        onChange={(e) => setOfficeCnpj(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveSettings({}, 'Dados cadastrais do escritório atualizados', {
                        name: officeName,
                        cnpj: officeCnpj,
                      })
                    }
                    className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
                  >
                    Salvar Dados Cadastrais
                  </button>
                </div>

                <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-slate-900">Equipe Interna</h2>
                      <p className="text-xs text-slate-500">Analistas vinculados ao escritório.</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="text"
                        value={newAnalystName}
                        onChange={(e) => setNewAnalystName(e.target.value)}
                        placeholder="Nome do analista"
                        className="px-3 py-2 rounded-lg border border-slate-300 text-xs"
                      />
                      <select
                        value={newAnalystScope}
                        onChange={(e) => setNewAnalystScope(e.target.value)}
                        className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                      >
                        <option value="Todas as Empresas">Todas as Empresas</option>
                        <option value="Apenas Simples Nacional">Apenas Simples Nacional</option>
                        <option value="Apenas Lucro Presumido/Real">Apenas Lucro Presumido/Real</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (!newAnalystName.trim()) return;
                          const nextAnalysts: Analyst[] = [
                            ...organization.analysts,
                            {
                              id: `an_${Date.now()}`,
                              name: newAnalystName.trim(),
                              scope: newAnalystScope,
                              role: 'Analista Contábil',
                            },
                          ];
                          setNewAnalystName('');
                          void handleSaveSettings({}, `Analista "${newAnalystName.trim()}" adicionado`, {
                            analysts: nextAnalysts,
                          });
                        }}
                        className="brand-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold"
                      >
                        Adicionar
                      </button>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                    {organization.analysts.map((a) => (
                      <div
                        key={a.id}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-2 bg-white text-xs"
                      >
                        <div>
                          <p className="font-semibold text-slate-900">{a.name}</p>
                          <p className="text-slate-500 mt-0.5">
                            {a.role} · {a.scope}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const nextAnalysts = organization.analysts.filter((x) => x.id !== a.id);
                            void handleSaveSettings({}, `Analista "${a.name}" removido`, {
                              analysts: nextAnalysts,
                            });
                          }}
                          className="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold"
                        >
                          Excluir
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: AI BYOK */}
            {activeTab === 'ai' && organization && (
              <div className="max-w-4xl mx-auto space-y-6">
                <div>
                  <h1 className="text-2xl font-bold text-slate-900">
                    Inteligência Artificial do Escritório (BYOK)
                  </h1>
                  <p className="text-xs text-slate-500 mt-0.5">
                    O motor determinístico local funciona gratuitamente; se desejar, adicione sua chave Google Gemini para classificação avançada.
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { name: 'Google Gemini', desc: 'Rápido e econômico' },
                    { name: 'OpenAI (ChatGPT)', desc: 'GPT-4o contábil' },
                    { name: 'Anthropic Claude', desc: 'Leitura de documentos' },
                    { name: 'DeepSeek', desc: 'Baixo custo' },
                  ].map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => setAiProvider(p.name)}
                      className={`text-left p-4 rounded-xl border transition ${
                        aiProvider === p.name
                          ? 'border-blue-600 bg-blue-50/40 ring-1 ring-blue-600'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <p className="font-bold text-sm text-slate-900">{p.name}</p>
                      <p className="text-xs text-slate-500 mt-1">{p.desc}</p>
                    </button>
                  ))}
                </div>

                <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
                  <p className="text-xs font-semibold text-slate-700">
                    Provedor Selecionado: <span className="brand-accent-text">{aiProvider}</span>
                  </p>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Chave Secreta da API (Opcional)
                    </label>
                    <input
                      type="password"
                      value={aiKey}
                      onChange={(e) => setAiKey(e.target.value)}
                      placeholder="Cole sua API Key aqui..."
                      className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs font-mono"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveSettings(
                        { aiProvider, aiKey },
                        `Configuração de IA (${aiProvider}) salva no cofre`
                      )
                    }
                    className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
                  >
                    Salvar Chave no Cofre
                  </button>
                </div>
              </div>
            )}

            {/* TAB 4: FREE GOV / SEFAZ */}
            {activeTab === 'gov' && organization && (
              <FreeGovApiHub
                token={token}
                settings={organization.officeSettings}
                onSaveSettings={(next, msg) => handleSaveSettings(next, msg)}
                onOrganizationSynced={(updatedOrg) => setOrganization(updatedOrg)}
                onQuickAddClientFromCnpj={handleQuickAddFromGovLookup}
                onToast={onToast}
              />
            )}

            {/* TAB 5: FREE BANK / OPEN FINANCE */}
            {activeTab === 'bank' && organization && (
              <FreeBankApiHub
                token={token}
                organizationId={organization.id}
                settings={organization.officeSettings}
                onSaveSettings={(next, msg) => handleSaveSettings(next, msg)}
                onOrganizationSynced={(updatedOrg) => setOrganization(updatedOrg)}
                onToast={onToast}
              />
            )}

            {/* TAB 6: AUDIT LOGS */}
            {activeTab === 'audit' && (
              <div className="max-w-5xl mx-auto space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h1 className="text-2xl font-bold text-slate-900">
                      Histórico de Processos e Segurança
                    </h1>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Registro isolado das operações realizadas neste escritório.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadWorkspace()}
                    className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold"
                  >
                    Atualizar Histórico
                  </button>
                </div>

                <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                        <th className="px-5 py-3">Data / Hora</th>
                        <th className="px-5 py-3">Ação</th>
                        <th className="px-5 py-3">Competência</th>
                        <th className="px-5 py-3">Detalhes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {logs.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-5 py-8 text-center text-slate-500">
                            Nenhum evento registrado ainda.
                          </td>
                        </tr>
                      ) : (
                        logs.map((log) => (
                          <tr key={log.id} className="hover:bg-slate-50">
                            <td className="px-5 py-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                              {new Date(log.createdAt).toLocaleString('pt-BR')}
                            </td>
                            <td className="px-5 py-3 font-semibold text-blue-700">
                              {log.actionType}
                            </td>
                            <td className="px-5 py-3 font-mono tabular-nums text-slate-600">
                              {log.competence || '-'}
                            </td>
                            <td className="px-5 py-3 text-slate-800">{log.summary}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* WORKSPACE DO CLIENTE */}
            {activeTab === 'workspace' && activeClient && (
              <ClientWorkspace
                token={token}
                client={activeClient}
                onBack={() => setActiveTab('clients')}
                onUpdateClient={handleUpdateClient}
                onLogAction={handleLogAction}
                onToast={onToast}
              />
            )}
          </>
        )}
      </main>

      {/* Modal Novo Cliente com Busca CNPJ Gratuita */}
      {showSingleModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full p-6 border border-slate-200 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">Cadastrar Empresa Cliente</h3>
              <button
                type="button"
                onClick={() => setShowSingleModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateClient} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">CNPJ</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={newClientCnpj}
                    onChange={(e) => setNewClientCnpj(e.target.value)}
                    placeholder="00.000.000/0001-00"
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => void handleLookupNewClientCnpj()}
                    disabled={lookingUpCnpj}
                    className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-60"
                  >
                    {lookingUpCnpj ? 'Buscando...' : 'Buscar Receita'}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Razão Social
                </label>
                <input
                  type="text"
                  required
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="Preenchido automaticamente ou digite"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Regime Tributário
                </label>
                <select
                  value={newClientRegime}
                  onChange={(e) => setNewClientRegime(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                >
                  <option value="Simples Nacional">Simples Nacional</option>
                  <option value="MEI / Simples Nacional">MEI / Simples Nacional</option>
                  <option value="Lucro Presumido">Lucro Presumido</option>
                  <option value="Lucro Real">Lucro Real</option>
                </select>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSingleModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  Salvar no Cofre
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Importação CSV em Lote */}
      {showBulkModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-lg w-full p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Importar Clientes em Lote (.CSV)
              </h3>
              <button
                type="button"
                onClick={() => setShowBulkModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Envie uma planilha CSV com as colunas <strong>CNPJ;Razao_Social;Regime_Tributario;Socios</strong>. Todas as empresas serão gravadas no cofre isolado deste escritório.
            </p>
            <label className="border-2 border-dashed border-slate-300 hover:border-blue-600 rounded-xl p-6 flex flex-col items-center justify-center text-center cursor-pointer bg-slate-50 transition">
              <Upload className="w-6 h-6 text-slate-500 mb-2" />
              <span className="text-xs font-semibold text-slate-800">
                Clique para selecionar seu arquivo .CSV
              </span>
              <input
                type="file"
                accept=".csv,.txt"
                className="hidden"
                onChange={(e) => {
                  void handleBulkCsvUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="text-xs font-semibold brand-accent-text hover:underline"
              >
                Baixar planilha modelo (.csv)
              </button>
              <button
                type="button"
                onClick={() => setShowBulkModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Confirmação Exclusão de Empresa */}
      {clientToDelete && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          onClick={() => {
            if (!deletingClient) setClientToDelete(null);
          }}
        >
          <div
            className="bg-white rounded-xl max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Tem certeza que deseja excluir esta empresa?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  A empresa <strong className="text-slate-900">{clientToDelete.name}</strong> (
                  <span className="font-mono">{clientToDelete.cnpj}</span>) e seus lançamentos
                  salvos serão removidos permanentemente do escritório.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setClientToDelete(null)}
                disabled={deletingClient}
                className="text-slate-400 hover:text-slate-700 shrink-0"
                aria-label="Fechar confirmação"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setClientToDelete(null)}
                disabled={deletingClient}
                className="px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteClient()}
                disabled={deletingClient}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deletingClient ? 'Excluindo...' : 'Excluir Empresa'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
