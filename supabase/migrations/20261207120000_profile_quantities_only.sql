-- Perfil "só quantidades" (maîtres): não vê nenhum valor em R$. O bloqueio é no banco:
-- as tabelas com valores deixam de responder para esse perfil, e as quantidades chegam por
-- funções que devolvem só colunas de quantidade (e o % da meta, sem os valores).

alter table public.profiles add column if not exists sees_values boolean not null default true;

create or replace function public.app_sees_values()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select public.app_is_admin()
    or coalesce((select sees_values from public.profiles where id = auth.uid()), false);
$$;

-- Quem não vê valores também não edita nada (metas, importações, vendedores, campanha).
create or replace function public.app_can_edit_unit(p_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select
    public.app_is_admin()
    or (
      public.app_sees_values()
      and exists (select 1 from public.profile_units where profile_id = auth.uid() and unit_id = p_unit_id and can_edit = true)
    );
$$;

create or replace function public.app_has_any_edit_access()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select
    public.app_is_admin()
    or (
      public.app_sees_values()
      and exists (select 1 from public.profile_units where profile_id = auth.uid() and can_edit = true)
    );
$$;

-- Tabelas com valores: leitura só para quem vê valores.
drop policy if exists revenue_actuals_select on public.unit_revenue_actuals;
create policy revenue_actuals_select on public.unit_revenue_actuals
  for select using (public.app_has_unit_access(unit_id) and public.app_sees_values());

drop policy if exists revenue_targets_select on public.unit_revenue_targets;
create policy revenue_targets_select on public.unit_revenue_targets
  for select using (public.app_has_unit_access(unit_id) and public.app_sees_values());

drop policy if exists xdt_select on public.xmenu_daily_totals;
create policy xdt_select on public.xmenu_daily_totals
  for select using (public.app_has_unit_access(unit_id) and public.app_sees_values());

drop policy if exists xdp_select on public.xmenu_daily_products;
create policy xdp_select on public.xmenu_daily_products
  for select using (public.app_has_unit_access(unit_id) and public.app_sees_values());

drop policy if exists xdd_select on public.xmenu_daily_delivery;
create policy xdd_select on public.xmenu_daily_delivery
  for select using (public.app_has_unit_access(unit_id) and public.app_sees_values());

drop policy if exists audit_select on public.audit_log;
create policy audit_select on public.audit_log
  for select using (
    public.app_is_admin()
    or (public.app_sees_values() and entity_type <> 'user' and unit_id is not null and public.app_has_unit_access(unit_id))
  );

-- Quantidades por produto e dia, sem valor (para o relatório semanal de quem não vê valores).
create or replace function public.app_daily_product_qty(p_from date, p_to date)
returns table (unit_id uuid, sale_date date, product_name text, subgroup_name text, qty numeric)
language sql
stable
security definer
set search_path to 'public'
as $$
  select p.unit_id, p.sale_date, p.product_name, p.subgroup_name, p.qty
  from public.xmenu_daily_products p
  where not p.from_combo
    and p.sale_date between p_from and p_to
    and public.app_has_unit_access(p.unit_id)
  order by p.unit_id, p.sale_date, p.product_name, p.subgroup_name;
$$;

-- Pedidos de entrega por dia e origem, sem valor.
create or replace function public.app_daily_delivery_orders(p_from date, p_to date)
returns table (unit_id uuid, sale_date date, origin text, is_pickup boolean, orders integer)
language sql
stable
security definer
set search_path to 'public'
as $$
  select d.unit_id, d.sale_date, d.origin, d.is_pickup, d.orders
  from public.xmenu_daily_delivery d
  where d.sale_date between p_from and p_to
    and public.app_has_unit_access(d.unit_id)
  order by d.unit_id, d.sale_date, d.origin, d.is_pickup;
$$;

-- Último dia com vendas do XMenu nas unidades do usuário (só a data).
create or replace function public.app_last_xmenu_day()
returns date
language sql
stable
security definer
set search_path to 'public'
as $$
  select max(t.sale_date) from public.xmenu_daily_totals t where public.app_has_unit_access(t.unit_id);
$$;

-- % da meta de faturamento por unidade no mês, sem os valores. unit_id nulo = total das
-- unidades do usuário que têm meta.
create or replace function public.app_goal_progress(p_month date)
returns table (unit_id uuid, pct numeric)
language sql
stable
security definer
set search_path to 'public'
as $$
  with u as (
    select t.unit_id, t.target_amount, coalesce(a.actual_amount, 0) as actual_amount
    from public.unit_revenue_targets t
    left join public.unit_revenue_actuals a on a.unit_id = t.unit_id and a.ref_month = t.ref_month
    where t.ref_month = p_month and t.target_amount > 0 and public.app_has_unit_access(t.unit_id)
  )
  select unit_id, round(actual_amount / target_amount * 100, 1) from u
  union all
  select null, round(sum(actual_amount) / sum(target_amount) * 100, 1) from u having count(*) > 0;
$$;

revoke all on function public.app_daily_product_qty(date, date) from public, anon;
revoke all on function public.app_daily_delivery_orders(date, date) from public, anon;
revoke all on function public.app_last_xmenu_day() from public, anon;
revoke all on function public.app_goal_progress(date) from public, anon;
grant execute on function public.app_daily_product_qty(date, date) to authenticated;
grant execute on function public.app_daily_delivery_orders(date, date) to authenticated;
grant execute on function public.app_last_xmenu_day() to authenticated;
grant execute on function public.app_goal_progress(date) to authenticated;
