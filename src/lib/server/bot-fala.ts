import { similar, distance } from "@/lib/genie/fuzzy";

/** Gírias e abreviações de chat, palavra inteira (texto em minúsculas, sem acento). */
const GIRIAS: [RegExp, string][] = [
  [/\bvcs?\b/g, "voce"],
  [/\bpq\b/g, "por que"],
  [/\bporq\b/g, "por que"],
  [/\boq\b/g, "o que"],
  [/\bo q\b/g, "o que"],
  [/\bq\b(?=\s+(?:e|eh|sao|significa|rende|faco|devo|fazer))/g, "que"],
  [/\bq(?:n)?to\b|\bqnt\b|\bquantu\b|\bkanto\b/g, "quanto"],
  [/\bqro\b|\bkero\b|\bqria\b/g, "quero"],
  [/\btbm?\b/g, "tambem"],
  [/\bhj\b/g, "hoje"],
  [/\bmt\b/g, "muito"],
  [/\bdnv\b/g, "de novo"],
  [/\bmsm\b/g, "mesmo"],
  [/\bblz\b/g, "beleza"],
  [/\bgrana\b/g, "dinheiro"],
  [/\bto\b(?=\s+(?:com|sem|pensando|querendo|precisando))/g, "estou"],
  [/\bn\b/g, "nao"],
  [/\bmeio ano\b/g, "6 meses"],
  [/\bum ano e meio\b/g, "18 meses"],
];

const NUMEROS: Record<string, string> = {
  um: "1", uma: "1", dois: "2", duas: "2", tres: "3", quatro: "4", cinco: "5", seis: "6", sete: "7", oito: "8", nove: "9", dez: "10", doze: "12", quinze: "15", vinte: "20", trinta: "30",
};

/** Palavras do assunto do Muvo; um erro de digitação perto delas é corrigido. */
const VOCAB = [
  "investir", "investimento", "investimentos", "investindo", "rendimento", "rendimentos", "rendendo", "carteira", "patrimonio", "tesouro",
  "poupanca", "reserva", "emergencia", "vender", "comprar", "aplicar", "aplicacao", "dinheiro", "parado", "aposentadoria", "guardar",
  "acoes", "imobiliarios", "dividendos", "proventos", "rebalancear", "rebalanceamento", "diversificar", "diversificada", "concentrada",
  "inflacao", "liquidez", "vencimento", "rentabilidade", "corretora", "mensal", "mensais",
];
const VOCAB_SET = new Set(VOCAB);

/** Palavras reais parecidas com as do assunto: nunca são trocadas. */
const MANTER = new Set([
  "compras", "comprei", "comprou", "comprado", "vendem", "vendas", "vendi", "vendeu", "vendido", "investi", "investe", "investem", "investiu", "investiram",
  "aplicado", "aplicada", "aplicou", "aplicam", "guardei", "guardou", "guardado", "reservas", "carteiras", "carteiro", "rendeu", "rendem", "rende", "render",
  "rendi", "renda", "rendas", "parada", "parados", "paradas", "mensalmente", "liquido", "liquida", "vencido", "emergencias", "dinheiros",
]);

const DOMINIO = /^[a-z]+$/;

function corrigirDigitacao(t: string): string {
  return t.replace(/[a-z]+/g, (w) => {
    if (w.length < 5 || !DOMINIO.test(w) || VOCAB_SET.has(w) || MANTER.has(w)) return w;
    let melhor: string | null = null;
    for (const v of VOCAB) {
      if (!similar(w, v)) continue;
      if (!melhor || distance(w, v) < distance(w, melhor)) melhor = v;
    }
    return melhor ?? w;
  });
}

/**
 * Deixa a fala "natural" no formato que as regras entendem: "1k" vira "1 mil", "qro invstir 10k" vira
 * "quero investir 10 mil", "vc" vira "voce", "um ano" vira "1 ano". Não muda o sentido, só a escrita.
 */
export function limparFala(raw: string): string {
  let t = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, " ")
    .replace(/r\$\s*/g, "r$ ")
    .replace(/(\d)\s*(?:k|mil)\b/g, "$1 mil")
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, rep] of GIRIAS) t = t.replace(re, rep);
  t = corrigirDigitacao(t);
  t = t.replace(/\b(um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|doze|quinze|vinte|trinta)\s+(dias?|semanas?|mes(?:es)?|anos?)\b/g, (_, n: string, u: string) => `${NUMEROS[n]} ${u}`);
  return t.replace(/\s+/g, " ").trim();
}
