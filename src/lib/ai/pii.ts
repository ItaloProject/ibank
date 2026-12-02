/**
 * Sanitizador único de dados pessoais (PII). Toda saída de texto do usuário para fora do Muvo passa por
 * aqui: chamada a modelo de linguagem (`llm.ts`), pesquisa na web e texto guardado em `bot_feedback`.
 *
 * Remove o que identifica a pessoa sem ajudar a responder: CPF, CNPJ, e-mail, telefone, cartão, chave Pix
 * aleatória, chaves de API e senhas ditas no texto. Nomes não têm padrão confiável: use `firstName` ao
 * montar contexto e `redactNames` com os nomes conhecidos da conta. Valores em reais não são PII e passam.
 *
 * Código puro, sem dependência de servidor: funciona no navegador e nos testes.
 */

export type PiiKind = "cpf" | "cnpj" | "email" | "telefone" | "cartao" | "pix" | "segredo" | "nome";

export type PiiResult = { text: string; found: PiiKind[] };

const TAG: Record<PiiKind, string> = {
  cpf: "[CPF]",
  cnpj: "[CNPJ]",
  email: "[EMAIL]",
  telefone: "[TELEFONE]",
  cartao: "[CARTAO]",
  pix: "[CHAVE_PIX]",
  segredo: "[SEGREDO]",
  nome: "[NOME]",
};

function digits(s: string): string {
  return s.replace(/\D/g, "");
}

function cpfValido(raw: string): boolean {
  const d = digits(raw);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const t of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < t; i++) soma += Number(d[i]) * (t + 1 - i);
    const dv = ((soma * 10) % 11) % 10;
    if (dv !== Number(d[t])) return false;
  }
  return true;
}

function cnpjValido(raw: string): boolean {
  const d = digits(raw);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  for (const t of [12, 13]) {
    const pesos = t === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const soma = pesos.reduce((acc, p, i) => acc + p * Number(d[i]), 0);
    const dv = soma % 11 < 2 ? 0 : 11 - (soma % 11);
    if (dv !== Number(d[t])) return false;
  }
  return true;
}

function luhn(raw: string): boolean {
  const d = digits(raw);
  if (d.length < 13 || d.length > 19) return false;
  let soma = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    soma += n;
  }
  return soma % 10 === 0;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const CNPJ = /(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g;
const CPF = /(?<![\d.])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d]|\.\d)/g;
const CARTAO = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// Com DDI (+55), com DDD entre parênteses, ou celular de 11 dígitos começando pelo DDD. Nunca depois de "R$".
const TELEFONE =
  /(?<![\d.,])(?<!R\$\s?)(?:\+?55[\s-]?)?(?:\(\d{2}\)\s?|\d{2}[\s-]?)9?\d{4}[\s-]?\d{4}(?![\d])/g;
const SEGREDO_CHAVE = /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,})\b/g;
const SEGREDO_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi;
const SEGREDO_SENHA = /\b(senha|password|passwd|token|api[\s_-]?key|chave secreta)(\s*(?:[:=]|é|eh|foi|e)\s*)(\S{3,})/gi;

const DDDS_VALIDOS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92,
  93, 94, 95, 96, 97, 98, 99,
]);

function telefoneProvavel(raw: string): boolean {
  let d = digits(raw);
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return false;
  if (!DDDS_VALIDOS.has(Number(d.slice(0, 2)))) return false;
  // Sem separador nenhum, só celular (9 depois do DDD): evita confundir com valor em reais ou código.
  return /[\s()+-]/.test(raw.trim()) || (d.length === 11 && d[2] === "9");
}

/**
 * Troca dados pessoais do texto por marcadores ([EMAIL], [CPF]...) e diz o que achou.
 * Idempotente: sanitizar duas vezes dá o mesmo resultado.
 */
export function sanitizePii(input: string): PiiResult {
  const found = new Set<PiiKind>();
  const troca = (text: string, re: RegExp, kind: PiiKind, ok?: (m: string) => boolean) =>
    text.replace(re, (m) => {
      if (ok && !ok(m)) return m;
      found.add(kind);
      return TAG[kind];
    });

  let t = input;
  t = t.replace(SEGREDO_SENHA, (_m, label: string, sep: string) => {
    found.add("segredo");
    return `${label}${sep}${TAG.segredo}`;
  });
  t = troca(t, SEGREDO_BEARER, "segredo");
  t = troca(t, SEGREDO_CHAVE, "segredo");
  t = troca(t, EMAIL, "email");
  t = troca(t, UUID, "pix");
  t = troca(t, CNPJ, "cnpj", cnpjValido);
  t = troca(t, CPF, "cpf", cpfValido);
  t = troca(t, CARTAO, "cartao", luhn);
  t = troca(t, TELEFONE, "telefone", telefoneProvavel);
  return { text: t, found: [...found] };
}

/** Atalho: só o texto limpo. */
export function redactPii(input: string): string {
  return sanitizePii(input).text;
}

export function containsPii(input: string): boolean {
  return sanitizePii(input).found.length > 0;
}

/** Primeiro nome (ou apelido): é o único nome da pessoa que pode ir para um modelo externo. */
export function firstName(full: string | null | undefined): string {
  const nome = (full ?? "").trim().split(/\s+/)[0] ?? "";
  return nome.replace(/[^\p{L}'-]/gu, "").slice(0, 30);
}

/** Troca nomes conhecidos da conta (nome completo, sobrenomes) por [NOME]; o primeiro nome pode ficar. */
export function redactNames(input: string, fullName: string | null | undefined, { keepFirst = true } = {}): string {
  const partes = (fullName ?? "").trim().split(/\s+/).filter((p) => p.length >= 3);
  const alvo = keepFirst ? partes.slice(1) : partes;
  let t = input;
  for (const parte of alvo) {
    const esc = parte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    t = t.replace(new RegExp(`(?<![\\p{L}])${esc}(?![\\p{L}])`, "giu"), TAG.nome);
  }
  return t;
}
