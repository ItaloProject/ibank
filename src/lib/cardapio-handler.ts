import { CardapioDbNaoConfiguradaError } from "@/lib/cardapio-db";
import { json } from "@/lib/cardapio-acesso";

/** Sem CARDAPIO_DATABASE_URL a rota responde 500 com mensagem clara (o erro já é logado em cardapio-db). */
export function comBancoCardapio<A extends unknown[], R extends Response>(handler: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (e) {
      if (e instanceof CardapioDbNaoConfiguradaError) {
        return json({ error: "Banco do cardápio não configurado no servidor (CARDAPIO_DATABASE_URL)." }, 500);
      }
      throw e;
    }
  };
}
