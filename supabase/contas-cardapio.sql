-- Contas do painel do cardápio (donos de pizzaria): e-mail e senha próprios, separados do cadastro do Muvo.
-- A pizzaria que cada conta edita vem da lista Acessos, pelo mesmo e-mail.
CREATE TABLE IF NOT EXISTS public.contas_cardapio (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  nome text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS contas_cardapio_email_unico ON public.contas_cardapio (lower(email));
-- Só o servidor lê e grava: nenhuma política para o público
ALTER TABLE public.contas_cardapio ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contas_cardapio FROM anon, authenticated;
