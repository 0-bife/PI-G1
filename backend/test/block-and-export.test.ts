import { once } from 'node:events';
import type { Server } from 'node:http';
import { SignJWT } from 'jose';
import { afterEach, expect, test, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { MetaBlockUsersError, WhatsAppClient } from '../src/whatsapp.js';

const jwtSecret = 'test-jwt-secret-with-at-least-thirty-two-bytes';
const servers = new Set<Server>();

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function portOf(server: Server): number {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server has no TCP address.');
  return address.port;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...servers].map((server) => new Promise((resolve) => {
    server.close(resolve);
  })));
  servers.clear();
});

interface HarnessOptions {
  perfil?: 'admin' | 'atendente';
  assignedToUser?: boolean;
  initialBlocked?: boolean;
  openAttendance?: boolean;
  whatsappConfigured?: boolean;
}

async function createBlockExportFixture(options: HarnessOptions = {}) {
  const perfil = options.perfil ?? 'atendente';
  const assignedToUser = options.assignedToUser ?? true;
  const state = {
    contact: {
      id_contato: 9,
      cadastrado_em: '2026-11-01',
      nome: 'João Suspeito',
      telefone: '+5511988887777',
      email: 'joao@example.com',
      bloqueado: options.initialBlocked ?? false,
    },
    conversation: {
      id_conversa: 42,
      criada_em: '2026-11-28',
    },
    attendance: {
      id_atendimento: 77,
      status: (options.openAttendance ?? true) ? 'open' : 'closed',
      iniciado_em: '2026-11-28 20:00:00',
      encerrado_em: (options.openAttendance ?? true) ? null : ('2026-11-28 20:30:00' as string | null),
      prazo_retorno: null,
    },
    annotations: [] as Array<{ id: number; texto: string; userId: number }>,
    messages: [
      {
        id_mensagem: 1,
        data_hora: '2026-11-28 20:01:00',
        conteudo: 'Mensagem suspeita com link malicioso',
        origem: 'contato',
        status: 'received',
        referencia_midia: null,
        tipo: 'text',
        id_externo: 'wamid.suspect-1',
        FK_USUARIO_id_usuario: null,
        nome_usuario: null,
      },
      {
        id_mensagem: 2,
        data_hora: '2026-11-28 20:02:00',
        conteudo: 'Comprovante falso em anexo 😀',
        origem: 'contato',
        status: 'received',
        referencia_midia: 'media-img-999',
        tipo: 'image',
        id_externo: 'wamid.suspect-2',
        FK_USUARIO_id_usuario: null,
        nome_usuario: null,
      },
    ],
  };

  const token = await new SignJWT({ jti: 'session-block-test' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject('5')
    .setIssuer('inablink-api')
    .setAudience('inablink-frontend')
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(new TextEncoder().encode(jwtSecret));

  const handleSql = async (rawSql: string, values: unknown[] = []) => {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    if (sql.includes('FROM AUTH_SESSAO')) {
      return [[{
        id_usuario: 5,
        nome: 'Operador Teste',
        email: 'operador@inablink.com',
        perfil,
        ativo: true,
      }], []];
    }

    // userCanAccessConversation
    if (sql.startsWith('SELECT 1 FROM ATENDIMENTO a JOIN ATRIBUICAO r')) {
      return [assignedToUser ? [{ 1: 1 }] : [], []];
    }

    // getConversation (conversationSelect)
    if (sql.includes('id_atendimento_aberto') && sql.includes('FROM CONVERSA v')) {
      if (Number(values[0]) !== state.conversation.id_conversa) return [[], []];
      const isOpen = state.attendance.encerrado_em === null;
      return [[{
        id_conversa: state.conversation.id_conversa,
        criada_em: state.conversation.criada_em,
        id_contato: state.contact.id_contato,
        telefone: state.contact.telefone,
        nome: state.contact.nome,
        email: state.contact.email,
        bloqueado: state.contact.bloqueado ? 1 : 0,
        id_atendimento_aberto: isOpen ? state.attendance.id_atendimento : null,
        status_atendimento: isOpen ? state.attendance.status : null,
        iniciado_em: isOpen ? state.attendance.iniciado_em : null,
        prazo_retorno: null,
        ultima_mensagem_em: '2026-11-28 20:02:00',
      }], []];
    }

    if (sql.includes('FROM ATRIBUICAO a JOIN USUARIO u')) {
      return [assignedToUser ? [{
        id_atribuicao: 10,
        iniciada_em: '2026-11-28 20:00:10',
        encerrada_em: null,
        FK_USUARIO_id_usuario: 5,
        nome: 'Operador Teste',
        email: 'operador@inablink.com',
        perfil,
        FK_ATENDIMENTO_id_atendimento: state.attendance.id_atendimento,
      }] : [], []];
    }

    // applyConversationBlockState
    if (sql.startsWith('SELECT v.id_conversa, c.id_contato, c.telefone FROM CONVERSA v')) {
      if (Number(values[0]) !== state.conversation.id_conversa) return [[], []];
      return [[{
        id_conversa: state.conversation.id_conversa,
        id_contato: state.contact.id_contato,
        telefone: state.contact.telefone,
      }], []];
    }

    if (sql.startsWith('UPDATE CONTATO SET bloqueado = ?')) {
      state.contact.bloqueado = Boolean(values[0]);
      return [{ affectedRows: 1 }, []];
    }

    if (sql.startsWith('SELECT id_atendimento FROM ATENDIMENTO WHERE FK_CONVERSA_id_conversa = ?')) {
      return [
        state.attendance.encerrado_em === null
          ? [{ id_atendimento: state.attendance.id_atendimento }]
          : [],
        [],
      ];
    }

    if (sql.startsWith("UPDATE ATENDIMENTO SET status = 'closed'")) {
      state.attendance.status = 'closed';
      state.attendance.encerrado_em = '2026-11-28 21:00:00';
      return [{ affectedRows: 1 }, []];
    }

    if (sql.startsWith('INSERT INTO ANOTACAO_INTERNA')) {
      const id = state.annotations.length + 1;
      state.annotations.push({
        id,
        texto: String(values[0]),
        userId: Number(values[2]),
      });
      return [{ insertId: id, affectedRows: 1 }, []];
    }

    // MessageService.sendText
    if (sql.startsWith('SELECT v.id_conversa, c.telefone, c.bloqueado FROM CONVERSA v')) {
      if (Number(values[0]) !== state.conversation.id_conversa) return [[], []];
      return [[{
        id_conversa: state.conversation.id_conversa,
        telefone: state.contact.telefone,
        bloqueado: state.contact.bloqueado ? 1 : 0,
      }], []];
    }
    if (sql.startsWith('INSERT INTO CONTATO')) return [{ insertId: state.contact.id_contato }, []];
    if (sql.startsWith('SELECT id_contato, bloqueado FROM CONTATO')) {
      return [[{
        id_contato: state.contact.id_contato,
        bloqueado: state.contact.bloqueado ? 1 : 0,
      }], []];
    }
    if (sql.startsWith('INSERT INTO CONVERSA')) return [{ insertId: state.conversation.id_conversa }, []];
    if (sql.startsWith('SELECT id_conversa FROM CONVERSA WHERE FK_CONTATO_id_contato')) {
      return [[{ id_conversa: state.conversation.id_conversa }], []];
    }

    // PdfExportService queries
    if (sql.includes('c.nome AS nome_contato') && sql.includes('FROM CONVERSA v')) {
      if (Number(values[0]) !== state.conversation.id_conversa) return [[], []];
      return [[{
        id_conversa: state.conversation.id_conversa,
        criada_em: state.conversation.criada_em,
        id_contato: state.contact.id_contato,
        cadastrado_em: state.contact.cadastrado_em,
        nome_contato: state.contact.nome,
        telefone: state.contact.telefone,
        email_contato: state.contact.email,
        bloqueado: state.contact.bloqueado ? 1 : 0,
      }], []];
    }

    if (sql.includes('FROM CONFIGURACAO WHERE id_configuracao = 1')) {
      return [[{
        nome_perfil: 'Empresa InAblink LTDA',
        email_contato: 'juridico@inablink.com',
        fuso_horario: 'America/Sao_Paulo',
        numero_conta: '+551130001000',
      }], []];
    }

    if (sql.includes('FROM MENSAGEM m') && sql.includes('ORDER BY m.data_hora ASC')) {
      return [state.messages, []];
    }

    if (sql.includes('FROM MENSAGEM_STATUS_HISTORICO')) {
      return [[
        { FK_MENSAGEM_id_mensagem: 1, status: 'received', ocorrido_em: '2026-11-28 20:01:00' },
        { FK_MENSAGEM_id_mensagem: 2, status: 'received', ocorrido_em: '2026-11-28 20:02:00' },
      ], []];
    }

    if (sql.includes('FROM ATENDIMENTO WHERE FK_CONVERSA_id_conversa = ? ORDER BY iniciado_em ASC')) {
      return [[state.attendance], []];
    }

    throw new Error(`Unexpected SQL in block-and-export test: ${sql}`);
  };

  const db = {
    execute: handleSql,
    getConnection: async () => ({
      execute: handleSql,
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
    }),
  };

  const configured = options.whatsappConfigured ?? true;
  const client = new WhatsAppClient(
    configured
      ? {
        WHATSAPP_ACCESS_TOKEN: 'meta-secret-token',
        WHATSAPP_PHONE_NUMBER_ID: '106540352242922',
        WHATSAPP_API_VERSION: 'v27.0',
      }
      : {},
  );

  const blockUsersMock = vi.fn().mockResolvedValue({
    addedUsers: [{ input: '+5511988887777', wa_id: '5511988887777' }],
    removedUsers: [],
    failedUsers: [],
  });
  const unblockUsersMock = vi.fn().mockResolvedValue({
    addedUsers: [],
    removedUsers: [{ input: '+5511988887777', wa_id: '5511988887777' }],
    failedUsers: [],
  });
  const getBlockedUsersMock = vi.fn().mockResolvedValue({
    data: [{ messaging_product: 'whatsapp', wa_id: '5511988887777' }],
  });
  const downloadMediaMock = vi.fn().mockResolvedValue({
    buffer: ONE_PIXEL_PNG,
    mimeType: 'image/png',
  });
  const sendTextMock = vi.fn().mockResolvedValue('wamid.should-not-send');

  client.blockUsers = blockUsersMock;
  client.unblockUsers = unblockUsersMock;
  client.getBlockedUsers = getBlockedUsersMock;
  client.downloadMedia = downloadMediaMock;
  client.sendTextMessage = sendTextMock;

  const logger = { error: vi.fn(), warn: vi.fn() };
  const server = createApp(
    db as unknown as Pool,
    logger,
    client,
    { JWT_SECRET: jwtSecret },
  ).listen(0, '127.0.0.1');
  servers.add(server);
  await once(server, 'listening');

  const request = (path: string, init: RequestInit = {}) => fetch(
    `http://127.0.0.1:${portOf(server)}${path}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    },
  );

  return {
    state,
    logger,
    request,
    blockUsersMock,
    unblockUsersMock,
    getBlockedUsersMock,
    downloadMediaMock,
    sendTextMock,
  };
}

test('POST /api/conversas/:id/bloquear blocks sender via Meta, updates CONTATO.bloqueado, closes attendance and creates internal note', async () => {
  const { request, state, blockUsersMock } = await createBlockExportFixture({
    perfil: 'atendente',
    assignedToUser: true,
    openAttendance: true,
  });

  const response = await request('/api/conversas/42/bloquear', { method: 'POST' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    data: {
      id_conversa: 42,
      telefone: '+5511988887777',
      wa_id: '5511988887777',
      bloqueado: true,
      atendimento_encerrado_id: 77,
    },
  });

  expect(blockUsersMock).toHaveBeenCalledWith([{ user: '+5511988887777' }]);
  expect(state.contact.bloqueado).toBe(true);
  expect(state.attendance.status).toBe('closed');
  expect(state.attendance.encerrado_em).not.toBeNull();
  expect(state.annotations).toHaveLength(1);
  expect(state.annotations[0]).toMatchObject({
    userId: 5,
  });
  expect(state.annotations[0].texto).toContain('wa_id: 5511988887777');
});

test('POST /api/conversas/:id/bloquear maps Meta 131047 (24h window) to 409 REENGAGEMENT_REQUIRED_24H without marking contact blocked', async () => {
  const { request, state, blockUsersMock, logger } = await createBlockExportFixture();
  blockUsersMock.mockRejectedValueOnce(
    new MetaBlockUsersError('Meta error', {
      statusCode: 400,
      providerCode: 139100,
      perUserCode: 131047,
    }),
  );

  const response = await request('/api/conversas/42/bloquear', { method: 'POST' });
  expect(response.status).toBe(409);
  const body = await response.json() as { error: string; code: string };
  expect(body.code).toBe('REENGAGEMENT_REQUIRED_24H');
  expect(body.error).toMatch(/24 horas/);
  expect(state.contact.bloqueado).toBe(false);
  expect(logger.error).toHaveBeenCalledWith('WhatsApp Block Users API rejected block request.', {
    httpStatus: 400,
    providerCode: 139100,
    perUserCode: 131047,
  });
});

test('sending messages to a contact with CONTATO.bloqueado = TRUE returns 409 without calling Meta', async () => {
  const { request, sendTextMock } = await createBlockExportFixture({
    perfil: 'admin',
    initialBlocked: true,
  });

  const convSend = await request('/api/conversas/42/mensagens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tipo: 'text', conteudo: 'Tentativa de envio' }),
  });
  expect(convSend.status).toBe(409);
  expect(sendTextMock).not.toHaveBeenCalled();

  const directSend = await request('/api/mensagens/enviar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      telefone: '+5511988887777',
      tipo: 'text',
      conteudo: 'Tentativa direta',
    }),
  });
  expect(directSend.status).toBe(409);
  expect(sendTextMock).not.toHaveBeenCalled();
});

test('admin can unblock contact and list blocked users; attendant is forbidden from unblocking/listing', async () => {
  const attendant = await createBlockExportFixture({ perfil: 'atendente', initialBlocked: true });
  expect((await attendant.request('/api/conversas/42/bloquear', { method: 'DELETE' })).status).toBe(403);
  expect((await attendant.request('/api/whatsapp/bloqueados')).status).toBe(403);

  const admin = await createBlockExportFixture({ perfil: 'admin', initialBlocked: true });
  const unblockRes = await admin.request('/api/conversas/42/bloquear', { method: 'DELETE' });
  expect(unblockRes.status).toBe(204);
  expect(admin.unblockUsersMock).toHaveBeenCalledWith([{ user: '+5511988887777' }]);
  expect(admin.state.contact.bloqueado).toBe(false);

  const listRes = await admin.request('/api/whatsapp/bloqueados?limit=15');
  expect(listRes.status).toBe(200);
  expect(admin.getBlockedUsersMock).toHaveBeenCalledWith({ limit: 15 });
});

test('unassigned attendant cannot block or export PDF of another conversation', async () => {
  const { request, blockUsersMock, downloadMediaMock } = await createBlockExportFixture({
    perfil: 'atendente',
    assignedToUser: false,
  });

  expect((await request('/api/conversas/42/bloquear', { method: 'POST' })).status).toBe(404);
  expect((await request('/api/conversas/42/exportar/pdf')).status).toBe(404);
  expect(blockUsersMock).not.toHaveBeenCalled();
  expect(downloadMediaMock).not.toHaveBeenCalled();
});

test('GET /api/conversas/:id/exportar/pdf generates a valid PDF binary with embedded PNG image and attachment filename', async () => {
  const { request, downloadMediaMock } = await createBlockExportFixture({
    perfil: 'atendente',
    assignedToUser: true,
    initialBlocked: true,
  });

  const response = await request('/api/conversas/42/exportar/pdf');
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/pdf');
  expect(response.headers.get('content-disposition')).toMatch(
    /^attachment; filename="denuncia-conversa-42-5511988887777-\d{4}-\d{2}-\d{2}\.pdf"$/,
  );
  expect(downloadMediaMock).toHaveBeenCalledWith('media-img-999');

  const pdfBytes = Buffer.from(await response.arrayBuffer());
  expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(pdfBytes.length).toBeGreaterThan(1500);
  // Verifica que o objeto de imagem XObject foi incorporado no PDF pelo PDFKit
  expect(pdfBytes.toString('latin1')).toContain('/Subtype /Image');
});
