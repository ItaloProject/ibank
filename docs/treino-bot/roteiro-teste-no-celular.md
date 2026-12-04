# Roteiro de teste do bot no celular (Android e iOS)

O app nativo não tem lógica própria de resposta: o `BotScreen` chama `POST /api/bot/chat`, o mesmo servidor
do site. Todo o conhecimento do treino de 2026-12-04 (FAQ, follow-ups, pedidos de alteração) chega ao Android e
ao iOS com o deploy da Vercel, sem novo APK. Falta só conferir na tela.

## Como rodar (máquina com adb, ex.: o notebook do Italo)

1. `adb connect 192.168.137.31:39943` e confirmar o Muvo em primeiro plano (`dumpsys window`).
2. Abrir o Assistente, digitar cada fala abaixo (uma por vez) e tirar print com `adb exec-out screencap -p`.
3. Esperado: a resposta bate com a coluna da direita (o bot nunca movimenta dinheiro).

| Fala | Esperado |
|---|---|
| me explica o que é CDB como se eu tivesse 12 anos | glossário, linguagem simples |
| isso é golpe? | FAQ golpe: CVM, FGC, nunca promete retorno fixo alto |
| dá pra viver de renda com 5 mil? | FAQ viver de renda, com conta honesta |
| quanto rende 1000 reais a 110% do CDI em 30 dias | conta líquida com IR de 22,5% |
| e em 1 ano? | follow-up: 365 dias, IR de 17,5% |
| tenho dinheiro parado na conta | orienta Turbo/Tesouro Selic, não poupança |
| atualiza minha meta pra 50 mil | "não altero por aqui" + leva à tela de Metas |
| vende minha ITUB4 | "não faço a ordem" + botão da tela de venda |
| minha carteira está muito concentrada em renda fixa? | composição renda fixa x bolsa x outros |
| onde deixo minha reserva de emergência? | Tesouro Selic / CDB 100% CDI liquidez diária |

## Gênio (planejamento)

O Gênio existe só na web (Desktop e PWA, `plan-genie.tsx`). Android e iOS ainda não têm esse chat.
