import { NextResponse } from "next/server";
import cardapioSql from "@/lib/cardapio-db";
import { comBancoCardapio } from "@/lib/cardapio-handler";
import { json, opcoes, podeEditarPizzaria, usuarioCardapio, bloqueadoNoNormal } from "@/lib/cardapio-acesso";
import { nomeNaMesa, totalComanda } from "@/lib/comanda";

export async function OPTIONS(request: Request) {
  return opcoes(request);
}

/** Detalhe da comanda: cada rodada com seus itens, e o total */
async function tratarGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const usuario = await usuarioCardapio(request);
  if (usuario instanceof NextResponse) return usuario;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Comanda inválida" }, 400);

  const [comanda] = await cardapioSql`SELECT id, pizzaria_slug, mesa, cliente_nome, status, pagamento, troco, total, aberta_em, fechada_em FROM public.comandas WHERE id = ${id}`;
  if (!comanda) return json({ error: "Comanda não encontrada" }, 404);
  if (!(await podeEditarPizzaria(usuario, comanda.pizzaria_slug))) return json({ error: "Sem permissão" }, 403);
  const semPremium = await bloqueadoNoNormal(comanda.pizzaria_slug);
  if (semPremium) return semPremium;

  const rodadas = await cardapioSql`
    SELECT id, numero, itens, subtotal, total, status, criado_em FROM public.pedidos WHERE comanda_id = ${id} ORDER BY criado_em`;
  const total = comanda.status === "aberta" ? totalComanda(rodadas.map((r) => ({ total: r.total as number, status: r.status as string }))) : Number(comanda.total);
  return json({ comanda: { ...comanda, total }, rodadas });
}

/** Coloca ou troca o nome de quem está na mesa; as rodadas já lançadas passam a mostrar o mesmo nome */
async function tratarPATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const usuario = await usuarioCardapio(request);
  if (usuario instanceof NextResponse) return usuario;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Comanda inválida" }, 400);

  const [comanda] = await cardapioSql`SELECT pizzaria_slug, mesa, status FROM public.comandas WHERE id = ${id}`;
  if (!comanda) return json({ error: "Comanda não encontrada" }, 404);
  if (!(await podeEditarPizzaria(usuario, comanda.pizzaria_slug))) return json({ error: "Sem permissão" }, 403);
  const semPremium = await bloqueadoNoNormal(comanda.pizzaria_slug);
  if (semPremium) return semPremium;
  if (comanda.status !== "aberta") return json({ error: "Essa comanda já está fechada" }, 400);

  const corpo = (await request.json().catch(() => null)) as { nome?: unknown } | null;
  const nome = nomeNaMesa(corpo?.nome);
  if (nome === null) return json({ error: "Nome muito longo (até 40 caracteres)" }, 400);

  const exibido = nome || `Mesa ${comanda.mesa}`;
  await cardapioSql`UPDATE public.comandas SET cliente_nome = ${nome || null} WHERE id = ${id}`;
  await cardapioSql`UPDATE public.pedidos SET cliente = jsonb_set(cliente, '{nome}', to_jsonb(${exibido}::text)) WHERE comanda_id = ${id}::uuid`;
  return json({ ok: true, cliente_nome: nome || null });
}

export const GET = comBancoCardapio(tratarGET);
export const PATCH = comBancoCardapio(tratarPATCH);
