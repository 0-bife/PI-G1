import { createHash } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import type { Pool } from 'mysql2/promise';
import PDFDocument from 'pdfkit';
import type { WhatsAppClient } from './whatsapp.js';

export interface ResolvedMediaAttachment {
  buffer: Buffer;
  mimeType: string;
  sha256?: string;
}

export type MediaResolver = (
  reference: string,
  messageType: string,
) => Promise<ResolvedMediaAttachment | null>;

export interface ExportOperator {
  id_usuario: number;
  nome: string;
  email: string;
  perfil: string;
}

export type BlockAttemptStatusNote =
  | 'fora_janela_24h'
  | 'nao_configurado'
  | 'erro_meta';

export interface GenerateLegalPdfInput {
  conversationId: number;
  exportedBy: ExportOperator;
  blockAttemptNote?: BlockAttemptStatusNote;
}

export interface GeneratedLegalPdf {
  buffer: Buffer;
  filename: string;
  integrityHash: string;
}

interface ConversationExportHeaderRow extends RowDataPacket {
  id_conversa: number;
  criada_em: string;
  id_contato: number;
  cadastrado_em: string;
  nome_contato: string | null;
  telefone: string;
  email_contato: string | null;
  bloqueado: number | boolean;
}

interface MessageExportRow extends RowDataPacket {
  id_mensagem: number;
  data_hora: string;
  conteudo: string | null;
  origem: string;
  status: string;
  referencia_midia: string | null;
  tipo: string;
  id_externo: string | null;
  FK_USUARIO_id_usuario: number | null;
  nome_usuario: string | null;
}

interface StatusHistoryExportRow extends RowDataPacket {
  FK_MENSAGEM_id_mensagem: number;
  status: string;
  ocorrido_em: string;
}

interface AttendanceExportRow extends RowDataPacket {
  id_atendimento: number;
  status: string;
  iniciado_em: string;
  encerrado_em: string | null;
}

interface ConfigExportRow extends RowDataPacket {
  nome_perfil: string;
  email_contato: string;
  fuso_horario: string;
  numero_conta: string | null;
}

const WIN1252_EXTRA_CHARS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6,
  0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c,
  0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
  0x0153, 0x017e, 0x0178,
]);

/**
 * Garante que qualquer string renderizada nas fontes padrão do PDF (WinAnsiEncoding)
 * preserve 100% dos acentos do português e represente caracteres fora do conjunto
 * (como emojis) como [U+XXXX] de forma legível, sem corromper glifos.
 */
export function toPdfSafeText(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      ch === '\n'
      || ch === '\r'
      || ch === '\t'
      || (code >= 0x20 && code <= 0x7e)
      || (code >= 0xa0 && code <= 0xff)
      || WIN1252_EXTRA_CHARS.has(code)
    ) {
      out += ch;
    } else if (code > 0x1f) {
      out += `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`;
    }
  }
  return out;
}

function parseUtcDate(raw: string | Date): Date | null {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(`${trimmed}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const d = new Date(`${trimmed.replace(' ', 'T')}Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDualTimestamp(raw: string | Date | null, timeZone: string): string {
  if (!raw) return 'Nao informado';
  const date = parseUtcDate(raw);
  if (!date) return String(raw);
  const utcIso = date.toISOString();
  let localFormatted: string;
  try {
    localFormatted = new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(date);
  } catch {
    localFormatted = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(date);
  }
  return `${localFormatted} (${utcIso})`;
}

function describeOrigin(row: MessageExportRow, contactPhone: string): string {
  if (row.origem === 'contato') {
    return `Remetente / Contato (${contactPhone})`;
  }
  if (row.origem === 'chatbot') {
    return 'Sistema (Mensagem Automatica)';
  }
  return row.nome_usuario
    ? `Atendente (${row.nome_usuario} - ID #${row.FK_USUARIO_id_usuario ?? 'N/A'})`
    : 'Equipe da Empresa';
}

function describeBlockAttemptNote(note?: BlockAttemptStatusNote): string | null {
  if (note === 'fora_janela_24h') {
    return 'Tentativa de bloqueio na API Meta recusada: o remetente nao enviou mensagem nas ultimas 24h (codigo Meta 131047).';
  }
  if (note === 'nao_configurado') {
    return 'Tentativa de bloqueio na API Meta nao executada: credenciais do WhatsApp Business ausentes no ambiente.';
  }
  if (note === 'erro_meta') {
    return 'Tentativa de bloqueio na API Meta indisponivel ou recusada no momento da emissao.';
  }
  return null;
}

function parseInlineDataImage(reference: string): ResolvedMediaAttachment | null {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]+)$/i.exec(reference.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) return null;
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return { buffer, mimeType, sha256 };
}

const MAX_PDF_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export function createDefaultMediaResolver(whatsappClient?: WhatsAppClient): MediaResolver {
  return async (reference: string, messageType: string) => {
    if (!reference) return null;
    const inline = parseInlineDataImage(reference);
    if (inline) return inline;
    if (messageType === 'image' && whatsappClient) {
      try {
        const downloaded = await whatsappClient.downloadMedia(reference);
        if (!downloaded || !downloaded.buffer.byteLength || downloaded.buffer.byteLength > MAX_PDF_IMAGE_BYTES) {
          return null;
        }
        const mimeType = downloaded.mimeType.split(';')[0].trim().toLowerCase();
        if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') {
          return null;
        }
        return {
          buffer: downloaded.buffer,
          mimeType,
          ...(downloaded.sha256 ? { sha256: downloaded.sha256 } : {}),
        };
      } catch {
        return null;
      }
    }
    return null;
  };
}

export class PdfExportService {
  private readonly mediaResolver: MediaResolver;

  constructor(
    private readonly db: Pool,
    private readonly configuredAccountNumber: string | null = null,
    whatsappClient?: WhatsAppClient,
    mediaResolver?: MediaResolver,
    private readonly nowProvider: () => Date = () => new Date(),
  ) {
    this.mediaResolver = mediaResolver ?? createDefaultMediaResolver(whatsappClient);
  }

  async generateConversationLegalPdf(input: GenerateLegalPdfInput): Promise<GeneratedLegalPdf | null> {
    const [convRows] = await this.db.execute<ConversationExportHeaderRow[]>(
      `SELECT v.id_conversa, v.criada_em,
              c.id_contato, c.cadastrado_em, c.nome AS nome_contato,
              c.telefone, c.email AS email_contato, c.bloqueado
       FROM CONVERSA v
       JOIN CONTATO c ON c.id_contato = v.FK_CONTATO_id_contato
       WHERE v.id_conversa = ?
       LIMIT 1`,
      [input.conversationId],
    );
    const header = convRows[0];
    if (!header) return null;

    let accountConfig: {
      nome_perfil: string;
      email_contato: string;
      fuso_horario: string;
      numero_conta: string | null;
    } = {
      nome_perfil: '',
      email_contato: '',
      fuso_horario: 'America/Sao_Paulo',
      numero_conta: this.configuredAccountNumber,
    };

    try {
      const [cfgRows] = await this.db.execute<ConfigExportRow[]>(
        `SELECT nome_perfil, email_contato, fuso_horario, numero_conta
         FROM CONFIGURACAO WHERE id_configuracao = 1 LIMIT 1`,
      );
      if (cfgRows[0]) {
        accountConfig = {
          nome_perfil: cfgRows[0].nome_perfil || '',
          email_contato: cfgRows[0].email_contato || '',
          fuso_horario: cfgRows[0].fuso_horario || 'America/Sao_Paulo',
          numero_conta: cfgRows[0].numero_conta || this.configuredAccountNumber,
        };
      }
    } catch {
      // Caso a tabela CONFIGURACAO não esteja populada, segue com valores padrão.
    }

    const [messages] = await this.db.execute<MessageExportRow[]>(
      `SELECT m.id_mensagem, m.data_hora, m.conteudo, m.origem, m.status,
              m.referencia_midia, m.tipo, m.id_externo,
              m.FK_USUARIO_id_usuario, u.nome AS nome_usuario
       FROM MENSAGEM m
       LEFT JOIN USUARIO u ON u.id_usuario = m.FK_USUARIO_id_usuario
       WHERE m.FK_CONVERSA_id_conversa = ?
       ORDER BY m.data_hora ASC, m.id_mensagem ASC`,
      [input.conversationId],
    );

    const statusByMessage = new Map<number, Array<{ status: string; ocorrido_em: string }>>();
    if (messages.length > 0) {
      const ids = messages.map((m) => m.id_mensagem);
      try {
        const [historyRows] = await this.db.execute<StatusHistoryExportRow[]>(
          `SELECT FK_MENSAGEM_id_mensagem, status, ocorrido_em
           FROM MENSAGEM_STATUS_HISTORICO
           WHERE FK_MENSAGEM_id_mensagem IN (${ids.map(() => '?').join(', ')})
           ORDER BY ocorrido_em ASC, id_historico ASC`,
          ids,
        );
        for (const h of historyRows) {
          const list = statusByMessage.get(Number(h.FK_MENSAGEM_id_mensagem)) ?? [];
          list.push({ status: String(h.status), ocorrido_em: String(h.ocorrido_em) });
          statusByMessage.set(Number(h.FK_MENSAGEM_id_mensagem), list);
        }
      } catch {
        // Segue sem histórico detalhado caso indisponível em ambiente parcial.
      }
    }

    let attendances: AttendanceExportRow[] = [];
    try {
      const [attRows] = await this.db.execute<AttendanceExportRow[]>(
        `SELECT id_atendimento, status, iniciado_em, encerrado_em
         FROM ATENDIMENTO
         WHERE FK_CONVERSA_id_conversa = ?
         ORDER BY iniciado_em ASC, id_atendimento ASC`,
        [input.conversationId],
      );
      attendances = attRows;
    } catch {
      attendances = [];
    }

    const resolvedImages = new Map<number, { buffer: Buffer; mimeType: string; sha256: string }>();
    for (const msg of messages) {
      if (msg.referencia_midia) {
        const resolved = await this.mediaResolver(msg.referencia_midia, msg.tipo).catch(() => null);
        if (resolved && resolved.buffer.length > 0) {
          const computedSha256 = resolved.sha256
            || createHash('sha256').update(resolved.buffer).digest('hex');
          resolvedImages.set(msg.id_mensagem, {
            buffer: resolved.buffer,
            mimeType: resolved.mimeType,
            sha256: computedSha256,
          });
        }
      }
    }

    const generatedAt = this.nowProvider();
    const isBlocked = Boolean(header.bloqueado);

    const canonicalPayload = {
      schemaVersion: '1.0',
      generatedAtUtc: generatedAt.toISOString(),
      exportedBy: {
        id_usuario: input.exportedBy.id_usuario,
        nome: input.exportedBy.nome,
        email: input.exportedBy.email,
        perfil: input.exportedBy.perfil,
      },
      businessAccount: {
        nome_perfil: accountConfig.nome_perfil || null,
        numero_conta: accountConfig.numero_conta || null,
        fuso_horario: accountConfig.fuso_horario,
      },
      conversation: {
        id_conversa: header.id_conversa,
        criada_em: header.criada_em,
        contato: {
          id_contato: header.id_contato,
          telefone: header.telefone,
          nome: header.nome_contato,
          email: header.email_contato,
          bloqueado: isBlocked,
        },
      },
      attendances: attendances.map((a) => ({
        id_atendimento: a.id_atendimento,
        status: a.status,
        iniciado_em: a.iniciado_em,
        encerrado_em: a.encerrado_em,
      })),
      messages: messages.map((m) => ({
        id_mensagem: m.id_mensagem,
        id_externo: m.id_externo,
        data_hora: m.data_hora,
        origem: m.origem,
        FK_USUARIO_id_usuario: m.FK_USUARIO_id_usuario,
        tipo: m.tipo,
        status: m.status,
        conteudo: m.conteudo,
        referencia_midia: m.referencia_midia,
        midia_sha256: resolvedImages.get(m.id_mensagem)?.sha256 ?? null,
        historico_status: statusByMessage.get(m.id_mensagem) ?? [],
      })),
    };

    const integrityHash = createHash('sha256')
      .update(JSON.stringify(canonicalPayload), 'utf8')
      .digest('hex');

    const buffer = await this.renderPdfDocument({
      header,
      isBlocked,
      accountConfig,
      messages,
      statusByMessage,
      attendances,
      resolvedImages,
      exportedBy: input.exportedBy,
      generatedAt,
      integrityHash,
      blockAttemptNote: input.blockAttemptNote,
    });

    const cleanPhone = header.telefone.replace(/[^\d+]/g, '').replace(/^\+/, '');
    const dateSlug = generatedAt.toISOString().slice(0, 10);
    const filename = `denuncia-conversa-${header.id_conversa}-${cleanPhone}-${dateSlug}.pdf`;

    return { buffer, filename, integrityHash };
  }

  private renderPdfDocument(params: {
    header: ConversationExportHeaderRow;
    isBlocked: boolean;
    accountConfig: {
      nome_perfil: string;
      email_contato: string;
      fuso_horario: string;
      numero_conta: string | null;
    };
    messages: MessageExportRow[];
    statusByMessage: Map<number, Array<{ status: string; ocorrido_em: string }>>;
    attendances: AttendanceExportRow[];
    resolvedImages: Map<number, { buffer: Buffer; mimeType: string; sha256: string }>;
    exportedBy: ExportOperator;
    generatedAt: Date;
    integrityHash: string;
    blockAttemptNote?: BlockAttemptStatusNote;
  }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const margin = 48;
      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: margin, bottom: 56, left: margin, right: margin },
        bufferPages: true,
        info: {
          Title: `Relatorio Legal Conversa #${params.header.id_conversa} - InAblink`,
          Author: 'InAblink Plataforma de Atendimento WhatsApp Business',
          Subject: `Exportacao probatoria da conversa com ${params.header.telefone}`,
          CreationDate: params.generatedAt,
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      doc.on('error', reject);
      doc.on('end', () => resolve(Buffer.concat(chunks)));

      const contentWidth = doc.page.width - margin * 2;
      const pageBottomLimit = () => doc.page.height - 64;
      const tz = params.accountConfig.fuso_horario;

      const ensureSpace = (neededHeight: number) => {
        if (doc.y + neededHeight > pageBottomLimit()) {
          doc.addPage();
        }
      };

      // Cabeçalho Institucional
      doc
        .rect(margin, margin, contentWidth, 58)
        .fill('#1F2A44');

      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(13)
        .text(
          'RELATORIO TECNICO DE CONVERSA PARA FINS LEGAIS',
          margin + 16,
          margin + 14,
          { width: contentWidth - 32 },
        );

      doc
        .fillColor('#D6DFEE')
        .font('Helvetica')
        .fontSize(9)
        .text(
          toPdfSafeText(
            `InAblink · Canal Oficial WhatsApp Business API (Meta) · Conversa #${params.header.id_conversa}`,
          ),
          margin + 16,
          margin + 34,
          { width: contentWidth - 32 },
        );

      doc.y = margin + 72;

      // Seção 1: Metadados da Extração, Conta Empresarial e Contato Remetente
      const drawKeyValueSection = (title: string, rows: Array<[string, string]>) => {
        ensureSpace(26 + rows.length * 15);
        doc
          .fillColor('#1F2A44')
          .font('Helvetica-Bold')
          .fontSize(10.5)
          .text(toPdfSafeText(title), margin, doc.y);
        doc.moveDown(0.25);

        const lineY = doc.y;
        doc
          .moveTo(margin, lineY)
          .lineTo(margin + contentWidth, lineY)
          .strokeColor('#D2CEBF')
          .lineWidth(0.8)
          .stroke();
        doc.y = lineY + 6;

        for (const [label, val] of rows) {
          ensureSpace(16);
          doc
            .font('Helvetica-Bold')
            .fontSize(9)
            .fillColor('#3B4252')
            .text(toPdfSafeText(`${label}: `), margin, doc.y, { continued: true, width: contentWidth });
          doc
            .font('Helvetica')
            .fillColor('#1E1E1E')
            .text(toPdfSafeText(val), { width: contentWidth });
        }
        doc.moveDown(0.7);
      };

      drawKeyValueSection('1. IDENTIFICACAO DA EXTRACAO E CONTA EMPRESARIAL', [
        ['Data/Hora da Emissao', formatDualTimestamp(params.generatedAt, tz)],
        ['Fuso Horario de Referencia', tz],
        [
          'Emitido por (Operador Autenticado)',
          `${params.exportedBy.nome} (${params.exportedBy.email}) · Perfil: ${params.exportedBy.perfil} · ID #${params.exportedBy.id_usuario}`,
        ],
        [
          'Conta WhatsApp Business',
          `${params.accountConfig.nome_perfil || 'Nao informado'} · Numero: ${params.accountConfig.numero_conta || 'Nao informado'}`,
        ],
      ]);

      const blockStatusText = params.isBlocked
        ? 'BLOQUEADO (contato bloqueado no WhatsApp Business via API Meta e registrado no sistema)'
        : 'NAO BLOQUEADO no registro do banco no instante da extracao';

      const contactRows: Array<[string, string]> = [
        ['ID da Conversa / Data de Criacao', `#${params.header.id_conversa} · Criada em ${params.header.criada_em}`],
        ['ID Interno do Contato', `#${params.header.id_contato} · Cadastrado em ${params.header.cadastrado_em}`],
        ['Telefone do Remetente (E.164)', params.header.telefone],
        ['Nome Registrado no Perfil', params.header.nome_contato || 'Nao informado'],
        ['E-mail Registrado', params.header.email_contato || 'Nao informado'],
        ['Status de Bloqueio (CONTATO.bloqueado)', blockStatusText],
      ];
      const attemptNoteText = describeBlockAttemptNote(params.blockAttemptNote);
      if (attemptNoteText) {
        contactRows.push(['Observacao da Operacao de Bloqueio', attemptNoteText]);
      }

      drawKeyValueSection('2. QUALIFICACAO DO REMETENTE E DA CONVERSA', contactRows);

      if (params.attendances.length > 0) {
        drawKeyValueSection(
          '3. CICLOS DE ATENDIMENTO VINCULADOS',
          params.attendances.map((att) => [
            `Atendimento #${att.id_atendimento}`,
            `Status: ${att.status} · Inicio: ${formatDualTimestamp(att.iniciado_em, tz)} · Encerramento: ${att.encerrado_em ? formatDualTimestamp(att.encerrado_em, tz) : 'Em aberto'}`,
          ]),
        );
      }

      // Seção de Mensagens
      ensureSpace(36);
      doc
        .fillColor('#1F2A44')
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .text(
          toPdfSafeText(`4. TRANSCRICAO CRONOLOGICA INTEGRAL DAS MENSAGENS (${params.messages.length} REGISTRO(S))`),
          margin,
          doc.y,
        );
      doc.moveDown(0.25);
      const sepY = doc.y;
      doc
        .moveTo(margin, sepY)
        .lineTo(margin + contentWidth, sepY)
        .strokeColor('#D2CEBF')
        .lineWidth(0.8)
        .stroke();
      doc.y = sepY + 8;

      if (params.messages.length === 0) {
        doc
          .font('Helvetica-Oblique')
          .fontSize(9.5)
          .fillColor('#666666')
          .text('Nenhuma mensagem registrada nesta conversa ate o momento da emissao.', margin, doc.y);
        doc.moveDown(1);
      }

      params.messages.forEach((msg, index) => {
        const seq = String(index + 1).padStart(4, '0');
        const historyList = params.statusByMessage.get(msg.id_mensagem) ?? [];
        const historySummary = historyList.length
          ? historyList.map((h) => `${h.status} (${h.ocorrido_em})`).join(' -> ')
          : msg.status;

        const metaHeader = `#${seq} [ID Local: ${msg.id_mensagem}] · ${formatDualTimestamp(msg.data_hora, tz)}`;
        const originLine = `Autor/Origem: ${describeOrigin(msg, params.header.telefone)} · Tipo: ${msg.tipo} · Status: ${msg.status}`;
        const externalLine = `ID Oficial Meta (wamid): ${msg.id_externo || 'N/A'} · Trilha de Status: ${historySummary}`;
        const bodyText = msg.conteudo && msg.conteudo.trim().length > 0
          ? msg.conteudo
          : `[Sem texto — mensagem do tipo "${msg.tipo}"]`;

        const resolvedImage = params.resolvedImages.get(msg.id_mensagem);

        // Estima altura necessária para evitar quebrar cabeçalho e texto da mensagem no fim da página
        const bodyHeightEstimate = doc
          .font('Helvetica')
          .fontSize(9.5)
          .heightOfString(toPdfSafeText(bodyText), { width: contentWidth - 20 });
        ensureSpace(Math.min(180, 56 + bodyHeightEstimate));

        const cardTop = doc.y;
        const accentColor = msg.origem === 'contato'
          ? '#B42318'
          : msg.origem === 'chatbot'
            ? '#6E7FA9'
            : '#2B5B84';

        doc
          .moveTo(margin + 2, cardTop)
          .lineTo(margin + 2, cardTop + 12)
          .strokeColor(accentColor)
          .lineWidth(3)
          .stroke();

        doc
          .font('Helvetica-Bold')
          .fontSize(8.8)
          .fillColor('#1F2A44')
          .text(toPdfSafeText(metaHeader), margin + 10, cardTop, { width: contentWidth - 12 });

        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor('#4A5568')
          .text(toPdfSafeText(originLine), margin + 10, doc.y + 1, { width: contentWidth - 12 })
          .text(toPdfSafeText(externalLine), margin + 10, doc.y + 1, { width: contentWidth - 12 });

        doc.moveDown(0.25);
        doc
          .font('Helvetica')
          .fontSize(9.5)
          .fillColor('#111111')
          .text(toPdfSafeText(bodyText), margin + 10, doc.y, {
            width: contentWidth - 14,
            lineGap: 1.5,
          });

        // Suporte a inclusão de imagens (atuais via referencia_midia / futuras mídias)
        if (resolvedImage) {
          ensureSpace(205);
          const imgTop = doc.y + 6;
          let renderedImage = false;
          try {
            doc.image(resolvedImage.buffer, margin + 10, imgTop, {
              fit: [260, 175],
            });
            renderedImage = true;
            doc.y = imgTop + 180;
          } catch {
            renderedImage = false;
          }
          doc
            .font('Helvetica-Oblique')
            .fontSize(7.8)
            .fillColor('#3B4252')
            .text(
              toPdfSafeText(
                renderedImage
                  ? `[Imagem anexada no relatorio · MIME: ${resolvedImage.mimeType} · Ref. Midia: ${msg.referencia_midia} · SHA-256 Midia: ${resolvedImage.sha256}]`
                  : `[Midia registrada · MIME: ${resolvedImage.mimeType} · Ref. Midia: ${msg.referencia_midia} · SHA-256 Midia: ${resolvedImage.sha256} — formato nao renderizavel inline]`,
              ),
              margin + 10,
              doc.y + 2,
              { width: contentWidth - 14 },
            );
        } else if (msg.referencia_midia || msg.tipo !== 'text') {
          ensureSpace(24);
          doc
            .font('Helvetica-Oblique')
            .fontSize(8)
            .fillColor('#555555')
            .text(
              toPdfSafeText(
                `[Registro de Midia · Tipo: ${msg.tipo} · ID/Referencia Meta: ${msg.referencia_midia || 'N/A'} — arquivo binario externo nao disponivel para incorporacao visual no momento da emissao]`,
              ),
              margin + 10,
              doc.y + 3,
              { width: contentWidth - 14 },
            );
        }

        doc.moveDown(0.45);
        const dividerY = doc.y;
        doc
          .moveTo(margin, dividerY)
          .lineTo(margin + contentWidth, dividerY)
          .strokeColor('#E6E2D5')
          .lineWidth(0.6)
          .stroke();
        doc.y = dividerY + 7;
      });

      // Seção Final: Declaração Técnica e Hash SHA-256 de Integridade
      ensureSpace(92);
      doc.moveDown(0.4);
      const boxTop = doc.y;
      doc
        .rect(margin, boxTop, contentWidth, 74)
        .fillAndStroke('#F6F4EC', '#D2CEBF');

      doc
        .fillColor('#1F2A44')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text('5. VERIFICACAO TECNICA DE INTEGRIDADE (SHA-256)', margin + 12, boxTop + 10, {
          width: contentWidth - 24,
        });

      doc
        .fillColor('#222222')
        .font('Helvetica')
        .fontSize(8.2)
        .text(
          toPdfSafeText(
            'Este relatorio foi extraido diretamente do banco de dados do sistema InAblink integrado a API Oficial do WhatsApp Business (Meta), preservando os identificadores originais (wamid), carimbos de tempo em UTC e metadados de entrega. O hash criptografico abaixo identifica univocamente o conjunto canonico dos registros exportados:',
          ),
          margin + 12,
          boxTop + 25,
          { width: contentWidth - 24 },
        );

      doc
        .font('Courier-Bold')
        .fontSize(8.5)
        .fillColor('#1F2A44')
        .text(`SHA-256: ${params.integrityHash}`, margin + 12, boxTop + 55, {
          width: contentWidth - 24,
        });

      // Rodapé numerado em todas as páginas
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        const footerY = doc.page.height - 36;
        doc
          .moveTo(margin, footerY - 6)
          .lineTo(margin + contentWidth, footerY - 6)
          .strokeColor('#D9D4C2')
          .lineWidth(0.5)
          .stroke();

        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor('#666666')
          .text(
            toPdfSafeText(
              `InAblink · Conversa #${params.header.id_conversa} (${params.header.telefone}) · SHA-256: ${params.integrityHash.slice(0, 24)}...`,
            ),
            margin,
            footerY,
            { width: contentWidth - 90, lineBreak: false },
          );

        doc
          .font('Helvetica-Bold')
          .fontSize(7.5)
          .fillColor('#444444')
          .text(
            `Pagina ${i + 1} de ${range.count}`,
            margin + contentWidth - 85,
            footerY,
            { width: 85, align: 'right', lineBreak: false },
          );
      }

      doc.end();
    });
  }
}
