import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  authenticateOwnerAdmin,
  createStarterClientForOrg,
  DEFAULT_CHART_OF_ACCOUNTS,
  DEFAULT_OFFICE_SETTINGS,
  hasEnvAdminConfigured,
  hashPassword,
  initStoreFromSupabase,
  isAdminConfigured,
  normalizeProvedor,
  providerDisplayName,
  readDb,
  safeCompareStrings,
  sanitizeOrganizationForAdmin,
  signAuthToken,
  verifyAuthToken,
  verifyPassword,
  writeDb,
  type TokenPayload,
} from './server/store.js';
import {
  SEFAZ_ENDPOINTS,
  checkSefazEndpointsFree,
  fetchBancoCentralRatesFree,
  fetchBrazilianBanksFree,
  fetchOpenFinanceParticipantsFree,
  isAllowedGovUrl,
  lookupCnpjFree,
  lookupHolidaysFree,
  lookupNcmFree,
  testFreeBankChannel,
} from './server/freeApis.js';
import {
  getSupabaseConfigSource,
  getSupabasePublicUrl,
  invokeSupabaseFiscalFunctions,
  invokeSupabaseMonitorSefaz,
  invokeSupabasePuxarExtrato,
  invokeSupabaseTestarBanco,
  isSupabaseBridgeConfigured,
  upsertSupabaseIntegracaoConfig,
} from './server/supabaseBridge.js';
import { resolveServerConfigKey } from './server/localConfig.js';
import type { BankIntegrationConfig, ClientCompany, OfficeStatus, RevisorItem } from './src/types.js';
import { consultarNotasSefazPem } from './server/sefazDfe.js';
import { extractDocumentFromXml } from './server/fiscalXml.js';


interface AuthedRequest extends Request {
  auth?: TokenPayload;
}

function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = getBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Sessão não autenticada. Faça login.' });
  }
  const payload = verifyAuthToken(token);
  if (!payload) {
    return res.status(401).json({ error: 'Sessão expirada ou inválida. Entre novamente.' });
  }
  req.auth = payload;
  return next();
}

function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.role !== 'super_admin') {
    return res.status(403).json({ error: 'Acesso restrito ao administrador principal.' });
  }
  return next();
}

function requireOfficeAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.role !== 'office_admin' || !req.auth.organizationId) {
    return res.status(403).json({ error: 'Acesso restrito ao escritório autenticado.' });
  }
  const db = readDb();
  const org = db.organizations.find((o) => o.id === req.auth?.organizationId);
  if (!org || org.status === 'blocked') {
    return res.status(403).json({ error: 'Acesso do escritório está bloqueado.' });
  }
  return next();
}

function appendAuditLog(
  organizationId: string,
  actionType: string,
  summary: string,
  competence = '-',
  clientId: string | null = null,
  userId: string | null = null
) {
  const db = readDb();
  db.logs.unshift({
    id: `log_${crypto.randomUUID().slice(0, 10)}`,
    organizationId,
    clientId,
    userId,
    competence,
    actionType,
    summary,
    createdAt: new Date().toISOString(),
  });
  db.logs = db.logs.slice(0, 500);
  writeDb(db);
}

async function startServer() {
  await initStoreFromSupabase();
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Protege pastas internas de configuração e banco local contra acesso direto via HTTP
  app.use((req, res, next) => {
    const reqPath = req.path.toLowerCase();
    if (
      reqPath === '/config.js' ||
      reqPath === '/config' ||
      reqPath.startsWith('/config/') ||
      reqPath === '/data' ||
      reqPath.startsWith('/data/') ||
      reqPath === '/server' ||
      reqPath.startsWith('/server/') ||
      reqPath.startsWith('/.env')
    ) {
      return res.status(403).json({ error: 'Acesso direto a arquivos de configuração bloqueado.' });
    }
    return next();
  });

  // ==================== AUTH & OWNER BOOTSTRAP ====================
  app.get('/api/auth/bootstrap-status', (_req, res) => {
    res.json({
      adminConfigured: isAdminConfigured(),
      envManaged: hasEnvAdminConfigured(),
    });
  });

  app.post('/api/auth/claim-admin', (req, res) => {
    if (isAdminConfigured()) {
      return res.status(409).json({ error: 'O administrador principal já foi configurado.' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const fullName = String(req.body?.fullName || 'Administrador Principal').trim();

    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Informe um e-mail válido.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'A senha deve ter pelo menos 6 caracteres.' });
    }

    const db = readDb();
    if (db.ownerAdmin) {
      return res.status(409).json({ error: 'O administrador principal já foi reivindicado.' });
    }

    db.ownerAdmin = {
      email,
      passwordHash: hashPassword(password),
      fullName: fullName || 'Administrador Principal',
      createdAt: new Date().toISOString(),
    };
    writeDb(db);

    const token = signAuthToken({
      userId: 'owner_admin',
      email,
      role: 'super_admin',
      organizationId: null,
    });

    return res.status(201).json({
      token,
      user: {
        id: 'owner_admin',
        email,
        fullName: db.ownerAdmin.fullName,
        role: 'super_admin',
        organizationId: null,
        organizationName: 'Master Admin',
      },
    });
  });

  app.post('/api/auth/signup', (req, res) => {
    const officeName = String(req.body?.officeName || '').trim();
    const cnpj = String(req.body?.cnpj || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const plan = String(req.body?.plan || 'Plano Profissional (60 empresas)').trim();

    if (!officeName || !email || !email.includes('@') || password.length < 6) {
      return res.status(400).json({ error: 'Preencha nome do escritório, e-mail válido e senha (mínimo 6 caracteres).' });
    }

    const db = readDb();
    if (db.ownerAdmin?.email.toLowerCase() === email || process.env.ADMIN_EMAIL?.trim().toLowerCase() === email) {
      return res.status(409).json({ error: 'Este e-mail não pode ser usado para cadastro de escritório.' });
    }
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      return res.status(409).json({ error: 'Já existe uma conta cadastrada com este e-mail.' });
    }

    const now = new Date().toISOString();
    const orgId = `org_${crypto.randomUUID().slice(0, 8)}`;
    const userId = `usr_${crypto.randomUUID().slice(0, 8)}`;

    db.organizations.unshift({
      id: orgId,
      name: officeName,
      cnpj: cnpj || 'Não informado',
      contactEmail: email,
      plan,
      status: 'blocked', // Sempre aguarda liberação do administrador principal
      createdAt: now,
      analysts: [
        { id: 'an_1', name: officeName, scope: 'Todas as Empresas', role: 'Responsável Técnico' },
      ],
      officeSettings: { ...DEFAULT_OFFICE_SETTINGS },
    });

    db.users.push({
      id: userId,
      email,
      passwordHash: hashPassword(password),
      fullName: officeName,
      role: 'office_admin',
      organizationId: orgId,
      createdAt: now,
    });

    db.clients.push(createStarterClientForOrg(orgId));
    writeDb(db);

    return res.status(201).json({
      message: 'Cadastro enviado! Seu acesso será liberado após aprovação do administrador.',
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Informe e-mail e senha.' });
    }

    // 1. Verifica exclusivamente se é o Administrador Principal (Owner)
    const owner = authenticateOwnerAdmin(email, password);
    if (owner) {
      const token = signAuthToken({
        userId: 'owner_admin',
        email: owner.email,
        role: 'super_admin',
        organizationId: null,
      });
      return res.json({
        token,
        user: {
          id: 'owner_admin',
          email: owner.email,
          fullName: owner.fullName,
          role: 'super_admin',
          organizationId: null,
          organizationName: 'Master Admin',
        },
      });
    }

    // 2. Verifica contas de escritórios compradores
    const db = readDb();
    const user = db.users.find((u) => u.email.toLowerCase() === email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
    }

    const org = db.organizations.find((o) => o.id === user.organizationId);
    if (!org) {
      return res.status(403).json({ error: 'Escritório não encontrado para este usuário.' });
    }
    if (org.status === 'blocked') {
      return res.status(403).json({
        error: `O acesso do escritório "${org.name}" está pendente ou bloqueado. Aguarde a liberação.`,
      });
    }

    const token = signAuthToken({
      userId: user.id,
      email: user.email,
      role: 'office_admin',
      organizationId: org.id,
    });

    return res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: 'office_admin',
        organizationId: org.id,
        organizationName: org.name,
      },
    });
  });

  // ==================== MASTER ADMIN (EXCLUSIVO DO DONO) ====================
  app.get('/api/admin/organizations', requireAuth, requireSuperAdmin, (_req, res) => {
    const db = readDb();
    const items = db.organizations.map((org) => {
      const count = db.clients.filter((c) => c.organizationId === org.id).length;
      return sanitizeOrganizationForAdmin(org, count);
    });
    res.json({ organizations: items });
  });

  app.post('/api/admin/organizations', requireAuth, requireSuperAdmin, (req, res) => {
    const name = String(req.body?.name || '').trim();
    const cnpj = String(req.body?.cnpj || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const plan = String(req.body?.plan || 'Plano Profissional (60 empresas)').trim();
    const status = (['active', 'trial', 'blocked'].includes(req.body?.status) ? req.body.status : 'active') as OfficeStatus;

    if (!name || !email || !email.includes('@') || password.length < 6) {
      return res.status(400).json({ error: 'Informe nome do escritório, e-mail válido e senha inicial (mín. 6 caracteres).' });
    }

    const db = readDb();
    if (db.ownerAdmin?.email.toLowerCase() === email || process.env.ADMIN_EMAIL?.trim().toLowerCase() === email) {
      return res.status(409).json({ error: 'Use um e-mail diferente do administrador principal.' });
    }
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      return res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
    }

    const now = new Date().toISOString();
    const orgId = `org_${crypto.randomUUID().slice(0, 8)}`;
    const userId = `usr_${crypto.randomUUID().slice(0, 8)}`;

    const newOrg = {
      id: orgId,
      name,
      cnpj: cnpj || '00.000.000/0001-00',
      contactEmail: email,
      plan,
      status,
      createdAt: now,
      analysts: [{ id: 'an_1', name, scope: 'Todas as Empresas', role: 'Responsável Técnico' }],
      officeSettings: { ...DEFAULT_OFFICE_SETTINGS },
    };

    db.organizations.unshift(newOrg);
    db.users.push({
      id: userId,
      email,
      passwordHash: hashPassword(password),
      fullName: name,
      role: 'office_admin',
      organizationId: orgId,
      createdAt: now,
    });
    db.clients.push(createStarterClientForOrg(orgId));
    writeDb(db);

    return res.status(201).json({
      organization: sanitizeOrganizationForAdmin(newOrg, 1),
    });
  });

  app.patch('/api/admin/organizations/:id', requireAuth, requireSuperAdmin, (req, res) => {
    const db = readDb();
    const org = db.organizations.find((o) => o.id === req.params.id);
    if (!org) {
      return res.status(404).json({ error: 'Escritório não encontrado.' });
    }

    if (typeof req.body?.status === 'string' && ['active', 'trial', 'blocked'].includes(req.body.status)) {
      org.status = req.body.status as OfficeStatus;
    }
    if (typeof req.body?.plan === 'string' && req.body.plan.trim()) {
      org.plan = req.body.plan.trim();
    }
    if (typeof req.body?.contactEmail === 'string' && req.body.contactEmail.includes('@')) {
      const nextEmail = req.body.contactEmail.trim().toLowerCase();
      org.contactEmail = nextEmail;
      const linkedUser = db.users.find((u) => u.organizationId === org.id);
      if (linkedUser) linkedUser.email = nextEmail;
    }
    if (typeof req.body?.newPassword === 'string' && req.body.newPassword.length >= 6) {
      const linkedUser = db.users.find((u) => u.organizationId === org.id);
      if (linkedUser) {
        linkedUser.passwordHash = hashPassword(req.body.newPassword);
      }
    }

    writeDb(db);
    const count = db.clients.filter((c) => c.organizationId === org.id).length;
    return res.json({ organization: sanitizeOrganizationForAdmin(org, count) });
  });

  app.delete('/api/admin/organizations/:id', requireAuth, requireSuperAdmin, (req, res) => {
    const db = readDb();
    const exists = db.organizations.some((o) => o.id === req.params.id);
    if (!exists) return res.status(404).json({ error: 'Escritório não encontrado.' });

    db.organizations = db.organizations.filter((o) => o.id !== req.params.id);
    db.users = db.users.filter((u) => u.organizationId !== req.params.id);
    db.clients = db.clients.filter((c) => c.organizationId !== req.params.id);
    db.logs = db.logs.filter((l) => l.organizationId !== req.params.id);
    writeDb(db);
    return res.json({ deleted: true });
  });

  // ==================== AMBIENTE ISOLADO DO ESCRITÓRIO ====================
  app.get('/api/office/workspace', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const db = readDb();
    const org = db.organizations.find((o) => o.id === orgId);
    if (!org) return res.status(404).json({ error: 'Escritório não encontrado.' });

    if (!org.officeSettings.bankWebhookToken) {
      org.officeSettings.bankWebhookToken = `wh_${crypto.randomBytes(12).toString('hex')}`;
      writeDb(db);
    }

    const clients = db.clients.filter((c) => c.organizationId === orgId);
    const logs = db.logs.filter((l) => l.organizationId === orgId).slice(0, 80);

    return res.json({
      organization: {
        id: org.id,
        name: org.name,
        cnpj: org.cnpj,
        contactEmail: org.contactEmail,
        plan: org.plan,
        status: org.status,
        analysts: org.analysts,
        officeSettings: org.officeSettings,
      },
      clients,
      logs,
    });
  });

  app.put('/api/office/settings', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const db = readDb();
    const org = db.organizations.find((o) => o.id === orgId);
    if (!org) return res.status(404).json({ error: 'Escritório não encontrado.' });

    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      org.name = req.body.name.trim();
    }
    if (typeof req.body?.cnpj === 'string') {
      org.cnpj = req.body.cnpj.trim();
    }
    if (Array.isArray(req.body?.analysts)) {
      org.analysts = req.body.analysts;
    }
    if (req.body?.officeSettings && typeof req.body.officeSettings === 'object') {
      org.officeSettings = {
        ...org.officeSettings,
        ...req.body.officeSettings,
      };
    }

    writeDb(db);
    const auditMsg = String(req.body?.auditMessage || 'Configurações do escritório atualizadas');
    appendAuditLog(orgId, 'CONFIG_ESCRITORIO', auditMsg, '-', null, req.auth!.userId);

    return res.json({ organization: org, logs: readDb().logs.filter((l) => l.organizationId === orgId).slice(0, 80) });
  });

  app.post('/api/office/clients', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const name = String(req.body?.name || '').trim();
    const cnpj = String(req.body?.cnpj || '').trim();
    const regime = String(req.body?.regime || 'Simples Nacional').trim();
    const partners = Array.isArray(req.body?.partners) && req.body.partners.length > 0
      ? req.body.partners.map((p: unknown) => String(p))
      : ['Sócio Administrador'];

    if (!name || !cnpj) {
      return res.status(400).json({ error: 'Informe Razão Social e CNPJ da empresa.' });
    }

    const db = readDb();
    const now = new Date().toISOString();
    const client: ClientCompany = {
      id: `cli_${crypto.randomUUID().slice(0, 8)}`,
      organizationId: orgId,
      name,
      cnpj,
      regime,
      certStatus: String(req.body?.certStatus || 'Certificado A1 Pendente'),
      partners,
      chartOfAccounts: [...DEFAULT_CHART_OF_ACCOUNTS],
      memoryRules: {},
      lockedCompetences: {},
      revisorItems: Array.isArray(req.body?.revisorItems) ? req.body.revisorItems : [],
      divergences: Array.isArray(req.body?.divergences) ? req.body.divergences : [],
      createdAt: now,
      updatedAt: now,
    };

    db.clients.unshift(client);
    writeDb(db);
    appendAuditLog(orgId, 'NOVO_CLIENTE', `${name} (${cnpj})`, '-', client.id, req.auth!.userId);

    return res.status(201).json({
      client,
      logs: readDb().logs.filter((l) => l.organizationId === orgId).slice(0, 80),
    });
  });

  app.put('/api/office/clients/:id', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const db = readDb();
    const idx = db.clients.findIndex((c) => c.id === req.params.id && c.organizationId === orgId);
    if (idx === -1) return res.status(404).json({ error: 'Cliente não encontrado neste escritório.' });

    const existing = db.clients[idx];
    const updated: ClientCompany = {
      ...existing,
      name: typeof req.body?.name === 'string' ? req.body.name : existing.name,
      cnpj: typeof req.body?.cnpj === 'string' ? req.body.cnpj : existing.cnpj,
      regime: typeof req.body?.regime === 'string' ? req.body.regime : existing.regime,
      certStatus: typeof req.body?.certStatus === 'string' ? req.body.certStatus : existing.certStatus,
      partners: Array.isArray(req.body?.partners) ? req.body.partners : existing.partners,
      chartOfAccounts: Array.isArray(req.body?.chartOfAccounts) ? req.body.chartOfAccounts : existing.chartOfAccounts,
      memoryRules: req.body?.memoryRules && typeof req.body.memoryRules === 'object' ? req.body.memoryRules : existing.memoryRules,
      lockedCompetences: req.body?.lockedCompetences && typeof req.body.lockedCompetences === 'object'
        ? req.body.lockedCompetences
        : existing.lockedCompetences,
      revisorItems: Array.isArray(req.body?.revisorItems) ? req.body.revisorItems : existing.revisorItems,
      divergences: Array.isArray(req.body?.divergences) ? req.body.divergences : existing.divergences,
      updatedAt: new Date().toISOString(),
    };

    db.clients[idx] = updated;
    writeDb(db);

    if (req.body?.auditAction) {
      appendAuditLog(
        orgId,
        String(req.body.auditAction),
        `${updated.name} (${updated.cnpj})`,
        String(req.body.competence || '-'),
        updated.id,
        req.auth!.userId
      );
    }

    return res.json({
      client: updated,
      logs: readDb().logs.filter((l) => l.organizationId === orgId).slice(0, 80),
    });
  });

  app.delete('/api/office/clients/:id', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const db = readDb();
    const idx = db.clients.findIndex((c) => c.id === req.params.id && c.organizationId === orgId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Cliente não encontrado neste escritório.' });
    }

    const [removed] = db.clients.splice(idx, 1);
    writeDb(db);
    appendAuditLog(
      orgId,
      'CLIENTE_EXCLUIDO',
      `${removed.name} (${removed.cnpj})`,
      '-',
      removed.id,
      req.auth!.userId
    );

    return res.json({
      deletedId: removed.id,
      logs: readDb().logs.filter((l) => l.organizationId === orgId).slice(0, 80),
    });
  });

  app.post('/api/office/logs', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    appendAuditLog(
      orgId,
      String(req.body?.actionType || 'EVENTO'),
      String(req.body?.summary || ''),
      String(req.body?.competence || '-'),
      req.body?.clientId ? String(req.body.clientId) : null,
      req.auth!.userId
    );
    return res.json({ logs: readDb().logs.filter((l) => l.organizationId === orgId).slice(0, 80) });
  });

  // ==================== APIS GRATUITAS DO GOVERNO / SEFAZ ====================
  app.get('/api/gov/cnpj/:cnpj', requireAuth, async (req, res) => {
    try {
      const data = await lookupCnpjFree(String(req.params.cnpj || ''));
      return res.json({ company: data });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar CNPJ.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/gov/sefaz-check', requireAuth, async (req, res) => {
    try {
      const endpointIds = Array.isArray(req.body?.endpointIds)
        ? req.body.endpointIds.map((id: unknown) => String(id))
        : undefined;
      const customUrl = typeof req.body?.customUrl === 'string' ? req.body.customUrl : undefined;
      const statuses = await checkSefazEndpointsFree(endpointIds, customUrl);
      return res.json({ endpoints: statuses });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha na consulta SEFAZ.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/gov/ncm/:code', requireAuth, async (req, res) => {
    try {
      const items = await lookupNcmFree(String(req.params.code || ''));
      return res.json({ items });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar NCM.';
      return res.status(400).json({ error: message });
    }
  });

  app.get('/api/gov/holidays/:year', requireAuth, async (req, res) => {
    try {
      const year = Number(req.params.year);
      const holidays = await lookupHolidaysFree(year);
      return res.json({ holidays });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar feriados nacionais.';
      return res.status(500).json({ error: message });
    }
  });

  // ==================== APIS GRATUITAS BANCÁRIAS & OPEN FINANCE ====================
  app.get('/api/bank/institutions', requireAuth, async (_req, res) => {
    try {
      const institutions = await fetchBrazilianBanksFree();
      return res.json({ institutions });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar bancos brasileiros.';
      return res.status(502).json({ error: message });
    }
  });

  app.get('/api/bank/open-finance', requireAuth, async (_req, res) => {
    try {
      const participants = await fetchOpenFinanceParticipantsFree();
      return res.json({ participants });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar Open Finance Brasil.';
      return res.status(502).json({ error: message });
    }
  });

  app.get('/api/bank/rates', requireAuth, async (_req, res) => {
    try {
      const rates = await fetchBancoCentralRatesFree();
      return res.json({ rates });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar taxas do Banco Central.';
      return res.status(502).json({ error: message });
    }
  });

  // ==================== INTEGRAÇÕES BANCÁRIAS (integracoes_config & testar-banco) ====================
  app.get('/api/office/integracoes-config', requireAuth, requireOfficeAdmin, (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const userId = req.auth!.userId;
    const db = readDb();
    const configs = db.integracoes_config.filter(
      (c) => c.organization_id === orgId && c.user_id === userId
    );
    return res.json({
      configs,
      supabaseConfigured: isSupabaseBridgeConfigured(),
      configSource: getSupabaseConfigSource(),
      supabaseUrl: getSupabasePublicUrl(),
    });
  });

  app.put('/api/office/integracoes-config', requireAuth, requireOfficeAdmin, async (req: AuthedRequest, res) => {
    const orgId = req.auth!.organizationId!;
    const userId = req.auth!.userId;
    const db = readDb();
    const org = db.organizations.find((o) => o.id === orgId);
    if (!org) return res.status(404).json({ error: 'Escritório não encontrado.' });

    const provedor = normalizeProvedor(String(req.body?.provedor || org.officeSettings.bankFreeProvider || 'asaas'));
    const ambiente: 'sandbox' | 'production' =
      req.body?.ambiente === 'production' ? 'production' : 'sandbox';
    const endpointUrl = typeof req.body?.endpoint_url === 'string' ? req.body.endpoint_url.trim() : '';
    const apiKey = typeof req.body?.api_key === 'string' ? req.body.api_key.trim() : '';
    const clientId = typeof req.body?.client_id === 'string' ? req.body.client_id.trim() : '';
    const clientSecret = typeof req.body?.client_secret === 'string' ? req.body.client_secret.trim() : '';
    const certificadoCrt = typeof req.body?.certificado_crt === 'string' ? req.body.certificado_crt : '';
    const certificadoNome = typeof req.body?.certificado_nome === 'string' ? req.body.certificado_nome.trim() : '';
    const chaveKey = typeof req.body?.chave_key === 'string' ? req.body.chave_key : '';
    const chaveNome = typeof req.body?.chave_nome === 'string' ? req.body.chave_nome.trim() : '';

    if (certificadoCrt.length > 65536 || chaveKey.length > 65536) {
      return res.status(400).json({ error: 'Arquivo de certificado ou chave excede o limite de 64 KB.' });
    }

    const now = new Date().toISOString();
    const existingIdx = db.integracoes_config.findIndex(
      (c) => c.organization_id === orgId && c.user_id === userId && c.provedor === provedor
    );

    const record: BankIntegrationConfig = {
      id: existingIdx >= 0 ? db.integracoes_config[existingIdx].id : `cfg_${crypto.randomUUID().slice(0, 10)}`,
      user_id: userId,
      organization_id: orgId,
      provedor,
      ambiente,
      endpoint_url: endpointUrl,
      api_key: apiKey,
      client_id: clientId,
      client_secret: clientSecret,
      certificado_crt: certificadoCrt,
      certificado_nome: certificadoNome,
      chave_key: chaveKey,
      chave_nome: chaveNome,
      updated_at: now,
    };

    if (existingIdx >= 0) {
      db.integracoes_config[existingIdx] = record;
    } else {
      db.integracoes_config.unshift(record);
    }

    // Sincroniza também no cofre officeSettings sem sobrescrever configuração bancária quando provedor === 'sefaz'
    if (provedor === 'sefaz') {
      org.officeSettings.govFreeEnv =
        typeof req.body?.govFreeEnv === 'string' && req.body.govFreeEnv.trim()
          ? req.body.govFreeEnv.trim()
          : ambiente === 'sandbox'
          ? 'Homologacao'
          : 'Producao - Nacional/SVRS';
      if (endpointUrl) org.officeSettings.govFreeUrl = endpointUrl;
      org.officeSettings.govFreeCnpj = clientId;
      org.officeSettings.govFreeCertPem = certificadoCrt;
      org.officeSettings.govFreeCertName = certificadoNome;
      org.officeSettings.govFreePrivateKeyPem = chaveKey;
      org.officeSettings.govFreeKeyName = chaveNome;
    } else {
      org.officeSettings.bankFreeProvider = providerDisplayName(provedor);
      org.officeSettings.bankFreeEnv = ambiente;
      if (endpointUrl) org.officeSettings.bankFreeUrl = endpointUrl;

      if (provedor === 'asaas') {
        org.officeSettings.bankAsaasApiKey = apiKey;
      } else if (provedor === 'inter') {
        org.officeSettings.bankInterClientId = clientId;
        org.officeSettings.bankInterClientSecret = clientSecret;
        org.officeSettings.bankInterCertPem = certificadoCrt;
        org.officeSettings.bankInterCertName = certificadoNome;
        org.officeSettings.bankInterPrivateKeyPem = chaveKey;
        org.officeSettings.bankInterKeyName = chaveNome;
      } else if (provedor === 'cora') {
        org.officeSettings.bankCoraClientId = clientId;
        org.officeSettings.bankCoraClientSecret = clientSecret;
        org.officeSettings.bankCoraCertPem = certificadoCrt;
        org.officeSettings.bankCoraCertName = certificadoNome;
        org.officeSettings.bankCoraPrivateKeyPem = chaveKey;
        org.officeSettings.bankCoraKeyName = chaveNome;
      } else {
        org.officeSettings.bankFreeKey = apiKey || clientId;
      }
    }

    writeDb(db);
    appendAuditLog(
      orgId,
      provedor === 'sefaz' ? 'CONFIG_SEFAZ' : 'INTEGRACAO_BANCARIA',
      `Credenciais salvas em integracoes_config (${provedor} · ${ambiente})`,
      '-',
      null,
      userId
    );

    const supabaseResult = await upsertSupabaseIntegracaoConfig(record);

    return res.json({
      config: record,
      organization: org,
      logs: readDb().logs.filter((l) => l.organizationId === orgId).slice(0, 80),
      supabaseSynced: supabaseResult.synced,
      supabaseError: supabaseResult.error,
    });
  });

  app.post('/api/functions/testar-banco', requireAuth, requireOfficeAdmin, async (req: AuthedRequest, res) => {
    const started = Date.now();
    try {
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const provedor = normalizeProvedor(String(req.body?.provedor || 'asaas'));
      const ambiente: 'sandbox' | 'production' =
        req.body?.ambiente === 'production' ? 'production' : 'sandbox';

      const db = readDb();
      const org = db.organizations.find((o) => o.id === orgId);
      const savedCfg = db.integracoes_config.find(
        (c) => c.organization_id === orgId && c.user_id === userId && c.provedor === provedor
      );
      const savedSettings = org?.officeSettings;

      const apiKey = String(
        req.body?.api_key ??
          savedCfg?.api_key ??
          (provedor === 'asaas' ? savedSettings?.bankAsaasApiKey : '') ??
          ''
      ).trim();

      const clientId = String(
        req.body?.client_id ??
          savedCfg?.client_id ??
          (provedor === 'inter'
            ? savedSettings?.bankInterClientId
            : provedor === 'cora'
            ? savedSettings?.bankCoraClientId
            : '') ??
          ''
      ).trim();

      const clientSecret = String(
        req.body?.client_secret ??
          savedCfg?.client_secret ??
          (provedor === 'inter'
            ? savedSettings?.bankInterClientSecret
            : provedor === 'cora'
            ? savedSettings?.bankCoraClientSecret
            : '') ??
          ''
      ).trim();

      const certificadoCrt = String(
        req.body?.certificado_crt ??
          savedCfg?.certificado_crt ??
          (provedor === 'inter'
            ? savedSettings?.bankInterCertPem
            : provedor === 'cora'
            ? savedSettings?.bankCoraCertPem
            : '') ??
          ''
      );

      const chaveKey = String(
        req.body?.chave_key ??
          savedCfg?.chave_key ??
          (provedor === 'inter'
            ? savedSettings?.bankInterPrivateKeyPem
            : provedor === 'cora'
            ? savedSettings?.bankCoraPrivateKeyPem
            : '') ??
          ''
      );

      const endpointUrl =
        typeof req.body?.endpoint_url === 'string' && req.body.endpoint_url.trim()
          ? req.body.endpoint_url.trim()
          : savedCfg?.endpoint_url;

      // Se Supabase URL/Key estiverem configurados no servidor, invoca a Edge Function testar-banco no Supabase
      const supa = await invokeSupabaseTestarBanco({
        provedor,
        ambiente,
        client_id: clientId,
        client_secret: clientSecret,
        api_key: apiKey,
        certificado_crt: certificadoCrt,
        chave_key: chaveKey,
      });

      if (supa.invoked) {
        const latencyMs = Date.now() - started;
        const msg = supa.ok
          ? supa.message || 'Comunicação bancária validada com sucesso.'
          : supa.error || supa.message || 'Falha retornada pela função testar-banco.';

        appendAuditLog(
          orgId,
          'TESTE_API_BANCO',
          `${provedor} (${ambiente}) via Edge Function: ${supa.ok ? 'Sucesso' : 'Erro'}`,
          '-',
          null,
          userId
        );

        return res.json({
          ok: Boolean(supa.ok),
          source: 'supabase-edge',
          provedor,
          ambiente,
          host: 'supabase.functions/testar-banco',
          reachable: Boolean(supa.ok),
          authenticated: Boolean(supa.ok),
          authMode: 'Supabase Edge Function (testar-banco)',
          httpStatus: supa.ok ? 200 : 400,
          latencyMs,
          message: msg,
          detail: msg,
        });
      }

      // Caso contrário, executa diretamente na função de servidor Node.js (mTLS + OAuth2 / API Key sem CORS)
      const result = await testFreeBankChannel(providerDisplayName(provedor), endpointUrl, ambiente, {
        asaasApiKey: provedor === 'asaas' ? apiKey : undefined,
        interClientId: provedor === 'inter' ? clientId : undefined,
        interClientSecret: provedor === 'inter' ? clientSecret : undefined,
        interCertPem: provedor === 'inter' ? certificadoCrt : undefined,
        interPrivateKeyPem: provedor === 'inter' ? chaveKey : undefined,
        coraClientId: provedor === 'cora' ? clientId : undefined,
        coraClientSecret: provedor === 'cora' ? clientSecret : undefined,
        coraCertPem: provedor === 'cora' ? certificadoCrt : undefined,
        coraPrivateKeyPem: provedor === 'cora' ? chaveKey : undefined,
      });

      const ok = result.authenticated || (provedor === 'open_finance' && result.reachable);

      appendAuditLog(
        orgId,
        'TESTE_API_BANCO',
        `${provedor} (${ambiente}): HTTP ${result.httpStatus} · ${result.authenticated ? 'Autenticado' : 'Verificado'}`,
        '-',
        null,
        userId
      );

      return res.json({
        ok,
        source: 'server-edge',
        provedor,
        ambiente,
        host: result.host,
        reachable: result.reachable,
        authenticated: result.authenticated,
        authMode: result.authMode,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        message: result.detail,
        detail: result.detail,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao testar comunicação bancária.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/functions/sincronizar-notas', requireAuth, requireOfficeAdmin, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const db = readDb();
      const org = db.organizations.find((o) => o.id === orgId);
      if (!org) return res.status(404).json({ error: 'Escritório não encontrado.' });

      const sefazCfg = db.integracoes_config.find(
        (c) => c.organization_id === orgId && c.user_id === userId && c.provedor === 'sefaz'
      );
      const savedSettings = org.officeSettings;

      const rawCnpj = String(
        sefazCfg?.client_id || savedSettings.govFreeCnpj || req.body?.clientCnpj || ''
      ).trim();
      const cnpjDigits = rawCnpj.replace(/\D/g, '');
      const certificadoCrt = String(sefazCfg?.certificado_crt || savedSettings.govFreeCertPem || '');
      const chaveKey = String(sefazCfg?.chave_key || savedSettings.govFreePrivateKeyPem || '');
      const ambiente: 'sandbox' | 'production' =
        sefazCfg?.ambiente === 'sandbox' || savedSettings.govFreeEnv?.toLowerCase().includes('homolog')
          ? 'sandbox'
          : 'production';
      const endpointUrl = String(
        sefazCfg?.endpoint_url || savedSettings.govFreeUrl || 'https://fazenda.gov.br'
      ).trim();

      if (!cnpjDigits || cnpjDigits.length !== 14) {
        return res.status(400).json({
          error: 'CNPJ da empresa não configurado na integração SEFAZ. Salve CNPJ, .crt e .key em APIs Governo / SEFAZ.',
        });
      }
      if (!certificadoCrt.trim() || !chaveKey.trim()) {
        return res.status(400).json({
          error: 'Certificado (.crt) e Chave Privada (.key) da SEFAZ ainda não foram salvos em integracoes_config.',
        });
      }

            const sefazDireto = await consultarNotasSefazPem({
        cnpj: cnpjDigits,
        certPem: certificadoCrt,
        keyPem: chaveKey,
        ultimoNsu: String(req.body?.ultimoNsu || '000000000000000').trim(),
        ambiente: ambiente === 'sandbox' ? '2' : '1',
      });

      const documents = (sefazDireto.xmls || [])
        .map((xml) => extractDocumentFromXml(xml, 'NF-e', 'SEFAZ Direto (Certificado A1)'))
        .filter((doc): doc is NonNullable<typeof doc> => doc !== null);

      const ok = sefazDireto.status === '138' || sefazDireto.status === '137';
      const nfeStatus = {
        ok,
        status: sefazDireto.status,
        message: `SEFAZ (${sefazDireto.status}): ${sefazDireto.mensagem} · Último NSU: ${sefazDireto.ultimoNsu || '-'}`,
      };
      const nfseStatus = {
        ok: true,
        status: '200',
        message: 'Consulta direta SEFAZ NF-e ativa',
      };

      appendAuditLog(
        orgId,
        'SINCRONIZACAO_NOTAS_FISCAIS',
        `SEFAZ Direto (${cnpjDigits}): ${documents.length} documento(s) sincronizado(s) (cStat ${sefazDireto.status})`,
        '-',
        null,
        userId
      );

      return res.json({
        ok,
        source: 'sefaz-direto',
        documents,
        nfeStatus,
        nfseStatus,
        message: `${nfeStatus.message} (${documents.length} nota(s) importada(s))`,
      });

    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao sincronizar notas fiscais.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/functions/monitor-sefaz', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const rawEndpoints = req.body?.endpoints;
      let validatedEndpoints: Array<{ id: string; uf: string; service: string; url: string }> = [];

      if (Array.isArray(rawEndpoints) && rawEndpoints.length > 0) {
        if (rawEndpoints.length > 12) {
          return res.status(400).json({ error: 'Limite máximo de 12 endpoints SEFAZ por consulta.' });
        }
        const canonicalById = new Map<string, (typeof SEFAZ_ENDPOINTS)[number]>(
          SEFAZ_ENDPOINTS.map((e) => [e.id, e])
        );

        for (const item of rawEndpoints) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const id = String(rec.id || '').trim().slice(0, 64);
          const url = String(rec.url || '').trim();
          const canonical = canonicalById.get(id);

          if (canonical) {
            validatedEndpoints.push({
              id: canonical.id,
              uf: String(rec.uf || canonical.uf).trim().slice(0, 100),
              service: String(rec.service || canonical.service).trim().slice(0, 120),
              url: canonical.url,
            });
          } else if (isAllowedGovUrl(url)) {
            validatedEndpoints.push({
              id: id || `gov_${validatedEndpoints.length + 1}`,
              uf: String(rec.uf || 'SEFAZ').trim().slice(0, 100),
              service: String(rec.service || 'WebService Oficial').trim().slice(0, 120),
              url,
            });
          } else {
            return res.status(400).json({
              error: 'Endpoint SEFAZ fora da lista oficial governamental permitida.',
            });
          }
        }
      }

      if (validatedEndpoints.length === 0) {
        validatedEndpoints = SEFAZ_ENDPOINTS.map((e) => ({ ...e }));
      }

      const monitorRes = await invokeSupabaseMonitorSefaz(validatedEndpoints);
      if (!monitorRes.configured) {
        return res.status(400).json({
          error:
            'Configure URL e Anon Key do Supabase em config/config.js (ou Settings -> Secrets) para chamar a Edge Function monitor-sefaz.',
        });
      }

      if (!monitorRes.ok && monitorRes.resultados.length === 0) {
        return res.status(502).json({
          error: monitorRes.message || 'Erro retornado pela Edge Function monitor-sefaz.',
        });
      }

      return res.json({
        ok: monitorRes.ok,
        source: 'supabase-edge',
        resultados: monitorRes.resultados,
        message: monitorRes.message,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar Edge Function monitor-sefaz.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/functions/sincronizar-sefaz', requireAuth, requireOfficeAdmin, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const db = readDb();
      const org = db.organizations.find((o) => o.id === orgId);
      if (!org) {
        return res.status(404).json({ error: 'Escritório não encontrado.' });
      }

      const savedCfg = db.integracoes_config.find(
        (c) => c.organization_id === orgId && c.user_id === userId && c.provedor === 'sefaz'
      );

      const cnpj = String(req.body?.cnpj || savedCfg?.client_id || org.officeSettings.govFreeCnpj || '').trim();
      const certPem = String(req.body?.certificado_crt || savedCfg?.certificado_crt || org.officeSettings.govFreeCertPem || '').trim();
      const keyPem = String(req.body?.chave_key || savedCfg?.chave_key || org.officeSettings.govFreePrivateKeyPem || '').trim();
      const ultimoNsu = String(req.body?.ultimo_nsu || '000000000000000').trim();
      const ambiente =
        req.body?.ambiente === 'sandbox' || savedCfg?.ambiente === 'sandbox' || org.officeSettings.govFreeEnv?.includes('Homolog')
          ? '2'
          : '1';

      if (!cnpj || cnpj.replace(/\D/g, '').length !== 14) {
        return res.status(400).json({ error: 'Informe um CNPJ válido com 14 dígitos nas configurações da SEFAZ.' });
      }

      if (!certPem || !keyPem) {
        return res.status(400).json({
          error: 'Anexe o Certificado Digital (.crt) e a Chave Privada (.key) na configuração da SEFAZ antes de sincronizar.',
        });
      }

      const resultado = await consultarNotasSefazPem({
        cnpj,
        certPem,
        keyPem,
        ultimoNsu,
        ambiente,
      });

      appendAuditLog(
        orgId,
        'SINCRONIZACAO_SEFAZ',
        `SEFAZ (${ambiente === '1' ? 'Produção' : 'Homologação'}): cStat ${resultado.status} - ${resultado.mensagem} (${resultado.totalNotas} XMLs)`,
        '-',
        null,
        userId
      );

      return res.json({
        ok: resultado.status === '138' || resultado.status === '137',
        statusSefaz: resultado.status,
        mensagem: resultado.mensagem,
        ultimoNsu: resultado.ultimoNsu,
        maxNsu: resultado.maxNsu,
        totalNotas: resultado.totalNotas,
        xmls: resultado.xmls,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao consultar web service da SEFAZ.';
      return res.status(502).json({ error: message });
    }
  });

  app.post('/api/functions/puxar-extrato', requireAuth, requireOfficeAdmin, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.auth!.organizationId!;
      const userId = req.auth!.userId;
      const rawProv = normalizeProvedor(String(req.body?.provedor || 'inter'));
      if (rawProv !== 'inter' && rawProv !== 'asaas' && rawProv !== 'cora') {
        return res.status(400).json({ error: "Selecione um provedor válido: 'inter', 'asaas' ou 'cora'." });
      }
      const provedor: 'inter' | 'asaas' | 'cora' = rawProv;

      const dataInicio = String(req.body?.data_inicio || '').trim();
      const dataFim = String(req.body?.data_fim || '').trim();
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRegex.test(dataInicio) || !dateRegex.test(dataFim)) {
        return res.status(400).json({ error: 'Informe Data Início e Data Fim válidas no formato YYYY-MM-DD.' });
      }
      if (dataInicio > dataFim) {
        return res.status(400).json({ error: 'A Data Início não pode ser maior que a Data Fim.' });
      }

      const db = readDb();
      const org = db.organizations.find((o) => o.id === orgId);
      const savedCfg = db.integracoes_config.find(
        (c) => c.organization_id === orgId && c.user_id === userId && c.provedor === provedor
      );
      const savedSettings = org?.officeSettings;

      const extractRes = await invokeSupabasePuxarExtrato({
        provedor,
        data_inicio: dataInicio,
        data_fim: dataFim,
        ambiente:
          savedCfg?.ambiente ||
          (savedSettings?.bankFreeEnv === 'production' ? 'production' : 'sandbox'),
        api_key:
          savedCfg?.api_key ||
          (provedor === 'asaas' ? savedSettings?.bankAsaasApiKey : '') ||
          '',
        client_id:
          savedCfg?.client_id ||
          (provedor === 'inter'
            ? savedSettings?.bankInterClientId
            : provedor === 'cora'
            ? savedSettings?.bankCoraClientId
            : '') ||
          '',
        client_secret:
          savedCfg?.client_secret ||
          (provedor === 'inter'
            ? savedSettings?.bankInterClientSecret
            : provedor === 'cora'
            ? savedSettings?.bankCoraClientSecret
            : '') ||
          '',
        certificado_crt:
          savedCfg?.certificado_crt ||
          (provedor === 'inter'
            ? savedSettings?.bankInterCertPem
            : provedor === 'cora'
            ? savedSettings?.bankCoraCertPem
            : '') ||
          '',
        chave_key:
          savedCfg?.chave_key ||
          (provedor === 'inter'
            ? savedSettings?.bankInterPrivateKeyPem
            : provedor === 'cora'
            ? savedSettings?.bankCoraPrivateKeyPem
            : '') ||
          '',
      });

      if (!extractRes.configured) {
        return res.status(400).json({
          error:
            'Configure URL e Anon Key do Supabase em config/config.js (ou Settings -> Secrets) para chamar a Edge Function puxar-extrato.',
        });
      }

      if (!extractRes.ok) {
        return res.status(400).json({
          error: extractRes.message || 'Erro retornado pela Edge Function puxar-extrato.',
        });
      }

      appendAuditLog(
        orgId,
        'EXTRATO_BANCARIO_IMPORTADO',
        `${provedor.toUpperCase()} (${dataInicio} a ${dataFim}): ${extractRes.transacoes.length} transação(ões)`,
        '-',
        null,
        userId
      );

      return res.json({
        ok: extractRes.ok,
        source: 'supabase-edge',
        provedor,
        data_inicio: dataInicio,
        data_fim: dataFim,
        transacoes: extractRes.transacoes,
        message: extractRes.message,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao importar extrato bancário.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/bank/test-direct', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const provider = String(req.body?.provider || 'Open Finance Brasil');
      const customUrl = typeof req.body?.customUrl === 'string' ? req.body.customUrl : undefined;
      const env = req.body?.env === 'production' ? 'production' : 'sandbox';
      const bodyCreds = (req.body?.credentials || {}) as Record<string, unknown>;

      const db = readDb();
      const org = req.auth?.organizationId
        ? db.organizations.find((o) => o.id === req.auth?.organizationId)
        : undefined;
      const saved = org?.officeSettings;

      const credentials = {
        asaasApiKey: String(bodyCreds.asaasApiKey ?? saved?.bankAsaasApiKey ?? ''),
        interClientId: String(bodyCreds.interClientId ?? saved?.bankInterClientId ?? ''),
        interClientSecret: String(bodyCreds.interClientSecret ?? saved?.bankInterClientSecret ?? ''),
        interCertPem: String(bodyCreds.interCertPem ?? saved?.bankInterCertPem ?? ''),
        interPrivateKeyPem: String(bodyCreds.interPrivateKeyPem ?? saved?.bankInterPrivateKeyPem ?? ''),
        coraClientId: String(bodyCreds.coraClientId ?? saved?.bankCoraClientId ?? ''),
        coraClientSecret: String(bodyCreds.coraClientSecret ?? saved?.bankCoraClientSecret ?? ''),
        coraCertPem: String(bodyCreds.coraCertPem ?? saved?.bankCoraCertPem ?? ''),
        coraPrivateKeyPem: String(bodyCreds.coraPrivateKeyPem ?? saved?.bankCoraPrivateKeyPem ?? ''),
      };

      const result = await testFreeBankChannel(provider, customUrl, env, credentials);
      return res.json({ result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha ao testar API bancária.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/webhooks/bank/:organizationId', (req, res) => {
    const db = readDb();
    const org = db.organizations.find((o) => o.id === req.params.organizationId);
    if (!org || org.status === 'blocked') {
      return res.status(404).json({ error: 'Escritório não encontrado ou inativo.' });
    }

    const expectedToken = org.officeSettings.bankWebhookToken || '';
    const providedToken = String(
      req.headers['x-webhook-token'] || req.headers['asaas-access-token'] || req.query?.token || ''
    ).trim();

    if (!expectedToken || !providedToken || !safeCompareStrings(providedToken, expectedToken)) {
      return res.status(401).json({ error: 'Token de webhook inválido.' });
    }

    const eventType = String(req.body?.event || req.body?.tipo || 'PIX_BOLETO_RECEBIDO').slice(0, 60);
    const bankName = String(req.body?.bank || org.officeSettings.bankFreeProvider || 'Banco').slice(0, 40);
    const envLabel = org.officeSettings.bankFreeEnv === 'production' ? 'Produção' : 'Sandbox';
    const rawVal = Number(req.body?.value ?? req.body?.valor ?? 0);
    const amountLabel = Number.isFinite(rawVal) && rawVal > 0 ? ` · R$ ${rawVal.toFixed(2)}` : '';

    appendAuditLog(
      org.id,
      'WEBHOOK_BANCARIO',
      `${bankName} (${envLabel}): ${eventType}${amountLabel}`,
      '-',
      null,
      null
    );

    return res.status(200).json({ received: true, event: eventType, environment: envLabel });
  });

  // ==================== CLASSIFICAÇÃO INTELIGENTE (GEMINI / REGRAS) ====================
  app.post('/api/ai/classify', requireAuth, requireOfficeAdmin, async (req: AuthedRequest, res) => {
    const items = Array.isArray(req.body?.items) ? (req.body.items as RevisorItem[]) : [];
    const accounts: string[] = Array.isArray(req.body?.chartOfAccounts)
      ? req.body.chartOfAccounts.map((a: unknown) => String(a))
      : DEFAULT_CHART_OF_ACCOUNTS;

    if (items.length === 0) return res.json({ items: [], engine: 'none' });

    const db = readDb();
    const org = db.organizations.find((o) => o.id === req.auth!.organizationId);
    const officeKey = org?.officeSettings?.aiKey?.trim();
    const serverKey = resolveServerConfigKey('GEMINI_API_KEY');
    const apiKey = officeKey || serverKey;

    if (apiKey && (org?.officeSettings?.aiProvider === 'Google Gemini' || !officeKey)) {
      try {
        const ai = new GoogleGenAI({ apiKey });
        const prompt = `Classifique as transações bancárias abaixo usando EXCLUSIVAMENTE uma das contas contábeis da lista.\nContas disponíveis:\n${accounts.join('\n')}\n\nTransações (JSON):\n${JSON.stringify(items.map((i) => ({ id: i.id, desc: i.desc, amount: i.amount })))}\n\nResponda APENAS um array JSON válido no formato [{"id":"...","account":"...","confidence":"96%"}].`;
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: prompt,
        });
        const text = (response.text || '').replace(/```json|```/g, '').trim();
        const suggestions = JSON.parse(text) as Array<{ id: string; account: string; confidence: string }>;
        const map = new Map(suggestions.map((s) => [s.id, s]));
        const classified = items.map((item) => {
          const match = map.get(item.id);
          if (match && accounts.includes(match.account)) {
            return { ...item, account: match.account, confidence: match.confidence || '95%' };
          }
          return item;
        });
        return res.json({ items: classified, engine: 'gemini-2.5-flash' });
      } catch {
        // Fallback determinístico gratuito abaixo
      }
    }

    const classified = items.map((item) => {
      const upper = item.desc.toUpperCase();
      let account = item.account || accounts[0];
      if (upper.includes('ENERGIA') || upper.includes('CEMIG') || upper.includes('CPFL') || upper.includes('ENEL')) {
        account = accounts.find((a) => a.includes('Energia')) || account;
      } else if (upper.includes('TARIFA') || upper.includes('IOF') || upper.includes('TAXA') || upper.includes('ANUIDADE')) {
        account = accounts.find((a) => a.includes('Tarifas')) || account;
      } else if (upper.includes('FORNEC') || upper.includes('BOLETO') || upper.includes('NF-E') || upper.includes('DISTRIB')) {
        account = accounts.find((a) => a.includes('Fornecedores')) || account;
      } else if (upper.includes('SOCIO') || upper.includes('PRO-LABORE') || upper.includes('SAQUE')) {
        account = accounts.find((a) => a.includes('Sócios')) || account;
      } else if (item.amount > 0) {
        account = accounts.find((a) => a.includes('Banco') || a.includes('Receita')) || account;
      }
      return { ...item, account, confidence: '90% (Regras Locais)' };
    });

    return res.json({ items: classified, engine: 'deterministic-rules' });
  });

  // ==================== VITE DEV / STATIC PROD ====================
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`ConciliaCore server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
