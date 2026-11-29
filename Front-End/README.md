# Frontend InAblink

## Configuração

O frontend usa o cliente centralizado [`src/api.ts`](src/api.ts). Configure a origem da API no ambiente do Vite usando `VITE_API_BASE_URL` (sem incluir `/api`):

```env
VITE_API_BASE_URL=http://localhost:3000
```

Se o frontend e a API estiverem em origens diferentes, configure `CORS_ORIGINS` no backend com a origem exata do frontend, por exemplo `http://localhost:5173`.

Execute o frontend dentro de `Front-End/`:

```sh
npm install
npm run dev
```

## GitHub Pages

O workflow `.github/workflows/deploy-pages.yml` publica automaticamente o frontend
quando há push na branch `main`. Em **Settings > Pages**, selecione **GitHub Actions**
como fonte de build. Para apontar o frontend publicado para a API, crie a variável
de repositório `VITE_API_BASE_URL` em **Settings > Secrets and variables > Actions >
Variables** com a origem da API, sem `/api` no final. O `vite.config.js` copia automaticamente `dist/index.html` para `dist/404.html` no build para que recarregamentos (F5) em subrotas (`/dashboard`, `/conversas`, `/relatorios`, etc.) não exibam 404 no GitHub Pages.

O token de acesso é guardado somente em `sessionStorage` com a chave `inablink.accessToken`. O cliente envia o Bearer Token nas rotas `/api/*`, interpreta `204 No Content` sem ler JSON e, em `401`, remove o token e retorna à tela de login.

## Uso na interface

Importe o cliente da tela React. Por exemplo, para carregar a primeira página de conversas e atualizar estado:

```jsx
import { useEffect, useState } from 'react';
import { getConversations } from './api.ts';

function ConversationList() {
  const [conversations, setConversations] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    getConversations(1, 20)
      .then((result) => setConversations(result.data))
      .catch((requestError) => setError(requestError.message));
  }, []);

  return (
    <>
      {error && <p role="alert">{error}</p>}
      {conversations.map((conversation) => (
        <button key={conversation.id_conversa}>
          {conversation.nome || conversation.telefone}
        </button>
      ))}
    </>
  );
}
```

Operações disponíveis:

- `login(email, senha)` e `logout()`; `checkMe()` valida a sessão no carregamento.
- `getConversations(page, limit)`, `getConversation(id)`, `searchConversations(query, limit)` e `createConversation(telefone)`.
- `blockConversationUser(conversationId)`, `unblockConversationUser(conversationId)` e `exportConversationPdf(conversationId, motivoFalhaBloqueio)` para denúncia/bloqueio na API Meta e download do relatório em PDF para meios legais.
- `openAttendance(conversationId)`, `getConversationAttendances(conversationId, page, limit)`, `updateAttendanceStatus(attendanceId, status)`, `addAssignment(attendanceId, usuarioId)` e `closeAssignment(assignmentId)`.
- `getConversationMessages(id, page, limit)` e `sendMessage(id, conteudo)`.
- `getMessage(id)` carrega a mensagem específica para navegação a partir da busca.
- `getConversationAnnotations(id, page, limit)` e `createAnnotation(id, texto)`.
- `getContacts(page, limit)` e `createContact({ telefone, nome, email })`.
- `getLabels()`, `getConversationLabels(id)` e `addConversationLabel(id, etiquetaId)`.
- `getAttendanceSettings()` e `updateAttendanceSettings(input)` para horário comercial e mensagens automáticas.
- `getDashboardMetrics({ usuarioId, dataInicial, dataFinal, etiquetaId })` consulta `GET /api/dashboard/atendimentos` (exclusivo para `admin`).
- `getAttendanceReport({ dataInicial, dataFinal, usuarioId, etiquetaId })` consulta `GET /api/relatorios/atendimentos` (exclusivo para `admin`).

Todas as funções rejeitam com `ApiError` em falhas HTTP; o `message` contém a mensagem apropriada para exibição na interface e `status` mantém o status HTTP original.

As páginas **Dashboard** e **Relatórios**, bem como a aba **Perfil** em Configurações, são visíveis apenas para usuários com perfil `admin` (atendentes não veem esses botões de navegação e são redirecionados para **Conversas**). O Dashboard oferece filtros por **usuário/atendente**, **período** e **etiqueta**, exibindo **conversas totais**, **conversas ativas**, **tempo médio de atendimento** e **tempo médio de resposta** em cards e gráficos de seção de círculo (donut charts). A página **Relatórios** consome `GET /api/relatorios/atendimentos` e exibe o **ranking de atendentes e usuários** baseado nessas mesmas métricas, com filtros de período, perfil, etiqueta e critério de ordenação.

Na página de conversas, a busca consulta `GET /api/busca/conversas` e exibe resultados de contatos/conversas e mensagens. Ao selecionar uma conversa, o chat é aberto; ao selecionar uma mensagem, a conversa é aberta, a mensagem é carregada caso esteja fora da página atual e o elemento recebe destaque com rolagem suave. A tela realiza sincronização automática a cada 5 segundos (enquanto a aba está visível) para refletir novas mensagens recebidas pelo webhook, etiquetas vinculadas e mudanças de atendimento sem recarregar a página; ao responder uma mensagem ou encerrar/reabrir um atendimento, o contador de pendências na navegação e no sino de notificações é atualizado imediatamente. Administradores e atendentes atribuídos podem encerrar manualmente o atendimento e reabri-lo dentro da janela de 24 horas desde a primeira mensagem do cliente. Administradores visualizam o atendente atribuído em cada conversa, podem assumir a conversa, atribuí-la a outros usuários ativos, remover atribuições e responder conversas atribuídas a terceiros sem alterar a atribuição. Mensagens automáticas (`origem: "chatbot"`) são identificadas visualmente no histórico. Cada conversa exibe um botão com ícone de denúncia que abre o modal de confirmação (**"Deseja bloquear e exportar conversa?"** / **"Cancelar"**), bloqueando o remetente no WhatsApp Business pela API da Meta e baixando automaticamente o PDF probatório da conversa (mesmo quando a Meta recusar o bloqueio por mensagem anterior a 24h, exibindo o aviso correspondente).

Na página de configurações, a aba **Mensagens automáticas** permite aos administradores ativar/desativar o horário comercial, configurar o intervalo (padrão `10:00`–`22:00`) e editar os textos de boas-vindas e de indisponibilidade.
