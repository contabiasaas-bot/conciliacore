import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { BankIntegrationConfig, TestarBancoPayload } from '../src/types.js';
import { resolveSupabaseCredentials, type ConfigSourceLocation } from './localConfig.js';

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (/^(10\.|127\.|169\.254\.|192\.168\.)/.test(lower)) return true;
  const match172 = /^172\.(\d+)\./.exec(lower);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function getValidatedSupabaseConfig(): {
  url: string;
  key: string;
  source: ConfigSourceLocation;
} | null {
  const resolved = resolveSupabaseCredentials();
  if (!resolved) return null;

  try {
    const parsed = new URL(resolved.url);
    if (parsed.protocol !== 'https:' || isDisallowedHost(parsed.hostname)) {
      return null;
    }
    return { url: parsed.origin, key: resolved.key, source: resolved.source };
  } catch {
    return null;
  }
}

function createServerSupabaseClient(): SupabaseClient | null {
  const cfg = getValidatedSupabaseConfig();
  if (!cfg) return null;
  return createClient(cfg.url, cfg.key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export function getSupabaseConfigSource(): ConfigSourceLocation {
  return getValidatedSupabaseConfig()?.source ?? 'none';
}

export function getSupabasePublicUrl(): string {
  return getValidatedSupabaseConfig()?.url ?? '';
}

function pickMessageFromObject(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  const candidates = [rec.erro, rec.error, rec.message, rec.msg, rec.detail, rec.details];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
    if (val && typeof val === 'object') {
      const nested = pickMessageFromObject(val);
      if (nested) return nested;
    }
  }
  return null;
}

async function extractEdgeFunctionError(
  data: unknown,
  error: unknown,
  fallbackMessage: string
): Promise<string> {
  const fromData = pickMessageFromObject(data);
  if (fromData) return fromData;
  if (typeof data === 'string' && data.trim()) return data.trim();

  if (error && typeof error === 'object') {
    const errObj = error as {
      message?: unknown;
      context?: {
        clone?: () => { json?: () => Promise<unknown>; text?: () => Promise<string> };
        json?: () => Promise<unknown>;
        text?: () => Promise<string>;
      };
    };

    const ctx = errObj.context;
    if (ctx) {
      try {
        const cloned = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        if (typeof cloned.json === 'function') {
          const parsedJson = await cloned.json();
          const fromCtx = pickMessageFromObject(parsedJson);
          if (fromCtx) return fromCtx;
          if (typeof parsedJson === 'string' && parsedJson.trim()) {
            return parsedJson.trim();
          }
        }
      } catch {
        try {
          const clonedText = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
          if (typeof clonedText.text === 'function') {
            const rawText = (await clonedText.text()).trim();
            if (rawText) {
              try {
                const parsed = JSON.parse(rawText) as unknown;
                const fromParsed = pickMessageFromObject(parsed);
                if (fromParsed) return fromParsed;
              } catch {
                if (!rawText.startsWith('<!doctype') && !rawText.startsWith('<html')) {
                  return rawText.slice(0, 300);
                }
              }
            }
          }
        } catch {
          // Ignore stream read error
        }
      }
    }

    if (typeof errObj.message === 'string' && errObj.message.trim()) {
      const msg = errObj.message.trim();
      if (!msg.toLowerCase().includes('non-2xx status code')) {
        return msg;
      }
    }
  }

  return fallbackMessage;
}

export function isSupabaseBridgeConfigured(): boolean {
  return Boolean(getValidatedSupabaseConfig());
}

export async function upsertSupabaseIntegracaoConfig(
  record: BankIntegrationConfig
): Promise<{ synced: boolean; error?: string }> {
  const supabase = createServerSupabaseClient();
  if (!supabase) {
    return { synced: false };
  }

  const row = {
    user_id: record.user_id,
    provedor: record.provedor,
    ambiente: record.ambiente,
    client_id: record.client_id || null,
    client_secret: record.client_secret || null,
    api_key: record.api_key || null,
    certificado_crt: record.certificado_crt || null,
    chave_key: record.chave_key || null,
    updated_at: record.updated_at,
  };

  try {
    const { error } = await supabase
      .from('integracoes_config')
      .upsert(row, { onConflict: 'user_id,provedor' });

    if (error) {
      // Fallback: update or insert manually if table uses a different unique constraint
      const { data: existing } = await supabase
        .from('integracoes_config')
        .select('id')
        .eq('user_id', record.user_id)
        .eq('provedor', record.provedor)
        .maybeSingle();

      if (existing && typeof existing === 'object' && 'id' in existing) {
        const { error: updErr } = await supabase
          .from('integracoes_config')
          .update(row)
          .eq('id', (existing as { id: string }).id);
        if (!updErr) return { synced: true };
        return { synced: false, error: updErr.message };
      }

      const { error: insErr } = await supabase.from('integracoes_config').insert(row);
      if (!insErr) return { synced: true };
      return { synced: false, error: insErr.message };
    }

    return { synced: true };
  } catch (err) {
    return {
      synced: false,
      error: err instanceof Error ? err.message : 'Erro ao sincronizar tabela integracoes_config.',
    };
  }
}

export async function invokeSupabaseTestarBanco(payload: TestarBancoPayload): Promise<{
  invoked: boolean;
  ok?: boolean;
  message?: string;
  raw?: Record<string, unknown>;
  error?: string;
}> {
  const supabase = createServerSupabaseClient();
  if (!supabase) {
    return { invoked: false };
  }

  try {
    const { data, error } = await supabase.functions.invoke('testar-banco', {
      body: {
        provedor: payload.provedor,
        ambiente: payload.ambiente,
        client_id: payload.client_id || '',
        client_secret: payload.client_secret || '',
        api_key: payload.api_key || '',
        certificado_crt: payload.certificado_crt || '',
        chave_key: payload.chave_key || '',
      },
    });

    if (error) {
      const realErr = await extractEdgeFunctionError(
        data,
        error,
        'Falha na Edge Function testar-banco.'
      );
      return {
        invoked: true,
        ok: false,
        error: realErr,
      };
    }

    const obj = (data && typeof data === 'object' ? data : { message: String(data || 'OK') }) as Record<
      string,
      unknown
    >;
    const ok = obj.ok !== false && obj.success !== false && !obj.error && !obj.erro;
    const message = String(
      obj.message || obj.detail || obj.erro || obj.error || (ok ? 'Comunicação bancária validada via Edge Function.' : 'Erro retornado pela Edge Function.')
    );

    return {
      invoked: true,
      ok,
      message,
      raw: obj,
    };
  } catch (err) {
    return {
      invoked: true,
      ok: false,
      error: err instanceof Error ? err.message : 'Erro ao invocar Edge Function testar-banco.',
    };
  }
}

export async function invokeSupabaseFiscalFunctions(params: {
  cnpj: string;
  ambiente: 'sandbox' | 'production';
  endpoint_url?: string;
  certificado_crt: string;
  chave_key: string;
}): Promise<{
  configured: boolean;
  documents: import('../src/types.js').FiscalDocumentSummary[];
  nfeStatus: { ok: boolean; count: number; message: string };
  nfseStatus: { ok: boolean; count: number; message: string };
}> {
  const supabase = createServerSupabaseClient();
  if (!supabase) {
    return {
      configured: false,
      documents: [],
      nfeStatus: {
        ok: false,
        count: 0,
        message: 'Supabase não configurado no servidor (config/config.js ou Secrets).',
      },
      nfseStatus: {
        ok: false,
        count: 0,
        message: 'Supabase não configurado no servidor (config/config.js ou Secrets).',
      },
    };
  }

  const { parseEdgeFiscalPayload } = await import('./fiscalXml.js');
  const body = {
    cnpj: params.cnpj,
    client_id: params.cnpj,
    ambiente: params.ambiente,
    endpoint_url: params.endpoint_url || 'https://fazenda.gov.br',
    certificado_crt: params.certificado_crt,
    chave_key: params.chave_key,
  };

  const [nfeSettled, nfseSettled] = await Promise.allSettled([
    supabase.functions.invoke('puxar-notas-sefaz', { body }),
    supabase.functions.invoke('puxar-nfse-nacional', { body }),
  ]);

  const handleFnResult = async (
    settled: PromiseSettledResult<{ data: unknown; error: unknown }>,
    tipo: 'NF-e' | 'NFS-e',
    fnName: string
  ) => {
    if (settled.status === 'rejected') {
      return {
        docs: [] as import('../src/types.js').FiscalDocumentSummary[],
        ok: false,
        message:
          settled.reason instanceof Error
            ? settled.reason.message
            : `Erro ao chamar ${fnName}.`,
      };
    }
    const { data, error } = settled.value;
    if (error || (data && typeof data === 'object' && ('erro' in data || 'error' in data))) {
      const realErr = await extractEdgeFunctionError(data, error, `Falha em ${fnName}.`);
      return {
        docs: [] as import('../src/types.js').FiscalDocumentSummary[],
        ok: false,
        message: realErr,
      };
    }
    const docs = parseEdgeFiscalPayload(data, tipo, fnName);
    const dataMsg =
      data && typeof data === 'object' && 'message' in data
        ? String((data as Record<string, unknown>).message)
        : '';
    return {
      docs,
      ok: true,
      message:
        docs.length > 0
          ? `${docs.length} documento(s) ${tipo} retornado(s).`
          : dataMsg || `${fnName} executada (nenhum XML retornado no período).`,
    };
  };

  const [nfe, nfse] = await Promise.all([
    handleFnResult(nfeSettled, 'NF-e', 'puxar-notas-sefaz'),
    handleFnResult(nfseSettled, 'NFS-e', 'puxar-nfse-nacional'),
  ]);

  return {
    configured: true,
    documents: [...nfe.docs, ...nfse.docs],
    nfeStatus: { ok: nfe.ok, count: nfe.docs.length, message: nfe.message },
    nfseStatus: { ok: nfse.ok, count: nfse.docs.length, message: nfse.message },
  };
}

function normalizeTransactionDates(rawInput: string): { data: string; rawDate: string } {
  const trimmed = rawInput.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) {
    return {
      rawDate: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`,
      data: `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`,
    };
  }
  const brMatch = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(trimmed);
  if (brMatch) {
    return {
      rawDate: `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`,
      data: `${brMatch[1]}/${brMatch[2]}/${brMatch[3]}`,
    };
  }
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return { rawDate: `${yyyy}-${mm}-${dd}`, data: `${dd}/${mm}/${yyyy}` };
}

function parseBankAmount(rawVal: unknown, tipo?: string): number {
  const numStr = String(rawVal ?? '0').trim();
  const normalized = numStr.includes(',')
    ? numStr.replace(/\./g, '').replace(',', '.')
    : numStr;
  let num = Number(normalized);
  if (!Number.isFinite(num)) num = 0;
  const upperTipo = (tipo || '').toUpperCase();
  if (
    num > 0 &&
    (upperTipo === 'D' ||
      upperTipo.includes('DEBIT') ||
      upperTipo.includes('SAIDA') ||
      upperTipo.includes('PAG'))
  ) {
    num = -num;
  }
  return num;
}

export async function invokeSupabasePuxarExtrato(params: {
  provedor: 'inter' | 'asaas' | 'cora';
  data_inicio: string;
  data_fim: string;
  ambiente?: 'sandbox' | 'production';
  client_id?: string;
  client_secret?: string;
  api_key?: string;
  certificado_crt?: string;
  chave_key?: string;
}): Promise<{
  configured: boolean;
  ok: boolean;
  transacoes: import('../src/types.js').BankExtractTransaction[];
  message: string;
}> {
  const supabase = createServerSupabaseClient();
  if (!supabase) {
    return {
      configured: false,
      ok: false,
      transacoes: [],
      message:
        'Supabase não configurado no servidor (config/config.js ou Secrets) para chamar puxar-extrato.',
    };
  }

  try {
    const { data, error } = await supabase.functions.invoke('puxar-extrato', {
      body: {
        provedor: params.provedor,
        data_inicio: params.data_inicio,
        data_fim: params.data_fim,
        ambiente: params.ambiente || 'sandbox',
        client_id: params.client_id || '',
        client_secret: params.client_secret || '',
        api_key: params.api_key || '',
        certificado_crt: params.certificado_crt || '',
        chave_key: params.chave_key || '',
      },
    });

    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (error || obj.erro || obj.error || obj.ok === false) {
      const realErr = await extractEdgeFunctionError(
        data,
        error,
        'Erro retornado pela Edge Function puxar-extrato.'
      );
      return {
        configured: true,
        ok: false,
        transacoes: [],
        message: realErr,
      };
    }

    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(obj.transacoes)
      ? obj.transacoes
      : Array.isArray(obj.transactions)
      ? obj.transactions
      : Array.isArray(obj.data)
      ? obj.data
      : [];

    const transacoes: import('../src/types.js').BankExtractTransaction[] = rawList.map(
      (entry, idx) => {
        const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
        const tipo = String(
          item.tipo || item.tipoOperacao || item.type || item.operationType || ''
        ).trim();
        const rawDateStr = String(
          item.data ||
            item.dataEntrada ||
            item.dataTransacao ||
            item.date ||
            item.paymentDate ||
            item.dateCreated ||
            ''
        );
        const { data: formattedDate, rawDate } = normalizeTransactionDates(rawDateStr);
        const descricao = String(
          item.descricao ||
            item.titulo ||
            item.description ||
            item.historico ||
            `LANÇAMENTO ${params.provedor.toUpperCase()} #${idx + 1}`
        )
          .trim()
          .toUpperCase();
        const valor = parseBankAmount(
          item.valor ?? item.amount ?? item.value ?? 0,
          tipo
        );

        return {
          id: String(item.id || item.idTransacao || `ext_${params.provedor}_${idx}_${Date.now()}`),
          data: formattedDate,
          rawDate,
          descricao,
          valor,
          tipo: tipo || (valor >= 0 ? 'C' : 'D'),
          provedor: params.provedor,
        };
      }
    );

    const msg = String(
      obj.message ||
        (transacoes.length > 0
          ? `${transacoes.length} transação(ões) retornada(s) do extrato ${params.provedor.toUpperCase()}.`
          : `Extrato ${params.provedor.toUpperCase()} consultado (nenhuma transação no período).`)
    );

    return {
      configured: true,
      ok: true,
      transacoes,
      message: msg,
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      transacoes: [],
      message: err instanceof Error ? err.message : 'Falha ao invocar Edge Function puxar-extrato.',
    };
  }
}

export interface MonitorSefazEndpointInput {
  id: string;
  uf: string;
  service: string;
  url: string;
}

export async function invokeSupabaseMonitorSefaz(
  endpoints: MonitorSefazEndpointInput[]
): Promise<{
  configured: boolean;
  ok: boolean;
  resultados: import('../src/types.js').SefazEndpointStatus[];
  message: string;
}> {
  const supabase = createServerSupabaseClient();
  if (!supabase) {
    return {
      configured: false,
      ok: false,
      resultados: [],
      message: 'Supabase não configurado no servidor (config/config.js ou Secrets).',
    };
  }

  try {
    const { data, error } = await supabase.functions.invoke('monitor-sefaz', {
      body: { endpoints },
    });

    if (error) {
      const realErr = await extractEdgeFunctionError(
        data,
        error,
        'Erro retornado pela Edge Function monitor-sefaz.'
      );
      return {
        configured: true,
        ok: false,
        resultados: [],
        message: realErr,
      };
    }

    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const rawList = Array.isArray(obj.resultados)
      ? obj.resultados
      : Array.isArray(obj.endpoints)
      ? obj.endpoints
      : Array.isArray(obj.results)
      ? obj.results
      : Array.isArray(data)
      ? data
      : [];

    const byUrl = new Map(endpoints.map((e) => [e.url, e]));
    const byId = new Map(endpoints.map((e) => [e.id, e]));

    const resultados: import('../src/types.js').SefazEndpointStatus[] = rawList.map(
      (entry, idx) => {
        const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
        const matchedInput =
          byId.get(String(item.id || '')) ||
          byUrl.get(String(item.url || '')) ||
          endpoints[idx];

        const rawStatus = Number(
          item.httpStatus ?? item.status ?? item.statusCode ?? item.codigoHttp ?? 0
        );
        const httpStatus = Number.isFinite(rawStatus) ? rawStatus : 0;
        const explicitOnline =
          typeof item.online === 'boolean'
            ? item.online
            : typeof item.ok === 'boolean'
            ? item.ok
            : typeof item.ativo === 'boolean'
            ? item.ativo
            : null;
        const statusText = String(item.statusLabel || item.situacao || item.estado || '').toLowerCase();
        const online =
          explicitOnline !== null
            ? explicitOnline
            : statusText.includes('online') || statusText.includes('ativo')
            ? true
            : httpStatus > 0 && httpStatus < 500;

        const rawLatency = Number(
          item.latencyMs ?? item.latencia ?? item.latenciaMs ?? item.latency ?? item.tempoMs ?? 0
        );

        return {
          id: String(item.id || matchedInput?.id || `sefaz_${idx}`),
          uf: String(item.uf || item.nome || matchedInput?.uf || `WebService ${idx + 1}`),
          service: String(item.service || item.servico || matchedInput?.service || 'NFeStatusServico4'),
          url: String(item.url || matchedInput?.url || ''),
          online,
          httpStatus,
          latencyMs: Number.isFinite(rawLatency) ? rawLatency : 0,
          checkedAt: String(item.checkedAt || new Date().toISOString()),
          protocol: String(item.protocol || 'Edge Function monitor-sefaz'),
        };
      }
    );

    const onlineCount = resultados.filter((r) => r.online).length;
    const message = String(
      obj.message ||
        `Monitor SEFAZ concluído: ${onlineCount}/${resultados.length || endpoints.length} WebServices respondendo.`
    );

    return {
      configured: true,
      ok: obj.ok !== false && !obj.error,
      resultados,
      message: obj.error ? String(obj.error) : message,
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      resultados: [],
      message: err instanceof Error ? err.message : 'Falha ao invocar Edge Function monitor-sefaz.',
    };
  }
}


