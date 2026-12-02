# API do Agente Unificado (Web, Android e iOS)

Contrato único consumido pelo cliente web (`ibank`) e pelos clientes nativos (`muvo-android` e `ios-kmp`).
Todo tráfego exige sessão/bearer válida de usuário com acesso ao bot (`requireBotUser`) e aplica rate limit por usuário + cotas diárias por plano.

> **Flags de rollout:**
> - Servidor (`MUVO_LLM_ENABLED`): desligada por padrão (`false`). Sem ela, o agente responde pelos motores determinísticos (carteira, metas, planejamento, taxas BCB, cálculos financeiros, glossário e base curada) e retorna `status: "offline"` (`layer: "offline_fallback"`) apenas quando precisa de LLM.
> - Frontend web (`NEXT_PUBLIC_MUVO_AGENT_ENABLED`): desligada por padrão (`false`). Mantém o comportamento determinístico atual até o go-live controlado.

---

## 1. `POST /api/agent/chat`

Conduz um turno de conversa unificada para qualquer superfície (`investimentos`, `planejamento`, `whatsapp`, `voz`).

### Request Body (JSON)

```json
{
  "message": "adicionar netflix 55 em lazer",
  "threadId": "uuid-opcional",
  "surface": "planejamento",
  "stream": true,
  "pageContext": {
    "month": "2026-12",
    "monthLabel": "dezembro de 2026",
    "endereco": "/planejamento"
  },
  "confirmAction": {
    "approved": true,
    "actionId": "act-123"
  },
  "discardPending": false
}
```

- `message` (opcional quando `confirmAction` ou `messages` é enviado; 1–2000 chars).
- `surface`: `"investimentos" | "planejamento" | "whatsapp" | "voz"`.
- `threadId`: UUID da thread; se omitido, o servidor gera um novo e vincula ao `userId` autenticado (`403` se pertencer a outro usuário).
- `pageContext`: metadados seguros da tela atual (aba aberta, mês do planejamento, grupo em foco).
- `confirmAction`: aprova (`approved: true`) ou cancela (`approved: false`) um card de confirmação (`interrupt`) pendente no checkpoint.
- `discardPending`: descarta uma tarefa de slot pendente antes de processar a mensagem.
- `stream`: `true` (padrão) para `text/event-stream` (SSE) ou `false` para JSON único.

### Eventos SSE (`stream: true`)

| Evento | Payload | Descrição |
| --- | --- | --- |
| `status` | `{ stage, label, tool? }` | Progresso em tempo real (`routing`, `deterministic`, `thinking`, `tool`, `validating`). |
| `card` | `{ id, kind, title, value?, lines?, note? }` | `kind`: `"simulation" \| "plan_action" \| "deep_link" \| "market"`. |
| `action` | `{ label, kind, href?, payload? }` | `kind`: `"navigate" \| "confirm" \| "chip"`. Em `"confirm"`, `payload` traz `{ approved: boolean, actionId: string }`. |
| `delta` | `{ text }` | Trecho incremental da resposta em Markdown leve. |
| `done` | `{ threadId, runId, route, layer, status, offline, pendingTask, pendingConfirm, planMutated }` | Fim do turno. `status === "interrupt"` indica que um card de confirmação está aguardando `confirmAction`. `planMutated === true` indica que o app deve recarregar grupos/itens/receitas do mês. |
| `error` | `{ error }` | Mensagem segura em caso de falha. |

### Regras de Segurança e Autonomia

- **Nunca movimenta dinheiro**: pedidos de aplicação, resgate, Pix ou transferência retornam redirecionamento (`open_app_screen` / `deep_link`) e são bloqueados em `executeAgentTool`.
- **Escrita no planejamento sempre com confirmação**: criação/edição/exclusão de grupos, itens, gastos reais e receitas passam por `interrupt` no grafo e só executam após confirmação explícita do usuário.
- **Privacidade**: CPF, e-mail, telefone e sobrenomes completos são redigidos antes de qualquer envio ao provedor de LLM e na gravação de `agent_runs` / `bot_feedback`.

---

## 2. `GET | POST | DELETE /api/agent/thread`

Gerencia threads persistidas no Postgres (`agent_threads` + `agent_checkpoints`), incluindo slots retomáveis com expiração (24h) e migração suave de dados locais legados.

- `GET /api/agent/thread?surface=planejamento&threadId=...`
  Retorna `{ threadId, surface, pendingTask, lastMessageAt, messages }` (últimas 20 mensagens do checkpoint). Se `threadId` for omitido, retorna a thread mais recente do usuário na superfície.
- `POST /api/agent/thread`
  Migra uma pendência legada do armazenamento local (`{ surface, threadId?, month?, legacyPending? }`) para `agent_threads.pending_task`.
- `DELETE /api/agent/thread?threadId=...`
  Apaga a thread e seus checkpoints em cascata.

---

## 3. `POST /api/bot/feedback`

Registra voto do usuário (`up` | `down`) e vincula ao `agent_runs.id` retornado em `done.runId`:

```json
{
  "kind": "up",
  "question": "quanto rende 1000 no CDI?",
  "answer": "Em 12 meses...",
  "runId": 91
}
```

---

## 4. `GET | POST /api/agent/nudges`

Proatividade controlada por política rígida, com flag `MUVO_NUDGES_ENABLED` **desligada por padrão** (`false`) em produção.

- `GET /api/agent/nudges?month=2026-12`
  - Com flag desligada: retorna `{ enabled: false, nudges: [], policy }` sem avaliar nem gravar nudges.
  - Com flag ligada: avalia sinais determinísticos (`plan_leftover`, `turbo_ceiling`, `portfolio_alert`), aplica limites (`maxPerWeekGlobal: 2`, cooldown `7d` por categoria, cooldown `14d` após `dismissed`, deduplicação `30d` e respeito a `optOutAll` / `disabledCategories`) e grava/retorna no máximo 1 nudge.
- `POST /api/agent/nudges`
  Registra interação (`shown`, `clicked`, `dismissed`) ou preferência (`opt_out_all`, `opt_in_all`, `opt_out_category`, `opt_in_category`). Funciona mesmo quando a flag de disparo está desligada, permitindo que o usuário ajuste seu opt-out antecipadamente.

