import type {
  BankIntegrationConfig,
  BankProvedor,
  Organization,
  PullExtratoResponse,
  SefazEndpointStatus,
  SyncNotasResponse,
  TestarBancoPayload,
  TestarBancoResponse,
} from '../types';
import { apiRequest } from './api';

export function toLowerProvedor(provider: string): BankProvedor {
  const normalized = provider.trim().toLowerCase();
  if (normalized === 'asaas') return 'asaas';
  if (normalized === 'inter' || normalized === 'banco inter') return 'inter';
  if (normalized === 'cora') return 'cora';
  if (normalized === 'sefaz' || normalized.includes('sefaz') || normalized.includes('fazenda')) {
    return 'sefaz';
  }
  return 'open_finance';
}

export async function fetchBankIntegrations(
  token: string
): Promise<{
  configs: BankIntegrationConfig[];
  supabaseConfigured: boolean;
  configSource: string;
  supabaseUrl?: string;
}> {
  return apiRequest<{
    configs: BankIntegrationConfig[];
    supabaseConfigured: boolean;
    configSource: string;
    supabaseUrl?: string;
  }>('/api/office/integracoes-config', { token });
}

export async function upsertBankIntegrationConfig(
  token: string,
  payload: {
    provedor: BankProvedor;
    ambiente: 'sandbox' | 'production';
    endpoint_url?: string;
    govFreeEnv?: string;
    api_key?: string;
    client_id?: string;
    client_secret?: string;
    certificado_crt?: string;
    certificado_nome?: string;
    chave_key?: string;
    chave_nome?: string;
  }
): Promise<{
  config: BankIntegrationConfig;
  organization: Organization;
  supabaseSynced: boolean;
  supabaseError?: string;
}> {
  return apiRequest<{
    config: BankIntegrationConfig;
    organization: Organization;
    supabaseSynced: boolean;
    supabaseError?: string;
  }>('/api/office/integracoes-config', {
    method: 'PUT',
    token,
    body: {
      ...payload,
      provedor: payload.provedor.toLowerCase(),
    },
  });
}

export async function syncFiscalDocuments(
  token: string,
  clientCnpj?: string
): Promise<SyncNotasResponse> {
  return apiRequest<SyncNotasResponse>('/api/functions/sincronizar-notas', {
    method: 'POST',
    token,
    body: { clientCnpj: clientCnpj || '' },
  });
}

export async function invokeMonitorSefaz(
  token: string,
  endpoints: Array<{ id: string; uf: string; service: string; url: string }>
): Promise<{
  ok: boolean;
  source: 'supabase-edge';
  resultados: SefazEndpointStatus[];
  message: string;
}> {
  return apiRequest<{
    ok: boolean;
    source: 'supabase-edge';
    resultados: SefazEndpointStatus[];
    message: string;
  }>('/api/functions/monitor-sefaz', {
    method: 'POST',
    token,
    body: { endpoints },
  });
}

export async function pullBankExtrato(
  token: string,
  payload: {
    provedor: 'inter' | 'asaas' | 'cora';
    data_inicio: string;
    data_fim: string;
  }
): Promise<PullExtratoResponse> {
  return apiRequest<PullExtratoResponse>('/api/functions/puxar-extrato', {
    method: 'POST',
    token,
    body: payload,
  });
}

export async function invokeTestarBanco(
  token: string,
  payload: TestarBancoPayload
): Promise<TestarBancoResponse> {
  return apiRequest<TestarBancoResponse>('/api/functions/testar-banco', {
    method: 'POST',
    token,
    body: {
      provedor: payload.provedor.toLowerCase(),
      ambiente: payload.ambiente,
      client_id: payload.client_id || '',
      client_secret: payload.client_secret || '',
      api_key: payload.api_key || '',
      certificado_crt: payload.certificado_crt || '',
      chave_key: payload.chave_key || '',
      endpoint_url: payload.endpoint_url || '',
    },
  });
}
