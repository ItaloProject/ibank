import { jwtVerify, SignJWT } from "jose";
import { getJwtSecret } from "@/lib/auth";

/** Sessão do dono de pizzaria com conta própria do cardápio (não é conta do Muvo): vale 7 dias */
export const DIAS_SESSAO_CONTA = 7;

export type SessaoConta = { kind: "conta"; contaId: string; email: string; nome: string };

export async function assinarSessaoConta(sessao: Omit<SessaoConta, "kind">): Promise<string> {
  return new SignJWT({ ...sessao, kind: "conta" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(`${DIAS_SESSAO_CONTA}d`)
    .sign(getJwtSecret());
}

/** Devolve a sessão da conta do cardápio, ou null se o token for inválido, expirado ou de outro tipo */
export async function lerSessaoConta(token: string): Promise<SessaoConta | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    if (payload.kind !== "conta" || typeof payload.contaId !== "string" || typeof payload.email !== "string") return null;
    return { kind: "conta", contaId: payload.contaId, email: payload.email, nome: String(payload.nome ?? "") };
  } catch {
    return null;
  }
}
