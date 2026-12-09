-- Usuários que já deixaram rastro (auditoria ou autoria de metas, faturamento, vendas e campanha).
-- Esses não podem ser excluídos sem apagar o histórico: o painel só oferece "desativar" para eles.
create or replace function public.app_users_with_history()
returns setof uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select id from (
    select actor_id as id from public.audit_log
    union select created_by from public.unit_revenue_targets
    union select updated_by from public.unit_revenue_targets
    union select updated_by from public.unit_revenue_actuals
    union select updated_by from public.seller_category_sales
    union select created_by from public.campaign_items
    union select updated_by from public.campaign_items
    union select updated_by from public.seller_campaign_sales
  ) h
  where id is not null and public.app_is_admin();
$$;

revoke all on function public.app_users_with_history() from public, anon;
grant execute on function public.app_users_with_history() to authenticated;
