export type ThemeId = 'conciliacore' | 'contabia' | 'auditflux';

export type UserRole = 'super_admin' | 'office_admin';

export type OfficeStatus = 'active' | 'trial' | 'blocked';

export interface Analyst {
  id: string;
  name: string;
  scope: string;
  role: string;
}

export interface OfficeSettings {
  aiProvider: string;
  aiKey: string;
  govFreeEnv: string;
  govFreeUrl: string;
  govFreeSecret: string;
  govFreeCnpj?: string;
  govFreeCertName?: string;
  govFreeCertPem?: string;
  govFreeKeyName?: string;
  govFreePrivateKeyPem?: string;
  govUrl: string;
  govToken: string;
  bankFreeProvider: string;
  bankFreeEnv?: 'sandbox' | 'production';
  bankFreeUrl: string;
  bankFreeKey: string;
  bankAsaasApiKey?: string;
  bankInterClientId?: string;
  bankInterClientSecret?: string;
  bankInterCertName?: string;
  bankInterCertPem?: string;
  bankInterKeyName?: string;
  bankInterPrivateKeyPem?: string;
  bankCoraClientId?: string;
  bankCoraClientSecret?: string;
  bankCoraCertName?: string;
  bankCoraCertPem?: string;
  bankCoraKeyName?: string;
  bankCoraPrivateKeyPem?: string;
  bankWebhookToken?: string;
  bankToken: string;
}

export interface Organization {
  id: string;
  name: string;
  cnpj: string;
  contactEmail: string;
  plan: string;
  status: OfficeStatus;
  createdAt: string;
  analysts: Analyst[];
  officeSettings: OfficeSettings;
}

export interface RevisorItem {
  id: string;
  date: string;
  desc: string;
  amount: number;
  account: string;
  confidence: string;
  status: 'pending' | 'approved';
  feeAmount?: number;
}

export interface DivergenceItem {
  id: string;
  date: string;
  desc: string;
  amount: number;
  reason: string;
  risk: string;
  status: 'pending' | 'resolved';
  target: string;
}

export interface ClientCompany {
  id: string;
  organizationId: string;
  name: string;
  cnpj: string;
  regime: string;
  certStatus: string;
  partners: string[];
  chartOfAccounts: string[];
  memoryRules: Record<string, string>;
  lockedCompetences: Record<string, boolean>;
  revisorItems: RevisorItem[];
  divergences: DivergenceItem[];
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  organizationId: string;
  clientId?: string | null;
  userId?: string | null;
  competence: string;
  actionType: string;
  summary: string;
  createdAt: string;
}

export interface AuthSession {
  token: string;
  user: {
    id: string;
    email: string;
    fullName: string;
    role: UserRole;
    organizationId: string | null;
    organizationName: string | null;
  };
}

export interface CnpjLookupResult {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  situacao: string;
  cnaePrincipal: string;
  porte: string;
  regimeSugerido: string;
  municipio: string;
  uf: string;
  abertura: string;
  partners: string[];
  source: string;
}

export interface SefazEndpointStatus {
  id: string;
  uf: string;
  service: string;
  url: string;
  online: boolean;
  httpStatus: number;
  latencyMs: number;
  checkedAt: string;
  protocol: string;
}

export interface BankInstitution {
  ispb: string;
  name: string;
  code: number | null;
  fullName: string;
}

export interface OpenFinanceParticipant {
  organisationId: string;
  name: string;
  customerFriendlyName: string;
  logoUri?: string;
  status: string;
  city?: string;
  endpointsCount: number;
  apiFamilies: string[];
  sampleDiscoveryUrl?: string;
}

export interface FinancialRates {
  selicMeta: { date: string; value: number } | null;
  cdiDiario: { date: string; value: number } | null;
  ptaxUsd: { date: string; value: number } | null;
}

export type BankProvedor = 'asaas' | 'inter' | 'cora' | 'open_finance' | 'sefaz';

export interface FiscalDocumentSummary {
  id: string;
  tipo: 'NF-e' | 'NFS-e';
  numero: string;
  emitente: string;
  data: string;
  valor: number;
  origem: string;
  rawXml?: string;
}

export interface SyncNotasResponse {
  ok: boolean;
  source: 'supabase-edge' | 'not-configured';
  documents: FiscalDocumentSummary[];
  nfeStatus: { ok: boolean; count: number; message: string };
  nfseStatus: { ok: boolean; count: number; message: string };
  message: string;
}

export interface BankExtractTransaction {
  id: string;
  data: string;
  rawDate: string;
  descricao: string;
  valor: number;
  tipo?: string;
  provedor: 'inter' | 'asaas' | 'cora';
  conciliado?: boolean;
  matchedFiscalId?: string;
}

export interface PullExtratoResponse {
  ok: boolean;
  source: 'supabase-edge' | 'not-configured';
  provedor: 'inter' | 'asaas' | 'cora';
  data_inicio: string;
  data_fim: string;
  transacoes: BankExtractTransaction[];
  message: string;
}

export interface BankIntegrationConfig {
  id: string;
  user_id: string;
  organization_id: string;
  provedor: BankProvedor;
  ambiente: 'sandbox' | 'production';
  endpoint_url?: string;
  api_key?: string;
  client_id?: string;
  client_secret?: string;
  certificado_crt?: string;
  certificado_nome?: string;
  chave_key?: string;
  chave_nome?: string;
  updated_at: string;
}

export interface TestarBancoPayload {
  provedor: BankProvedor;
  ambiente: 'sandbox' | 'production';
  client_id?: string;
  client_secret?: string;
  api_key?: string;
  certificado_crt?: string;
  chave_key?: string;
  endpoint_url?: string;
}

export interface TestarBancoResponse {
  ok: boolean;
  source: 'supabase-edge' | 'server-edge';
  provedor: string;
  ambiente: 'sandbox' | 'production';
  host: string;
  reachable: boolean;
  authenticated: boolean;
  authMode: string;
  httpStatus: number;
  latencyMs: number;
  message: string;
  detail: string;
}
