# Treino ao vivo dos assistentes (04/12/2026)

Objetivo: conversar com os dois bots como uma pessoa normal (curiosidades, pedidos, pedidos de alteração, frases
soltas), achar onde eles falham, corrigir no código e travar com testes. Os dois bots são determinísticos (sem LLM):
a regra de ouro continua valendo, cálculo só no motor e o bot nunca movimenta dinheiro.

## Como repetir

A bancada roda as mesmas funções de resposta das telas, sem rede nem banco, com uma carteira e um mês fictícios
(`src/lib/treino/harness.ts`).

```bash
echo '{"bot":"investidor","turnos":["oi","o que é CDB?","e o imposto?"]}' > /tmp/treino.json
TREINO_IN=/tmp/treino.json TREINO_OUT=/tmp/treino.md npx vitest run src/lib/treino/sessao.live.test.ts
```

`bot` pode ser `investidor` (Assistente Muvo) ou `genio` (Muvo Gênio). A saída traz, por turno, a fala, a rota usada
(`faq`, `glossario:*`, `carteira:texto`, `conta:dias`, `web`, `AJUDA (sem resposta)`) e a resposta. Rota `web` ou
`AJUDA` numa pergunta que o bot deveria saber é a falha a corrigir. Limite conhecido: a bancada do Gênio não
mantém a memória do último item (follow-ups de "na verdade foram 60" são testados em `genie/context.test.ts`).

## O que foi testado

4 conversas, 124 falas: apresentação, carteira, glossário, contas de rendimento, reserva, imposto, risco, cripto,
corretora, privacidade, pedidos de alteração, golpe, curiosidades de mercado e, no Gênio, lançamento de gastos,
consultas ao mês, contas e follow-ups.

## Falhas encontradas e correção

| # | O que a pessoa disse | O que o bot fazia | Correção |
|---|---|---|---|
| 1 | "tô com 10 mil parado na conta, o que eu faço?" | ia para a web | `matchDinheiroParado`: ordem reserva, dívida cara, rebalanceamento |
| 2 | "qual a diferença entre CDB e LCI?", "compensa mais CDB ou LCI?" | engolido pela regra da reserva ("use Selic ou CDB") | `matchReservaProductChoice` só vale com reserva ou 2 produtos sem LCI/LCA; FAQ `cdb-vs-lci` com equivalência após IR |
| 3 | "qual a Selic hoje?" | resposta da reserva | `ratesReply` com Selic, CDI e IPCA do Muvo; sem cotação, diz que não tem |
| 4 | "devo vender ITUB4?" | só mostrava o saldo do papel | regra vender/comprar antes da regra do ticker: não indica papel isolado e não faz ordem |
| 5 | "e em 1 ano?" depois de uma conta em meses | ia para a web | `yieldMemory`: prazo (dias, semanas, meses, anos) e percentual ("e a 120%?") herdam a conta anterior |
| 6 | "é seguro?" / "e o imposto?" depois de um termo | sem resposta | follow-up por termo (`faqReply` com o último termo) |
| 7 | "posso perder dinheiro no tesouro selic?" | web | risco por produto citado |
| 8 | "tem imposto de renda em FII / ações / renda fixa?" | glossário genérico ou web | FAQs de IR com regra e aviso de conferir a regra vigente |
| 9 | "bitcoin vale a pena?" | web | FAQ de cripto: risco muito alto, só depois da reserva e em fatia pequena |
| 10 | "amigo disse que cripto dá 100% ao mês" | menu de ajuda | FAQ de golpe: o que checar (BC/CVM), sinais de pirâmide |
| 11 | "qual a melhor corretora?" | web | critérios, sem indicar |
| 12 | "meus dados estão seguros?" / "meu dinheiro fica seguro aqui?" | web | respostas alinhadas à política de privacidade |
| 13 | "atualiza minha meta pra 2 mil", "adiciona 500 na turbo" | resposta sobre outra coisa | `matchPedidoAlteracao`: diz com clareza que só consulta e aponta a tela certa |
| 14 | "quero guardar pra reserva, onde coloco?" | resposta genérica | Selic/CDB diário, nunca poupança, como montar |
| 15 | "o que é rebalancear?" | web | aliases no glossário |
| 16 | "valeu, ajudou muito" | sem resposta | sufixos em agradecimento |
| 17 | "como a minha meta é calculada?" | tela da meta | regex da explicação da meta aceita "calculada" |
| 18 | "quanto tenho?" dentro de frases maiores | respondia patrimônio | só a pergunta inteira vira patrimônio |
| 19 | "quanto tenho de renda fixa e quanto de variável?" | visão inteira | composição da carteira em percentuais |
| 20 | "me ajuda" | abria rebalanceamento | volta ao menu de ajuda |
| 21 | "dá pra viver de renda com FII?", "ação ou FII?", "qual o melhor investimento?", "se a Selic cair?", "a bolsa vai cair?", "quanto custa investir no tesouro?", "CDB 120% vale a pena?", "estou perdendo na bolsa" | mostrava lista de FIIs ou ia para a web | 8 FAQs novas, com critério e sem prometer retorno |
| 22 | Gênio: "botei 80 reais de gasolina" | não entendia | `botei N de X` vira gasto |
| 23 | Gênio: "gastei 50" | criava o item "Gastei" | pergunta "Em que você gastou R$ 50?" e completa com a resposta |
| 24 | Gênio: "quanto falta pagar?" | web | consulta `pagar`: planejado menos gasto, por item |
| 25 | Gênio: "qual o total dos fixos?" | web | consulta de fixos aceita total/soma/valor |
| 26 | Gênio: "quanto vou ter em 10 anos se guardar 500 por mês a 1% ao mês?" | "Valor inicial R$ 10,00" | prazo não é mais lido como valor inicial |
| 27 | Gênio: "na verdade foram 60" sem contexto | criava item "Na verdade foram" | frase de correção sem item vira "não entendi" |

## Lições

1. **Regra mais larga ganha de regra mais específica.** A escolha de produto da reserva casava com tudo que citava CDB.
   Cada atalho precisa de uma condição de entrada estreita e de um teste de pergunta vizinha.
2. **Follow-up é a metade da conversa.** Gente fala "e em 1 ano?", "é seguro?", "e a 120%?". Toda resposta que
   guarda contexto (conta, termo) precisa herdar prazo, percentual e assunto.
3. **Pedido de alteração tem que ser respondido como pedido.** Se o bot não altera, diz isso e leva à tela certa.
4. **Honestidade em mercado.** Sem previsão, sem indicar papel nem corretora, taxa do dia só da fonte do Muvo, aviso
   de "regra vigente" em imposto, alerta de golpe quando a promessa não fecha.
5. **Pergunta educativa não é "tela".** Perguntar de FII ou de risco não é pedir a lista de FIIs
   (`detectIntent` manda para `help` quando há FAQ).
6. **Reserva é sempre Tesouro Selic ou CDB 100% CDI com liquidez diária, nunca poupança**, em qualquer caminho.

## Onde está o conhecimento

- `src/lib/bot-faq.ts`: FAQs curadas, follow-ups de risco e imposto, taxas do dia.
- `src/lib/bot-local.ts`: dinheiro parado, pedido de alteração, venda/compra de papel, composição da carteira.
- `src/lib/genie/local-answer.ts`: `yieldMemory` e follow-ups de prazo e percentual.
- `src/lib/genie/parse.ts`, `translate.ts`, `answer.ts`: Gênio (gasto sem nome, falta pagar, fixos, "botei").
- Paridade cliente/servidor: `investor-bot.tsx` e `server/bot-local.ts` + `api/bot/chat` usam o mesmo `faqReply`.
- Testes: `src/lib/treino/treino.test.ts` (conversas), `bot-eval.test.ts` (casos novos).

## Próximas rodadas

- Gênio: bancada com memória de itens para treinar follow-ups ("mais 20 nele", "na verdade é 60").
- Ouvir as perguntas reais que caem em `sem_resposta` (tabela `bot_feedback`) e transformar em FAQ.
- Trocar os textos de imposto por revisão de contador a cada mudança de lei.
