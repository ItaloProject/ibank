# Muvo Freemium (Play Store)

## Por que existe

A Google Play precisa de um app utilizável sem pagamento. O teste de 3 dias sozinho não basta: depois dele o usuário pode **continuar grátis com limites** ou assinar.

## Planos

| Plano | Preço | Acesso | Assistente Muvo + pesquisa de mercado (`bot`, `marketAi`) | IR completo | Limites |
|---|---|---|---|---|---|
| **teste** (Teste grátis) | R$ 0 (72 h) | Completo | Sim | Sim | Sem teto |
| **gratuito** (Grátis) | R$ 0 permanente | Básico | Não | Não | 3 grupos, 20 itens/mês, 2 contas de investimento |
| **assinante** (Assinante) | R$ 30/mês | Completo | Não | Sim | Sem teto |
| **completo** (Completo) | R$ 35/mês | Completo | Sim | Sim | Sem teto |

`bot` e `marketAi` andam sempre juntos: quem tem o Assistente Muvo tem a pesquisa de mercado, e vice-versa.
O plano Assinante é pago, mas **não** inclui nenhum dos dois. A mensagem de bloqueio sempre diz
"faz parte do plano Completo" (`upgradeMessage` em `src/lib/plans.ts`), nunca "planos pagos".

## Cotas diárias por plano

Definidas em `PlanEntitlements.quotas` (`src/lib/plans.ts`), janela móvel de 24 h em `bot_usage`.

| Plano | Mensagens ao Assistente | Pesquisas na web (Gênio) | Turnos de IA (LLM) |
|---|---|---|---|
| teste | 60 | 5 | 15 (reservado) |
| gratuito / assinante | 0 (sem acesso) | 0 | 0 |
| completo / admin | 60 | 10 | 40 (reservado) |

- Mensagens e pesquisas já são aplicadas por `/api/bot/chat` e `/api/genie/search`
  (a pesquisa também tem um teto global de 30/dia por causa da cota gratuita do Tavily).
- **Turnos de IA** ainda não são consumidos por rota alguma: o LLM está desligado em produção
  (`MUVO_LLM_ENABLED` não definido). O valor existe para o teto de custo nascer definido por plano;
  o teste fica mais conservador (15) para incentivar a conversão sem abrir brecha de custo.

Pierre Pro mensal: R$ 39 — o Completo fica abaixo de propósito.

## Fluxo

1. Entrada com Google → `plan=teste` + `trial_ends_at` (+72 h).
2. Durante o teste: tudo liberado (`subscriptionActive=true`).
3. Teste acaba → tela de bloqueio oferece:
   - **Continuar grátis** → `POST /api/account/continuar-gratis` → `plan=gratuito`
   - Assinar (Play Billing no app / WhatsApp no PWA)
4. Conta `gratuito` **não** entra na limpeza de testes (`cron/limpar-testes` só apaga `plan=teste`).

## Código

- Matriz: `src/lib/plans.ts`
- Limites na API: `src/lib/plan-limits.ts`
- Acesso: `isSubscriptionActive` em `src/lib/subscription.ts` trata `gratuito`
- Sessão: `entitlements` em `dadosDoUsuario`
- UI web: `SubscriptionGate`, `FreePlanBanner`, `/comecar`
- App Android: botão “Continuar grátis” em `AssinaturaExpirada`

## O que o grátis NÃO tem

- Assistente Muvo (e relatório/WhatsApp)
- Pesquisa de mercado com IA
- Módulo de IR completo (flag `impostos`)
