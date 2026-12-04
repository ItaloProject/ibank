/** `n` é o número da alternativa (0 nas ofertas de sim/não); `enviar` é o que vai ao servidor quando o número não serve. */
export type OpcaoResposta = { n: number; rotulo: string; enviar?: string };

const RODAPE = /\n*\s*Responda com o número ou escreva do seu jeito\.?\s*$/;
const LINHA = /^\s*(\d)\.\s+(.+?)\s*$/;

/**
 * Pergunta com alternativas numeradas do robô ("1. R$ 1.000", "2. R$ 5.000"…): separa o enunciado das opções,
 * para o site mostrar botões tocáveis. Devolve null quando a resposta não é uma pergunta desse tipo.
 */
export function partirOpcoes(texto: string): { enunciado: string; opcoes: OpcaoResposta[] } | null {
  if (!RODAPE.test(texto)) return null;
  const corpo = texto.replace(RODAPE, "");
  const linhas = corpo.split("\n");
  const opcoes: OpcaoResposta[] = [];
  let primeira = linhas.length;
  for (let i = linhas.length - 1; i >= 0; i--) {
    const l = linhas[i];
    if (!l.trim()) {
      if (opcoes.length) break;
      continue;
    }
    const m = LINHA.exec(l);
    if (!m) break;
    opcoes.unshift({ n: Number(m[1]), rotulo: m[2] });
    primeira = i;
  }
  if (opcoes.length < 2) return null;
  return { enunciado: linhas.slice(0, primeira).join("\n").trim(), opcoes };
}

/** O que mandar ao servidor quando a pessoa toca numa opção: o número, que ele já entende. */
export const respostaDaOpcao = (o: OpcaoResposta) => o.enviar ?? String(o.n);

/** Oferta de próximo passo ("Quer que eu compare…?", "Posso explicar…?"): vira dois botões, sim e agora não. */
export function ofertaDe(texto: string): OpcaoResposta[] | null {
  const ultimo = texto.trim().split(/\n\s*\n/).pop() ?? "";
  if (!/^(?:Quer|Posso)\b[^\n]*\?$/.test(ultimo.trim())) return null;
  return [
    { n: 0, rotulo: "Sim", enviar: "sim" },
    { n: 0, rotulo: "Agora não", enviar: "agora nao" },
  ];
}

/** Resposta em markdown simples do servidor, como texto corrido para telas sem markdown. */
export const markdownParaTexto = (texto: string) => texto.replace(/\*\*(.+?)\*\*/g, "$1");
