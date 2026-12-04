-- Totais diários vindos da API do XMenu, base do relatório semanal.
-- Guardamos só agregados por dia (nada de venda a venda nem dados de cliente) para o banco
-- crescer pouco. Quem grava é a rotina de sincronização (service role); usuários só leem as
-- unidades a que têm acesso.

create table if not exists public.xmenu_daily_totals (
  unit_id uuid not null references public.units (id) on delete cascade,
  sale_date date not null,
  sales_count integer not null default 0,
  people integer not null default 0,
  -- Vendas com nota fiscal (NFC-e + MEI): o mesmo critério do faturamento do painel.
  fiscal_revenue numeric(14, 2) not null default 0,
  payments_total numeric(14, 2) not null default 0,
  service_charge numeric(14, 2) not null default 0,
  items_total numeric(14, 2) not null default 0,
  receipts_without_invoice_count integer not null default 0,
  receipts_without_invoice_total numeric(14, 2) not null default 0,
  synced_at timestamptz not null default now(),
  primary key (unit_id, sale_date)
);

-- Quantidade e valor por produto e dia. from_combo = parte de um combo (ex.: acompanhamentos
-- de um prato "à moda"), que conta quantidade mas não tem valor próprio.
create table if not exists public.xmenu_daily_products (
  unit_id uuid not null references public.units (id) on delete cascade,
  sale_date date not null,
  product_name text not null,
  from_combo boolean not null default false,
  group_name text,
  subgroup_name text,
  qty numeric(12, 3) not null default 0,
  amount numeric(14, 2) not null default 0,
  primary key (unit_id, sale_date, product_name, from_combo)
);

-- Quantidade por vendedor, produto e dia (ranking, campanhas e a futura visão dos maîtres).
create table if not exists public.xmenu_daily_seller_products (
  unit_id uuid not null references public.units (id) on delete cascade,
  sale_date date not null,
  seller_name text not null,
  product_name text not null,
  qty numeric(12, 3) not null default 0,
  primary key (unit_id, sale_date, seller_name, product_name)
);

-- Entregas por dia e origem. origin: 'ifood' (pedido com código de marketplace) ou 'telefone'.
create table if not exists public.xmenu_daily_delivery (
  unit_id uuid not null references public.units (id) on delete cascade,
  sale_date date not null,
  origin text not null,
  is_pickup boolean not null default false,
  orders integer not null default 0,
  amount numeric(14, 2) not null default 0,
  delivery_fee numeric(14, 2) not null default 0,
  primary key (unit_id, sale_date, origin, is_pickup)
);

alter table public.xmenu_daily_totals enable row level security;
alter table public.xmenu_daily_products enable row level security;
alter table public.xmenu_daily_seller_products enable row level security;
alter table public.xmenu_daily_delivery enable row level security;

drop policy if exists xdt_select on public.xmenu_daily_totals;
create policy xdt_select on public.xmenu_daily_totals for select using (app_has_unit_access(unit_id));
drop policy if exists xdp_select on public.xmenu_daily_products;
create policy xdp_select on public.xmenu_daily_products for select using (app_has_unit_access(unit_id));
drop policy if exists xdsp_select on public.xmenu_daily_seller_products;
create policy xdsp_select on public.xmenu_daily_seller_products for select using (app_has_unit_access(unit_id));
drop policy if exists xdd_select on public.xmenu_daily_delivery;
create policy xdd_select on public.xmenu_daily_delivery for select using (app_has_unit_access(unit_id));
