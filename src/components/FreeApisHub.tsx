import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Copy,
  FileKey2,
  Landmark,
  RefreshCw,
  Save,
  Search,
  Server,
  Shield,
  Tag,
  Upload,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  BankInstitution,
  BankIntegrationConfig,
  CnpjLookupResult,
  FinancialRates,
  OfficeSettings,
  OpenFinanceParticipant,
  Organization,
  SefazEndpointStatus,
  TestarBancoResponse,
} from '../types';
import { apiRequest, ApiError } from '../utils/api';
import {
  fetchBankIntegrations,
  invokeMonitorSefaz,
  invokeTestarBanco,
  toLowerProvedor,
  upsertBankIntegrationConfig,
} from '../utils/bankIntegrations';

const SEFAZ_SCREEN_ENDPOINTS = [
  {
    id: 'svrs',
    uf: 'SVRS (Nacional / Maioria UFs)',
    service: 'NFeDistribuicaoDFe / StatusServico 4.0',
    url: 'https://nfe.svrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx',
  },
  {
    id: 'an',
    uf: 'Ambiente Nacional (SEFAZ AN)',
    service: 'NFeDistribuicaoDFe (NF-e / CT-e)',
    url: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  },
  {
    id: 'sp',
    uf: 'SP (SEFAZ São Paulo)',
    service: 'NFeStatusServico4',
    url: 'https://nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx',
  },
  {
    id: 'mg',
    uf: 'MG (SEFAZ Minas Gerais)',
    service: 'NFeStatusServico4',
    url: 'https://nfe.fazenda.mg.gov.br/nfe2/services/NFeStatusServico4',
  },
  {
    id: 'rs',
    uf: 'RS (SEFAZ Rio Grande do Sul)',
    service: 'NFeStatusServico4',
    url: 'https://nfe.sefazrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx',
  },
  {
    id: 'pr',
    uf: 'PR (SEFAZ Paraná)',
    service: 'NFeStatusServico4',
    url: 'https://nfe.sefa.pr.gov.br/nfe/NFeStatusServico4',
  },
  {
    id: 'ba',
    uf: 'BA (SEFAZ Bahia)',
    service: 'NFeStatusServico4',
    url: 'https://nfe.sefaz.ba.gov.br/webservices/NFeStatusServico4/NFeStatusServico4.asmx',
  },
  {
    id: 'nfse-nacional',
    uf: 'Portal Nacional NFS-e (ADN)',
    service: 'Ambiente de Dados Nacional NFS-e',
    url: 'https://adn.nfse.gov.br/contribuintes/DFe',
  },
];

interface FreeGovHubProps {
  token: string;
  settings: OfficeSettings;
  onSaveSettings: (next: Partial<OfficeSettings>, msg: string) => Promise<void>;
  onOrganizationSynced?: (org: Organization) => void;
  onQuickAddClientFromCnpj: (company: CnpjLookupResult) => Promise<void>;
  onToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export const FreeGovApiHub: React.FC<FreeGovHubProps> = ({
  token,
  settings,
  onSaveSettings,
  onOrganizationSynced,
  onQuickAddClientFromCnpj,
  onToast,
}) => {
  const [env, setEnv] = useState(settings.govFreeEnv || 'Producao - Nacional/SVRS');
  const [freeUrl, setFreeUrl] = useState(
    settings.govFreeUrl && !settings.govFreeUrl.includes('NFeDistribuicaoDFe')
      ? settings.govFreeUrl
      : 'https://fazenda.gov.br'
  );
  const [sefazCnpj, setSefazCnpj] = useState(settings.govFreeCnpj || '');
  const [sefazCertName, setSefazCertName] = useState(settings.govFreeCertName || '');
  const [sefazCertPem, setSefazCertPem] = useState(settings.govFreeCertPem || '');
  const [sefazKeyName, setSefazKeyName] = useState(settings.govFreeKeyName || '');
  const [sefazKeyPem, setSefazKeyPem] = useState(settings.govFreePrivateKeyPem || '');
  const [savingSefaz, setSavingSefaz] = useState(false);
  const [sefazSavedInConfig, setSefazSavedInConfig] = useState(false);

  const [extUrl, setExtUrl] = useState(settings.govUrl);
  const [extToken, setExtToken] = useState(settings.govToken);
  const [showFreeConfig, setShowFreeConfig] = useState(true);

  useEffect(() => {
    let active = true;
    fetchBankIntegrations(token)
      .then((res) => {
        if (!active) return;
        const sefazCfg = res.configs.find((c) => c.provedor === 'sefaz');
        if (sefazCfg) {
          setSefazSavedInConfig(true);
          if (sefazCfg.endpoint_url) setFreeUrl(sefazCfg.endpoint_url);
          if (sefazCfg.client_id) setSefazCnpj(sefazCfg.client_id);
          if (sefazCfg.certificado_crt) setSefazCertPem(sefazCfg.certificado_crt);
          if (sefazCfg.certificado_nome) setSefazCertName(sefazCfg.certificado_nome);
          if (sefazCfg.chave_key) setSefazKeyPem(sefazCfg.chave_key);
          if (sefazCfg.chave_nome) setSefazKeyName(sefazCfg.chave_nome);
          if (sefazCfg.ambiente === 'sandbox') setEnv('Homologacao');
        }
      })
      .catch(() => {
        // Silently ignore if unavailable
      });
    return () => {
      active = false;
    };
  }, [token]);

  const [sefazStatuses, setSefazStatuses] = useState<SefazEndpointStatus[]>(() =>
    SEFAZ_SCREEN_ENDPOINTS.map((ep) => ({
      ...ep,
      online: false,
      httpStatus: 0,
      latencyMs: 0,
      checkedAt: '',
      protocol: 'Aguardando verificação',
    }))
  );
  const [checkingSefaz, setCheckingSefaz] = useState(false);
  const [syncingXmls, setSyncingXmls] = useState(false);
  const [ultimoNsu, setUltimoNsu] = useState('000000000000000');
  const [syncResumo, setSyncResumo] = useState<{
    statusSefaz: string;
    mensagem: string;
    totalNotas: number;
    ultimoNsu: string | null;
    xmls: string[];
  } | null>(null);

  async function handleSincronizarNotasSefaz() {
    if (!sefazCnpj.trim()) {
      onToast('Informe o CNPJ da empresa antes de buscar notas.', 'warning');
      return;
    }
    if (!sefazCertPem || !sefazKeyPem) {
      onToast('Anexe o Certificado (.crt) e a Chave Privada (.key) para autenticar na SEFAZ.', 'warning');
      return;
    }

    setSyncingXmls(true);
    try {
      const ambiente = env.toLowerCase().includes('homolog') ? 'sandbox' : 'production';
      const res = await apiRequest<{
        ok: boolean;
        statusSefaz: string;
        mensagem: string;
        ultimoNsu: string | null;
        maxNsu: string | null;
        totalNotas: number;
        xmls: string[];
      }>('/api/functions/sincronizar-sefaz', {
        method: 'POST',
        token,
        body: {
          cnpj: sefazCnpj.trim(),
          certificado_crt: sefazCertPem,
          chave_key: sefazKeyPem,
          ultimo_nsu: ultimoNsu,
          ambiente,
        },
      });

      setSyncResumo({
        statusSefaz: res.statusSefaz,
        mensagem: res.mensagem,
        totalNotas: res.totalNotas,
        ultimoNsu: res.ultimoNsu,
        xmls: res.xmls || [],
      });

      if (res.ultimoNsu) {
        setUltimoNsu(res.ultimoNsu);
      }

      onToast(
        `SEFAZ (${res.statusSefaz}): ${res.mensagem} · ${res.totalNotas} XML(s) localizado(s).`,
        res.totalNotas > 0 ? 'success' : 'info'
      );
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Falha ao buscar notas fiscais na SEFAZ.',
        'error'
      );
    } finally {
      setSyncingXmls(false);
    }
  }

  const [cnpjInput, setCnpjInput] = useState('');
  const [cnpjLoading, setCnpjLoading] = useState(false);
  const [cnpjResult, setCnpjResult] = useState<CnpjLookupResult | null>(null);

  const [ncmInput, setNcmInput] = useState('');
  const [ncmResults, setNcmResults] = useState<Array<{ codigo: string; descricao: string }>>([]);
  const [ncmLoading, setNcmLoading] = useState(false);

  const [holidays, setHolidays] = useState<Array<{ date: string; name: string; type: string }>>([]);
  const [holidaysLoading, setHolidaysLoading] = useState(false);

  async function handleReadSefazFile(
    file: File | undefined,
    onLoaded: (fileName: string, content: string) => void
  ) {
    if (!file) return;
    const content = await file.text();
    onLoaded(file.name, content);
    onToast(`Arquivo "${file.name}" lido como texto (${content.length} caracteres).`, 'info');
  }

  async function handleSaveSefazConfig() {
    if (!sefazCnpj.trim()) {
      onToast('Informe o CNPJ da empresa para a integração SEFAZ.', 'warning');
      return;
    }
    setSavingSefaz(true);
    try {
      const ambiente = env.toLowerCase().includes('homolog') ? 'sandbox' : 'production';
      const res = await upsertBankIntegrationConfig(token, {
        provedor: 'sefaz',
        ambiente,
        endpoint_url: freeUrl.trim() || 'https://fazenda.gov.br',
        govFreeEnv: env,
        client_id: sefazCnpj.trim(),
        certificado_crt: sefazCertPem,
        certificado_nome: sefazCertName,
        chave_key: sefazKeyPem,
        chave_nome: sefazKeyName,
      });
      setSefazSavedInConfig(true);
      onOrganizationSynced?.(res.organization);
      const syncNote = res.supabaseSynced
        ? ' (sincronizado com integracoes_config no Supabase)'
        : '';
      onToast(
        `Configuração SEFAZ (provedor: 'sefaz') salva com sucesso${syncNote}!`,
        'success'
      );
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Erro ao salvar configuração SEFAZ.',
        'error'
      );
    } finally {
      setSavingSefaz(false);
    }
  }

  async function handleCheckSefaz() {
    setCheckingSefaz(true);
    try {
      const data = await invokeMonitorSefaz(token, SEFAZ_SCREEN_ENDPOINTS);
      const resultados = Array.isArray(data.resultados) ? data.resultados : [];
      if (resultados.length > 0) {
        setSefazStatuses(
          SEFAZ_SCREEN_ENDPOINTS.map((ep) => {
            const matched =
              resultados.find((r) => r.id === ep.id || r.url === ep.url) || null;
            return (
              matched || {
                ...ep,
                online: false,
                httpStatus: 0,
                latencyMs: 0,
                checkedAt: new Date().toISOString(),
                protocol: 'Edge Function monitor-sefaz',
              }
            );
          })
        );
      }
      const onlineCount = resultados.filter((e) => e.online).length;
      const total = resultados.length || SEFAZ_SCREEN_ENDPOINTS.length;
      onToast(
        data.message ||
          `Comunicação SEFAZ verificada via monitor-sefaz: ${onlineCount}/${total} WebServices respondendo.`,
        onlineCount > 0 ? 'success' : 'warning'
      );
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Erro ao consultar Edge Function monitor-sefaz.',
        'error'
      );
    } finally {
      setCheckingSefaz(false);
    }
  }

  async function handleLookupCnpj(e?: React.FormEvent, overrideCnpj?: string) {
    if (e) e.preventDefault();
    const target = overrideCnpj ?? cnpjInput;
    if (!target.trim()) {
      onToast('Digite um CNPJ para consultar.', 'warning');
      return;
    }
    setCnpjLoading(true);
    try {
      const res = await apiRequest<{ company: CnpjLookupResult }>(
        `/api/gov/cnpj/${encodeURIComponent(target)}`,
        { token }
      );
      setCnpjResult(res.company);
      onToast(`CNPJ consultado via ${res.company.source}.`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro na consulta de CNPJ.', 'error');
    } finally {
      setCnpjLoading(false);
    }
  }

  async function handleLookupNcm(e: React.FormEvent) {
    e.preventDefault();
    if (!ncmInput.trim()) return;
    setNcmLoading(true);
    try {
      const res = await apiRequest<{ items: Array<{ codigo: string; descricao: string }> }>(
        `/api/gov/ncm/${encodeURIComponent(ncmInput)}`,
        { token }
      );
      setNcmResults(res.items);
      if (res.items.length === 0) onToast('Nenhum NCM encontrado.', 'info');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro na consulta NCM.', 'error');
    } finally {
      setNcmLoading(false);
    }
  }

  async function handleLoadHolidays() {
    setHolidaysLoading(true);
    try {
      const year = new Date().getFullYear();
      const res = await apiRequest<{ holidays: Array<{ date: string; name: string; type: string }> }>(
        `/api/gov/holidays/${year}`,
        { token }
      );
      setHolidays(res.holidays);
      onToast(`${res.holidays.length} feriados nacionais carregados para ${year}.`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao buscar feriados.', 'error');
    } finally {
      setHolidaysLoading(false);
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">APIs Gratuitas do Governo e SEFAZ</h1>
        <p className="text-xs text-slate-500 mt-1">
          Consulte CNPJs na Receita Federal, valide WebServices oficiais da SEFAZ/NFS-e, NCM e feriados fiscais em tempo real sem custo por requisição.
        </p>
      </div>

      {/* Bloco 1: SEFAZ & Config Gratuita + Agregador Opcional */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white p-6 rounded-xl border border-emerald-300 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-emerald-700">100% Gratuito · Conexão Direta Oficial</p>
              <h2 className="text-base font-bold text-slate-900 mt-0.5">
                WebService Oficial SEFAZ e NFS-e Nacional
              </h2>
            </div>
            <Server className="w-5 h-5 text-emerald-600 shrink-0" />
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Comunicação direta com os portais estaduais (SVRS, AN, SP, MG, RS, PR, BA) e Portal Nacional NFS-e utilizando o Certificado A1 dos clientes.
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleCheckSefaz}
              disabled={checkingSefaz}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>{checkingSefaz ? 'Testando SEFAZ...' : 'Testar WebServices SEFAZ ao Vivo'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowFreeConfig((v) => !v)}
              className="px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold whitespace-nowrap"
            >
              {showFreeConfig ? 'Ocultar Configuração' : 'Configurar Ambiente SEFAZ'}
            </button>
                      <button
              type="button"
              onClick={handleSincronizarNotasSefaz}
              disabled={syncingXmls}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingXmls ? 'animate-spin' : ''}`} />
              <span>{syncingXmls ? 'Consultando SEFAZ...' : 'Baixar Notas Fiscais (Certificado A1)'}</span>
            </button>
          </div>

          {syncResumo && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <div className="flex items-center justify-between font-semibold text-slate-800">
                <span>Retorno SEFAZ · Código {syncResumo.statusSefaz}</span>
                <span className="text-blue-700">{syncResumo.totalNotas} XML(s)</span>
              </div>
              <p className="text-slate-600">{syncResumo.mensagem}</p>
              {syncResumo.ultimoNsu && (
                <p className="text-[11px] font-mono text-slate-500">
                  Último NSU: {syncResumo.ultimoNsu}
                </p>
              )}
            </div>
          )}


          {showFreeConfig && (
            <div className="pt-3 border-t border-slate-200 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">UF / Ambiente SEFAZ</label>
                <select
                  value={env}
                  onChange={(e) => setEnv(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-medium"
                >
                  <option value="Producao - Nacional/SVRS">Produção · Ambiente Nacional / SVRS</option>
                  <option value="RS - Producao">RS · SEFAZ Rio Grande do Sul</option>
                  <option value="SP - Producao">SP · SEFAZ São Paulo</option>
                  <option value="MG - Producao">MG · SEFAZ Minas Gerais</option>
                  <option value="Homologacao">Homologação (Testes)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Endpoint WebService SEFAZ</label>
                <input
                  type="text"
                  value={freeUrl}
                  onChange={(e) => setFreeUrl(e.target.value)}
                  placeholder="https://fazenda.gov.br"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  CNPJ da Empresa
                </label>
                <input
                  type="text"
                  value={sefazCnpj}
                  onChange={(e) => setSefazCnpj(e.target.value)}
                  placeholder="00.000.000/0001-00"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 flex items-center gap-2 transition">
                  <Upload className="w-4 h-4 text-slate-500 shrink-0" />
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-800 block">Certificado (.crt)</span>
                    <span className="text-[11px] text-slate-500 block truncate">
                      {sefazCertPem
                        ? `${sefazCertName || 'certificado.crt'} · ${sefazCertPem.length} chars`
                        : 'Selecionar arquivo .crt'}
                    </span>
                  </div>
                  <input
                    type="file"
                    accept=".crt,.pem,.cer"
                    className="hidden"
                    onChange={(e) => {
                      void handleReadSefazFile(e.target.files?.[0], (name, content) => {
                        setSefazCertName(name);
                        setSefazCertPem(content);
                      });
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 flex items-center gap-2 transition">
                  <FileKey2 className="w-4 h-4 text-slate-500 shrink-0" />
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-800 block">Chave Privada (.key)</span>
                    <span className="text-[11px] text-slate-500 block truncate">
                      {sefazKeyPem
                        ? `${sefazKeyName || 'chave.key'} · ${sefazKeyPem.length} chars`
                        : 'Selecionar arquivo .key'}
                    </span>
                  </div>
                  <input
                    type="file"
                    accept=".key,.pem"
                    className="hidden"
                    onChange={(e) => {
                      void handleReadSefazFile(e.target.files?.[0], (name, content) => {
                        setSefazKeyName(name);
                        setSefazKeyPem(content);
                      });
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500 font-mono">
                  provedor: 'sefaz' · {sefazSavedInConfig ? 'Salvo em integracoes_config' : 'Não salvo ainda'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSaveSefazConfig()}
                  disabled={savingSefaz}
                  className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingSefaz ? 'Salvando...' : 'Salvar Configuração SEFAZ'}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Agregador Opcional */}
        <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-3">
          <p className="text-xs font-semibold text-slate-500">Opcional · Agregador Externo</p>
          <h2 className="text-base font-bold text-slate-900">
            API Terceira (Focus NFe / TecnoSpeed / Arquivei)
          </h2>
          <p className="text-xs text-slate-500">
            Caso o escritório já possua contrato pago com algum hub fiscal, informe abaixo para manter centralizado.
          </p>
          <input
            type="text"
            value={extUrl}
            onChange={(e) => setExtUrl(e.target.value)}
            placeholder="URL da API Externa (Opcional)"
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
          />
          <input
            type="password"
            value={extToken}
            onChange={(e) => setExtToken(e.target.value)}
            placeholder="Token de Acesso"
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
          />
          <button
            type="button"
            onClick={() =>
              void onSaveSettings(
                { govUrl: extUrl, govToken: extToken },
                'Integração fiscal externa salva no cofre'
              )
            }
            className="brand-btn-primary px-4 py-2 rounded-lg text-xs font-semibold"
          >
            Salvar Integração
          </button>
        </div>
      </div>

      {/* Monitor ao vivo SEFAZ (8 WebServices em Cards) */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Monitor de Disponibilidade SEFAZ / NFS-e (Edge Function monitor-sefaz)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {sefazStatuses.some((s) => Boolean(s.checkedAt))
                ? `${sefazStatuses.filter((s) => s.online).length}/${sefazStatuses.length} WebServices respondendo`
                : `${sefazStatuses.length} WebServices prontos para verificação via Supabase`}
            </p>
          </div>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {checkingSefaz ? 'Consultando...' : `${sefazStatuses.length} endpoints`}
          </span>
        </div>

        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50/60">
          {sefazStatuses.map((ep) => {
            const tested = Boolean(ep.checkedAt);
            return (
              <div
                key={ep.id}
                className={`p-3.5 rounded-xl border text-xs space-y-2 transition ${
                  !tested
                    ? 'bg-white border-slate-200'
                    : ep.online
                    ? 'bg-emerald-50/70 border-emerald-300'
                    : 'bg-rose-50/70 border-rose-200'
                }`}
              >
                <div className="min-w-0">
                  <p className="font-bold text-slate-900 truncate" title={ep.uf}>
                    {ep.uf}
                  </p>
                  <p className="text-[11px] font-mono text-slate-600 truncate mt-0.5" title={ep.url}>
                    {ep.service}
                  </p>
                </div>

                <div className="pt-2 border-t border-slate-200/80 flex items-center justify-between gap-2">
                  {!tested ? (
                    <span className="text-[11px] font-medium text-slate-500">
                      Aguardando teste
                    </span>
                  ) : ep.online ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Online{ep.httpStatus > 0 ? ` (${ep.httpStatus})` : ''}</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-rose-700 font-semibold">
                      <XCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{ep.httpStatus > 0 ? `HTTP ${ep.httpStatus}` : 'Indisponível'}</span>
                    </span>
                  )}

                  <span className="font-mono tabular-nums text-[11px] text-slate-600">
                    {tested ? `${ep.latencyMs} ms` : '—'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bloco 2: Consulta Gratuita Receita Federal (CNPJ + QSA) */}
      <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-slate-700" />
              <span>Consulta Gratuita Receita Federal (CNPJ e Sócios)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Busca cadastral em tempo real via BrasilAPI / Receita Federal para validar clientes e importar sócios automaticamente.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setCnpjInput('00.000.000/0001-91');
              void handleLookupCnpj(undefined, '00000000000191');
            }}
            className="text-xs font-semibold brand-accent-text hover:underline"
          >
            Testar com CNPJ público
          </button>
        </div>

        <form onSubmit={(e) => void handleLookupCnpj(e)} className="flex flex-wrap gap-2.5">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={cnpjInput}
              onChange={(e) => setCnpjInput(e.target.value)}
              placeholder="Digite o CNPJ (somente números ou formatado)..."
              className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-slate-300 text-xs font-mono"
            />
          </div>
          <button
            type="submit"
            disabled={cnpjLoading}
            className="brand-btn-primary px-4 py-2.5 rounded-lg text-xs font-semibold whitespace-nowrap disabled:opacity-60"
          >
            {cnpjLoading ? 'Consultando...' : 'Consultar CNPJ Grátis'}
          </button>
        </form>

        {cnpjResult && (
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-slate-900">{cnpjResult.razaoSocial}</p>
                <p className="text-slate-600 font-mono mt-0.5">
                  {cnpjResult.cnpj} · {cnpjResult.situacao} · {cnpjResult.regimeSugerido}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void onQuickAddClientFromCnpj(cnpjResult)}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
              >
                + Cadastrar na Carteira de Clientes
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-200 text-slate-700">
              <p>
                <strong>CNAE Principal:</strong> {cnpjResult.cnaePrincipal || 'Não informado'}
              </p>
              <p>
                <strong>Município / UF:</strong> {cnpjResult.municipio} / {cnpjResult.uf}
              </p>
              <p className="sm:col-span-2">
                <strong>Quadro de Sócios (QSA):</strong> {cnpjResult.partners.join(' · ')}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bloco 3: NCM e Feriados Fiscais Gratuitos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Tag className="w-4 h-4 text-slate-700" />
            <span>Tabela NCM Oficial (Grátis)</span>
          </h3>
          <form onSubmit={handleLookupNcm} className="flex gap-2">
            <input
              type="text"
              value={ncmInput}
              onChange={(e) => setNcmInput(e.target.value)}
              placeholder="Ex: 8471 ou 2202"
              className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
            />
            <button
              type="submit"
              disabled={ncmLoading}
              className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap"
            >
              {ncmLoading ? 'Buscando...' : 'Buscar NCM'}
            </button>
          </form>
          {ncmResults.length > 0 && (
            <ul className="max-h-44 overflow-y-auto divide-y divide-slate-100 text-xs border border-slate-200 rounded-lg">
              {ncmResults.map((n, idx) => (
                <li key={`${n.codigo}-${idx}`} className="px-3 py-2">
                  <span className="font-mono font-bold text-slate-900 mr-2">{n.codigo}</span>
                  <span className="text-slate-600">{n.descricao}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-slate-700" />
              <span>Feriados Bancários e Fiscais ({new Date().getFullYear()})</span>
            </h3>
            <button
              type="button"
              onClick={() => void handleLoadHolidays()}
              disabled={holidaysLoading}
              className="px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold whitespace-nowrap"
            >
              {holidaysLoading ? 'Carregando...' : 'Consultar Feriados'}
            </button>
          </div>
          {holidays.length > 0 ? (
            <ul className="max-h-44 overflow-y-auto divide-y divide-slate-100 text-xs border border-slate-200 rounded-lg">
              {holidays.map((h) => (
                <li key={h.date} className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-800">{h.name}</span>
                  <span className="font-mono tabular-nums text-slate-500">{h.date}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">
              Consulte feriados nacionais oficiais para validar datas de vencimento de guias e compensação bancária.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

interface FreeBankHubProps {
  token: string;
  organizationId: string;
  settings: OfficeSettings;
  onSaveSettings: (next: Partial<OfficeSettings>, msg: string) => Promise<void>;
  onOrganizationSynced?: (org: Organization) => void;
  onToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

function resolveBankEndpointUrl(provider: string, env: 'sandbox' | 'production'): string {
  const isProd = env === 'production';
  switch (provider) {
    case 'Asaas':
      return isProd ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/api/v3';
    case 'Banco Inter':
      return isProd
        ? 'https://cdpj.partners.bancointer.com.br'
        : 'https://cdpj-sandbox.partners.uatbancointer.com.br';
    case 'Cora':
      return isProd
        ? 'https://matls-clients.api.cora.com.br'
        : 'https://matls-clients.api.stage.cora.com.br';
    default:
      return 'https://data.directory.openbankingbrasil.org.br/participants';
  }
}

export const FreeBankApiHub: React.FC<FreeBankHubProps> = ({
  token,
  organizationId,
  settings,
  onSaveSettings,
  onOrganizationSynced,
  onToast,
}) => {
  const [provider, setProvider] = useState(settings.bankFreeProvider || 'Asaas');
  const [bankEnv, setBankEnv] = useState<'sandbox' | 'production'>(
    settings.bankFreeEnv === 'production' ? 'production' : 'sandbox'
  );
  const [bankUrl, setBankUrl] = useState(
    settings.bankFreeUrl || resolveBankEndpointUrl(settings.bankFreeProvider || 'Asaas', settings.bankFreeEnv === 'production' ? 'production' : 'sandbox')
  );
  const [bankKey, setBankKey] = useState(settings.bankFreeKey || '');

  // Campos dinâmicos: Asaas
  const [asaasApiKey, setAsaasApiKey] = useState(settings.bankAsaasApiKey || '');

  // Campos dinâmicos: Banco Inter
  const [interClientId, setInterClientId] = useState(settings.bankInterClientId || '');
  const [interClientSecret, setInterClientSecret] = useState(settings.bankInterClientSecret || '');
  const [interCertName, setInterCertName] = useState(settings.bankInterCertName || '');
  const [interCertPem, setInterCertPem] = useState(settings.bankInterCertPem || '');
  const [interKeyName, setInterKeyName] = useState(settings.bankInterKeyName || '');
  const [interPrivateKeyPem, setInterPrivateKeyPem] = useState(settings.bankInterPrivateKeyPem || '');

  // Campos dinâmicos: Cora
  const [coraClientId, setCoraClientId] = useState(settings.bankCoraClientId || '');
  const [coraClientSecret, setCoraClientSecret] = useState(settings.bankCoraClientSecret || '');
  const [coraCertName, setCoraCertName] = useState(settings.bankCoraCertName || '');
  const [coraCertPem, setCoraCertPem] = useState(settings.bankCoraCertPem || '');
  const [coraKeyName, setCoraKeyName] = useState(settings.bankCoraKeyName || '');
  const [coraPrivateKeyPem, setCoraPrivateKeyPem] = useState(settings.bankCoraPrivateKeyPem || '');

  const [savedConfigs, setSavedConfigs] = useState<BankIntegrationConfig[]>([]);
  const [configSource, setConfigSource] = useState<string>('none');
  const [serverSupabaseUrl, setServerSupabaseUrl] = useState<string>('');
  const [savingConfig, setSavingConfig] = useState(false);

  const [aggToken, setAggToken] = useState(settings.bankToken || '');
  const [showFreeConfig, setShowFreeConfig] = useState(true);
  const [testingWebhook, setTestingWebhook] = useState(false);

  const [testingChannel, setTestingChannel] = useState(false);
  const [channelTestResult, setChannelTestResult] = useState<TestarBancoResponse | null>(null);

  const [rates, setRates] = useState<FinancialRates | null>(null);
  const [loadingRates, setLoadingRates] = useState(false);

  const [participants, setParticipants] = useState<OpenFinanceParticipant[]>([]);
  const [loadingOpenFinance, setLoadingOpenFinance] = useState(false);
  const [ofSearch, setOfSearch] = useState('');

  const [banks, setBanks] = useState<BankInstitution[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [bankSearch, setBankSearch] = useState('');

  useEffect(() => {
    let active = true;
    fetchBankIntegrations(token)
      .then((res) => {
        if (!active) return;
        setSavedConfigs(res.configs);
        setConfigSource(res.configSource || 'none');
        if (res.supabaseUrl) setServerSupabaseUrl(res.supabaseUrl);
        for (const cfg of res.configs) {
          if (cfg.provedor === 'asaas' && cfg.api_key) {
            setAsaasApiKey(cfg.api_key);
          }
          if (cfg.provedor === 'inter') {
            if (cfg.client_id) setInterClientId(cfg.client_id);
            if (cfg.client_secret) setInterClientSecret(cfg.client_secret);
            if (cfg.certificado_crt) setInterCertPem(cfg.certificado_crt);
            if (cfg.certificado_nome) setInterCertName(cfg.certificado_nome);
            if (cfg.chave_key) setInterPrivateKeyPem(cfg.chave_key);
            if (cfg.chave_nome) setInterKeyName(cfg.chave_nome);
          }
          if (cfg.provedor === 'cora') {
            if (cfg.client_id) setCoraClientId(cfg.client_id);
            if (cfg.client_secret) setCoraClientSecret(cfg.client_secret);
            if (cfg.certificado_crt) setCoraCertPem(cfg.certificado_crt);
            if (cfg.certificado_nome) setCoraCertName(cfg.certificado_nome);
            if (cfg.chave_key) setCoraPrivateKeyPem(cfg.chave_key);
            if (cfg.chave_nome) setCoraKeyName(cfg.chave_nome);
          }
        }
      })
      .catch(() => {
        // Silently ignore if unavailable
      });
    return () => {
      active = false;
    };
  }, [token]);

  const envSupabaseUrl = String(import.meta.env.VITE_SUPABASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const resolvedSupabaseUrl = (envSupabaseUrl || serverSupabaseUrl).trim().replace(/\/+$/, '');
  const webhookUrl = resolvedSupabaseUrl
    ? `${resolvedSupabaseUrl}/functions/v1/webhook-banco`
    : 'https://SEU-PROJETO.supabase.co/functions/v1/webhook-banco';

  function getActiveCredentialsForPayload() {
    const provedor = toLowerProvedor(provider);
    if (provedor === 'asaas') {
      return {
        provedor,
        ambiente: bankEnv,
        endpoint_url: bankUrl,
        api_key: asaasApiKey,
        client_id: '',
        client_secret: '',
        certificado_crt: '',
        certificado_nome: '',
        chave_key: '',
        chave_nome: '',
      };
    }
    if (provedor === 'inter') {
      return {
        provedor,
        ambiente: bankEnv,
        endpoint_url: bankUrl,
        api_key: '',
        client_id: interClientId,
        client_secret: interClientSecret,
        certificado_crt: interCertPem,
        certificado_nome: interCertName,
        chave_key: interPrivateKeyPem,
        chave_nome: interKeyName,
      };
    }
    if (provedor === 'cora') {
      return {
        provedor,
        ambiente: bankEnv,
        endpoint_url: bankUrl,
        api_key: '',
        client_id: coraClientId,
        client_secret: coraClientSecret,
        certificado_crt: coraCertPem,
        certificado_nome: coraCertName,
        chave_key: coraPrivateKeyPem,
        chave_nome: coraKeyName,
      };
    }
    return {
      provedor,
      ambiente: bankEnv,
      endpoint_url: bankUrl,
      api_key: bankKey,
      client_id: bankKey,
      client_secret: '',
      certificado_crt: '',
      certificado_nome: '',
      chave_key: '',
      chave_nome: '',
    };
  }

  async function handleReadPemFile(
    file: File | undefined,
    onLoaded: (fileName: string, content: string) => void
  ) {
    if (!file) return;
    const content = await file.text();
    onLoaded(file.name, content);
    onToast(`Arquivo "${file.name}" lido como texto (${content.length} caracteres).`, 'info');
  }

  async function handleCopyWebhookUrl() {
    await navigator.clipboard?.writeText(webhookUrl).catch(() => {});
    onToast('URL do Webhook copiada para a área de transferência!', 'success');
  }

  async function handleTestWebhook() {
    if (!resolvedSupabaseUrl) {
      onToast(
        'Configure VITE_SUPABASE_URL ou SUPABASE_URL em config/config.js para testar a Edge Function webhook-banco.',
        'warning'
      );
      return;
    }
    setTestingWebhook(true);
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'PIX_RECEBIDO_TESTE',
          bank: provider,
          organization_id: organizationId,
          value: 150.0,
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      onToast('Webhook Supabase (webhook-banco) testado com sucesso!', 'success');
    } catch {
      onToast('Não foi possível disparar o teste na Edge Function webhook-banco.', 'error');
    } finally {
      setTestingWebhook(false);
    }
  }

  async function handleSaveBankIntegration() {
    setSavingConfig(true);
    try {
      const payload = getActiveCredentialsForPayload();
      const res = await upsertBankIntegrationConfig(token, payload);
      setSavedConfigs((prev) => {
        const filtered = prev.filter((c) => c.provedor !== res.config.provedor);
        return [res.config, ...filtered];
      });
      onOrganizationSynced?.(res.organization);
      const syncNote = res.supabaseSynced
        ? ' (sincronizado com integracoes_config no Supabase)'
        : '';
      onToast(
        `Credenciais ${provider} (provedor: '${res.config.provedor}', ${
          bankEnv === 'production' ? 'Produção' : 'Sandbox'
        }) salvas${syncNote}!`,
        'success'
      );
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Erro ao salvar integração bancária.',
        'error'
      );
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleTestDirectBank() {
    setTestingChannel(true);
    try {
      const creds = getActiveCredentialsForPayload();
      const res = await invokeTestarBanco(token, {
        provedor: creds.provedor,
        ambiente: creds.ambiente,
        client_id: creds.client_id,
        client_secret: creds.client_secret,
        api_key: creds.api_key,
        certificado_crt: creds.certificado_crt,
        chave_key: creds.chave_key,
        endpoint_url: creds.endpoint_url,
      });
      setChannelTestResult(res);
      onToast(
        res.message || res.detail,
        res.ok || res.authenticated ? 'success' : res.reachable ? 'info' : 'error'
      );
    } catch (err) {
      const errorMsg =
        err instanceof ApiError ? err.message : 'Erro ao testar comunicação bancária.';
      setChannelTestResult({
        ok: false,
        source: 'server-edge',
        provedor: toLowerProvedor(provider),
        ambiente: bankEnv,
        host: bankUrl,
        reachable: false,
        authenticated: false,
        authMode: 'Falha na requisição',
        httpStatus: err instanceof ApiError ? err.status : 0,
        latencyMs: 0,
        message: errorMsg,
        detail: errorMsg,
      });
      onToast(errorMsg, 'error');
    } finally {
      setTestingChannel(false);
    }
  }

  async function handleLoadBcbRates() {
    setLoadingRates(true);
    try {
      const res = await apiRequest<{ rates: FinancialRates }>('/api/bank/rates', { token });
      setRates(res.rates);
      onToast('Taxas oficiais do Banco Central atualizadas.', 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao consultar Banco Central.', 'error');
    } finally {
      setLoadingRates(false);
    }
  }

  async function handleLoadOpenFinance() {
    setLoadingOpenFinance(true);
    try {
      const res = await apiRequest<{ participants: OpenFinanceParticipant[] }>(
        '/api/bank/open-finance',
        { token }
      );
      setParticipants(res.participants);
      onToast(`${res.participants.length} instituições do Open Finance Brasil carregadas.`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao consultar Open Finance Brasil.', 'error');
    } finally {
      setLoadingOpenFinance(false);
    }
  }

  async function handleLoadBrazilianBanks() {
    setLoadingBanks(true);
    try {
      const res = await apiRequest<{ institutions: BankInstitution[] }>('/api/bank/institutions', {
        token,
      });
      setBanks(res.institutions);
      onToast(`${res.institutions.length} bancos COMPE/ISPB carregados.`, 'success');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Erro ao carregar lista de bancos.', 'error');
    } finally {
      setLoadingBanks(false);
    }
  }

  const filteredParticipants = participants
    .filter((p) => {
      if (!ofSearch.trim()) return true;
      const q = ofSearch.toLowerCase();
      return (
        p.customerFriendlyName.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q)
      );
    })
    .slice(0, 24);

  const filteredBanks = banks
    .filter((b) => {
      if (!bankSearch.trim()) return true;
      const q = bankSearch.toLowerCase();
      return (
        b.name.toLowerCase().includes(q) ||
        b.fullName.toLowerCase().includes(q) ||
        String(b.code || '').includes(q) ||
        b.ispb.includes(q)
      );
    })
    .slice(0, 30);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">APIs Bancárias e Open Finance Brasil (Grátis)</h1>
        <p className="text-xs text-slate-500 mt-1">
          Consulte o diretório oficial do Open Finance Brasil, códigos COMPE/ISPB, taxas Selic/CDI do Banco Central e teste canais PJ gratuitos (Inter, Cora, Asaas).
        </p>
      </div>

      {/* Bloco 1: Canal Gratuito + Agregador Opcional */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white p-6 rounded-xl border border-emerald-300 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-emerald-700">100% Gratuito · Open Finance e APIs PJ</p>
              <h2 className="text-base font-bold text-slate-900 mt-0.5">
                Open Finance Brasil + Inter / Cora / Asaas
              </h2>
            </div>
            <Landmark className="w-5 h-5 text-emerald-600 shrink-0" />
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Conecte diretamente ao canal oficial de consentimento Open Finance ou às APIs PJ gratuitas sem taxa intermediária.
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleTestDirectBank}
              disabled={testingChannel}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>{testingChannel ? 'Testando Canal...' : 'Testar Comunicação Bancária'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowFreeConfig((v) => !v)}
              className="px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold whitespace-nowrap"
            >
              {showFreeConfig ? 'Ocultar Credenciais' : 'Configurar Consentimento'}
            </button>
          </div>

          {channelTestResult && (
            <div
              className={`p-3.5 rounded-lg border text-xs space-y-1 ${
                channelTestResult.authenticated || channelTestResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : channelTestResult.reachable
                  ? 'bg-slate-50 border-slate-200 text-slate-800'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                  {channelTestResult.provedor.toUpperCase()} ({channelTestResult.ambiente}) ·{' '}
                  {channelTestResult.authMode}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  HTTP {channelTestResult.httpStatus} · {channelTestResult.latencyMs}ms
                </span>
              </div>
              <p className="text-[11px] font-medium">{channelTestResult.message || channelTestResult.detail}</p>
            </div>
          )}

          {showFreeConfig && (
            <div className="pt-3 border-t border-slate-200 space-y-3.5 text-xs">
              {/* Seletor de Ambiente: Sandbox vs. Produção */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-slate-700">
                    Ambiente de Execução
                  </label>
                  <span
                    className={`font-semibold ${
                      bankEnv === 'production' ? 'text-rose-700' : 'text-amber-700'
                    }`}
                  >
                    {bankEnv === 'production' ? 'Produção (Real)' : 'Sandbox (Testes)'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setBankEnv('sandbox');
                      setBankUrl(resolveBankEndpointUrl(provider, 'sandbox'));
                    }}
                    className={`py-2 px-3 rounded-md font-semibold transition whitespace-nowrap ${
                      bankEnv === 'sandbox'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Sandbox (Testes)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBankEnv('production');
                      setBankUrl(resolveBankEndpointUrl(provider, 'production'));
                    }}
                    className={`py-2 px-3 rounded-md font-semibold transition whitespace-nowrap ${
                      bankEnv === 'production'
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Produção (Real)
                  </button>
                </div>
                <div
                  className={`px-3 py-2 rounded-lg border flex items-center gap-2 ${
                    bankEnv === 'production'
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {bankEnv === 'production'
                      ? 'Atenção: cobranças, Pix e consultas refletem transações financeiras reais.'
                      : 'Ambiente seguro para testes: nenhuma cobrança real será gerada.'}
                  </span>
                </div>
              </div>

              {/* Seleção do Banco / Instituição */}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Instituição / Canal</label>
                <select
                  value={provider}
                  onChange={(e) => {
                    const p = e.target.value;
                    setProvider(p);
                    setBankUrl(resolveBankEndpointUrl(p, bankEnv));
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-medium"
                >
                  <option value="Asaas">Asaas Conta Digital (API Direta Grátis)</option>
                  <option value="Banco Inter">Banco Inter PJ (API Direta mTLS Grátis)</option>
                  <option value="Cora">Cora Conta PJ (API Direta mTLS Grátis)</option>
                  <option value="Open Finance Brasil">Open Finance Brasil (Diretório Oficial)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Endpoint ({bankEnv === 'production' ? 'Produção' : 'Sandbox'})
                </label>
                <input
                  type="text"
                  value={bankUrl}
                  onChange={(e) => setBankUrl(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono bg-slate-50"
                />
              </div>

              {/* Campos dinâmicos por instituição */}
              {provider === 'Asaas' && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Chave de API (API Key Asaas)
                  </label>
                  <input
                    type="password"
                    value={asaasApiKey}
                    onChange={(e) => setAsaasApiKey(e.target.value)}
                    placeholder="$aact_..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </div>
              )}

              {provider === 'Banco Inter' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Client ID</label>
                    <input
                      type="text"
                      value={interClientId}
                      onChange={(e) => setInterClientId(e.target.value)}
                      placeholder="Client ID da aplicação no Portal Inter"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Client Secret</label>
                    <input
                      type="password"
                      value={interClientSecret}
                      onChange={(e) => setInterClientSecret(e.target.value)}
                      placeholder="Client Secret do Banco Inter"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 flex items-center gap-2 transition">
                      <Upload className="w-4 h-4 text-slate-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 block">Certificado (.crt)</span>
                        <span className="text-[11px] text-slate-500 block truncate">
                          {interCertPem
                            ? `${interCertName || 'certificado.crt'} · ${interCertPem.length} chars`
                            : 'Selecionar arquivo .crt'}
                        </span>
                      </div>
                      <input
                        type="file"
                        accept=".crt,.pem,.cer"
                        className="hidden"
                        onChange={(e) => {
                          void handleReadPemFile(e.target.files?.[0], (name, content) => {
                            setInterCertName(name);
                            setInterCertPem(content);
                          });
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <label className="cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 flex items-center gap-2 transition">
                      <FileKey2 className="w-4 h-4 text-slate-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 block">Chave Privada (.key)</span>
                        <span className="text-[11px] text-slate-500 block truncate">
                          {interPrivateKeyPem
                            ? `${interKeyName || 'chave.key'} · ${interPrivateKeyPem.length} chars`
                            : 'Selecionar arquivo .key'}
                        </span>
                      </div>
                      <input
                        type="file"
                        accept=".key,.pem"
                        className="hidden"
                        onChange={(e) => {
                          void handleReadPemFile(e.target.files?.[0], (name, content) => {
                            setInterKeyName(name);
                            setInterPrivateKeyPem(content);
                          });
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>
              )}

              {provider === 'Cora' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Client ID (Cora)</label>
                    <input
                      type="text"
                      value={coraClientId}
                      onChange={(e) => setCoraClientId(e.target.value)}
                      placeholder="int-..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 flex items-center gap-2 transition">
                      <Upload className="w-4 h-4 text-slate-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 block">Certificado (.crt)</span>
                        <span className="text-[11px] text-slate-500 block truncate">
                          {coraCertPem
                            ? `${coraCertName || 'certificado.crt'} · ${coraCertPem.length} chars`
                            : 'Selecionar arquivo .crt / .pem'}
                        </span>
                      </div>
                      <input
                        type="file"
                        accept=".crt,.pem,.cer"
                        className="hidden"
                        onChange={(e) => {
                          void handleReadPemFile(e.target.files?.[0], (name, content) => {
                            setCoraCertName(name);
                            setCoraCertPem(content);
                          });
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <label className="cursor-pointer p-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-600 bg-slate-50 flex items-center gap-2 transition">
                      <FileKey2 className="w-4 h-4 text-slate-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 block">Chave Privada (.key)</span>
                        <span className="text-[11px] text-slate-500 block truncate">
                          {coraPrivateKeyPem
                            ? `${coraKeyName || 'chave.key'} · ${coraPrivateKeyPem.length} chars`
                            : 'Selecionar arquivo .key'}
                        </span>
                      </div>
                      <input
                        type="file"
                        accept=".key,.pem"
                        className="hidden"
                        onChange={(e) => {
                          void handleReadPemFile(e.target.files?.[0], (name, content) => {
                            setCoraKeyName(name);
                            setCoraPrivateKeyPem(content);
                          });
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Client Secret (Opcional · se integração direta sem mTLS)
                    </label>
                    <input
                      type="password"
                      value={coraClientSecret}
                      onChange={(e) => setCoraClientSecret(e.target.value)}
                      placeholder="Opcional para integração direta..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                    />
                  </div>
                </div>
              )}

              {provider === 'Open Finance Brasil' && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Código de Consentimento / Client ID Open Finance
                  </label>
                  <input
                    type="password"
                    value={bankKey}
                    onChange={(e) => setBankKey(e.target.value)}
                    placeholder="Cole o código de consentimento..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </div>
              )}

              {/* Aviso & URL de Webhook Pix / Boleto */}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 inline-flex items-center gap-1.5">
                    <Webhook className="w-3.5 h-3.5 text-blue-700" />
                    <span>Webhook de Retorno (Pix e Boleto Pago)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleTestWebhook()}
                    disabled={testingWebhook}
                    className="text-[11px] font-semibold brand-accent-text hover:underline whitespace-nowrap"
                  >
                    {testingWebhook ? 'Disparando...' : 'Testar Webhook'}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Cadastre esta URL no painel do {provider} para o banco avisar automaticamente seu sistema quando um Pix ou boleto for liquidado.
                </p>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={webhookUrl}
                    className="flex-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white font-mono text-[11px] text-slate-700 select-all"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyWebhookUrl()}
                    className="px-2.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copiar</span>
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Chaves fixas: pasta <strong className="font-mono text-slate-800">config/config.js</strong>{' '}
                  {configSource !== 'none' ? `(${configSource} ativo)` : '(opcional para Supabase)'} e cofre{' '}
                  <strong className="font-mono text-slate-800">data/</strong>.
                </span>
                <span className="font-mono text-slate-500">Preservado em atualizações</span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500 font-mono">
                  provedor: '{toLowerProvedor(provider)}' ·{' '}
                  {savedConfigs.some((c) => c.provedor === toLowerProvedor(provider))
                    ? 'Configuração salva em integracoes_config'
                    : 'Não salvo ainda'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSaveBankIntegration()}
                  disabled={savingConfig}
                  className="brand-btn-primary px-5 py-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>
                    {savingConfig
                      ? 'Salvando...'
                      : `Salvar (${provider} · ${bankEnv === 'production' ? 'Produção' : 'Sandbox'})`}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Taxas Banco Central + Agregador opcional */}
        <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-slate-500">Banco Central do Brasil (API SGS)</p>
              <h2 className="text-base font-bold text-slate-900">Índices Oficiais em Tempo Real</h2>
            </div>
            <button
              type="button"
              onClick={() => void handleLoadBcbRates()}
              disabled={loadingRates}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRates ? 'animate-spin' : ''}`} />
              <span>{loadingRates ? 'Buscando...' : 'Atualizar BACEN'}</span>
            </button>
          </div>

          {rates ? (
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-slate-500">Selic Meta</p>
                <p className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {rates.selicMeta ? `${rates.selicMeta.value.toFixed(2)}% a.a.` : '—'}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-slate-500">CDI Diário</p>
                <p className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {rates.cdiDiario ? `${rates.cdiDiario.value.toFixed(4)}%` : '—'}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-slate-500">PTAX Dólar</p>
                <p className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {rates.ptaxUsd ? `R$ ${rates.ptaxUsd.value.toFixed(4)}` : '—'}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Clique em "Atualizar BACEN" para consultar Selic, CDI e Dólar PTAX diretamente do Banco Central para cálculos de juros e tarifas.
            </p>
          )}

          <div className="pt-3 border-t border-slate-200 space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Agregador Bancário Externo (Opcional: Pluggy / Belvo)
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={aggToken}
                onChange={(e) => setAggToken(e.target.value)}
                placeholder="Client ID / API Secret"
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
              />
              <button
                type="button"
                onClick={() =>
                  void onSaveSettings(
                    { bankToken: aggToken },
                    'Credencial de agregador bancário salva no cofre'
                  )
                }
                className="brand-btn-primary px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
              >
                Salvar
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Bloco 2: Diretório Oficial Open Finance Brasil */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-emerald-700" />
              <span>Diretório Oficial Open Finance Brasil (Bancos Autorizados)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Dados públicos consultados ao vivo do diretório oficial do Open Finance Brasil.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLoadOpenFinance()}
            disabled={loadingOpenFinance}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-60"
          >
            {loadingOpenFinance ? 'Carregando Diretório...' : 'Carregar Bancos Open Finance'}
          </button>
        </div>

        {participants.length > 0 && (
          <>
            <input
              type="text"
              value={ofSearch}
              onChange={(e) => setOfSearch(e.target.value)}
              placeholder="Filtrar banco participante (ex: Itaú, Inter, Banco do Brasil, Nubank, Sicoob)..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
            />
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredParticipants.map((p) => (
                <div key={p.organisationId + p.name} className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5 text-xs">
                  <p className="font-bold text-slate-900 truncate" title={p.customerFriendlyName}>
                    {p.customerFriendlyName}
                  </p>
                  <p className="text-slate-500 truncate">{p.name}</p>
                  <p className="font-mono tabular-nums text-emerald-700 font-semibold">
                    {p.endpointsCount} endpoints · {p.status}
                  </p>
                  {p.apiFamilies.length > 0 && (
                    <p className="text-[11px] text-slate-600 truncate">
                      APIs: {p.apiFamilies.join(', ')}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Bloco 3: Lista Oficial de Bancos COMPE / ISPB */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Tabela Oficial de Bancos COMPE e ISPB (BrasilAPI)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Consulte códigos bancários para importação OFX e conciliação de contas.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLoadBrazilianBanks()}
            disabled={loadingBanks}
            className="px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold whitespace-nowrap disabled:opacity-60"
          >
            {loadingBanks ? 'Carregando...' : 'Listar Bancos Brasileiros'}
          </button>
        </div>

        {banks.length > 0 && (
          <>
            <input
              type="text"
              value={bankSearch}
              onChange={(e) => setBankSearch(e.target.value)}
              placeholder="Buscar por código COMPE (ex: 077, 341, 001) ou nome..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
            />
            <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-semibold text-slate-600">Código</th>
                    <th className="px-3 py-2 font-semibold text-slate-600">ISPB</th>
                    <th className="px-3 py-2 font-semibold text-slate-600">Instituição</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBanks.map((b) => (
                    <tr key={b.ispb + b.name}>
                      <td className="px-3 py-2 font-mono tabular-nums font-bold text-slate-900">
                        {b.code ?? '—'}
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-500">{b.ispb}</td>
                      <td className="px-3 py-2 text-slate-800">{b.fullName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
