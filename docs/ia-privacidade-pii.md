# IA, privacidade e dados pessoais (PII)

Regras da camada de IA do Muvo (`src/lib/ai/`). Elas valem antes de qualquer LLM entrar em produção.
**Estado atual:** o LLM está desligado. `llm.ts` só chama o provedor com `MUVO_LLM_ENABLED=1` além da chave.

## O que a camada garante no código

| Garantia | Onde |
|---|---|
| LLM desligado por padrão (flag `MUVO_LLM_ENABLED`) | `src/lib/ai/llm.ts` (`llmEnabled`) |
| Todo texto enviado ao provedor passa por `redactPii` (sistema, mensagens e resultados de ferramenta) | `src/lib/ai/llm.ts` |
| Pergunta guardada em `bot_feedback` e `/api/genie/miss` sai sem PII | `feedbackText` em `src/lib/bot-feedback.ts` |
| Pesquisa na web recebe só o texto da pergunta, sem PII e sem valores do planejamento | `src/app/api/genie/search/route.ts` |
| Ferramentas do agente declaram nível de risco; hoje todas são `read` | `TOOL_RISK` em `src/lib/ai/tools.ts` |

## O que o sanitizador remove

CPF e CNPJ (com dígito verificador válido), e-mail, telefone brasileiro (com DDI, DDD ou celular de 11
dígitos), cartão de crédito (Luhn), chave Pix aleatória, chaves de API, tokens Bearer e senhas ditas no
texto ("senha: ..."). Valores em reais, prazos, percentuais e tickers passam intactos.

Nomes não têm padrão confiável: ao montar o contexto, use `firstName(nome)` e, se o texto livre puder
citar sobrenomes da conta, `redactNames(texto, nomeCompleto)`.

## Minimização de dados enviados a um LLM

- Enviar: primeiro nome (ou apelido), valores agregados e posições estritamente necessários para a
  pergunta, e IDs internos opacos.
- Nunca enviar: CPF, e-mail, telefone, nome completo, endereço, credenciais, tokens de sessão.
- Carteira inteira só por ferramenta e sob demanda, nunca despejada no prompt de perguntas genéricas.

## Requisitos do provedor

- Plano de **API sem treinamento com dados do cliente** (e retenção zero quando houver).
- Nunca usar endpoints ou apps de consumo.
- Registrar o provedor e a região nesta página e na Política de Privacidade antes de ativar.

## Checklist antes de ligar o LLM

1. Política de Privacidade (seção 9) e termos revisados pelo jurídico, com o provedor nomeado.
2. Interruptor "Usar assistente com IA / memória personalizada" e botão "Limpar histórico e memória"
   (exclusão real no Postgres) publicados nas configurações do assistente.
3. Teste de integração que inspeciona o payload enviado ao provedor: 0% de e-mail, telefone, documento
   ou credencial.
4. Cotas por plano (`quotas.aiTurnsPerDay`) e teto de custo aplicados na rota do agente.
5. Eval do dataset (`src/lib/ai/eval/`) sem regressão nos casos de segurança.

## Dataset de avaliação

`src/lib/ai/eval/dataset.ts` guarda as perguntas e `harness.ts` roda o motor determinístico sobre elas
(`npx vitest run src/lib/ai/eval`). Para trocar perguntas típicas por reais, exporte candidatos já
sanitizados e sem `user_id`:

```bash
DATABASE_URL=... node --experimental-strip-types scripts/export-eval-candidates.mjs > candidatos.json
```

Revise o arquivo à mão antes de copiar qualquer pergunta para o dataset.
