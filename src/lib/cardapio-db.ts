import postgres from "postgres";

export class CardapioDbNaoConfiguradaError extends Error {
  constructor() {
    super("CARDAPIO_DATABASE_URL não configurada");
    this.name = "CardapioDbNaoConfiguradaError";
  }
}

type Cliente = ReturnType<typeof postgres>;

// Banco do cardápio (projeto Supabase "Muvo foods"). Só o servidor do Muvo usa esta conexão.
const create = (): Cliente => {
  const url = process.env.CARDAPIO_DATABASE_URL;
  if (!url) throw new CardapioDbNaoConfiguradaError();
  return postgres(url, { ssl: "require", prepare: false, max: 3, idle_timeout: 20, onnotice: () => {} });
};

const cache = globalThis as unknown as { __cardapioSql?: Cliente };

// A variável só é lida no primeiro uso, em requisição. Importar este módulo nunca lança,
// senão o `next build` quebra ao coletar os dados das rotas quando a variável não existe no build.
function cliente(): Cliente {
  if (cache.__cardapioSql) return cache.__cardapioSql;
  let novo: Cliente;
  try {
    novo = create();
  } catch (e) {
    if (e instanceof CardapioDbNaoConfiguradaError) console.error(`[cardapio-db] ${e.message}`);
    throw e;
  }
  cache.__cardapioSql = novo;
  return novo;
}

const cardapioSql = new Proxy((() => {}) as unknown as Cliente, {
  apply: (_alvo, _this, args) => Reflect.apply(cliente() as unknown as (...a: unknown[]) => unknown, undefined, args),
  get: (_alvo, prop) => {
    const real = cliente();
    const valor = Reflect.get(real, prop, real);
    return typeof valor === "function" ? valor.bind(real) : valor;
  },
});

export default cardapioSql;

const SLUG = /^[a-z0-9][a-z0-9-]{0,48}$/;
export function slugValido(slug: string) {
  return SLUG.test(slug);
}

export const SUPABASE_URL = process.env.CARDAPIO_SUPABASE_URL ?? "";
