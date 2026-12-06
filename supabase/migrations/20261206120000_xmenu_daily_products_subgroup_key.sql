-- O mesmo nome de produto pode existir em dois subgrupos (Midway: CHOPP HEINEKEN em CERVEJAS e em
-- HAPPY HOUR). Com a chave só pelo nome, as quantidades dos dois iam para um subgrupo só.
-- O subgrupo passa a fazer parte da chave; '' = sem subgrupo.
update public.xmenu_daily_products set subgroup_name = '' where subgroup_name is null;
alter table public.xmenu_daily_products alter column subgroup_name set default '';
alter table public.xmenu_daily_products alter column subgroup_name set not null;
alter table public.xmenu_daily_products drop constraint xmenu_daily_products_pkey;
alter table public.xmenu_daily_products
  add primary key (unit_id, sale_date, product_name, from_combo, subgroup_name);
