import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { labelStyle } from '../labelColors.js';
import {
  ArrowLeft,
  Ban,
  Building2,
  CheckCircle2,
  FileDown,
  Film,
  Image,
  Mic,
  MoreHorizontal,
  Paperclip,
  Phone,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Tag,
  Unlock,
  UserCheck,
  X,
} from 'lucide-react';
import {
  addAssignment,
  addConversationLabel,
  blockConversationUser,
  closeAssignment,
  createAnnotation,
  createConversation,
  exportConversationPdf,
  fetchMessageMediaUrl,
  getConversation,
  getConversationAnnotations,
  getConversationAttendances,
  getConversationLabels,
  getConversationMessages,
  getConversations,
  getMessage,
  getLabels,
  getUsers,
  openAttendance,
  searchConversations,
  sendMessage,
<<<<<<< HEAD
  sendMediaMessage,
  unblockConversationUser,
=======
  unblockConversationUser,
  sendMediaMessage,
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
  updateAttendanceStatus,
} from '../api.ts';

import { ALERTS_REFRESH_EVENT } from '../components/NotificationBell.jsx';

const POLL_INTERVAL_MS = 5_000;

const ATTACHMENT_LIMITS = {
  image: {
    maxBytes: 5 * 1024 * 1024,
    accept: 'image/jpeg,image/png,.jpg,.jpeg,.png',
    label: 'Imagem (JPEG/PNG, até 5 MB)',
  },
  video: {
    maxBytes: 16 * 1024 * 1024,
    accept: 'video/mp4,video/3gpp,.mp4,.3gp',
    label: 'Vídeo (MP4/3GP, até 16 MB)',
  },
  audio: {
    maxBytes: 16 * 1024 * 1024,
    accept: 'audio/mpeg,audio/ogg,audio/mp4,audio/aac,audio/amr,.mp3,.ogg,.m4a,.aac,.amr',
    label: 'Áudio (MP3/OGG/M4A/AAC/AMR, até 16 MB)',
  },
};

const mediaCache = new Map();

function notifyAlertsRefresh() {
  window.dispatchEvent(new Event(ALERTS_REFRESH_EVENT));
}

function displayDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('pt-BR');
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function detectMediaType(file) {
  const mime = (file?.type || '').split(';')[0].trim().toLowerCase();
  if (['image/jpeg', 'image/png'].includes(mime)) return 'image';
  if (['video/mp4', 'video/3gpp'].includes(mime)) return 'video';
  if (['audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/mpeg', 'audio/mp3', 'audio/amr', 'audio/ogg', 'application/ogg', 'audio/x-aac'].includes(mime)) {
    return 'audio';
  }
  const ext = file?.name?.split('.').pop()?.toLowerCase();
  if (['jpg', 'jpeg', 'png'].includes(ext)) return 'image';
  if (['mp4', '3gp'].includes(ext)) return 'video';
  if (['mp3', 'ogg', 'm4a', 'aac', 'amr'].includes(ext)) return 'audio';
  return null;
}

function mergeUniqueMessages(list) {
  const seen = new Set();
  return list.filter((item) => {
    if (seen.has(item.id_mensagem)) return false;
    seen.add(item.id_mensagem);
    return true;
  });
}

function MessageMedia({ message, onOpenImage }) {
  const cacheKey = `${message.id_mensagem}:${message.referencia_midia || ''}`;
  const cached = mediaCache.get(cacheKey);
  const [mediaUrl, setMediaUrl] = useState(cached?.status === 'ok' ? cached.url : null);
  const [failed, setFailed] = useState(cached?.status === 'error');

  useEffect(() => {
    if (!message.referencia_midia || !['image', 'video', 'audio'].includes(message.tipo)) {
      return undefined;
    }

    const current = mediaCache.get(cacheKey);
    if (current?.status === 'ok') {
      setMediaUrl(current.url);
      setFailed(false);
      return undefined;
    }
    if (current?.status === 'error') {
      setMediaUrl(null);
      setFailed(true);
      return undefined;
    }

    let active = true;
    setMediaUrl(null);
    setFailed(false);

    let pending = current?.promise;
    if (!pending) {
      pending = fetchMessageMediaUrl(message.id_mensagem)
        .then((url) => {
          mediaCache.set(cacheKey, { status: 'ok', url });
          return url;
        })
        .catch((err) => {
          mediaCache.set(cacheKey, { status: 'error' });
          throw err;
        });
      mediaCache.set(cacheKey, { status: 'loading', promise: pending });
    }

    pending
      .then((url) => {
        if (active) setMediaUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [cacheKey, message.id_mensagem, message.referencia_midia, message.tipo]);

  if (!message.referencia_midia || !['image', 'video', 'audio'].includes(message.tipo)) {
    return null;
  }

  if (failed) {
    return <span className="media-fallback">[Mídia indisponível ou expirada]</span>;
  }

  if (!mediaUrl) {
    return <span className="media-loading">Carregando {message.tipo}...</span>;
  }

  if (message.tipo === 'image') {
    return (
      <div className="message-media">
        <button
          type="button"
          className="media-image-btn"
          onClick={() => onOpenImage(mediaUrl)}
          title="Ampliar imagem"
        >
          <img src={mediaUrl} alt={message.conteudo || 'Imagem recebida'} />
        </button>
      </div>
    );
  }

  if (message.tipo === 'video') {
    return (
      <div className="message-media">
        <video controls playsInline preload="metadata" src={mediaUrl} />
      </div>
    );
  }

  if (message.tipo === 'audio') {
    return (
      <div className="message-media">
        <audio controls preload="metadata" src={mediaUrl} />
      </div>
    );
  }

  return null;
}

export default function Conversations({ user, focusId, onFocusHandled }) {
  const [conversations, setConversations] = useState([]);
  const [selected, setSelected] = useState(null);
  const [mobileView, setMobileView] = useState('list');
  const [messages, setMessages] = useState([]);
  const [annotations, setAnnotations] = useState([]);
  const [labels, setLabels] = useState([]);
  const [teamUsers, setTeamUsers] = useState([]);
  const [latestAttendance, setLatestAttendance] = useState(null);
  const [conversationLabels, setConversationLabels] = useState([]);
  const [searchResults, setSearchResults] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [pendingMessageId, setPendingMessageId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [messageText, setMessageText] = useState('');
  const [annotationText, setAnnotationText] = useState('');
  const [phone, setPhone] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reportTarget, setReportTarget] = useState(null);
  const messagesRef = useRef(null);
  const reportDialogRef = useRef(null);
  const [selectedAttachment, setSelectedAttachment] = useState(null);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState(null);
  const fileInputRef = useRef(null);
  const attachMenuRef = useRef(null);
  const isAdmin = user?.perfil === 'admin';
  const canCreate = isAdmin;

  useEffect(() => {
    const dialog = reportDialogRef.current;
    if (!dialog) return;
    if (reportTarget) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [reportTarget]);

  useEffect(() => {
    let active = true;
    const requests = [getConversations(1, 100), getLabels()];
    if (isAdmin) requests.push(getUsers(1, 100));
    Promise.all(requests)
      .then(([conversationPage, labelPage, userPage]) => {
        if (!active) return;
        setConversations(conversationPage.data);
        setLabels(labelPage.data);
        if (userPage) {
          setTeamUsers(userPage.data.filter((item) => item.ativo));
        }
        setSelected(conversationPage.data[0] ?? null);
      })
      .catch((requestError) => {
        if (active) setError(requestError.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isAdmin]);

  const selectedId = selected?.id_conversa;

  useEffect(() => {
    if (!focusId || loading) return;
    const found = conversations.find((conversation) => conversation.id_conversa === focusId);
    if (found) setSelected(found);
    onFocusHandled?.();
  }, [focusId, loading, conversations, onFocusHandled]);

  useEffect(() => {
    const query = searchTerm.trim();
    if (!query) {
      setSearchResults(null);
      setSearchLoading(false);
      return undefined;
    }

    let active = true;
    const timer = setTimeout(() => {
      setSearchLoading(true);
      searchConversations(query)
        .then((result) => {
          if (active) setSearchResults(result.data);
        })
        .catch((requestError) => {
          if (active) setError(requestError.message);
        })
        .finally(() => {
          if (active) setSearchLoading(false);
        });
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchTerm]);

  useEffect(() => {
    if (selectedId === undefined) {
      setMessages([]);
      setAnnotations([]);
      setConversationLabels([]);
      setLatestAttendance(null);
      return undefined;
    }

    setMessages([]);
    setAnnotations([]);
    setConversationLabels([]);
    setLatestAttendance(null);
    setError('');
    setNotice('');
    let active = true;

    Promise.all([
      getConversation(selectedId),
      getConversationMessages(selectedId, 1, 100),
      getConversationAnnotations(selectedId),
      getConversationLabels(selectedId),
      getConversationAttendances(selectedId, 1, 5),
    ])
      .then(async ([conversationResult, messagePage, annotationPage, labelResult, attendancePage]) => {
        if (!active) return;
        const freshConversation = conversationResult.data;
        setSelected((current) => (current?.id_conversa === freshConversation.id_conversa ? freshConversation : current));
        setConversations((list) => list.map((item) => (
          item.id_conversa === freshConversation.id_conversa ? freshConversation : item
        )));
        setLatestAttendance(attendancePage.data[0] ?? null);
        let loadedMessages = messagePage.data;
        if (pendingMessageId !== null && !loadedMessages.some(
          (message) => String(message.id_mensagem) === String(pendingMessageId),
        )) {
          const targetMessage = (await getMessage(pendingMessageId)).data;
          if (!active) return;
          loadedMessages = [...loadedMessages, targetMessage]
            .sort((left, right) => new Date(left.data_hora) - new Date(right.data_hora));
        }
        setMessages(mergeUniqueMessages(loadedMessages));
        setAnnotations(annotationPage.data);
        setConversationLabels(labelResult.data);
      })
      .catch((requestError) => {
        if (active) setError(requestError.message);
      });

    return () => {
      active = false;
    };
  }, [selectedId, pendingMessageId]);

  // Polling silencioso para atualizar conversas, mensagens recebidas pelo webhook,
  // etiquetas automáticas e status do atendimento sem recarregar a página.
  useEffect(() => {
    let active = true;
    let inFlight = false;

    async function syncLiveUpdates() {
      if (!active || inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const conversationPage = await getConversations(1, 100);
        if (!active) return;

        setConversations((prev) => {
          const prevTop = prev[0]?.ultima_mensagem_em;
          const nextTop = conversationPage.data[0]?.ultima_mensagem_em;
          if (prev.length !== conversationPage.data.length || prevTop !== nextTop) {
            notifyAlertsRefresh();
          }
          return conversationPage.data;
        });

        if (selectedId !== undefined) {
          const matched = conversationPage.data.find((item) => item.id_conversa === selectedId);
          if (matched) setSelected(matched);

          const [messagePage, labelResult, attendancePage] = await Promise.all([
            getConversationMessages(selectedId, 1, 100),
            getConversationLabels(selectedId),
            getConversationAttendances(selectedId, 1, 5),
          ]);
          if (!active) return;

          setConversationLabels(labelResult.data);
          setLatestAttendance(attendancePage.data[0] ?? null);
          setMessages((prev) => {
            const next = mergeUniqueMessages(messagePage.data);
            const prevLastId = prev.at(-1)?.id_mensagem;
            const nextLastId = next.at(-1)?.id_mensagem;
            const hasNewMessages = next.length !== prev.length || nextLastId !== prevLastId;
            if (hasNewMessages) {
              notifyAlertsRefresh();
              requestAnimationFrame(() => {
                const container = messagesRef.current;
                if (container) {
                  container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
                }
              });
            }
            return next;
          });
        }
      } catch {
        // Falha transitória no polling silencioso não interrompe o uso da tela.
      } finally {
        inFlight = false;
      }
    }

    const intervalId = window.setInterval(syncLiveUpdates, POLL_INTERVAL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncLiveUpdates();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [selectedId]);

  useEffect(() => {
    setSelectedAttachment((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setShowAttachMenu(false);
  }, [selectedId]);

  useEffect(() => {
    function handleOutsideClick(event) {
      if (attachMenuRef.current && !attachMenuRef.current.contains(event.target)) {
        setShowAttachMenu(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const filteredConversations = useMemo(() => {
    if (searchTerm.trim()) return searchResults?.conversas ?? [];
    const query = searchTerm.trim().toLocaleLowerCase();
    return conversations.filter((conversation) =>
      `${conversation.nome ?? ''} ${conversation.telefone}`
        .toLocaleLowerCase()
        .includes(query),
    );
  }, [conversations, searchResults, searchTerm]);

  const focusMessage = useCallback((element) => {
    if (
      !element
      || pendingMessageId === null
      || String(element.dataset.messageId) !== String(pendingMessageId)
    ) return;

    requestAnimationFrame(() => {
      const container = messagesRef.current;
      if (!container || !element.isConnected) return;
      const targetTop = element.offsetTop - (container.clientHeight - element.offsetHeight) / 2;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      element.classList.add('message-highlight');
      window.setTimeout(() => element.classList.remove('message-highlight'), 1400);
      setPendingMessageId(null);
    });
  }, [pendingMessageId]);

  function openConversation(conversation, messageId = null) {
    setSelected(conversation);
    setPendingMessageId(messageId);
    setMobileView('chat');
  }

  function clearAttachment() {
    setSelectedAttachment((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function selectAttachmentFile(file, forcedType = null) {
    if (!file) return;
    const mediaType = forcedType || detectMediaType(file);
    if (!mediaType) {
      setError('Formato não suportado. Use JPEG/PNG (imagem), MP4/3GP (vídeo) ou MP3/OGG/M4A/AAC/AMR (áudio).');
      return;
    }
    const rule = ATTACHMENT_LIMITS[mediaType];
    if (file.size > rule.maxBytes) {
      setError(`Arquivo muito grande. ${rule.label}.`);
      return;
    }
    setError('');
    setSelectedAttachment((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return {
        file,
        mediaType,
        previewUrl: URL.createObjectURL(file),
      };
    });
    if (mediaType === 'audio') setMessageText('');
  }

  function triggerFilePicker(type) {
    setShowAttachMenu(false);
    if (!fileInputRef.current) return;
    fileInputRef.current.accept = ATTACHMENT_LIMITS[type].accept;
    fileInputRef.current.dataset.expectedType = type;
    fileInputRef.current.click();
  }

  function handleFileChange(event) {
    const file = event.target.files?.[0];
    const expectedType = event.target.dataset.expectedType || null;
    if (file) selectAttachmentFile(file, expectedType && detectMediaType(file) === expectedType ? expectedType : null);
    event.target.value = '';
  }

  function handlePaste(event) {
    if (selected?.bloqueado) return;
    const item = Array.from(event.clipboardData?.items || []).find((entry) => entry.kind === 'file');
    if (!item) return;
    const file = item.getAsFile();
    if (file) {
      event.preventDefault();
      selectAttachmentFile(file);
    }
  }

  async function handleSendMessage(event) {
    event.preventDefault();
    if (!selected) return;

    if (selectedAttachment) {
      setBusy(true);
      setError('');
      try {
        const caption = selectedAttachment.mediaType === 'audio' ? '' : messageText.trim();
        const result = await sendMediaMessage(selected.id_conversa, {
          file: selectedAttachment.file,
          tipo: selectedAttachment.mediaType,
          legenda: caption || undefined,
        });
        clearAttachment();
        setMessageText('');
        setMessages((current) => mergeUniqueMessages([
          ...current,
          {
            ...result.data,
            data_hora: new Date().toISOString(),
            nome_usuario: user?.nome ?? null,
          },
        ]));
        notifyAlertsRefresh();
        requestAnimationFrame(() => {
          messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight, behavior: 'smooth' });
        });
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!messageText.trim()) return;

    setBusy(true);
    setError('');
    try {
      const result = await sendMessage(selected.id_conversa, messageText.trim());
      setMessageText('');
      setMessages((current) => mergeUniqueMessages([
        ...current,
        {
          ...result.data,
          data_hora: new Date().toISOString(),
          nome_usuario: user?.nome ?? null,
        },
      ]));
      notifyAlertsRefresh();
      requestAnimationFrame(() => {
        messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight, behavior: 'smooth' });
      });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAnnotation(event) {
    event.preventDefault();
    if (!selected || !annotationText.trim()) return;

    setBusy(true);
    setError('');
    try {
      const result = await createAnnotation(selected.id_conversa, annotationText.trim());
      setAnnotations((current) => [...current, result.data]);
      setAnnotationText('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateConversation(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const requestedPhone = phone.trim();
      await createConversation(requestedPhone);
      const result = await getConversations();
      setConversations(result.data);
      const created = result.data.find((conversation) => conversation.telefone === requestedPhone);
      setSelected(created ?? result.data[0] ?? null);
      setMobileView('chat');
      setPhone('');
      setShowCreate(false);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function refreshSelectedConversation(conversationId) {
    const [conversationResult, attendancePage] = await Promise.all([
      getConversation(conversationId),
      getConversationAttendances(conversationId, 1, 5),
    ]);
    const updated = conversationResult.data;
    setSelected(updated);
    setLatestAttendance(attendancePage.data[0] ?? null);
    setConversations((list) => list.map((item) => (
      item.id_conversa === updated.id_conversa ? updated : item
    )));
  }

  async function handleCloseAttendance() {
    const attendanceId = selected?.atendimento_aberto?.id_atendimento;
    if (!selected || !attendanceId) return;
    if (!window.confirm('Deseja encerrar este atendimento? Ele poderá ser reaberto em até 24h desde a primeira mensagem do cliente.')) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await updateAttendanceStatus(attendanceId, 'closed');
      await refreshSelectedConversation(selected.id_conversa);
      notifyAlertsRefresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReopenAttendance() {
    const attendanceId = latestAttendance?.id_atendimento;
    if (!selected || !attendanceId) return;
    setBusy(true);
    setError('');
    try {
      await updateAttendanceStatus(attendanceId, 'open');
      await refreshSelectedConversation(selected.id_conversa);
      notifyAlertsRefresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignUser(targetUserId) {
    if (!selected || !targetUserId) return;
    setBusy(true);
    setError('');
    try {
      let attendanceId = selected.atendimento_aberto?.id_atendimento;
      if (!attendanceId) {
        const opened = await openAttendance(selected.id_conversa);
        attendanceId = opened.data.id_atendimento;
      }
      await addAssignment(attendanceId, Number(targetUserId));
      await refreshSelectedConversation(selected.id_conversa);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveAssignment(assignmentId) {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await closeAssignment(assignmentId);
      await refreshSelectedConversation(selected.id_conversa);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddLabel(event) {
    const select = event.currentTarget;
    const labelId = Number(select.value);
    if (!selected || !labelId) return;

    setBusy(true);
    setError('');
    try {
      await addConversationLabel(selected.id_conversa, labelId);
      setConversationLabels((await getConversationLabels(selected.id_conversa)).data);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
      select.value = '';
    }
  }

  function triggerBrowserDownload(blob, filename) {
    const objectUrl = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1500);
  }

  function openReportDialog(conversation) {
    if (!conversation || busy) return;
    setError('');
    setNotice('');
    setReportTarget(conversation);
  }

  async function handleConfirmReportAndExport() {
    if (!reportTarget) return;
    const targetId = reportTarget.id_conversa;

    setBusy(true);
    setError('');
    setNotice('');

    let blockFailureReason;
    let blockWarningMessage = '';

    try {
      try {
        await blockConversationUser(targetId);
      } catch (blockError) {
        blockWarningMessage = blockError.message || 'Não foi possível bloquear o contato na API da Meta.';
        if (blockError.code === 'REENGAGEMENT_REQUIRED_24H') {
          blockFailureReason = 'fora_janela_24h';
        } else if (blockError.code === 'WHATSAPP_NOT_CONFIGURED') {
          blockFailureReason = 'nao_configurado';
        } else {
          blockFailureReason = 'erro_meta';
        }
      }

      const { blob, filename } = await exportConversationPdf(targetId, blockFailureReason);
      triggerBrowserDownload(blob, filename);

      const conversationPage = await getConversations(1, 100);
      setConversations(conversationPage.data);

      if (selectedId === targetId) {
        const [convRes, attRes, annRes] = await Promise.all([
          getConversation(targetId),
          getConversationAttendances(targetId, 1, 5),
          getConversationAnnotations(targetId),
        ]);
        setSelected(convRes.data);
        setLatestAttendance(attRes.data[0] ?? null);
        setAnnotations(annRes.data);
      }

      notifyAlertsRefresh();
      setReportTarget(null);

      if (blockWarningMessage) {
        setError(`${blockWarningMessage} O PDF da conversa foi exportado normalmente para utilização em meios legais.`);
      } else {
        setNotice('Contato bloqueado no WhatsApp Business e conversa exportada em PDF com sucesso.');
      }
    } catch (exportError) {
      setError(exportError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleExportPdfOnly(conversationId) {
    if (!conversationId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { blob, filename } = await exportConversationPdf(conversationId);
      triggerBrowserDownload(blob, filename);
      setNotice('Conversa exportada em PDF com sucesso.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleUnblockContact() {
    if (!selected || !isAdmin) return;
    if (!window.confirm(`Deseja desbloquear ${selected.nome || selected.telefone} no WhatsApp Business?`)) {
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await unblockConversationUser(selected.id_conversa);
      await refreshSelectedConversation(selected.id_conversa);
      const annRes = await getConversationAnnotations(selected.id_conversa);
      setAnnotations(annRes.data);
      setNotice('Contato desbloqueado no WhatsApp Business.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && <p className="api-error" role="alert">{error}</p>}
      {notice && <p className="api-notice" role="status">{notice}</p>}
      <div className={`conversation-layout ${mobileView === 'chat' ? 'mobile-chat-view' : 'mobile-list-view'}`}>
        <section className="conversation-list">
          <div className="search-box">
            <Search size={17} />
            <input
              type="text"
              placeholder="Buscar contato ou mensagem..."
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
            />
          </div>
          {canCreate && (
            <button
              className="new-conversation"
              type="button"
              onClick={() => setShowCreate((shown) => !shown)}
              disabled={busy}
            >
              <Plus size={16} /> Nova conversa
            </button>
          )}
          {canCreate && showCreate && (
            <form className="new-conversation-form" onSubmit={handleCreateConversation}>
              <input
                required
                type="tel"
                placeholder="Telefone E.164 (+5511999999999)"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
              />
              <button type="submit" disabled={busy}>Criar</button>
            </form>
          )}
          <div className="conversation-items">
            {searchTerm.trim() && searchLoading && (
              <p className="empty-state">Buscando...</p>
            )}
            {searchTerm.trim() && !searchLoading && searchResults && (
              <>
                {searchResults.conversas.map((conversation) => (
                  <div
                    key={`conversation-${conversation.id_conversa}`}
                    className="conversation-item-row"
                  >
                    <button
                      type="button"
                      className="conversation-item search-result"
                      onClick={() => openConversation(conversation)}
                      disabled={busy}
                    >
                      <div className="avatar">
                        {(conversation.nome ?? conversation.telefone).charAt(0)}
                      </div>
                      <div className="conv-copy">
                        <strong>
                          {conversation.nome || conversation.telefone}
                          {conversation.bloqueado && <small className="blocked-inline"> · Bloqueado</small>}
                        </strong>
                        <span>Conversa</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="report-list-btn"
                      title="Denunciar, bloquear e exportar conversa"
                      aria-label={`Denunciar conversa de ${conversation.nome || conversation.telefone}`}
                      disabled={busy}
                      onClick={() => openReportDialog(conversation)}
                    >
                      <ShieldAlert size={16} />
                    </button>
                  </div>
                ))}
                {searchResults.mensagens.map((message) => (
                  <button
                    key={`message-${message.id_mensagem}`}
                    type="button"
                    className="conversation-item search-result"
                    onClick={() => openConversation(message.conversa, message.id_mensagem)}
                    disabled={busy}
                  >
                    <div className="avatar">
                      {(message.conversa.nome ?? message.conversa.telefone).charAt(0)}
                    </div>
                    <div className="conv-copy">
                      <strong>{message.conversa.nome || message.conversa.telefone}</strong>
                      <span>{message.conteudo || `[${message.tipo}]`}</span>
                    </div>
                  </button>
                ))}
              </>
            )}
            {searchTerm.trim() && !searchLoading && searchResults
              && !searchResults.conversas.length && !searchResults.mensagens.length && (
              <p className="empty-state">Nenhum resultado encontrado.</p>
            )}
            {!searchTerm.trim() && loading && <p className="empty-state">Carregando conversas...</p>}
            {!searchTerm.trim() && !loading && filteredConversations.length === 0 && (
              <p className="empty-state">{canCreate ? 'Nenhuma conversa encontrada.' : 'Nenhuma conversa atribuída a você.'}</p>
            )}
            {!searchTerm.trim() && filteredConversations.map((conversation) => (
              <div
                key={conversation.id_conversa}
                className={`conversation-item-row ${selectedId === conversation.id_conversa ? 'selected' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => openConversation(conversation)}
                  disabled={busy}
                  className={`conversation-item ${selectedId === conversation.id_conversa ? 'selected' : ''}`}
                >
                  <div className="avatar">
                    {(conversation.nome ?? conversation.telefone).charAt(0)}
                  </div>
                  <div className="conv-copy">
                    <div>
                      <strong>{conversation.nome || conversation.telefone}</strong>
                      <span>{conversation.ultima_mensagem_em
                        ? new Date(conversation.ultima_mensagem_em).toLocaleDateString('pt-BR')
                        : ''}
                      </span>
                    </div>
                    {conversation.bloqueado && (
                      <span className="blocked-inline-pill">
                        <Ban size={11} /> Bloqueado
                      </span>
                    )}
                    {isAdmin && (
                      <em className="conv-assignee">
                        {conversation.responsaveis_ativos?.length
                          ? `Atendente: ${conversation.responsaveis_ativos.map((r) => r.nome).join(', ')}`
                          : 'Sem atendente atribuído'}
                      </em>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  className="report-list-btn"
                  title="Denunciar, bloquear e exportar conversa"
                  aria-label={`Denunciar conversa de ${conversation.nome || conversation.telefone}`}
                  disabled={busy}
                  onClick={() => openReportDialog(conversation)}
                >
                  <ShieldAlert size={16} />
                </button>
              </div>
            ))}
          </div>
        </section>

        {selected ? (
          <>
            <section className="chat">
              <div className="chat-head">
                <button
                  className="mobile-back-button"
                  type="button"
                  aria-label="Voltar para a lista de conversas"
                  onClick={() => setMobileView('list')}
                >
                  <ArrowLeft size={19} />
                </button>
                <div className="customer-top">
                  <div className="avatar">
                    {(selected.nome ?? selected.telefone).charAt(0)}
                  </div>
                  <div>
                    <strong className="chat-head-name">
                      {selected.nome || selected.telefone}
                      {selected.bloqueado && (
                        <span className="blocked-badge">
                          <Ban size={12} /> Bloqueado
                        </span>
                      )}
                    </strong>
                    <p>{selected.telefone}</p>
                  </div>
                </div>
                <div className="chat-actions">
                  <button
                    type="button"
                    className="report-head-btn"
                    title="Denunciar remetente, bloquear no WhatsApp e exportar conversa em PDF"
                    aria-label="Denunciar remetente, bloquear e exportar conversa"
                    disabled={busy}
                    onClick={() => openReportDialog(selected)}
                  >
                    <ShieldAlert size={17} />
                    <span>Denunciar</span>
                  </button>
                </div>
              </div>
              <div className="messages" ref={messagesRef}>
                {messages.length === 0 && (
                  <p className="empty-state">Nenhuma mensagem nesta conversa.</p>
                )}
                {messages.map((message) => {
                  const isMedia = ['image', 'video', 'audio'].includes(message.tipo) && Boolean(message.referencia_midia);
                  return (
                    <div
                      key={message.id_mensagem}
                      ref={focusMessage}
                      data-message-id={message.id_mensagem}
                      className={`message ${message.origem === 'contato' ? 'received' : 'sent'} ${message.origem === 'chatbot' ? 'chatbot' : ''}`}
                    >
                      <MessageMedia message={message} onOpenImage={setLightboxUrl} />
                      {message.conteudo ? (
                        <span className="message-body">{message.conteudo}</span>
                      ) : !isMedia ? (
                        <span className="message-body">{`[${message.tipo}]`}</span>
                      ) : null}
                      <small>
                        {message.origem === 'chatbot'
                          ? 'Automática · '
                          : message.nome_usuario
                            ? `${message.nome_usuario} · `
                            : ''}
                        {displayDate(message.data_hora)}
                      </small>
                    </div>
                  );
                })}
              </div>
              {selectedAttachment && (
                <div className="attachment-preview">
                  <div className="attachment-preview-media">
                    {selectedAttachment.mediaType === 'image' && (
                      <img src={selectedAttachment.previewUrl} alt="Prévia da imagem" />
                    )}
                    {selectedAttachment.mediaType === 'video' && (
                      <video controls src={selectedAttachment.previewUrl} />
                    )}
                    {selectedAttachment.mediaType === 'audio' && (
                      <audio controls src={selectedAttachment.previewUrl} />
                    )}
                  </div>
                  <div className="attachment-preview-info">
                    <strong>{selectedAttachment.file.name}</strong>
                    <span>{formatFileSize(selectedAttachment.file.size)}</span>
                  </div>
                  <button
                    type="button"
                    className="attachment-remove"
                    aria-label="Remover anexo"
                    onClick={clearAttachment}
                    disabled={busy}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}

              <form className="message-box" onSubmit={handleSendMessage}>
                <div className="attach-menu-wrap" ref={attachMenuRef}>
                  <button
                    type="button"
                    className="attach-button"
                    aria-label="Anexar arquivo"
                    disabled={busy || Boolean(selected.bloqueado)}
                    onClick={() => setShowAttachMenu((open) => !open)}
                  >
                    <Paperclip size={20} />
                  </button>
                  {showAttachMenu && (
                    <div className="attach-menu">
                      <button type="button" onClick={() => triggerFilePicker('image')}>
                        <Image size={16} /> Imagem
                      </button>
                      <button type="button" onClick={() => triggerFilePicker('video')}>
                        <Film size={16} /> Vídeo
                      </button>
                      <button type="button" onClick={() => triggerFilePicker('audio')}>
                        <Mic size={16} /> Áudio
                      </button>
                    </div>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    hidden
                    onChange={handleFileChange}
                  />
                </div>
                <input
                  type="text"
                  placeholder={
                    selected.bloqueado
                      ? 'Este contato está bloqueado no WhatsApp Business.'
                      : selectedAttachment?.mediaType === 'audio'
                        ? 'Áudio pronto para envio (sem legenda)...'
                        : selectedAttachment
                          ? 'Adicione uma legenda (opcional)...'
                          : 'Digite uma mensagem...'
                  }
<<<<<<< HEAD
=======
                    selectedAttachment?.mediaType === 'audio'
                      ? 'Áudio pronto para envio (sem legenda)...'
                      : selectedAttachment
                        ? 'Adicione uma legenda (opcional)...'
                        : 'Digite uma mensagem...'
                  }
                  disabled={busy || selectedAttachment?.mediaType === 'audio'}
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
                  value={messageText}
                  disabled={busy || Boolean(selected.bloqueado) || selectedAttachment?.mediaType === 'audio'}
                  onChange={(event) => setMessageText(event.target.value)}
                  onPaste={handlePaste}
                />
                <button
                  className="send-button"
                  type="submit"
                  aria-label="Enviar mensagem"
<<<<<<< HEAD
                  disabled={busy || Boolean(selected.bloqueado) || (!messageText.trim() && !selectedAttachment)}
=======
                  disabled={busy || Boolean(selected.bloqueado) || !messageText.trim()}
                  disabled={busy || (!messageText.trim() && !selectedAttachment)}
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
                >
                  <Send size={19} />
                </button>
              </form>
            </section>

            <aside className="customer-panel">
              <div className="customer-profile">
                <div className="avatar large">
                  {(selected.nome ?? selected.telefone).charAt(0)}
                </div>
                <h3>{selected.nome || selected.telefone}</h3>
                {selected.bloqueado && (
                  <span className="blocked-badge">
                    <Ban size={13} /> Contato bloqueado
                  </span>
                )}
                <span className="status-badge">
                  {selected.atendimento_aberto?.status === 'open'
                    ? 'Em atendimento'
                    : latestAttendance?.status === 'closed'
                      ? 'Atendimento encerrado'
                      : 'Sem atendimento ativo'}
                </span>
                {selected.atendimento_aberto?.id_atendimento && (
                  isAdmin || selected.responsaveis_ativos?.some(
                    (assignment) => assignment.FK_USUARIO_id_usuario === user?.id_usuario,
                  )
                ) && (
                  <button
                    type="button"
                    className="attendance-action close"
                    disabled={busy}
                    onClick={handleCloseAttendance}
                  >
                    <CheckCircle2 size={15} /> Encerrar atendimento
                  </button>
                )}
                {!selected.atendimento_aberto && latestAttendance?.status === 'closed' && !selected.bloqueado && (
                  <div className="reopen-block">
                    <button
                      type="button"
                      className="attendance-action reopen"
                      disabled={busy}
                      onClick={handleReopenAttendance}
                    >
                      <RotateCcw size={15} /> Reabrir atendimento
                    </button>
                    <small className="empty-inline">
                      Reversível em até 24h da 1ª mensagem do cliente.
                    </small>
                  </div>
                )}
                <div className="legal-actions">
                  <button
                    type="button"
                    className="secondary-btn legal-pdf-btn"
                    disabled={busy}
                    onClick={() => handleExportPdfOnly(selected.id_conversa)}
                  >
                    <FileDown size={15} /> Exportar PDF legal
                  </button>
                  {selected.bloqueado && isAdmin && (
                    <button
                      type="button"
                      className="secondary-btn unblock-btn"
                      disabled={busy}
                      onClick={handleUnblockContact}
                    >
                      <Unlock size={15} /> Desbloquear contato
                    </button>
                  )}
                </div>
              </div>
              <div className="customer-details">
                <div>
                  <span>Telefone</span>
                  <strong>{selected.telefone}</strong>
                </div>
                <div>
                  <span>Contato</span>
                  <strong>
                    <Building2 size={15} />
                    {selected.nome || selected.telefone}
                  </strong>
                </div>
                <div>
                  <span>E-mail</span>
                  <strong>{selected.email || 'Não informado'}</strong>
                </div>
              </div>
              <div className="customer-section">
                <h4>Responsáveis</h4>
                <div className="assignees-list">
                  {selected.responsaveis_ativos?.length ? (
                    selected.responsaveis_ativos.map((assignment) => (
                      <span className="assignee-chip" key={assignment.id_atribuicao}>
                        <UserCheck size={14} />
                        <span>{assignment.nome}</span>
                        {isAdmin && (
                          <button
                            type="button"
                            className="chip-remove"
                            aria-label={`Remover atribuição de ${assignment.nome}`}
                            disabled={busy}
                            onClick={() => handleRemoveAssignment(assignment.id_atribuicao)}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </span>
                    ))
                  ) : (
                    <p className="empty-inline">Nenhum atendente atribuído.</p>
                  )}
                </div>
                {isAdmin && (
                  <div className="assignee-controls">
                    {user && !selected.responsaveis_ativos?.some(
                      (assignment) => assignment.FK_USUARIO_id_usuario === user.id_usuario,
                    ) && (
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={busy}
                        onClick={() => handleAssignUser(user.id_usuario)}
                      >
                        Assumir conversa
                      </button>
                    )}
                    <label className="label-select">
                      <UserCheck size={15} />
                      <select
                        defaultValue=""
                        disabled={busy}
                        onChange={(event) => {
                          const targetId = Number(event.currentTarget.value);
                          event.currentTarget.value = '';
                          if (targetId) handleAssignUser(targetId);
                        }}
                      >
                        <option value="">Atribuir para...</option>
                        {teamUsers
                          .filter((member) => !selected.responsaveis_ativos?.some(
                            (assignment) => assignment.FK_USUARIO_id_usuario === member.id_usuario,
                          ))
                          .map((member) => (
                            <option value={member.id_usuario} key={member.id_usuario}>
                              {member.nome} ({member.perfil})
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>
                )}
              </div>
              <div className="customer-section">
                <h4>Etiquetas</h4>
                <div className="tags">
                  {conversationLabels.map((label) => (
                    <span className="tag" key={label.id_etiqueta} style={labelStyle(label.cor)}>{label.nome}</span>
                  ))}
                </div>
                <label className="label-select">
                  <Tag size={15} />
                  <select defaultValue="" onChange={handleAddLabel} disabled={busy}>
                    <option value="">Associar etiqueta...</option>
                    {labels
                      .filter((label) => !conversationLabels.some(
                        (current) => current.id_etiqueta === label.id_etiqueta,
                      ))
                      .map((label) => (
                        <option value={label.id_etiqueta} key={label.id_etiqueta}>
                          {label.nome}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              <div className="customer-section">
                <h4>Notas internas</h4>
                <form onSubmit={handleCreateAnnotation}>
                  <textarea
                    placeholder="Adicione uma observação sobre este atendimento..."
                    value={annotationText}
                    onChange={(event) => setAnnotationText(event.target.value)}
                  />
                  <button
                    className="primary note-button"
                    type="submit"
                    disabled={busy || !annotationText.trim()}
                  >
                    Salvar nota
                  </button>
                </form>
                <div className="annotation-list">
                  {annotations.map((annotation) => (
                    <article key={annotation.id_anotacao}>
                      <p>{annotation.texto}</p>
                      <small>
                        {annotation.autor_nome} · {displayDate(annotation.criada_em)}
                      </small>
                    </article>
                  ))}
                </div>
              </div>
            </aside>
          </>
        ) : (
          <section className="chat empty-chat">
            <p>{loading ? 'Carregando conversa...' : canCreate
                ? 'Selecione uma conversa ou crie uma nova.'
                : 'Selecione uma conversa.'}
            </p>
          </section>
        )}
      </div>
<<<<<<< HEAD
      {lightboxUrl && (
        <div className="media-lightbox" onClick={() => setLightboxUrl(null)} role="dialog" aria-modal="true">
          <button type="button" className="lightbox-close" aria-label="Fechar imagem" onClick={() => setLightboxUrl(null)}>
            <X size={22} />
          </button>
          <img src={lightboxUrl} alt="Imagem ampliada" onClick={(event) => event.stopPropagation()} />
        </div>
      )}
=======
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108

      <dialog
        ref={reportDialogRef}
        className="report-dialog"
        aria-labelledby="report-dialog-title"
        onCancel={(event) => {
          if (busy) {
            event.preventDefault();
          } else {
            setReportTarget(null);
          }
        }}
        onClose={() => {
          if (!busy) setReportTarget(null);
        }}
      >
        {reportTarget && (
          <div className="report-dialog-content">
            <div className="report-dialog-icon" aria-hidden="true">
              <ShieldAlert size={26} />
            </div>
            <h3 id="report-dialog-title">Deseja bloquear e exportar conversa?</h3>
            <p className="report-dialog-target">
              Remetente:{' '}
              <strong>
                {reportTarget.nome
                  ? `${reportTarget.nome} (${reportTarget.telefone})`
                  : reportTarget.telefone}
              </strong>
            </p>
            <p className="report-dialog-copy">
              Ao confirmar, o remetente será bloqueado na conta do WhatsApp Business pela API oficial da Meta e o histórico completo da conversa será exportado em PDF para utilização em meios legais.
            </p>
            <div className="report-dialog-actions">
              <button
                type="button"
                className="secondary-btn"
                disabled={busy}
                onClick={() => setReportTarget(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={busy}
                onClick={handleConfirmReportAndExport}
              >
                {busy ? 'Bloqueando e gerando PDF...' : 'Bloquear e exportar'}
              </button>
            </div>
          </div>
        )}
      </dialog>
<<<<<<< HEAD
=======
      {lightboxUrl && (
        <div className="media-lightbox" onClick={() => setLightboxUrl(null)} role="dialog" aria-modal="true">
          <button type="button" className="lightbox-close" aria-label="Fechar imagem" onClick={() => setLightboxUrl(null)}>
            <X size={22} />
          </button>
          <img src={lightboxUrl} alt="Imagem ampliada" onClick={(event) => event.stopPropagation()} />
        </div>
      )}
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
    </>
  );
}