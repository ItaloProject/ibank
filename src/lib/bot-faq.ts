/**
 * Perguntas frequentes de quem investe, respondidas sem IA: curiosidades que não são "o que é X"
 * (risco, imposto, vale a pena, privacidade). Regra do Muvo: orienta e explica o critério, nunca indica um papel
 * nem promete retorno. Texto curado e revisado, sem número que mude (taxa do dia vem de ratesReply).
 */

function norm(raw: string): string {
  return raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
}

type Faq = { id: string; test: (t: string) => boolean; text: string | ((t: string) => string) };

const SO_PERGUNTA = (t: string) => !/\d/.test(t);

const FII = /\b(?:fiis?|fundos? imobiliarios?)\b/;
const ACAO = /\b(?:acoes|acao)\b/;

const FAQS: Faq[] = [
  {
    id: "golpe",
    test: (t) =>
      (/\d{2,}\s*%.{0,40}\b(?:ao mes|por mes|ao dia|por dia|por semana|na semana|ao ano garantid\w*)\b/.test(t) ||
        /\b(?:dobr\w+|multiplic\w+) (?:meu |o |seu )?(?:dinheiro|capital)\b/.test(t) ||
        /\b(?:lucro|retorno|renda) garantid\w*\b/.test(t) ||
        /\b(?:piramide|golpe|esquema|promete\w*)\b/.test(t)) &&
      !/\b(?:cdi|selic|poupanca|juros compostos|quanto rende|simul\w*)\b/.test(t.replace(/\d+\s*%\s*do cdi/g, "")),
    text:
      "**Desconfie: isso tem cara de golpe.**\n\n" +
      "Nenhum investimento legítimo garante lucro alto e fixo. Como referência, a renda fixa rende perto de **1% ao mês** (o CDI). Promessa de **10%, 50% ou 100% ao mês**, \"garantido\", é o padrão de **pirâmide e esquema Ponzi**.\n\n" +
      "Antes de colocar dinheiro:\n" +
      "- Confira se a empresa é **autorizada pelo Banco Central ou pela CVM** (buscadores no site deles).\n" +
      "- Desconfie de **urgência**, \"vaga limitada\" e de pagar para **trazer amigos**.\n" +
      "- Retorno alto sempre vem com **risco alto**; se prometem alto e sem risco, alguém está mentindo.\n\n" +
      "Se já aplicou, não mande mais dinheiro, guarde as provas e denuncie na CVM ou na polícia.",
  },
  {
    id: "viver-de-renda",
    test: (t) => /\b(?:viver de renda|viver dos? (?:fiis?|dividendos|rendimentos|investimentos|juros)|independencia financeira|aposentar com (?:fiis?|dividendos))\b/.test(t) && SO_PERGUNTA(t),
    text:
      "**Dá para viver de renda, mas é questão de patrimônio e tempo.**\n\n" +
      "A conta é simples: **renda mensal = patrimônio × rendimento mensal**. Exemplo: para **R$ 3.000 por mês** com FIIs rendendo cerca de **0,8% ao mês**, você precisa de uns **R$ 375 mil** investidos. Os rendimentos variam e as cotas oscilam, então planeje com folga.\n\n" +
      "Como chegar lá: aporte todo mês, reinvista os rendimentos e diversifique (renda fixa, FIIs, ações). Na tela **Investir** você define a **meta de renda** e eu mostro o capital que falta e quanto aportar.",
  },
  {
    id: "acao-vs-fii",
    test: (t) =>
      ACAO.test(t) && FII.test(t) && /\b(?:diferenca|diferencas|ou|vs|versus|melhor|compensa|comparar)\b/.test(t) && SO_PERGUNTA(t),
    text:
      "**Ação × FII**\n\n" +
      "- **Ação**: um pedaço de **uma empresa**. O ganho vem da valorização e dos dividendos, que variam com o lucro.\n" +
      "- **FII**: uma cota de um **fundo** que investe em imóveis ou títulos imobiliários. Por lei, o fundo distribui no mínimo **95% do resultado de caixa** (em geral todo mês).\n" +
      "- **Imposto**: rendimento de FII é isento para pessoa física (nas regras atuais); lucro na venda paga **20%**, sem a isenção dos R$ 20 mil das ações (ações pagam 15% no swing).\n" +
      "- **Risco**: os dois oscilam. FII costuma ser mais previsível na renda; ação tem mais potencial de valorização (e de queda).\n\n" +
      "Não existe \"melhor\": o encaixe depende do seu perfil. O rebalanceamento mostra quanto de cada.",
  },
  {
    id: "melhor-investimento",
    test: (t) =>
      /\b(?:qual|quais) (?:e |sao )?(?:o |os )?(?:melhor|melhores) (?:investimentos?|aplicac\w+|lugar(?:es)? (?:para|pra) investir)\b/.test(t) || /\bonde (?:e )?melhor (?:investir|aplicar)\b/.test(t),
    text:
      "**Não existe \"o melhor\" para todo mundo.** Depende do objetivo, do prazo e do risco que você aguenta. Uma ordem que funciona:\n\n" +
      "1. **Reserva de emergência**: Tesouro Selic ou CDB 100% do CDI com liquidez diária (nunca poupança).\n" +
      "2. **Objetivos de curto e médio prazo**: renda fixa (CDB, LCI/LCA, Tesouro conforme o prazo).\n" +
      "3. **Longo prazo**: bolsa, FIIs e ETFs, na proporção do seu perfil.\n\n" +
      "Quer ver a divisão para o seu perfil? Peça o **rebalanceamento**.",
  },
  {
    id: "selic-cair",
    test: (t) => /\b(?:selic|juros)\b.*\b(?:cair|cai|baixar|baixa|subir|sobe|aumentar|aumenta|diminuir|diminui)\b|\bse a selic\b/.test(t) && SO_PERGUNTA(t),
    text:
      "**Quando a Selic muda**\n\n" +
      "**Se cair**: pós-fixados (Tesouro Selic, CDB % do CDI) passam a render menos; **prefixados e IPCA+ já comprados valorizam**; FIIs de papel recebem menos, mas FIIs de tijolo e ações costumam melhorar.\n" +
      "**Se subir**: pós-fixados rendem mais; prefixados e IPCA+ que você já tem **desvalorizam** no preço (marcação a mercado) se vendidos antes do vencimento.\n\n" +
      "Por isso a reserva fica em Selic/CDB diário: ela acompanha a taxa e não oscila.",
  },
  {
    id: "bolsa-vai-cair",
    test: (t) => /\b(?:bolsa|ibovespa|mercado|dolar|economia|acoes|fiis?|bitcoin)\b.*\b(?:vai|ira) (?:cair|subir|despencar|disparar|crescer|quebrar|melhorar|piorar)\b/.test(t) || /\b(?:previsao|prever|palpite)\b/.test(t),
    text:
      "**Ninguém sabe, e quem garante está vendendo algo.** O Muvo também não faz previsão de mercado.\n\n" +
      "O que você controla:\n" +
      "- **Prazo**: dinheiro que você vai usar em menos de 5 anos fica fora da bolsa.\n" +
      "- **Reserva de emergência**: assim você nunca é obrigado a vender na queda.\n" +
      "- **Diversificação e aportes regulares**: diluem o risco de comprar tudo no pior dia.",
  },
  {
    id: "cambio",
    test: (t) => /\b(?:dolar|euro)\b/.test(t) && /\b(?:quanto|qual|cotacao|hoje|agora|esta|ta)\b/.test(t) && SO_PERGUNTA(t),
    text:
      "O Muvo **não acompanha câmbio**, então não tenho a cotação do dia. Veja a oficial no site do **Banco Central** (bcb.gov.br).\n\n" +
      "Se a ideia é ter exposição ao dólar, o caminho comum é uma **fatia pequena** em BDRs ou ETFs internacionais (como IVVB11), sem tentar adivinhar o câmbio.",
  },
  {
    id: "custo-minimo",
    test: (t) => /\b(?:quanto custa|custo|taxa|minimo|valor minimo|preciso de quanto|com quanto)\b/.test(t) && /\b(?:tesouro|cdb|fiis?|fundos? imobiliarios?|acoes|acao|lci|lca)\b/.test(t) && /\b(?:investir|comecar|aplicar|comprar|entrar|custa)\b/.test(t) && SO_PERGUNTA(t),
    text: (t) => {
      const id = produtoCitado(t);
      if (id === "fiis") return "**FII**: você compra por **cota**; muitas custam entre R$ 8 e R$ 120, então dá para começar com poucos reais. Veja se a corretora cobra corretagem (a maioria cobra zero).";
      if (id === "acoes") return "**Ações**: dá para comprar no **fracionário** a partir de **1 ação** (poucos reais). O lote padrão é 100, mas ninguém é obrigado a comprar lote. Veja corretagem (a maioria cobra zero) e a taxa de custódia.";
      if (id === "cdb" || id === "lci-lca") return "**CDB/LCI/LCA**: o mínimo **depende do banco ou da corretora**, de R$ 1 a R$ 1.000 ou mais. Não há taxa de entrada; o IR (CDB) é cobrado só sobre o lucro, na saída.";
      return "**Tesouro Direto**: dá para começar com cerca de **R$ 30** (a fração mínima de um título). O custo é a **taxa de custódia da B3 de 0,20% ao ano**, com isenção para o Tesouro Selic até R$ 10 mil e corretoras com taxa zero. O IR é só sobre o lucro, na saída.";
    },
  },
  {
    id: "prejuizo-bolsa",
    test: (t) =>
      /\b(?:perdendo|perdi|prejuizo|no vermelho|caindo|despencou|desabou)\b/.test(t) && /\b(?:bolsa|acoes|acao|fiis?|investimentos?)\b/.test(t) && !/\b(?:negativ[ao]|por ?que)\b/.test(t) && SO_PERGUNTA(t),
    text:
      "**Queda não é prejuízo até você vender.** Antes de qualquer decisão:\n\n" +
      "1. **A tese mudou?** Se a empresa ou o fundo continua igual e só o preço caiu, vender na queda realiza a perda.\n" +
      "2. **O prazo é longo?** Dinheiro que você só usa daqui a 5 anos ou mais aguenta oscilação.\n" +
      "3. **A reserva está completa?** Se não, vender o que caiu para cobrir imprevisto é o pior cenário.\n" +
      "4. **Está concentrado?** Se um só papel pesa demais, diversifique com **novos aportes**, sem vender.\n\n" +
      "Veja o **rebalanceamento** para saber onde aportar pelo seu perfil.",
  },
  {
    id: "cdb-taxa-vale",
    test: (t) => /\b(?:cdb|lc|rdb|lci|lca)\b/.test(t) && /\b\d{2,3}\s*%/.test(t) && /\b(?:vale a pena|e bom|compensa|e muito|e pouco|e alto|e baixo|esta bom)\b/.test(t),
    text: (t) => {
      const pct = Number(t.match(/\b(\d{2,3})\s*%/)?.[1] ?? 0);
      const isento = /\blc[ia]\b/.test(t);
      const equiv = isento ? `uma LCI/LCA de ${pct}% do CDI equivale a um CDB de cerca de **${Math.round(pct / 0.825)}%** em 1 ano` : `depois do IR (17,5% em 1 ano), ${pct}% do CDI vira cerca de **${Math.round(pct * 0.825)}% do CDI livre de imposto**, que é o que uma LCI/LCA paga`;
      const aviso =
        pct >= 130
          ? "Taxa **muito acima do mercado**: isso costuma vir de banco pequeno ou de risco extra. Confirme se o emissor é autorizado pelo Banco Central e **não ponha acima de R$ 250 mil** (limite do FGC)."
          : pct >= 100
            ? "É uma taxa **boa** para um título de banco grande. Confira o prazo e a liquidez: dinheiro preso até o vencimento não serve para a reserva."
            : "Abaixo de 100% do CDI é fraco: o Tesouro Selic rende o equivalente sem esforço.";
      return `**CDB a ${pct}% do CDI**\n\nEm números: ${equiv}.\n\n${aviso}\n\nPara simular com o seu valor: *quanto rendem 10 mil a ${pct}% do CDI em 12 meses?*`;
    },
  },
  {
    id: "ir-fii",
    test: (t) =>
      (/\b(?:imposto|ir|tribut\w*|declar\w*|isent\w*)\b/.test(t) && /\b(?:fiis?|fundos? imobiliarios?)\b/.test(t)) ||
      /\bfiis?\b.*\b(?:pagam?|paga|cobra\w*) (?:imposto|ir)\b/.test(t),
    text:
      "**Imposto em FII**\n\n" +
      "- **Rendimentos mensais** (os \"dividendos\"): **isentos de IR** para pessoa física, desde que o fundo seja negociado em bolsa, tenha pelo menos 100 cotistas e você tenha menos de 10% das cotas.\n" +
      "- **Lucro na venda** das cotas: **20% de IR** sobre o ganho. **Não existe** a isenção dos R$ 20 mil por mês que vale para ações; o recolhimento é por DARF até o último dia útil do mês seguinte.\n" +
      "- Prejuízo na venda pode ser compensado com lucro futuro em FIIs.\n\n" +
      "Na declaração anual, os FIIs entram em Bens e Direitos e os rendimentos isentos em Rendimentos Isentos. Confirme as regras vigentes com a Receita ou um contador.",
  },
  {
    id: "ir-acoes",
    test: (t) =>
      /\b(?:imposto|ir|tribut\w*|declar\w*|isent\w*|darf)\b/.test(t) && /\b(?:acoes|acao|bolsa|swing|day ?trade)\b/.test(t) && !/\b(?:fiis?|fundos? imobiliarios?)\b/.test(t),
    text:
      "**Imposto em ações**\n\n" +
      "- **Swing trade** (compra e venda em dias diferentes): **15% sobre o lucro**, com **isenção** se o total vendido no mês for **até R$ 20 mil**.\n" +
      "- **Day trade**: **20% sobre o lucro**, sem isenção.\n" +
      "- **Dividendos**: a regra para pessoa física tem mudado, então confirme a regra vigente com a Receita ou um contador.\n" +
      "- Prejuízo pode ser compensado com lucros futuros; guarde as notas de corretagem.\n\n" +
      "O recolhimento é por DARF até o último dia útil do mês seguinte. Esses limites podem mudar por lei.",
  },
  {
    id: "ir-renda-fixa",
    test: (t) =>
      /\b(?:imposto|ir|tribut\w*)\b/.test(t) && /\b(?:cdb|tesouro|renda fixa|lc[ia])\b/.test(t) && SO_PERGUNTA(t),
    text:
      "**Imposto na renda fixa**\n\n" +
      "CDB, Tesouro, debêntures comuns: o IR é **regressivo** e cobrado só sobre o lucro, na saída:\n" +
      "- até 180 dias: **22,5%**\n- 181 a 360 dias: **20%**\n- 361 a 720 dias: **17,5%**\n- acima de 720 dias: **15%**\n\n" +
      "**LCI e LCA** para pessoa física são **isentas**. O Tesouro Direto ainda tem taxa de custódia da B3 (0,20% ao ano, com isenção para parte pequena da carteira). A poupança também é isenta, mas rende menos.",
  },
  {
    id: "cdb-vs-lci",
    test: (t) =>
      SO_PERGUNTA(t) &&
      /\b(?:cdb|lc[ia])\b/.test(t) &&
      /\blc[ia]\b/.test(t) &&
      /\b(?:ou|vs|versus|diferenca|diferencas|melhor|compensa|contra|comparar|comparacao)\b/.test(t) &&
      (t.match(/\b(?:cdb|lci|lca)\b/g) ?? []).length >= 2,
    text:
      "**CDB × LCI/LCA**\n\n" +
      "- **IR**: o CDB tem imposto regressivo (22,5% a 15%); LCI e LCA são **isentas** para pessoa física.\n" +
      "- **Liquidez**: LCI/LCA costumam ter **carência** (90 dias ou mais); o CDB pode ter liquidez diária.\n" +
      "- **FGC**: os três são cobertos até R$ 250 mil por CPF e por instituição.\n\n" +
      "**Como comparar de verdade**: olhe o rendimento depois do imposto. Em 1 ano (IR 17,5%), uma LCI de **90% do CDI** equivale a um CDB de cerca de **109%**; acima de 2 anos (IR 15%), a cerca de **106%**. Se o CDB do banco paga menos que isso, a LCI ganha.\n\n" +
      "Quer simular? Pergunte, por exemplo: *quanto rendem 10 mil com 90% do CDI em 12 meses?*",
  },
  {
    id: "cripto",
    test: (t) =>
      /\b(?:bitcoin|btc|ethereum|eth|cripto\w*)\b/.test(t) &&
      /\b(?:vale a pena|devo|compensa|investir|comprar|e bom|seguro|segura|arriscad\w+|risco|aposto|apostar)\b/.test(t) &&
      SO_PERGUNTA(t),
    text:
      "**Cripto: pode, mas com cuidado**\n\n" +
      "Cripto é **ativo de risco muito alto**: pode cair 50% ou mais em semanas, não tem garantia do FGC e não gera renda previsível. O Muvo não indica uma moeda específica nem promete retorno.\n\n" +
      "Regra que protege você:\n" +
      "1. **Reserva de emergência completa** primeiro (Tesouro Selic ou CDB 100% CDI com liquidez diária).\n" +
      "2. **Base em renda fixa**, depois bolsa/FIIs conforme o seu perfil.\n" +
      "3. Se ainda quiser cripto, uma **fatia pequena** (poucos % do patrimônio), com dinheiro que você aceitaria perder. **Nunca** com a reserva, dinheiro de dívida ou prazo curto.",
  },
  {
    id: "fii-vale",
    test: (t) =>
      /\b(?:vale a pena|compensa|e bom|e seguro|devo)\b/.test(t) && /\b(?:fiis?|fundos? imobiliarios?)\b/.test(t) && SO_PERGUNTA(t),
    text:
      "**FII vale a pena?** Depende do seu objetivo e prazo, não existe resposta única.\n\n" +
      "**A favor**: renda mensal, rendimentos isentos de IR para pessoa física (nas regras atuais), diversificação em imóveis com pouco dinheiro.\n" +
      "**Contra**: as cotas **oscilam** e o rendimento mensal **varia**; fundos de papel sobem com os juros, fundos de tijolo dependem de vacância; o lucro na venda paga 20% de IR.\n\n" +
      "Critério do Muvo: FII entra depois da reserva de emergência e dentro da fatia que o seu perfil permite. Veja a divisão ideal no **rebalanceamento** e a lista na tela **Investir**.",
  },
  {
    id: "corretora",
    test: (t) => /\b(?:melhor|qual|que|indica\w*|recomend\w*) (?:corretora|banco|plataforma|app)\b/.test(t) || /\b(?:abrir|trocar de) corretora\b/.test(t),
    text:
      "O Muvo **não indica corretora**, porque o melhor é o que serve para o seu uso. Compare estes critérios:\n\n" +
      "- **Custos**: corretagem zero para ações e FIIs é comum; veja taxa de custódia e de Tesouro.\n" +
      "- **Segurança**: autorizada pelo Banco Central ou pela CVM, com patrimônio segregado.\n" +
      "- **Produtos**: oferece o que você pretende comprar (Tesouro, CDB, bolsa)?\n" +
      "- **Atendimento e app**: estável e sem pegadinhas.\n\n" +
      "Dica: comece com uma só, evite pagar taxa de manutenção e desconfie de promessa de retorno garantido.",
  },
  {
    id: "dinheiro-seguro",
    test: (t) =>
      /\b(?:meu dinheiro|meu investimento|meus investimentos|meu saldo)\b/.test(t) && /\b(?:seguro|segura|guardado|protegido|roubar|sumir|perder)\b/.test(t) && /\b(?:muvo|aqui|app|site)\b/.test(t),
    text:
      "O Muvo **não guarda nem movimenta dinheiro**: o seu dinheiro fica no banco ou na corretora onde você investiu. Aqui você só **registra e acompanha** os valores que digitou, e eu só oriento, sem fazer ordem por você.",
  },
  {
    id: "dados-seguros",
    test: (t) =>
      /\b(?:meus dados|minhas informacoes|dados financeiros|privacidade|lgpd)\b/.test(t) ||
      (/\b(?:muvo|app|site|aplicativo)\b/.test(t) && /\b(?:seguro|segura|confiavel|vazar|vendem|compartilh\w*)\b/.test(t)),
    text:
      "**Seus dados no Muvo**\n\n" +
      "- Você digita os valores à mão: **não há integração com corretoras ou bancos**, então não acessamos suas contas.\n" +
      "- Os dados ficam **vinculados à sua conta**, em infraestrutura em nuvem, e **não são vendidos nem compartilhados** para marketing.\n" +
      "- Direitos da LGPD: você pode pedir cópia ou exclusão. Para apagar tudo: **Mais → Configurações → Excluir minha conta**.\n\n" +
      "Os detalhes estão na **Política de privacidade**.",
  },
];

/** Perguntas curtas sobre o último assunto: "é seguro?", "paga imposto?". */
const SEGURO_FOLLOWUP = /^(?:e |mas |entao )?(?:isso |ele |ela |esse |essa )?(?:e |eh )?(?:seguro|segura|arriscad[oa]|tem risco|perigoso|confiavel|da pra perder|posso perder|corro risco)(?: de verdade)?\??$/;
const IMPOSTO_FOLLOWUP = /^(?:e |mas )?(?:o |qual o |tem |paga |cobra |e o )?(?:imposto|ir|tributacao)(?: nele| nisso| disso| dele)?\??$|^(?:paga|tem|cobra) (?:imposto|ir)\??$/;

const SEGURANCA_POR_TERMO: Record<string, string> = {
  "tesouro-selic":
    "O **Tesouro Selic** tem o menor risco de calote do país: quem garante é o **Tesouro Nacional**. A oscilação diária é mínima e dá para resgatar em qualquer dia útil. O risco real é só de **rendimento** (acompanha a Selic) e de **inflação** no longo prazo.",
  "tesouro-direto":
    "O **Tesouro Direto** tem o menor risco de crédito do país (a garantia é o governo federal). Mas **títulos prefixados e IPCA+ oscilam** se você vender antes do vencimento (marcação a mercado) e pode haver perda. O **Selic** é o mais estável.",
  "tesouro-ipca": "O **Tesouro IPCA+** tem garantia do governo, mas **oscila** se você vender antes do vencimento (marcação a mercado): pode ter perda no resgate antecipado. Mantido até o vencimento, rende IPCA mais a taxa contratada.",
  "tesouro-prefixado": "O **Tesouro Prefixado** tem garantia do governo, mas o preço **oscila** se você vender antes do vencimento: se os juros subirem, o título vale menos. Mantido até o fim, rende a taxa combinada.",
  cdb: "O **CDB** tem a garantia do **FGC** até **R$ 250 mil por CPF e por instituição** (limite global de R$ 1 milhão a cada 4 anos). Acima disso, depende da saúde do banco; CDB que paga muito acima do mercado costuma vir de banco menor, ou seja, mais risco.",
  "lci-lca": "**LCI e LCA** têm a garantia do **FGC** até R$ 250 mil por CPF e por instituição. O risco principal é a **liquidez** (carência) e o emissor, se passar do limite do FGC.",
  poupanca: "A **poupança** é segura (FGC até R$ 250 mil), mas rende menos que Tesouro Selic ou CDB 100% CDI. O risco dela é **perder para a inflação**.",
  fiis: "**FII** não tem garantia: a cota **oscila** todo dia e o rendimento mensal **varia**. É risco de mercado, mas dá para reduzir diversificando entre fundos e tipos (papel, tijolo).",
  acoes: "**Ações** oscilam bastante e podem dar prejuízo, inclusive de capital. Por isso entram depois da reserva, com prazo longo (5 anos ou mais) e diversificação.",
  etfs: "**ETF** tem o risco do índice que acompanha: se o índice cai, o ETF cai. Dilui o risco de uma empresa só, mas não elimina o de mercado.",
  criptomoedas: "**Cripto** é de risco muito alto: oscila demais, sem garantia do FGC. Só fatia pequena, depois da reserva e da renda fixa.",
  "renda-fixa": "**Renda fixa** varia: Tesouro tem a garantia do governo; CDB/LCI/LCA têm o FGC até R$ 250 mil por CPF por instituição; debêntures não têm FGC. Prefixados oscilam se vendidos antes do vencimento.",
};

const IMPOSTO_POR_TERMO: Record<string, string> = {
  "tesouro-selic": "No Tesouro Selic o IR é **regressivo** sobre o lucro: 22,5% até 180 dias, 20% até 360, 17,5% até 720 e **15% acima de 720 dias**, mais a taxa de custódia da B3.",
  "tesouro-direto": "No Tesouro Direto o IR é **regressivo** sobre o lucro (22,5% a 15%), mais taxa de custódia da B3. O IOF só vale para resgate nos primeiros 30 dias.",
  cdb: "No CDB o IR é **regressivo** sobre o lucro: 22,5% até 180 dias, 20% até 360, 17,5% até 720 e **15% acima**. IOF só nos primeiros 30 dias.",
  "lci-lca": "**LCI e LCA são isentas** de IR para pessoa física: por isso podem pagar menos que um CDB e ainda render igual depois do imposto.",
  poupanca: "A **poupança é isenta** de IR para pessoa física, mas rende menos que Tesouro Selic ou CDB 100% CDI mesmo com o imposto.",
  fiis: "**Rendimentos de FII** são isentos de IR para pessoa física (nas regras atuais); o **lucro na venda** paga **20%**, sem a isenção dos R$ 20 mil das ações.",
  acoes: "**Ações**: 15% sobre o lucro no swing trade (isento se vender até R$ 20 mil no mês) e 20% no day trade.",
  etfs: "**ETF** paga **15%** sobre o lucro na venda, **sem** a isenção dos R$ 20 mil das ações, e não tem come-cotas.",
};

/** Produto citado na pergunta, para responder risco e imposto sem depender do assunto anterior. */
function produtoCitado(t: string): string | null {
  if (/\btesouro selic\b|\bselic\b/.test(t)) return "tesouro-selic";
  if (/\btesouro ipca\b/.test(t)) return "tesouro-ipca";
  if (/\btesouro prefixado\b/.test(t)) return "tesouro-prefixado";
  if (/\btesouro\b/.test(t)) return "tesouro-direto";
  if (/\bcdb\b/.test(t)) return "cdb";
  if (/\blc[ia]\b/.test(t)) return "lci-lca";
  if (/\bpoupanca\b/.test(t)) return "poupanca";
  if (/\b(?:fiis?|fundos? imobiliarios?)\b/.test(t)) return "fiis";
  if (/\b(?:acoes|acao|bolsa)\b/.test(t)) return "acoes";
  if (/\betfs?\b/.test(t)) return "etfs";
  if (/\b(?:bitcoin|cripto\w*)\b/.test(t)) return "criptomoedas";
  return null;
}

const RISCO_PERGUNTA = /\b(?:posso|da pra|da para|consigo|corro risco de|tem risco de|existe risco de|pode) (?:perder|dar prejuizo|ter prejuizo)\b|\b(?:e|eh) (?:seguro|segura|arriscad[oa]|confiavel)\b|\btem risco\b/;

export function faqReply(raw: string, lastTermId?: string | null): string | null {
  const t = norm(raw);
  if (!t) return null;
  if (RISCO_PERGUNTA.test(t) && SO_PERGUNTA(t)) {
    const id = produtoCitado(t);
    const texto = id ? SEGURANCA_POR_TERMO[id] : null;
    if (texto) return texto;
  }
  if (lastTermId) {
    if (SEGURO_FOLLOWUP.test(t)) return SEGURANCA_POR_TERMO[lastTermId] ?? null;
    if (IMPOSTO_FOLLOWUP.test(t)) return IMPOSTO_POR_TERMO[lastTermId] ?? null;
  }
  const hit = FAQS.find((f) => f.test(t));
  if (!hit) return null;
  return typeof hit.text === "function" ? hit.text(t) : hit.text;
}

export type RatesLite = { selicAnual: number; cdiAnual: number; ipca12m?: number | null };

function pct(n: number): string {
  return `${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

/** "Qual a Selic hoje?", "CDI atual": taxa do dia, quando o Muvo tem a cotação; sem ela, diz que não sabe. */
export function ratesReply(raw: string, rates: RatesLite | null | undefined): string | null {
  const t = norm(raw);
  if (/^(?:o que|oque|como|por ?que|explica|me explica)\b|\bdiferenca\b|\bsignifica\b/.test(t)) return null;
  const quer =
    /\b(?:selic|cdi|ipca|inflacao)\b/.test(t) &&
    /\b(?:hoje|atual|agora|taxa|esta|ta|anda|quanto|qual)\b/.test(t) &&
    !/\d/.test(t);
  if (!quer) return null;
  if (!rates) {
    return "Não consegui a cotação das taxas agora. Confira a Selic e o CDI no site do Banco Central (bcb.gov.br) ou da B3.";
  }
  const linhas = [`- **Selic**: ${pct(rates.selicAnual)} ao ano`, `- **CDI**: ${pct(rates.cdiAnual)} ao ano`];
  if (rates.ipca12m != null) linhas.push(`- **IPCA** (12 meses): ${pct(rates.ipca12m)}`);
  const so = /\bselic\b/.test(t) ? "selic" : /\bcdi\b/.test(t) ? "cdi" : /\b(?:ipca|inflacao)\b/.test(t) ? "ipca" : null;
  const lista = so === "selic" ? linhas.slice(0, 1) : so === "cdi" ? linhas.slice(1, 2) : so === "ipca" && rates.ipca12m != null ? linhas.slice(2) : linhas;
  return `**Taxas de hoje**\n\n${lista.join("\n")}\n\nO CDI anda colado na Selic: é a base de quase toda renda fixa. Fonte: Banco Central, atualizada pelo Muvo.`;
}
