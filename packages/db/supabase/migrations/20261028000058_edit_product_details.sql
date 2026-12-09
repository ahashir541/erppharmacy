-- Edit product: everything an owner may need to fix after an import, not only the selling price.
--   generic, company, how it is sold (piece / pack / bottle ...), the big pack (carton / box) and how
--   many items are in it, and the purchase price (trade price of one item).
-- Quantities are kept in the smallest unit, so renaming the unit or changing the big pack never
-- changes the stock; old bills keep the pack size they were sold with.
create or replace function public.edit_product_details(p_product uuid, p jsonb, p_session uuid default null)
returns void
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_actor(p_session);
  tid uuid := app.tenant_id();
  prod products;
  base_pu product_units;
  v_code text; big text; n bigint; uid_unit uuid; big_pu uuid;
begin
  perform app.require_decision(uid, 'product.manage', coalesce(app.device_branch_id(),
    (select id from branches where tenant_id = tid order by created_at limit 1)), null, null, 'other');
  select * into prod from products where id = p_product and tenant_id = tid and archived_at is null;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;

  if p ? 'generic' then
    if coalesce(trim(p ->> 'generic'), '') = '' then update products set generic_id = null where id = prod.id;
    else
      insert into generics (tenant_id, name, created_by) values (tid, trim(p ->> 'generic'), uid) on conflict (tenant_id, name) do nothing;
      update products set generic_id = (select id from generics where tenant_id = tid and name = trim(p ->> 'generic')) where id = prod.id;
    end if;
  end if;
  if p ? 'company' then
    if coalesce(trim(p ->> 'company'), '') = '' then update products set manufacturer_id = null where id = prod.id;
    else
      insert into manufacturers (tenant_id, name, created_by) values (tid, trim(p ->> 'company'), uid) on conflict (tenant_id, name) do nothing;
      update products set manufacturer_id = (select id from manufacturers where tenant_id = tid and name = trim(p ->> 'company')) where id = prod.id;
    end if;
  end if;

  select * into base_pu from product_units where product_id = prod.id and factor_to_base = 1 and archived_at is null order by created_at limit 1;

  -- How one item is sold: piece, pack, bottle ... (a new name for the smallest unit; stock unchanged)
  v_code := lower(trim(coalesce(p ->> 'base_unit', '')));
  if v_code <> '' then
    insert into units (tenant_id, code, name, created_by) values (tid, v_code, initcap(v_code), uid) on conflict (tenant_id, code) do nothing;
    select u.id into uid_unit from units u where u.tenant_id = tid and u.code = v_code;
    update products set base_unit_id = uid_unit where id = prod.id;
    if base_pu.id is not null then update product_units set unit_id = uid_unit where id = base_pu.id; end if;
  end if;

  -- The big pack: carton or box with n items; blank or 1 removes it.
  if p ? 'pack_unit' then
    big := lower(trim(coalesce(p ->> 'pack_unit', '')));
    n := app.try_bigint(p ->> 'pack_factor');
    update product_units pu set archived_at = now()
      where pu.product_id = prod.id and pu.archived_at is null and pu.factor_to_base > 1
        and (big = '' or coalesce(n, 0) <= 1 or pu.factor_to_base <> n
             or pu.unit_id <> (select id from units where tenant_id = tid and units.code = big));
    if big <> '' and coalesce(n, 0) > 1 then
      insert into units (tenant_id, code, name, created_by) values (tid, big, initcap(big), uid) on conflict (tenant_id, code) do nothing;
      select pu.id into big_pu from product_units pu join units u on u.id = pu.unit_id
        where pu.product_id = prod.id and pu.archived_at is null and u.code = big and pu.factor_to_base = n;
      if big_pu is null then
        insert into product_units (tenant_id, product_id, unit_id, factor_to_base)
        select tid, prod.id, u.id, n from units u where u.tenant_id = tid and u.code = big;
      end if;
    end if;
  end if;

  -- Purchase price of one item (trade price), used for new stock and as the purchase default.
  if p ? 'cost' and app.try_bigint(p ->> 'cost') is not null and base_pu.id is not null then
    perform public.set_price(base_pu.id, 'trade', app.try_bigint(p ->> 'cost'), 'Edited in Products', null, p_session);
  end if;
end $$;

-- The edit window also needs those fields.
create or replace function public.office_product_edit(p_product uuid, p_branch uuid) returns jsonb
language sql stable security invoker set search_path = public, app set enable_nestloop = off as $$
  select jsonb_build_object(
    'id', p.id, 'brand_name', p.brand_name, 'strength', p.strength, 'rack_location', p.rack_location,
    'reorder_level', p.reorder_level, 'rx_required', p.rx_required, 'is_controlled', p.is_controlled,
    'generic', (select name from generics where id = p.generic_id), 'company', (select name from manufacturers where id = p.manufacturer_id),
    'stock', (select coalesce(sum(qty_base), 0) from stock_balances where branch_id = p_branch and product_id = p.id),
    'base_unit', (select u.name from product_units pu join units u on u.id = pu.unit_id where pu.product_id = p.id and pu.factor_to_base = 1 and pu.archived_at is null limit 1),
    'base_code', (select code from units where id = p.base_unit_id),
    'cost', (select cp.amount from current_product_prices cp join product_units pu on pu.id = cp.product_unit_id
             where cp.product_id = p.id and cp.price_kind = 'trade' and pu.factor_to_base = 1 limit 1),
    'units', (select coalesce(jsonb_agg(jsonb_build_object('id', pu.id, 'name', u.name, 'code', u.code, 'factor', pu.factor_to_base,
                'price', (select amount from current_product_prices cp where cp.product_unit_id = pu.id and cp.price_kind = 'retail' and cp.branch_id is null limit 1))
                order by pu.factor_to_base), '[]')
              from product_units pu join units u on u.id = pu.unit_id where pu.product_id = p.id and pu.archived_at is null))
  from products p where p.id = p_product and p.archived_at is null
$$;
