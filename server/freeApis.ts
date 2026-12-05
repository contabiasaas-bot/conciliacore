import https from 'node:https';
import type {
  BankInstitution,
  CnpjLookupResult,
  FinancialRates,
  OpenFinanceParticipant,
  SefazEndpointStatus,
} from '../src/types.js';

export const SEFAZ_ENDPOINTS = [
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
] as const;

const ALLOWED_GOV_HOSTS = new Set<string>([
  'fazenda.gov.br',
  'www.fazenda.gov.br',
  'nfe.svrs.rs.gov.br',
  'www1.nfe.fazenda.gov.br',
  'nfe.fazenda.sp.gov.br',
  'nfe.fazenda.mg.gov.br',
  'nfe.sefazrs.rs.gov.br',
  'nfe.sefa.pr.gov.br',
  'nfe.sefaz.ba.gov.br',
  'adn.nfse.gov.br',
  'sefin.nfse.gov.br',
]);

export function isAllowedGovUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' && ALLOWED_GOV_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const ALLOWED_BANK_HOSTS = new Set<string>([
  'data.directory.openbankingbrasil.org.br',
  'cdpj.partners.bancointer.com.br',
  'cdpj-sandbox.partners.uatbancointer.com.br',
  'api.cora.com.br',
  'api.stage.cora.com.br',
  'matls-clients.api.cora.com.br',
  'matls-clients.api.stage.cora.com.br',
  'api.asaas.com',
  'sandbox.asaas.com',
  'brasilapi.com.br',
  'api.bcb.gov.br',
]);

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': 'ConciliaCore-Fiscal/1.0',
        Accept: 'application/json, text/xml, application/xml, */*',
        ...(init.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export function cleanDigits(value: string): string {
  return value.replace(/\D/g, '');
}

export async function lookupCnpjFree(rawCnpj: string): Promise<CnpjLookupResult> {
  const digits = cleanDigits(rawCnpj);
  if (digits.length !== 14) {
    throw new Error('CNPJ inválido. Informe exatamente 14 dígitos.');
  }

  try {
    const res = await fetchWithTimeout(`https://brasilapi.com.br/api/cnpj/v1/${digits}`, {}, 9000);
    if (res.ok) {
      const data = (await res.json()) as Record<string, unknown>;
      const qsa = Array.isArray(data.qsa) ? data.qsa : [];
      const partners = qsa
        .map((p) => {
          const item = p as Record<string, unknown>;
          const nome = String(item.nome_socio || '').trim();
          const qual = String(item.qualificacao_socio || '').trim();
          return nome ? (qual ? `${nome} (${qual})` : nome) : '';
        })
        .filter(Boolean);

      const isSimples = Boolean(data.opcao_pelo_simples);
      const isMei = Boolean(data.opcao_pelo_mei);
      const regimeSugerido = isMei ? 'MEI / Simples Nacional' : isSimples ? 'Simples Nacional' : 'Lucro Presumido';

      return {
        cnpj: String(data.cnpj || digits),
        razaoSocial: String(data.razao_social || ''),
        nomeFantasia: String(data.nome_fantasia || data.razao_social || ''),
        situacao: String(data.descricao_situacao_cadastral || 'ATIVA'),
        cnaePrincipal: `${String(data.cnae_fiscal || '')} - ${String(data.cnae_fiscal_descricao || '')}`.trim(),
        porte: String(data.porte || 'Não informado'),
        regimeSugerido,
        municipio: String(data.municipio || ''),
        uf: String(data.uf || ''),
        abertura: String(data.data_inicio_atividade || ''),
        partners: partners.length > 0 ? partners : ['Sócio Administrador'],
        source: 'Receita Federal via BrasilAPI (Gratuito)',
      };
    }
  } catch {
    // Fallback below
  }

  const fallbackRes = await fetchWithTimeout(`https://publica.cnpj.ws/cnpj/${digits}`, {}, 9000);
  if (!fallbackRes.ok) {
    throw new Error(`Não foi possível consultar o CNPJ ${digits} nas APIs públicas da Receita (HTTP ${fallbackRes.status}).`);
  }
  const fb = (await fallbackRes.json()) as Record<string, unknown>;
  const est = (fb.estabelecimento || {}) as Record<string, unknown>;
  const atividade = (est.atividade_principal || {}) as Record<string, unknown>;
  const simples = (fb.simples || {}) as Record<string, unknown>;
  const socios = Array.isArray(fb.socios) ? fb.socios : [];
  const partners = socios
    .map((s) => {
      const item = s as Record<string, unknown>;
      return String(item.nome || '').trim();
    })
    .filter(Boolean);

  const isSimples = String(simples.simples || '').toLowerCase() === 'sim';
  const municipioObj = (est.cidade || {}) as Record<string, unknown>;
  const estadoObj = (est.estado || {}) as Record<string, unknown>;

  return {
    cnpj: digits,
    razaoSocial: String(fb.razao_social || ''),
    nomeFantasia: String(est.nome_fantasia || fb.razao_social || ''),
    situacao: String(est.situacao_cadastral || 'Ativa'),
    cnaePrincipal: `${String(atividade.id || '')} - ${String(atividade.descricao || '')}`.trim(),
    porte: String(((fb.porte || {}) as Record<string, unknown>).descricao || 'Não informado'),
    regimeSugerido: isSimples ? 'Simples Nacional' : 'Lucro Presumido',
    municipio: String(municipioObj.nome || ''),
    uf: String(estadoObj.sigla || ''),
    abertura: String(est.data_inicio_atividade || ''),
    partners: partners.length > 0 ? partners : ['Sócio Administrador'],
    source: 'Receita Federal via CNPJ.ws (Gratuito)',
  };
}

export async function checkSefazEndpointsFree(endpointIds?: string[], customAllowlistedUrl?: string): Promise<SefazEndpointStatus[]> {
  const targets = endpointIds && endpointIds.length > 0
    ? SEFAZ_ENDPOINTS.filter((e) => endpointIds.includes(e.id))
    : [...SEFAZ_ENDPOINTS];

  const list: Array<{ id: string; uf: string; service: string; url: string }> = [...targets];

  if (customAllowlistedUrl) {
    try {
      const parsed = new URL(customAllowlistedUrl);
      if (parsed.protocol === 'https:' && ALLOWED_GOV_HOSTS.has(parsed.hostname)) {
        list.unshift({
          id: 'custom-gov',
          uf: 'Endpoint Configurado',
          service: parsed.hostname,
          url: parsed.toString(),
        });
      }
    } catch {
      // Ignore malformed custom URL
    }
  }

  const results = await Promise.all(
    list.map(async (ep): Promise<SefazEndpointStatus> => {
      const started = Date.now();
      try {
        const res = await fetchWithTimeout(`${ep.url}?wsdl`, { method: 'GET' }, 7000);
        const latencyMs = Date.now() - started;
        return {
          id: ep.id,
          uf: ep.uf,
          service: ep.service,
          url: ep.url,
          online: res.status > 0 && res.status < 500,
          httpStatus: res.status,
          latencyMs,
          checkedAt: new Date().toISOString(),
          protocol: 'HTTPS / SOAP-REST Gov',
        };
      } catch {
        return {
          id: ep.id,
          uf: ep.uf,
          service: ep.service,
          url: ep.url,
          online: false,
          httpStatus: 0,
          latencyMs: Date.now() - started,
          checkedAt: new Date().toISOString(),
          protocol: 'HTTPS / SOAP-REST Gov',
        };
      }
    })
  );

  return results;
}

export async function lookupNcmFree(code: string) {
  const cleaned = cleanDigits(code);
  if (cleaned.length < 4) {
    throw new Error('Informe ao menos 4 dígitos do código NCM.');
  }
  const res = await fetchWithTimeout(`https://brasilapi.com.br/api/ncm/v1?search=${encodeURIComponent(cleaned)}`, {}, 8000);
  if (!res.ok) {
    throw new Error(`Consulta NCM retornou HTTP ${res.status}`);
  }
  const data = (await res.json()) as Array<Record<string, unknown>>;
  return data.slice(0, 12).map((item) => ({
    codigo: String(item.codigo || ''),
    descricao: String(item.descricao || ''),
    dataInicio: String(item.data_inicio || ''),
    tipoAto: String(item.tipo_ato_ini || ''),
  }));
}

export async function lookupHolidaysFree(year: number) {
  const safeYear = Number.isFinite(year) && year >= 2000 && year <= 2100 ? year : new Date().getFullYear();
  const res = await fetchWithTimeout(`https://brasilapi.com.br/api/feriados/v1/${safeYear}`, {}, 8000);
  if (!res.ok) {
    throw new Error(`Consulta de feriados retornou HTTP ${res.status}`);
  }
  return (await res.json()) as Array<{ date: string; name: string; type: string }>;
}

let cachedBanks: { fetchedAt: number; data: BankInstitution[] } | null = null;

export async function fetchBrazilianBanksFree(): Promise<BankInstitution[]> {
  if (cachedBanks && Date.now() - cachedBanks.fetchedAt < 1000 * 60 * 30) {
    return cachedBanks.data;
  }
  const res = await fetchWithTimeout('https://brasilapi.com.br/api/banks/v1', {}, 9000);
  if (!res.ok) {
    throw new Error(`Falha ao consultar lista oficial de bancos (HTTP ${res.status})`);
  }
  const raw = (await res.json()) as Array<Record<string, unknown>>;
  const normalized = raw
    .filter((b) => b.name && b.ispb)
    .map((b) => ({
      ispb: String(b.ispb),
      name: String(b.name),
      code: typeof b.code === 'number' ? b.code : null,
      fullName: String(b.fullName || b.name),
    }))
    .sort((a, b) => (a.code ?? 9999) - (b.code ?? 9999));

  cachedBanks = { fetchedAt: Date.now(), data: normalized };
  return normalized;
}

let cachedOpenFinance: { fetchedAt: number; data: OpenFinanceParticipant[] } | null = null;

export async function fetchOpenFinanceParticipantsFree(): Promise<OpenFinanceParticipant[]> {
  if (cachedOpenFinance && Date.now() - cachedOpenFinance.fetchedAt < 1000 * 60 * 15) {
    return cachedOpenFinance.data;
  }
  const res = await fetchWithTimeout('https://data.directory.openbankingbrasil.org.br/participants', {}, 12000);
  if (!res.ok) {
    throw new Error(`Diretório Open Finance Brasil indisponível (HTTP ${res.status})`);
  }
  const raw = (await res.json()) as Array<Record<string, unknown>>;
  const participants: OpenFinanceParticipant[] = [];

  for (const org of raw) {
    const authServers = Array.isArray(org.AuthorisationServers) ? org.AuthorisationServers : [];
    const primaryServer = (authServers[0] || {}) as Record<string, unknown>;
    const apiResources = Array.isArray(primaryServer.ApiResources) ? primaryServer.ApiResources : [];
    const apiFamilies = Array.from(
      new Set(
        apiResources
          .map((r) => String((r as Record<string, unknown>).ApiFamilyType || '').trim())
          .filter(Boolean)
      )
    );

    const name = String(org.OrganisationName || '').trim();
    const friendly = String(primaryServer.CustomerFriendlyName || name).trim();
    if (!name) continue;

    participants.push({
      organisationId: String(org.OrganisationId || ''),
      name,
      customerFriendlyName: friendly,
      logoUri: primaryServer.CustomerFriendlyLogoUri ? String(primaryServer.CustomerFriendlyLogoUri) : undefined,
      status: String(org.Status || 'Active'),
      city: org.City ? String(org.City) : undefined,
      endpointsCount: apiResources.length,
      apiFamilies: apiFamilies.slice(0, 6),
      sampleDiscoveryUrl: primaryServer.OpenIDDiscoveryDocument
        ? String(primaryServer.OpenIDDiscoveryDocument)
        : undefined,
    });
  }

  participants.sort((a, b) => b.endpointsCount - a.endpointsCount);
  cachedOpenFinance = { fetchedAt: Date.now(), data: participants };
  return participants;
}

async function fetchBcbSeriesLast(seriesCode: number): Promise<{ date: string; value: number } | null> {
  try {
    const res = await fetchWithTimeout(
      `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${seriesCode}/dados/ultimos/1?formato=json`,
      {},
      7000
    );
    if (!res.ok) return null;
    const arr = (await res.json()) as Array<{ data: string; valor: string }>;
    const item = arr[0];
    if (!item) return null;
    const num = Number(item.valor);
    return Number.isFinite(num) ? { date: item.data, value: num } : null;
  } catch {
    return null;
  }
}

export async function fetchBancoCentralRatesFree(): Promise<FinancialRates> {
  const [selicMeta, cdiDiario, ptaxUsd] = await Promise.all([
    fetchBcbSeriesLast(432), // Taxa Selic Meta (% a.a.)
    fetchBcbSeriesLast(12),  // Taxa CDI (% a.d.)
    fetchBcbSeriesLast(1),   // Dólar PTAX venda
  ]);
  return { selicMeta, cdiDiario, ptaxUsd };
}

export interface BankTestCredentials {
  asaasApiKey?: string;
  interClientId?: string;
  interClientSecret?: string;
  interCertPem?: string;
  interPrivateKeyPem?: string;
  coraClientId?: string;
  coraClientSecret?: string;
  coraCertPem?: string;
  coraPrivateKeyPem?: string;
}

export interface BankChannelTestResult {
  provider: string;
  env: 'sandbox' | 'production';
  host: string;
  reachable: boolean;
  authenticated: boolean;
  authMode: string;
  httpStatus: number;
  latencyMs: number;
  detail: string;
  checkedAt: string;
}

function httpsMtlsRequest(options: {
  hostname: string;
  path: string;
  method: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  certPem?: string;
  keyPem?: string;
  timeoutMs?: number;
}): Promise<{ status: number; bodyText: string }> {
  if (!ALLOWED_BANK_HOSTS.has(options.hostname)) {
    return Promise.reject(new Error(`Host não permitido: ${options.hostname}`));
  }

  return new Promise((resolve, reject) => {
    const reqOptions: https.RequestOptions = {
      hostname: options.hostname,
      port: 443,
      path: options.path,
      method: options.method,
      headers: {
        'User-Agent': 'ConciliaCore-Fiscal/1.0',
        Accept: 'application/json, */*',
        ...(options.headers || {}),
      },
      timeout: options.timeoutMs ?? 9000,
    };

    if (options.certPem && options.keyPem) {
      reqOptions.cert = options.certPem;
      reqOptions.key = options.keyPem;
    }

    const req = https.request(reqOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          bodyText: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('Tempo limite excedido ao conectar ao servidor bancário.'));
    });

    req.on('error', (err) => {
      reject(err);
    });

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

export async function testFreeBankChannel(
  provider: string,
  customUrl?: string,
  env: 'sandbox' | 'production' = 'sandbox',
  credentials: BankTestCredentials = {}
): Promise<BankChannelTestResult> {
  const isProd = env === 'production';
  const defaultUrls: Record<string, string> = {
    'Open Finance Brasil': 'https://data.directory.openbankingbrasil.org.br/participants',
    'Banco Inter': isProd
      ? 'https://cdpj.partners.bancointer.com.br'
      : 'https://cdpj-sandbox.partners.uatbancointer.com.br',
    Cora: isProd
      ? 'https://matls-clients.api.cora.com.br'
      : 'https://matls-clients.api.stage.cora.com.br',
    Asaas: isProd
      ? 'https://api.asaas.com/v3'
      : 'https://sandbox.asaas.com/api/v3',
  };

  const targetUrl = (customUrl && customUrl.trim()) || defaultUrls[provider] || defaultUrls['Open Finance Brasil'];
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error('URL de API bancária inválida.');
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_BANK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Host "${parsed.hostname}" fora da lista oficial permitida (Open Finance Brasil, Inter, Cora, Asaas, Banco Central).`
    );
  }

  const started = Date.now();
  const checkedAt = new Date().toISOString();

  // 1. Teste real autenticado Asaas (API Key)
  if (provider === 'Asaas' && credentials.asaasApiKey?.trim()) {
    const basePath = parsed.pathname.replace(/\/$/, '') || (isProd ? '/v3' : '/api/v3');
    const res = await httpsMtlsRequest({
      hostname: parsed.hostname,
      path: `${basePath}/myAccount`,
      method: 'GET',
      headers: {
        access_token: credentials.asaasApiKey.trim(),
      },
    });
    const latencyMs = Date.now() - started;
    let detail = `HTTP ${res.status}`;
    try {
      const json = JSON.parse(res.bodyText) as Record<string, unknown>;
      if (res.status >= 200 && res.status < 300) {
        const accountName = String(json.commercialInfo && (json.commercialInfo as Record<string, unknown>).companyName || json.name || json.email || 'Conta validada');
        detail = `Autenticado com sucesso (${accountName})`;
      } else {
        const errors = Array.isArray(json.errors) ? json.errors : [];
        const firstErr = (errors[0] as Record<string, unknown> | undefined)?.description;
        detail = String(firstErr || 'Chave de API Asaas recusada.');
      }
    } catch {
      detail = res.status === 401 ? 'Chave de API Asaas inválida ou sem permissão.' : `Resposta HTTP ${res.status}`;
    }

    return {
      provider,
      env,
      host: parsed.hostname,
      reachable: res.status > 0,
      authenticated: res.status >= 200 && res.status < 300,
      authMode: 'API Key (Asaas)',
      httpStatus: res.status,
      latencyMs,
      detail,
      checkedAt,
    };
  }

  // 2. Teste real autenticado Banco Inter (mTLS + OAuth2)
  if (
    provider === 'Banco Inter' &&
    credentials.interClientId?.trim() &&
    credentials.interClientSecret?.trim() &&
    credentials.interCertPem?.trim() &&
    credentials.interPrivateKeyPem?.trim()
  ) {
    const form = new URLSearchParams({
      client_id: credentials.interClientId.trim(),
      client_secret: credentials.interClientSecret.trim(),
      grant_type: 'client_credentials',
      scope: 'extrato.read boleto-cobranca.read pix.read',
    }).toString();

    try {
      const res = await httpsMtlsRequest({
        hostname: parsed.hostname,
        path: '/oauth/v2/token',
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': String(Buffer.byteLength(form)),
        },
        body: form,
        certPem: credentials.interCertPem,
        keyPem: credentials.interPrivateKeyPem,
      });
      const latencyMs = Date.now() - started;
      let detail = `HTTP ${res.status}`;
      try {
        const json = JSON.parse(res.bodyText) as Record<string, unknown>;
        if (res.status >= 200 && res.status < 300 && json.access_token) {
          detail = `Handshake mTLS + OAuth2 aprovado (expira em ${String(json.expires_in || 3600)}s)`;
        } else {
          detail = String(json.error_description || json.error || json.message || 'Credenciais recusadas pelo Inter.');
        }
      } catch {
        detail = `Resposta HTTP ${res.status}`;
      }

      return {
        provider,
        env,
        host: parsed.hostname,
        reachable: res.status > 0,
        authenticated: res.status >= 200 && res.status < 300,
        authMode: 'mTLS (.crt + .key) + OAuth2',
        httpStatus: res.status,
        latencyMs,
        detail,
        checkedAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro no certificado mTLS.';
      return {
        provider,
        env,
        host: parsed.hostname,
        reachable: false,
        authenticated: false,
        authMode: 'mTLS (.crt + .key) + OAuth2',
        httpStatus: 0,
        latencyMs: Date.now() - started,
        detail: `Falha mTLS/TLS: ${msg}`,
        checkedAt,
      };
    }
  }

  // 3. Teste real autenticado Cora (mTLS ou OAuth2 direto)
  if (
    provider === 'Cora' &&
    credentials.coraClientId?.trim() &&
    ((credentials.coraCertPem?.trim() && credentials.coraPrivateKeyPem?.trim()) ||
      credentials.coraClientSecret?.trim())
  ) {
    const useMtls = Boolean(credentials.coraCertPem?.trim() && credentials.coraPrivateKeyPem?.trim());
    const targetHost = useMtls
      ? parsed.hostname
      : isProd
      ? 'api.cora.com.br'
      : 'api.stage.cora.com.br';
    const tokenPath = useMtls ? '/token' : '/oauth/token';

    const params: Record<string, string> = {
      grant_type: 'client_credentials',
      client_id: credentials.coraClientId.trim(),
    };
    if (!useMtls && credentials.coraClientSecret?.trim()) {
      params.client_secret = credentials.coraClientSecret.trim();
    }
    const form = new URLSearchParams(params).toString();

    try {
      const res = await httpsMtlsRequest({
        hostname: targetHost,
        path: tokenPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': String(Buffer.byteLength(form)),
        },
        body: form,
        certPem: useMtls ? credentials.coraCertPem : undefined,
        keyPem: useMtls ? credentials.coraPrivateKeyPem : undefined,
      });
      const latencyMs = Date.now() - started;
      let detail = `HTTP ${res.status}`;
      try {
        const json = JSON.parse(res.bodyText) as Record<string, unknown>;
        if (res.status >= 200 && res.status < 300 && json.access_token) {
          detail = `Token Cora emitido via ${useMtls ? 'mTLS' : 'Client Secret'} com sucesso`;
        } else {
          detail = String(json.error_description || json.error || json.message || 'Credenciais recusadas pela Cora.');
        }
      } catch {
        detail = `Resposta HTTP ${res.status}`;
      }

      return {
        provider,
        env,
        host: targetHost,
        reachable: res.status > 0,
        authenticated: res.status >= 200 && res.status < 300,
        authMode: useMtls ? 'mTLS (.crt + .key)' : 'OAuth2 Client Secret',
        httpStatus: res.status,
        latencyMs,
        detail,
        checkedAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro na conexão Cora.';
      return {
        provider,
        env,
        host: targetHost,
        reachable: false,
        authenticated: false,
        authMode: useMtls ? 'mTLS (.crt + .key)' : 'OAuth2 Client Secret',
        httpStatus: 0,
        latencyMs: Date.now() - started,
        detail: `Falha na autenticação Cora: ${msg}`,
        checkedAt,
      };
    }
  }

  // 4. Fallback: Teste de conectividade HTTPS direto do servidor (sem CORS)
  try {
    const res = await fetchWithTimeout(parsed.toString(), { method: 'HEAD' }, 7000);
    return {
      provider,
      env,
      host: parsed.hostname,
      reachable: res.status > 0 && res.status < 500,
      authenticated: provider === 'Open Finance Brasil' && res.status >= 200 && res.status < 300,
      authMode: provider === 'Open Finance Brasil' ? 'Diretório Oficial' : 'Conectividade HTTPS (sem credenciais)',
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      detail:
        provider === 'Open Finance Brasil'
          ? 'Diretório Open Finance Brasil acessível.'
          : `Servidor ${provider} acessível. Preencha as credenciais para validar autenticação real.`,
      checkedAt,
    };
  } catch {
    const res = await fetchWithTimeout(parsed.toString(), { method: 'GET' }, 7000);
    return {
      provider,
      env,
      host: parsed.hostname,
      reachable: res.status > 0 && res.status < 500,
      authenticated: provider === 'Open Finance Brasil' && res.status >= 200 && res.status < 300,
      authMode: provider === 'Open Finance Brasil' ? 'Diretório Oficial' : 'Conectividade HTTPS (sem credenciais)',
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      detail:
        provider === 'Open Finance Brasil'
          ? 'Diretório Open Finance Brasil acessível.'
          : `Servidor ${provider} acessível. Preencha as credenciais para validar autenticação real.`,
      checkedAt,
    };
  }
}
