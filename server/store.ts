import { createClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditLog,
  BankIntegrationConfig,
  BankProvedor,
  ClientCompany,
  OfficeSettings,
  OfficeStatus,
  Organization,
  UserRole,
} from '../src/types.js';
import { resolveSupabaseCredentials } from './localConfig.js';

export interface StoredUser {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: 'office_admin';
  organizationId: string;
  createdAt: string;
}

export interface OwnerAdminRecord {
  email: string;
  passwordHash: string;
  fullName: string;
  createdAt: string;
}

interface DatabaseSchema {
  ownerAdmin: OwnerAdminRecord | null;
  organizations: Organization[];
  users: StoredUser[];
  clients: ClientCompany[];
  logs: AuditLog[];
  integracoes_config: BankIntegrationConfig[];
}

export const DEFAULT_CHART_OF_ACCOUNTS = [
  '1.1.01.001 - Banco Conta Movimento',
  '1.1.04.002 - Adiantamento a Sócios',
  '2.1.01.001 - Fornecedores Nacionais',
  '2.1.04.001 - Pró-Labore a Pagar',
  '3.1.02.004 - Energia Elétrica',
  '3.1.05.002 - Tarifas Bancárias e Cartão',
  '3.1.06.001 - Serviços Contábeis e Consultoria',
  '4.1.01.001 - Receita de Vendas / Serviços',
];

export const DEFAULT_OFFICE_SETTINGS: OfficeSettings = {
  aiProvider: 'Google Gemini',
  aiKey: '',
  govFreeEnv: 'Producao - Nacional/SVRS',
  govFreeUrl: 'https://fazenda.gov.br',
  govFreeSecret: '',
  govFreeCnpj: '',
  govFreeCertName: '',
  govFreeCertPem: '',
  govFreeKeyName: '',
  govFreePrivateKeyPem: '',
  govUrl: '',
  govToken: '',
  bankFreeProvider: 'Open Finance Brasil',
  bankFreeEnv: 'sandbox',
  bankFreeUrl: 'https://openbankingbrasil.org.br',
  bankFreeKey: '',
  bankAsaasApiKey: '',
  bankInterClientId: '',
  bankInterClientSecret: '',
  bankInterCertName: '',
  bankInterCertPem: '',
  bankInterKeyName: '',
  bankInterPrivateKeyPem: '',
  bankCoraClientId: '',
  bankCoraClientSecret: '',
  bankCoraCertName: '',
  bankCoraCertPem: '',
  bankCoraKeyName: '',
  bankCoraPrivateKeyPem: '',
  bankWebhookToken: '',
  bankToken: '',
};

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.resolve(DATA_DIR, 'conciliacore-db.json');

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

function getStoreSupabaseClient() {
  const resolved = resolveSupabaseCredentials();
  if (!resolved) return null;
  try {
    const parsed = new URL(resolved.url);
    return createClient(parsed.origin, resolved.key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch {
    return null;
  }
}

function normalizeSchema(parsed: Partial<DatabaseSchema>): DatabaseSchema {
  return {
    ownerAdmin: parsed.ownerAdmin ?? null,
    organizations: Array.isArray(parsed.organizations) ? parsed.organizations : [],
    users: Array.isArray(parsed.users) ? parsed.users : [],
    clients: Array.isArray(parsed.clients) ? parsed.clients : [],
    logs: Array.isArray(parsed.logs) ? parsed.logs : [],
    integracoes_config: Array.isArray(parsed.integracoes_config) ? parsed.integracoes_config : [],
  };
}

let syncChain: Promise<void> = Promise.resolve();

function queueSupabaseSync(snapshot: DatabaseSchema): void {
  const sb = getStoreSupabaseClient();
  if (!sb) return;
  syncChain = syncChain
    .then(async () => {
      const { error } = await sb.from('conciliacore_state').upsert({
        id: 'main',
        data: snapshot,
        updated_at: new Date().toISOString(),
      });
      if (error) {
        console.error('[ConciliaCore] Falha ao sincronizar estado no Supabase:', error.message);
      }
    })
    .catch((err) => {
      console.error('[ConciliaCore] Erro inesperado ao salvar no Supabase:', err);
    });
}

export async function initStoreFromSupabase(): Promise<void> {
  const sb = getStoreSupabaseClient();
  if (!sb) {
    console.warn('[ConciliaCore] Supabase não configurado para persistência; usando disco local.');
    return;
  }
  try {
    const { data, error } = await sb
      .from('conciliacore_state')
      .select('data')
      .eq('id', 'main')
      .maybeSingle();

    if (error) {
      console.error('[ConciliaCore] Erro ao carregar estado do Supabase:', error.message);
      return;
    }

    if (data && data.data && typeof data.data === 'object') {
      const normalized = normalizeSchema(data.data as Partial<DatabaseSchema>);
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(DB_PATH, JSON.stringify(normalized, null, 2), 'utf8');
      cachedDb = normalized;
      console.log('[ConciliaCore] Banco restaurado com sucesso do Supabase.');
    } else {
      const current = readDb();
      queueSupabaseSync(current);
      await syncChain;
      console.log('[ConciliaCore] Estado inicial enviado para o Supabase.');
    }
  } catch (err) {
    console.error('[ConciliaCore] Exceção ao inicializar banco do Supabase:', err);
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface TokenPayload {
  userId: string;
  email: string;
  role: UserRole;
  organizationId: string | null;
  exp: number;
}

export function signAuthToken(payload: Omit<TokenPayload, 'exp'>): string {
  const fullPayload: TokenPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 12,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
    if (!safeCompareStrings(sig, expectedSig)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function createInitialDatabase(): DatabaseSchema {
  return {
    ownerAdmin: null,
    organizations: [],
    users: [],
    clients: [],
    logs: [],
    integracoes_config: [],
  };
}

let cachedDb: DatabaseSchema | null = null;

export function readDb(): DatabaseSchema {
  if (cachedDb) return cachedDb;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_PATH)) {
    const initial = createInitialDatabase();
    fs.writeFileSync(DB_PATH, JSON.stringify(initial, null, 2), 'utf8');
    cachedDb = initial;
    return cachedDb;
  }
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DatabaseSchema>;
    cachedDb = normalizeSchema(parsed);
    return cachedDb;
  } catch {
    const fallback = createInitialDatabase();
    cachedDb = fallback;
    return fallback;
  }
}

export function writeDb(nextDb: DatabaseSchema): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextDb, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
  cachedDb = nextDb;
  queueSupabaseSync(structuredClone(nextDb));
}

export function hasEnvAdminConfigured(): boolean {
  const email = (process.env.ADMIN_EMAIL || '').trim();
  const password = (process.env.ADMIN_PASSWORD || '').trim();
  return Boolean(email && password && password.length >= 4);
}

export function isAdminConfigured(): boolean {
  if (hasEnvAdminConfigured()) return true;
  const db = readDb();
  return Boolean(db.ownerAdmin?.email && db.ownerAdmin?.passwordHash);
}

export function authenticateOwnerAdmin(email: string, password: string): { email: string; fullName: string } | null {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedPass = password.trim();
  if (hasEnvAdminConfigured()) {
    const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const envPass = (process.env.ADMIN_PASSWORD || '').trim();
    if (safeCompareStrings(normalizedEmail, envEmail) && safeCompareStrings(normalizedPass, envPass)) {
      return { email: envEmail, fullName: 'Administrador Principal' };
    }
    return null;
  }

  const db = readDb();
  if (!db.ownerAdmin) return null;
  if (
    safeCompareStrings(normalizedEmail, db.ownerAdmin.email.toLowerCase()) &&
    verifyPassword(password, db.ownerAdmin.passwordHash)
  ) {
    return { email: db.ownerAdmin.email, fullName: db.ownerAdmin.fullName };
  }
  return null;
}

export function createStarterClientForOrg(organizationId: string): ClientCompany {
  const now = new Date().toISOString();
  return {
    id: `cli_${crypto.randomUUID().slice(0, 8)}`,
    organizationId,
    name: 'Padaria & Confeitaria Central Ltda (Modelo)',
