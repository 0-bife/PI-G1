import express, { type Request, type Response } from 'express';
import type { Pool } from 'mysql2/promise';
import {
  AuthService,
  AuthenticationError,
  AuthorizationError,
  RequestValidationError,
} from './auth.js';
import { ContactService } from './contact-service.js';
import { ConversationService } from './conversation-service.js';
import { createAnalyticsRouter } from './analytics-routes.js';
import multer from 'multer';
import {
  ContactBlockedError,
  MessageConversationNotFoundError,
  MessageService,
  WhatsAppDeliveryError,
  assignByRotation,
  resolveMediaAttachmentType,
} from './message-service.js';
import { MetaBlockUsersError, WhatsAppClient } from './whatsapp.js';
import { PdfExportService, type BlockAttemptStatusNote } from './pdf-export-service.js';
import { ReportService } from './report-service.js';
import { SettingsService } from './settings-service.js';
import { AutoReplyConfigService, isWithinBusinessHours } from './auto-reply-config.js';

function fail(message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status: 400 });
}

function positiveInteger(value: unknown, name: string, max = 2147483647): number {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > max) {
    throw fail(`${name} must be a positive integer up to ${max}.`);
  }
  return Number(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function e164(value: unknown): value is string {
  return typeof value === 'string' && /^\+[1-9]\d{7,14}$/.test(value);
}

function mysqlDateTimeFromRfc3339(value: string): string | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!parts) return null;
  const [, yearPart, monthPart, dayPart, hourPart, minutePart, secondPart, , offsetHour, offsetMinute] = parts;
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  const hour = Number(hourPart);
  const minute = Number(minutePart);
  const second = Number(secondPart);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth
    || hour > 23 || minute > 59 || second > 59
    || (offsetHour !== undefined && Number(offsetHour) > 23)
    || (offsetMinute !== undefined && Number(offsetMinute) > 59)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function errorInfo(error: unknown): { status?: number; code?: string; message?: string; type?: string } {
  if (!isRecord(error)) return {};
  return {
    status: typeof error.status === 'number' ? error.status : undefined,
    code: typeof error.code === 'string' ? error.code : undefined,
    message: typeof error.message === 'string' ? error.message : undefined,
    type: typeof error.type === 'string' ? error.type : undefined,
  };
}

const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 16 * 1024 * 1024, // 16 MB (teto máximo da Meta para vídeo/áudio)
    files: 1,
  },
});

function handleMediaUpload(req: Request, res: Response, next: (err?: unknown) => void) {
  mediaUpload.single('arquivo')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'O arquivo excede o limite máximo de 16 MB.' });
      }
      return res.status(400).json({ error: 'Upload de arquivo inválido.' });
    }
    if (err) return next(err);
    return next();
  });
}

export function createApp(
  db: Pool,
  logger: Pick<Console, 'error' | 'warn'> = console,
  whatsappClient: WhatsAppClient = new WhatsAppClient(),
  config: NodeJS.ProcessEnv = process.env,
) {
  const app = express();
  app.disable('x-powered-by');
  const settings = new SettingsService(db, config.WHATSAPP_ACCOUNT_NUMBER ?? null, whatsappClient);
  const autoReplyStoragePath = config.AUTO_REPLY_CONFIG_PATH !== undefined
    ? (config.AUTO_REPLY_CONFIG_PATH.trim() || null)
    : (config === process.env ? undefined : null);
  const autoReplyConfig = new AutoReplyConfigService(config, autoReplyStoragePath);
  const messages = new MessageService(db, whatsappClient, logger, autoReplyConfig, settings);
  const contacts = new ContactService(db);
  const conversations = new ConversationService(db);
  const pdfExporter = new PdfExportService(db, config.WHATSAPP_ACCOUNT_NUMBER ?? null, whatsappClient);
  const reports = new ReportService(db);
  const auth = new AuthService(db, config.JWT_SECRET ?? '');
  const isAdmin = (req: Request) => req.authenticatedUser?.perfil === 'admin';
  const scopeUserId = (req: Request) => (isAdmin(req) ? undefined : req.authenticatedUser?.id_usuario);

  function notFound(message: string): Error & { status: number } {
    return Object.assign(new Error(message), { status: 404 });
  }

  async function assertConversationAccess(req: Request, conversationId: number): Promise<void> {
    const user = req.authenticatedUser;
    if (!user) throw new AuthenticationError();
    if (user.perfil === 'admin') return;
    if (!(await conversations.userCanAccessConversation(user.id_usuario, conversationId))) {
      throw notFound('Conversation not found.');
    }
  }

  async function assertAttendanceAccess(req: Request, attendanceId: number): Promise<void> {
    const user = req.authenticatedUser;
    if (!user) throw new AuthenticationError();
    if (user.perfil === 'admin') return;
    if (!(await conversations.userCanAccessAttendance(user.id_usuario, attendanceId))) {
      throw notFound('Attendance not found.');
    }
  }

  async function assertAssignmentAccess(req: Request, assignmentId: number): Promise<void> {
    if (isAdmin(req)) return;
    const conversationId = await conversations.conversationIdOfAssignment(assignmentId);
    if (conversationId === null) throw notFound('Assignment not found.');
    await assertConversationAccess(req, conversationId);
  }
  const corsOrigins = new Set(
    (config.CORS_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
  );
  if (corsOrigins.has('*')) throw new Error('CORS_ORIGINS must contain explicit origins, not a wildcard.');

  async function isCurrentlyBusinessHours(): Promise<boolean> {
    const [attendanceConfig, profileSettings] = await Promise.all([
      autoReplyConfig.get(),
      settings.get().catch(() => ({ fuso_horario: 'America/Sao_Paulo' })),
    ]);
    return isWithinBusinessHours(attendanceConfig, profileSettings.fuso_horario);
  }

  // Garante um atendimento aberto e o entrega ao próximo atendente online em horário comercial.
  // Falhas aqui não derrubam a criação da conversa: só vão para o log.
  async function autoAssign(conversationId: number): Promise<void> {
    try {
      const opened = await conversations.openAttendance(conversationId);
      let attendanceId: number | null = typeof opened === 'number' ? opened : null;
      if (opened === 'already-open') {
        const current = await conversations.getConversation(conversationId);
        attendanceId = current?.atendimento_aberto?.id_atendimento ?? null;
      }
      if (attendanceId !== null) {
        const isBusinessHours = await isCurrentlyBusinessHours();
        await assignByRotation(db, attendanceId, { isBusinessHours });
      }
    } catch (error) {
      logger.error('Automatic assignment failed.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
    }
  }

  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && corsOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Expose-Headers', 'Location, Content-Disposition');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  app.use('/api', async (req, res, next) => {
    if (req.path === '/webhook/whatsapp'
      || (req.path === '/auth/login' && req.method === 'POST')) return next();
    try {
      req.authenticatedUser = await auth.authenticate(req.get('authorization'));
      return next();
    } catch (error) {
      if (error instanceof AuthenticationError) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      return next(error);
    }
  });
  app.use('/api/webhook/whatsapp', express.raw({ type: 'application/json', limit: '3mb' }));
  app.use(express.json({ limit: '32kb' }));

  app.get('/health', (_req: Request, res: Response) => res.json({ status: 'ok' }));
  app.get('/health/ready', async (_req: Request, res: Response) => {
    try {
      await db.execute('SELECT 1');
      res.json({ status: 'ok', database: 'connected' });
    } catch {
      res.status(503).json({ status: 'unavailable', database: 'disconnected' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).some((key) => !['email', 'senha'].includes(key))
      || typeof body.email !== 'string'
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())
      || typeof body.senha !== 'string'
      || !body.senha) {
      return res.status(400).json({ error: 'Informe email e senha válidos.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ data: await auth.login(body.email, body.senha) });
  });
  app.get('/api/auth/me', (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const { jti: _jti, ...user } = req.authenticatedUser;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ data: user });
  });
  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    await auth.logout(req.authenticatedUser.jti);
    return res.status(204).end();
  });
  app.patch('/api/auth/password', async (req: Request, res: Response) => {
    const body = isRecord(req.body) ? req.body : {};
    if (!req.authenticatedUser) throw new AuthenticationError();
    if (Object.keys(body).some((key) => !['senha_atual', 'nova_senha'].includes(key))
      || typeof body.senha_atual !== 'string'
      || typeof body.nova_senha !== 'string') {
      throw new RequestValidationError('Informe senha_atual e nova_senha.');
    }
    await auth.changePassword(req.authenticatedUser.id_usuario, body.senha_atual, body.nova_senha);
    return res.status(204).end();
  });

  app.get('/api/configuracoes/perfil', async (_req: Request, res: Response) => {
    return res.json({ data: await settings.get() });
  });
  app.patch('/api/configuracoes/perfil', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const body = isRecord(req.body) ? req.body : {};
    const allowed = ['nome_perfil', 'email_contato', 'fuso_horario'];
    if (!Object.keys(body).length || Object.keys(body).some((key) => !allowed.includes(key))) {
      throw new RequestValidationError('Informe nome_perfil, email_contato e/ou fuso_horario.');
    }
    try {
      return res.json({ data: await settings.update({
        ...(typeof body.nome_perfil === 'string' ? { nome_perfil: body.nome_perfil } : {}),
        ...(typeof body.email_contato === 'string' ? { email_contato: body.email_contato } : {}),
        ...(typeof body.fuso_horario === 'string' ? { fuso_horario: body.fuso_horario } : {}),
      }) });
    } catch (error) {
      if (error instanceof Error && typeof (error as unknown as Record<string, unknown>).statusCode === 'number') {
        return res.status(502).json({ error: 'WhatsApp provider rejected the profile update.' });
      }
      if (error instanceof Error) throw new RequestValidationError(error.message);
      throw error;
    }
  });

  app.get('/api/configuracoes/atendimento', async (_req: Request, res: Response) => {
    return res.json({ data: await autoReplyConfig.get() });
  });
  app.patch('/api/configuracoes/atendimento', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const body = isRecord(req.body) ? req.body : {};
    const allowed = [
      'horario_ativo',
      'horario_inicio',
      'horario_fim',
      'mensagem_boas_vindas',
      'mensagem_indisponivel',
    ];
    if (!Object.keys(body).length || Object.keys(body).some((key) => !allowed.includes(key))) {
      throw new RequestValidationError(
        'Informe apenas horario_ativo, horario_inicio, horario_fim, mensagem_boas_vindas e/ou mensagem_indisponivel.',
      );
    }
    try {
      return res.json({
        data: await autoReplyConfig.update({
          ...(body.horario_ativo !== undefined ? { horario_ativo: body.horario_ativo } : {}),
          ...(body.horario_inicio !== undefined ? { horario_inicio: body.horario_inicio } : {}),
          ...(body.horario_fim !== undefined ? { horario_fim: body.horario_fim } : {}),
          ...(body.mensagem_boas_vindas !== undefined ? { mensagem_boas_vindas: body.mensagem_boas_vindas } : {}),
          ...(body.mensagem_indisponivel !== undefined ? { mensagem_indisponivel: body.mensagem_indisponivel } : {}),
        }),
      });
    } catch (error) {
      if (error instanceof Error) throw new RequestValidationError(error.message);
      throw error;
    }
  });

  app.get('/api/usuarios', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    return res.json(await auth.listUsers(page, limit));
  });
  app.post('/api/usuarios', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).some((key) => !['nome', 'email', 'senha', 'perfil'].includes(key))
      || !['nome', 'email', 'senha', 'perfil'].every((key) => key in body)) {
      throw new RequestValidationError('Informe somente nome, email, senha e perfil.');
    }
    const data = await auth.createUser({
      nome: body.nome,
      email: body.email,
      senha: body.senha,
      perfil: body.perfil,
    });
    return res.location(`/api/usuarios/${data.id_usuario}`).status(201).json({ data });
  });
  app.get('/api/usuarios/:id', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const id = positiveInteger(req.params.id, 'id');
    const data = await auth.getUser(id);
    if (!data) return res.status(404).json({ error: 'User not found.' });
    return res.json({ data });
  });
  app.patch('/api/usuarios/:id', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const id = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).some((key) => !['nome', 'email', 'perfil', 'ativo'].includes(key))) {
      throw new RequestValidationError('Campos de usuário inválidos.');
    }
    const updated = await auth.updateUser(id, {
      nome: body.nome,
      email: body.email,
      perfil: body.perfil,
      ativo: body.ativo,
    });
    if (!updated) return res.status(404).json({ error: 'User not found.' });
    return res.status(204).end();
  });

  app.patch('/api/usuarios/:id/password', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const id = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).length !== 1 || typeof body.nova_senha !== 'string') {
      throw new RequestValidationError('Informe somente nova_senha.');
    }
    const target = await auth.getUser(id);
    if (!target) return res.status(404).json({ error: 'User not found.' });
    if (target.perfil === 'admin' && id !== req.authenticatedUser.id_usuario) {
      throw new AuthorizationError();
    }
    await auth.resetPassword(id, body.nova_senha);
    return res.status(204).end();
  });

  app.delete('/api/usuarios/:id', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const id = positiveInteger(req.params.id, 'id');
    if (id === req.authenticatedUser.id_usuario) {
      throw new RequestValidationError('O usuário logado não pode ser desativado.');
    }
    const updated = await auth.updateUser(id, { ativo: false });
    if (!updated) return res.status(404).json({ error: 'User not found.' });
    return res.status(204).end();
  });

  app.get('/api/contatos', async (req: Request, res: Response) => {
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    return res.json(await contacts.listContacts(page, limit));
  });
  app.post('/api/contatos', async (req: Request, res: Response) => {
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).some((key) => !['telefone', 'nome', 'email'].includes(key))
      || !e164(body.telefone)) {
      throw new RequestValidationError('telefone E.164 é obrigatório; campos permitidos: telefone, nome, email.');
    }
    const name = body.nome ?? null;
    const email = body.email ?? null;
    if (name !== null && (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 255)) {
      throw new RequestValidationError('nome deve ter até 255 caracteres.');
    }
    if (email !== null && (typeof email !== 'string'
      || email.trim().length > 255
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) {
      throw new RequestValidationError('email inválido.');
    }
    const data = await contacts.createContact({
      phone: body.telefone,
      name: typeof name === 'string' ? name.trim() : null,
      email: typeof email === 'string' ? email.trim() : null,
    });
    return res.location(`/api/contatos/${encodeURIComponent(data.telefone)}`).status(201).json({ data });
  });
  app.get('/api/contatos/:telefone/etiquetas', async (req: Request, res: Response) => {
    if (!e164(req.params.telefone)) throw new RequestValidationError('telefone E.164 inválido.');
    const data = await contacts.listContactLabels(req.params.telefone);
    if (data === null) return res.status(404).json({ error: 'Contact not found.' });
    return res.json({ data });
  });
  app.put('/api/contatos/:telefone/etiquetas/:etiquetaId', async (req: Request, res: Response) => {
    if (!e164(req.params.telefone)) throw new RequestValidationError('telefone E.164 inválido.');
    const labelId = positiveInteger(req.params.etiquetaId, 'etiquetaId');
    const result = await contacts.addContactLabel(req.params.telefone, labelId);
    if (result === 'missing-contact') return res.status(404).json({ error: 'Contact not found.' });
    if (result === 'missing-label') return res.status(404).json({ error: 'Label not found.' });
    return res.status(204).end();
  });
  app.delete('/api/contatos/:telefone/etiquetas/:etiquetaId', async (req: Request, res: Response) => {
    if (!e164(req.params.telefone)) throw new RequestValidationError('telefone E.164 inválido.');
    const labelId = positiveInteger(req.params.etiquetaId, 'etiquetaId');
    const result = await contacts.removeContactLabel(req.params.telefone, labelId);
    if (result === 'missing-contact') return res.status(404).json({ error: 'Contact not found.' });
    if (result === 'missing-association') return res.status(404).json({ error: 'Contact label not found.' });
    return res.status(204).end();
  });
  app.get('/api/contatos/:telefone', async (req: Request, res: Response) => {
    if (!e164(req.params.telefone)) throw new RequestValidationError('telefone E.164 inválido.');
    const data = await contacts.getContact(req.params.telefone);
    if (!data) return res.status(404).json({ error: 'Contact not found.' });
    return res.json({ data });
  });
  app.patch('/api/contatos/:telefone', async (req: Request, res: Response) => {
    if (!e164(req.params.telefone)) throw new RequestValidationError('telefone E.164 inválido.');
    const body = isRecord(req.body) ? req.body : {};
    if (!Object.keys(body).length || Object.keys(body).some((key) => !['nome', 'email'].includes(key))) {
      throw new RequestValidationError('Informe nome e/ou email; telefone não pode ser alterado.');
    }
    const name = body.nome;
    const email = body.email;
    if (name !== undefined && name !== null
      && (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 255)) {
      throw new RequestValidationError('nome deve ter até 255 caracteres.');
    }
    if (email !== undefined && email !== null
      && (typeof email !== 'string'
        || email.trim().length > 255
        || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) {
      throw new RequestValidationError('email inválido.');
    }
    const updated = await contacts.updateContact(req.params.telefone, {
      ...(name !== undefined ? { nome: typeof name === 'string' ? name.trim() : null } : {}),
      ...(email !== undefined ? { email: typeof email === 'string' ? email.trim() : null } : {}),
    });
    if (!updated) return res.status(404).json({ error: 'Contact not found.' });
    return res.status(204).end();
  });
  app.delete('/api/contatos/:telefone', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    if (!e164(req.params.telefone)) throw new RequestValidationError('telefone E.164 inválido.');
    const result = await contacts.deleteContact(req.params.telefone);
    if (result === 'not-found') return res.status(404).json({ error: 'Contact not found.' });
    if (result === 'has-history') return res.status(409).json({ error: 'Contact has conversation history.' });
    return res.status(204).end();
  });

  app.get('/api/etiquetas', async (req: Request, res: Response) => {
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    return res.json(await contacts.listLabels(page, limit));
  });
  app.post('/api/etiquetas', async (req: Request, res: Response) => {
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).some((key) => !['nome', 'cor'].includes(key))
      || typeof body.nome !== 'string' || !body.nome.trim() || [...body.nome.trim()].length > 255) {
      throw new RequestValidationError('nome é obrigatório e deve ter até 255 caracteres.');
    }
    if (body.cor !== undefined && body.cor !== null
      && (typeof body.cor !== 'string' || [...body.cor.trim()].length > 255)) {
      throw new RequestValidationError('cor deve ter até 255 caracteres ou ser null.');
    }
    const data = await contacts.createLabel({
      nome: body.nome.trim(),
      cor: typeof body.cor === 'string' ? body.cor.trim() || null : null,
    });
    return res.location(`/api/etiquetas/${data.id_etiqueta}`).status(201).json({ data });
  });
  app.get('/api/etiquetas/:id', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const data = await contacts.getLabel(id);
    if (!data) return res.status(404).json({ error: 'Label not found.' });
    return res.json({ data });
  });
  app.patch('/api/etiquetas/:id', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    if (!Object.keys(body).length || Object.keys(body).some((key) => !['nome', 'cor'].includes(key))) {
      throw new RequestValidationError('Informe nome e/ou cor.');
    }
    if (body.nome !== undefined
      && (typeof body.nome !== 'string' || !body.nome.trim() || [...body.nome.trim()].length > 255)) {
      throw new RequestValidationError('nome é obrigatório e deve ter até 255 caracteres.');
    }
    if (body.cor !== undefined && body.cor !== null
      && (typeof body.cor !== 'string' || [...body.cor.trim()].length > 255)) {
      throw new RequestValidationError('cor deve ter até 255 caracteres ou ser null.');
    }
    const updated = await contacts.updateLabel(id, {
      ...(typeof body.nome === 'string' ? { nome: body.nome.trim() } : {}),
      ...(body.cor !== undefined ? { cor: typeof body.cor === 'string' ? body.cor.trim() || null : null } : {}),
    });
    if (!updated) return res.status(404).json({ error: 'Label not found.' });
    return res.status(204).end();
  });
  app.delete('/api/etiquetas/:id', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    if (!(await contacts.deleteLabel(id))) return res.status(404).json({ error: 'Label not found.' });
    return res.status(204).end();
  });

  app.get('/api/busca/conversas', async (req: Request, res: Response) => {
    const query = req.query.q;
    const limit = positiveInteger(req.query.limit ?? 50, 'limit', 100);
    if (typeof query !== 'string' || !query.trim() || [...query.trim()].length > 255) {
      throw new RequestValidationError('q é obrigatório e deve ter até 255 caracteres.');
    }
    return res.json({ data: await conversations.searchConversations(query, limit, scopeUserId(req)) });
  });

  app.get('/api/conversas', async (req: Request, res: Response) => {
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    const phone = req.query.telefone;
    let phoneFilter: string | undefined;
    if (phone !== undefined) {
      if (!e164(phone)) throw new RequestValidationError('telefone E.164 inválido.');
      phoneFilter = phone;
    }
    return res.json(await conversations.listConversations(page, limit, phoneFilter, scopeUserId(req)));
  });
  app.post('/api/conversas', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') {
      throw new AuthorizationError();
    }
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).length !== 1 || !e164(body.telefone)) {
      throw new RequestValidationError('Informe somente telefone no formato E.164.');
    }
    let { conversation, created } = await conversations.createConversation(body.telefone);
    await autoAssign(conversation.id_conversa);
    const refreshed = await conversations.getConversation(conversation.id_conversa);
    if (refreshed) conversation = refreshed;
    if (!created) return res.status(200).json({ data: conversation });
    return res.location(`/api/conversas/${conversation.id_conversa}`).status(201).json({ data: conversation });
  });
  app.get('/api/conversas/:id', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const data = await conversations.getConversation(id);
    await assertConversationAccess(req, id);
    if (!data) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json({ data });
  });
  app.get('/api/conversas/:id/atendimentos', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    const data = await conversations.listAttendances(id, page, limit);
    await assertConversationAccess(req, id);
    if (!data) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json(data);
  });
  app.post('/api/conversas/:id/atendimentos', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const id = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    await assertConversationAccess(req, id);
    if (Object.keys(body).length) throw new RequestValidationError('A abertura do atendimento não recebe campos.');
    const result = await conversations.openAttendance(id);
    if (result === 'not-found') return res.status(404).json({ error: 'Conversation not found.' });
    if (result === 'already-open') return res.status(409).json({ error: 'Conversation already has an open attendance.' });
    const data = await conversations.getAttendance(result);
    if (!data) throw new Error('New attendance could not be read.');
    return res.location(`/api/atendimentos/${result}`).status(201).json({ data });
  });
  app.patch('/api/atendimentos/:id', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const id = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    await assertAttendanceAccess(req, id);
    if (!Object.keys(body).length || Object.keys(body).some((key) => !['status', 'prazo_retorno'].includes(key))) {
      throw new RequestValidationError('Informe status e/ou prazo_retorno.');
    }
    if (body.status !== undefined && body.status !== 'open' && body.status !== 'closed') {
      throw new RequestValidationError('status deve ser "open" ou "closed".');
    }
    let deadline: string | null | undefined;
    if (body.prazo_retorno === null) {
      deadline = null;
    } else if (body.prazo_retorno !== undefined) {
      if (typeof body.prazo_retorno !== 'string') {
        throw new RequestValidationError('prazo_retorno deve ser uma data RFC 3339 válida ou null.');
      }
      deadline = mysqlDateTimeFromRfc3339(body.prazo_retorno) ?? undefined;
      if (!deadline) throw new RequestValidationError('prazo_retorno deve ser uma data RFC 3339 válida ou null.');
    }
    const result = await conversations.updateAttendance(id, {
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(deadline !== undefined ? { prazo_retorno: deadline } : {}),
    });
    if (result === 'not-found') return res.status(404).json({ error: 'Attendance not found.' });
    if (result === 'reopen-window-expired') {
      return res.status(409).json({
        error: 'O atendimento só pode ser reaberto em até 24 horas após a primeira mensagem do cliente.',
      });
    }
    if (result === 'already-open') {
      return res.status(409).json({ error: 'Conversation already has an open attendance.' });
    }
    return res.status(204).end();
  });
  app.get('/api/atendimentos/:id/atribuicoes', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const data = await conversations.listAssignments(id);
    await assertAttendanceAccess(req, id);
    if (!data) return res.status(404).json({ error: 'Attendance not found.' });
    return res.json({ data });
  });
  app.post('/api/atendimentos/:id/atribuicoes', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const id = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    await assertAttendanceAccess(req, id);
    if (Object.keys(body).length !== 1) throw new RequestValidationError('Informe somente usuarioId.');
    const userId = positiveInteger(body.usuarioId, 'usuarioId');
    const result = await conversations.addAssignment(id, userId);
    if (result.kind === 'not-found') return res.status(404).json({ error: 'Attendance not found.' });
    if (result.kind === 'closed') return res.status(409).json({ error: 'Cannot assign a closed attendance.' });
    if (result.kind === 'inactive-user') return res.status(404).json({ error: 'Active user not found.' });
    if (result.kind === 'exists') return res.status(204).end();
    return res.location(`/api/atribuicoes/${result.assignment.id_atribuicao}`)
      .status(201).json({ data: result.assignment });
  });
  app.delete('/api/atribuicoes/:id', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const id = positiveInteger(req.params.id, 'id');
    await assertAssignmentAccess(req, id);
    if ((await conversations.closeAssignment(id)) === 'not-found') {
      return res.status(404).json({ error: 'Assignment not found.' });
    }
    return res.status(204).end();
  });
  app.get('/api/conversas/:id/etiquetas', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const data = await conversations.listConversationLabels(id);
    await assertConversationAccess(req, id);
    if (!data) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json({ data });
  });
  app.put('/api/conversas/:id/etiquetas/:etiquetaId', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const conversationId = positiveInteger(req.params.id, 'id');
    const labelId = positiveInteger(req.params.etiquetaId, 'etiquetaId');
    await assertConversationAccess(req, conversationId);
    const result = await conversations.addConversationLabel(conversationId, labelId);
    if (result === 'missing-conversation') return res.status(404).json({ error: 'Conversation not found.' });
    if (result === 'missing-label') return res.status(404).json({ error: 'Label not found.' });
    return res.status(204).end();
  });
  app.delete('/api/conversas/:id/etiquetas/:etiquetaId', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const conversationId = positiveInteger(req.params.id, 'id');
    const labelId = positiveInteger(req.params.etiquetaId, 'etiquetaId');
    await assertConversationAccess(req, conversationId);
    const result = await conversations.removeConversationLabel(conversationId, labelId);
    if (result === 'missing-conversation') return res.status(404).json({ error: 'Conversation not found.' });
    if (result === 'missing-association') return res.status(404).json({ error: 'Conversation label not found.' });
    return res.status(204).end();
  });

  app.get('/api/webhook/whatsapp', (req: Request, res: Response) => {
    if (!whatsappClient.verifyToken) {
      return res.status(503).json({ error: 'Webhook verification is not configured.' });
    }
    try {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];
      return res.status(200).type('text/plain').send(whatsappClient.verifyWebhook(mode, token, challenge));
    } catch {
      return res.status(403).json({ error: 'Webhook verification failed.' });
    }
  });
  app.post('/api/webhook/whatsapp', async (req: Request, res: Response) => {
    if (!whatsappClient.appSecret) {
      return res.status(503).json({ error: 'Webhook signature validation is not configured.' });
    }
    if (!Buffer.isBuffer(req.body)
      || !whatsappClient.verifyWebhookSignature(req.body, req.get('x-hub-signature-256'))) {
      return res.status(401).json({ error: 'Invalid webhook signature.' });
    }
    try {
      let payload: unknown;
      try {
        payload = JSON.parse(req.body.toString('utf8'));
      } catch {
        return res.status(400).json({ error: 'Invalid webhook JSON.' });
      }
      const result = await messages.processWebhook(payload);
      return res.status(200).json({ status: 'received', ...result });
    } catch (error) {
      const details = errorInfo(error);
      if (details.status === 400) return res.status(400).json({ error: details.message });
      logger.error('WhatsApp webhook processing failed.', { code: details.code || 'INTERNAL_ERROR' });
      return res.status(500).json({ error: 'Failed to process webhook.' });
    }
  });

  app.get('/api/conversas/:id/mensagens', async (req: Request, res: Response) => {
    const conversationId = positiveInteger(req.params.id, 'id');
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    const result = await messages.listConversationMessages(conversationId, page, limit);
    await assertConversationAccess(req, conversationId);
    if (!result) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json(result);
  });
  app.post('/api/conversas/:id/mensagens', async (req: Request, res: Response) => {
    const conversationId = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    await assertConversationAccess(req, conversationId);
    if (Object.keys(body).some((key) => !['tipo', 'conteudo'].includes(key))
      || body.tipo !== 'text'
      || typeof body.conteudo !== 'string'
      || !body.conteudo.trim()
      || [...body.conteudo.trim()].length > 2048) {
      throw new RequestValidationError('Informe tipo "text" e conteúdo de 1 a 2048 caracteres.');
    }
    if (!whatsappClient.accessToken || !whatsappClient.phoneNumberId || !whatsappClient.graphApiVersion) {
      return res.status(503).json({ error: 'WhatsApp sending is not configured.' });
    }
    const userId = req.authenticatedUser?.id_usuario;
    if (!userId) throw new AuthenticationError();
    try {
      const data = await messages.sendText({
        conversationId,
        userId,
        text: body.conteudo.trim(),
      });
      return res.status(202).json({ data });
    } catch (error) {
      if (error instanceof MessageConversationNotFoundError) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      if (error instanceof ContactBlockedError) {
        return res.status(409).json({ error: 'Este contato está bloqueado no WhatsApp Business.' });
      }
      if (error instanceof WhatsAppDeliveryError) {
        return res.status(502).json({ error: 'WhatsApp provider rejected the message.' });
      }
      logger.error('WhatsApp message processing failed.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
      return res.status(500).json({ error: 'Failed to send message.' });
    }
  });
  app.post(
    '/api/conversas/:id/mensagens/midia',
    async (req: Request, _res: Response, next) => {
      const conversationId = positiveInteger(req.params.id, 'id');
      await assertConversationAccess(req, conversationId);
      return next();
    },
    handleMediaUpload,
    async (req: Request, res: Response) => {
      const conversationId = positiveInteger(req.params.id, 'id');
      if (!whatsappClient.accessToken || !whatsappClient.phoneNumberId || !whatsappClient.graphApiVersion) {
        return res.status(503).json({ error: 'WhatsApp sending is not configured.' });
      }
      const userId = req.authenticatedUser?.id_usuario;
      if (!userId) throw new AuthenticationError();

      const file = req.file;
      if (!file) {
        throw new RequestValidationError('Selecione um arquivo de imagem, vídeo ou áudio.');
      }

      const body = isRecord(req.body) ? req.body : {};
      const { mediaType, mimeType } = resolveMediaAttachmentType(file.mimetype, body.tipo);
      const caption = typeof body.legenda === 'string' ? body.legenda : null;

      try {
        const data = await messages.sendMedia({
          conversationId,
          userId,
          mediaType,
          fileBuffer: file.buffer,
          mimeType,
          filename: file.originalname || `${mediaType}`,
          caption,
        });
        return res.status(202).json({ data });
      } catch (error) {
        if (error instanceof MessageConversationNotFoundError) {
          return res.status(404).json({ error: 'Conversation not found.' });
        }
        if (error instanceof ContactBlockedError) {
          return res.status(409).json({ error: 'Este contato está bloqueado no WhatsApp Business.' });
        }
        if (error instanceof WhatsAppDeliveryError) {
          return res.status(502).json({ error: 'WhatsApp provider rejected the media message.' });
        }
        const details = errorInfo(error);
        if (details.status === 400) return res.status(400).json({ error: details.message });
        logger.error('WhatsApp media message processing failed.', { code: details.code || 'INTERNAL_ERROR' });
        return res.status(500).json({ error: 'Failed to send media message.' });
      }
    },
  );

  app.get('/api/mensagens/:id/midia', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const message = await messages.getMessage(id);
    if (!message) return res.status(404).json({ error: 'Message not found.' });
    await assertConversationAccess(req, message.FK_CONVERSA_id_conversa);

    if (!message.referencia_midia) {
      return res.status(404).json({ error: 'Message has no media attachment.' });
    }
    if (!whatsappClient.accessToken || !whatsappClient.graphApiVersion) {
      return res.status(503).json({ error: 'WhatsApp media download is not configured.' });
    }

    try {
      const { buffer, mimeType } = await whatsappClient.downloadMedia(message.referencia_midia);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(buffer);
    } catch (error) {
        const details = isRecord(error) ? error : {};
        const statusCode = typeof details.statusCode === 'number' ? details.statusCode : null;
        if (details.stage === 'metadata' && (statusCode === 400 || statusCode === 404 || statusCode === 410)) {
          return res.status(404).json({ error: 'Media is no longer available on WhatsApp.' });
        }
        logger.error('WhatsApp media download failed.', {
          stage: typeof details.stage === 'string' ? details.stage : null,
          statusCode,
          providerCode: typeof details.providerCode === 'number' ? details.providerCode : null,
          providerSubcode: typeof details.providerSubcode === 'number' ? details.providerSubcode : null,
        });
        return res.status(502).json({ error: 'Failed to download media from WhatsApp.' });
      }
  });
  app.get('/api/mensagens/:id/status', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const message = await messages.getMessage(id);
    if (!message) return res.status(404).json({ error: 'Message not found.' });
    await assertConversationAccess(req, message.FK_CONVERSA_id_conversa);
    const data = await messages.getMessageStatus(id);
    if (!data) return res.status(404).json({ error: 'Message not found.' });
    return res.json({ data });
  });
  app.get('/api/mensagens/:id', async (req: Request, res: Response) => {
    const id = positiveInteger(req.params.id, 'id');
    const data = await messages.getMessage(id);
    if (!data) return res.status(404).json({ error: 'Message not found.' });
    await assertConversationAccess(req, data.FK_CONVERSA_id_conversa);
    return res.json({ data });
  });
  app.get('/api/conversas/:id/anotacoes', async (req: Request, res: Response) => {
    const conversationId = positiveInteger(req.params.id, 'id');
    const limit = positiveInteger(req.query.limit ?? 20, 'limit', 100);
    const page = positiveInteger(req.query.page ?? 1, 'page', 1000000);
    const data = await messages.listAnnotations(conversationId, page, limit);
    await assertConversationAccess(req, conversationId);
    if (!data) return res.status(404).json({ error: 'Conversation not found.' });
    return res.json(data);
  });
  app.post('/api/conversas/:id/anotacoes', async (req: Request, res: Response) => {
    const conversationId = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    await assertConversationAccess(req, conversationId);
    if (Object.keys(body).length !== 1 || typeof body.texto !== 'string'
      || !body.texto.trim() || [...body.texto.trim()].length > 255) {
      throw new RequestValidationError('texto é obrigatório e deve ter até 255 caracteres.');
    }
    const userId = req.authenticatedUser?.id_usuario;
    if (!userId) throw new AuthenticationError();
    const data = await messages.createAnnotation(conversationId, userId, body.texto.trim());
    if (!data) return res.status(404).json({ error: 'Conversation not found.' });
    return res.status(201).json({ data });
  });

  app.post('/api/mensagens/enviar', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const body = isRecord(req.body) ? req.body : {};
    const { telefone, tipo, conteudo } = body;
    if (Object.keys(body).some((key) => !['telefone', 'tipo', 'conteudo'].includes(key))
      || !e164(telefone)
      || tipo !== 'text'
      || typeof conteudo !== 'string'
      || !conteudo.trim()
      || [...conteudo.trim()].length > 2048) {
      return res.status(400).json({ error: 'Provide an E.164 phone, type "text", and non-empty text up to 2048 characters.' });
    }
    if (!whatsappClient.accessToken || !whatsappClient.phoneNumberId || !whatsappClient.graphApiVersion) {
      return res.status(503).json({ error: 'WhatsApp sending is not configured.' });
    }
    const userId = req.authenticatedUser?.id_usuario;
    if (!userId) throw new AuthenticationError();
    const sender = req.authenticatedUser;
    if (!sender) throw new AuthenticationError();
    if (sender.perfil === 'atendente') {
      const { conversation } = await conversations.createConversation(telefone);
      if (!(await conversations.claimConversation(conversation.id_conversa, sender.id_usuario))) {
        return res.status(409).json({ error: 'Esta conversa já está atribuída a outro atendente.' });
      }
    }
    try {
      const data = await messages.sendText({ phone: telefone, text: conteudo.trim(), userId });
      try {
        const isBusinessHours = await isCurrentlyBusinessHours();
        await assignByRotation(db, data.FK_ATENDIMENTO_id_atendimento, { isBusinessHours });
      } catch (error) {
        logger.error('Automatic assignment failed.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
      }
      return res.status(202).json({ data });
    } catch (error) {
      if (error instanceof ContactBlockedError) {
        return res.status(409).json({ error: 'Este contato está bloqueado no WhatsApp Business.' });
      }
      if (error instanceof WhatsAppDeliveryError) {
        return res.status(502).json({ error: 'WhatsApp provider rejected the message.' });
      }
      logger.error('WhatsApp message processing failed.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
      return res.status(500).json({ error: 'Failed to send message.' });
    }
  });

  function mapMetaBlockError(error: MetaBlockUsersError): { status: number; code: string; error: string } {
    switch (error.effectiveCode) {
      case 131047:
        return {
          status: 409,
          code: 'REENGAGEMENT_REQUIRED_24H',
          error: 'Só é possível bloquear no WhatsApp contatos que enviaram mensagem nas últimas 24 horas (regra da Meta).',
        };
      case 131021:
        return {
          status: 409,
          code: 'SELF_BLOCK_NOT_ALLOWED',
          error: 'Não é possível bloquear o próprio número da conta WhatsApp Business.',
        };
      case 139101:
        return {
          status: 409,
          code: 'BLOCKLIST_LIMIT_REACHED',
          error: 'O limite de 64.000 contatos bloqueados da conta WhatsApp Business foi atingido.',
        };
      case 139102:
        return {
          status: 409,
          code: 'BLOCKLIST_CONCURRENT_UPDATE',
          error: 'Conflito de atualização simultânea na lista de bloqueio. Tente novamente.',
        };
      case 130429:
        return {
          status: 429,
          code: 'META_RATE_LIMIT',
          error: 'Limite de requisições da API Meta atingido. Aguarde alguns instantes e tente novamente.',
        };
      default:
        return {
          status: 502,
          code: 'META_BLOCK_FAILED',
          error: 'A API do WhatsApp/Meta recusou a operação de bloqueio no momento.',
        };
    }
  }

  app.post('/api/conversas/:id/bloquear', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const conversationId = positiveInteger(req.params.id, 'id');
    const body = isRecord(req.body) ? req.body : {};
    if (Object.keys(body).length > 0) {
      throw new RequestValidationError('O bloqueio da conversa não recebe campos no corpo da requisição.');
    }
    await assertConversationAccess(req, conversationId);
    const conversation = await conversations.getConversation(conversationId);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });

    if (!whatsappClient.isConfigured()) {
      return res.status(503).json({
        error: 'A integração com o WhatsApp/Meta não está configurada.',
        code: 'WHATSAPP_NOT_CONFIGURED',
      });
    }

    try {
      const metaResult = await whatsappClient.blockUsers([{ user: conversation.telefone }]);
      const waId = metaResult.addedUsers[0]?.wa_id ?? null;
      const note = waId
        ? `Denúncia registrada: contato bloqueado no WhatsApp Business (wa_id: ${waId}).`
        : 'Denúncia registrada: contato bloqueado no WhatsApp Business.';
      const state = await conversations.applyConversationBlockState(
        conversationId,
        req.authenticatedUser.id_usuario,
        true,
        note,
      );
      if (!state) return res.status(404).json({ error: 'Conversation not found.' });
      return res.status(200).json({
        data: {
          id_conversa: state.id_conversa,
          telefone: state.telefone,
          wa_id: waId,
          bloqueado: true,
          atendimento_encerrado_id: state.atendimento_encerrado_id,
        },
      });
    } catch (error) {
      if (error instanceof MetaBlockUsersError) {
        logger.error('WhatsApp Block Users API rejected block request.', {
          httpStatus: error.statusCode,
          providerCode: error.providerCode,
          perUserCode: error.perUserCode,
        });
        const mapped = mapMetaBlockError(error);
        return res.status(mapped.status).json({ error: mapped.error, code: mapped.code });
      }
      logger.error('Failed to block WhatsApp user.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
      return res.status(500).json({ error: 'Failed to block user.' });
    }
  });

  app.delete('/api/conversas/:id/bloquear', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    if (req.authenticatedUser.perfil !== 'admin') throw new AuthorizationError();
    const conversationId = positiveInteger(req.params.id, 'id');
    const conversation = await conversations.getConversation(conversationId);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });

    if (!whatsappClient.isConfigured()) {
      return res.status(503).json({
        error: 'A integração com o WhatsApp/Meta não está configurada.',
        code: 'WHATSAPP_NOT_CONFIGURED',
      });
    }

    try {
      await whatsappClient.unblockUsers([{ user: conversation.telefone }]);
      const state = await conversations.applyConversationBlockState(
        conversationId,
        req.authenticatedUser.id_usuario,
        false,
        'Contato desbloqueado no WhatsApp Business pelo administrador.',
      );
      if (!state) return res.status(404).json({ error: 'Conversation not found.' });
      return res.status(204).end();
    } catch (error) {
      if (error instanceof MetaBlockUsersError) {
        logger.error('WhatsApp Block Users API rejected unblock request.', {
          httpStatus: error.statusCode,
          providerCode: error.providerCode,
          perUserCode: error.perUserCode,
        });
        const mapped = mapMetaBlockError(error);
        return res.status(mapped.status).json({ error: mapped.error, code: mapped.code });
      }
      logger.error('Failed to unblock WhatsApp user.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
      return res.status(500).json({ error: 'Failed to unblock user.' });
    }
  });

  app.get('/api/whatsapp/bloqueados', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') throw new AuthorizationError();
    const allowedQuery = new Set(['limit', 'after', 'before']);
    for (const key of Object.keys(req.query)) {
      if (!allowedQuery.has(key)) {
        throw new RequestValidationError('Parâmetros permitidos: limit, after, before.');
      }
    }
    const limit = req.query.limit !== undefined
      ? positiveInteger(req.query.limit, 'limit', 100)
      : 20;
    const after = req.query.after;
    const before = req.query.before;
    if (after !== undefined && (typeof after !== 'string' || !after.trim() || after.length > 512)) {
      throw new RequestValidationError('after inválido.');
    }
    if (before !== undefined && (typeof before !== 'string' || !before.trim() || before.length > 512)) {
      throw new RequestValidationError('before inválido.');
    }
    if (!whatsappClient.isConfigured()) {
      return res.status(503).json({
        error: 'A integração com o WhatsApp/Meta não está configurada.',
        code: 'WHATSAPP_NOT_CONFIGURED',
      });
    }
    try {
      const page = await whatsappClient.getBlockedUsers({
        limit,
        ...(typeof after === 'string' ? { after: after.trim() } : {}),
        ...(typeof before === 'string' ? { before: before.trim() } : {}),
      });
      return res.json(page);
    } catch (error) {
      if (error instanceof MetaBlockUsersError) {
        logger.error('WhatsApp Block Users API rejected list request.', {
          httpStatus: error.statusCode,
          providerCode: error.providerCode,
        });
        const mapped = mapMetaBlockError(error);
        return res.status(mapped.status).json({ error: mapped.error, code: mapped.code });
      }
      logger.error('Failed to list blocked WhatsApp users.', { code: errorInfo(error).code || 'INTERNAL_ERROR' });
      return res.status(500).json({ error: 'Failed to list blocked users.' });
    }
  });

  app.get('/api/conversas/:id/exportar/pdf', async (req: Request, res: Response) => {
    if (!req.authenticatedUser) throw new AuthenticationError();
    const conversationId = positiveInteger(req.params.id, 'id');
    const allowedQuery = new Set(['motivoFalhaBloqueio']);
    for (const key of Object.keys(req.query)) {
      if (!allowedQuery.has(key)) {
        throw new RequestValidationError('Parâmetro de consulta desconhecido.');
      }
    }
    const rawReason = req.query.motivoFalhaBloqueio;
    let blockAttemptNote: BlockAttemptStatusNote | undefined;
    if (rawReason !== undefined) {
      if (
        rawReason !== 'fora_janela_24h'
        && rawReason !== 'nao_configurado'
        && rawReason !== 'erro_meta'
      ) {
        throw new RequestValidationError('motivoFalhaBloqueio inválido.');
      }
      blockAttemptNote = rawReason;
    }

    await assertConversationAccess(req, conversationId);
    const pdf = await pdfExporter.generateConversationLegalPdf({
      conversationId,
      exportedBy: req.authenticatedUser,
      blockAttemptNote,
    });
    if (!pdf) return res.status(404).json({ error: 'Conversation not found.' });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    return res.status(200).send(pdf.buffer);
  });

   // Relatórios gerais do sistema (acesso exclusivo de administradores).
  app.get('/api/relatorios', async (req: Request, res: Response) => {
    if (req.authenticatedUser?.perfil !== 'admin') {
      throw new AuthorizationError();
    }

    const days = positiveInteger(req.query.dias ?? 30, 'dias', 90);
    const data = await reports.getReport(days);

    return res.json({ data });
  });

  app.use('/api', createAnalyticsRouter(db));
  app.use((_req: Request, res: Response) => res.status(404).json({ error: 'Route not found.' }));
  app.use((error: unknown, _req: Request, res: Response, _next: (error?: unknown) => void) => {
    const requestError = errorInfo(error);
    if (requestError.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (requestError.type === 'entity.too.large' || requestError.status === 413) {
      return res.status(413).json({ error: 'Request body too large.' });
    }
    if (requestError.status === 400) return res.status(400).json({ error: requestError.message });
    if (requestError.status === 401) return res.status(401).json({ error: 'Authentication required.' });
    if (requestError.status === 403) return res.status(403).json({ error: 'Insufficient permissions.' });
    if (requestError.status === 404) return res.status(404).json({ error: requestError.message });
    if (['ER_DUP_ENTRY', 'ER_ROW_IS_REFERENCED_2', 'ER_NO_REFERENCED_ROW_2'].includes(requestError.code ?? '')) {
      return res.status(409).json({ error: 'Database constraint conflict.' });
    }
    logger.error('Request failed', { code: requestError.code || 'INTERNAL_ERROR' });
    return res.status(500).json({ error: 'Internal server error.' });
  });
  return app;
}
