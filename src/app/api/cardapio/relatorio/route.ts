import { NextResponse } from "next/server";
import cardapioSql, { slugValido } from "@/lib/cardapio-db";
import { comBancoCardapio } from "@/lib/cardapio-handler";
import { json, opcoes, podeEditarPizzaria, usuarioCardapio, bloqueadoNoNormal } from "@/lib/cardapio-acesso";
import { mesValido, montarRelatorioVendas, type LinhaVenda } from "@/lib/relatorio-vendas";

export async function OPTIONS(request: Request) {
  return opcoes(request);
}

/**
 * Vendas do mês (horário de Brasília): todo pedido finalizado, em qualquer forma de pagamento.
 * Finalizado = pedido concluído, ou rodada de mesa cuja comanda foi fechada. Cancelados ficam de fora.
 */
async function tratarGET(request: Request) {
  const usuario = await usuarioCardapio(request);
  if (usuario instanceof NextResponse) return usuario;

  const url = new URL(request.url);
  const slug = url.searchParams.get("slug") ?? "";
  const mes = url.searchParams.get("mes") ?? "";
  if (!slugValido(slug)) return json({ error: "Código inválido" }, 400);
  if (!mesValido(mes)) return json({ error: "Mês inválido" }, 400);
  if (!(await podeEditarPizzaria(usuario, slug))) return json({ error: "Sem permissão" }, 403);
  const semPremium = await bloqueadoNoNormal(slug);
  if (semPremium) return semPremium;

  try {
    const linhas = await cardapioSql`
      SELECT p.numero, p.criado_em, p.modo, p.pagamento, p.pagamento_status, p.total
      FROM public.pedidos p
      LEFT JOIN public.comandas c ON c.id = p.comanda_id
      WHERE p.pizzaria_slug = ${slug}
        AND p.status <> 'cancelado'
        AND (p.status = 'concluido' OR c.status = 'fechada')
        AND to_char(p.criado_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = ${mes}
      ORDER BY p.criado_em`;

    const { pedidos, resumo } = montarRelatorioVendas(linhas as unknown as LinhaVenda[]);
    return json({ mes, pedidos, resumo });
  } catch (e) {
    // Erro com CORS, para o painel mostrar a mensagem em vez de "Failed to fetch"
    console.error("relatorio", e);
    return json({ error: "Não foi possível montar o relatório. Tente de novo." }, 500);
  }
}

export const GET = comBancoCardapio(tratarGET);
