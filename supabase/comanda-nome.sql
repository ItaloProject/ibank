-- Nome de quem está na mesa (opcional), mostrado nos cupons e nos pedidos da comanda
alter table public.comandas add column if not exists cliente_nome text check (char_length(cliente_nome) <= 40);
