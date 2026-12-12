-- Pack sizes: sell any product as a loose piece, a half pack, a full pack or a carton.
-- Stock is always kept in pieces (the smallest unit), so selling 3 pieces takes 3, a half pack of 10
-- takes 5 and a pack takes 10. Nothing changes until the owner sets it in Edit product.
--
-- Products that were entered as whole packs (stock 3 = 3 packs) can be converted once: the stock and
-- prices move to pieces (3 packs of 10 -> 30 pieces, Rs 700 a pack -> Rs 70 a piece). History is not
-- rewritten: the conversion is an extra stock correction plus a zero-cost layer, so the average cost
-- per piece comes out right. Bills sold before it are scaled when they are returned or voided.

create table if not exists product_pack_changes (
  id          uuid primary key default app.uuid_v7(),
  tenant_id   uuid not null references tenants (id),
  product_id  uuid not null,
  factor      bigint not null check (factor > 1),   -- 1 old unit = factor pieces
  changed_at  timestamptz not null default clock_timestamp(),
  created_by  uuid references users (id),
  foreign key (tenant_id, product_id) references products (tenant_id, id)
);
create index if not exists product_pack_changes_product on product_pack_changes (product_id, changed_at);
alter table product_pack_changes enable row level security;
drop policy if exists product_pack_changes_tenant on product_pack_changes;
create policy product_pack_changes_tenant on product_pack_changes for select using (tenant_id = app.tenant_id());

insert into units (tenant_id, code, name, created_by)
select t.id, x.code, x.name, null from tenants t cross join (values ('piece', 'Piece'), ('half_pack', 'Half pack'), ('pack', 'Pack'), ('carton', 'Carton')) x(code, name)
on conflict (tenant_id, code) do nothing;

-- How many pieces one old unit became for stock recorded before p_at.
create or replace function app.pack_scale_since(p_product uuid, p_at timestamptz) returns bigint
language sql stable security definer set search_path = public, app as $$
  select coalesce(round(exp(sum(ln(c.factor::numeric))))::bigint, 1)
  from product_pack_changes c where c.product_id = p_product and c.changed_at > p_at
$$;

-- A return or void of a bill sold before the conversion puts back pieces, not old packs; the same for
-- deleting a delivery received before it.
create or replace function app.scale_old_movement() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare at timestamptz;
begin
  if new.reference_line_id is null then return new; end if;
  if new.movement_type = 'sale_return' and new.reference_type in ('sale_void', 'sale_return') then
    select created_at into at from sale_lines where id = new.reference_line_id;
  elsif new.movement_type = 'adjust' and new.reference_type = 'grn_void' then
    select created_at into at from grn_lines where id = new.reference_line_id;
  else
    return new;
  end if;
  if at is not null and exists (select 1 from product_pack_changes where product_id = new.product_id and changed_at > at) then
    new.qty_base := new.qty_base * app.pack_scale_since(new.product_id, at);
  end if;
  return new;
end $$;
drop trigger if exists trg_scale_old_movement on stock_movements;
create trigger trg_scale_old_movement before insert on stock_movements for each row execute function app.scale_old_movement();

-- Purchase cost of one piece: the latest batch's average cost (all its layers), else the trade price.
create or replace function public.pos_product_cost(p_product uuid) returns bigint
language sql stable security definer set search_path = public, app as $$
  select coalesce(
    (select round(sum(l.total_cost)::numeric / nullif(sum(l.qty_base), 0))::bigint
       from batch_cost_layers l
      where l.batch_id = (select b.id from batches b join batch_cost_layers x on x.batch_id = b.id
                           where b.product_id = p_product and b.tenant_id = app.tenant_id() and x.total_cost > 0
                           order by x.occurred_at desc limit 1)),
    (select cp.amount from current_product_prices cp join product_units pu on pu.id = cp.product_unit_id
      where cp.product_id = p_product and cp.price_kind = 'trade' and pu.factor_to_base = 1 and pu.archived_at is null
        and cp.branch_id is null limit 1))
$$;
revoke all on function public.pos_product_cost(uuid) from public, anon;
grant execute on function public.pos_product_cost(uuid) to authenticated;

create or replace function app.unit_cost(p_product_unit uuid, p_batch uuid) returns bigint
language sql stable security definer set search_path = public, app as $$
  select round(coalesce(
           (select sum(l.total_cost)::numeric / nullif(sum(l.qty_base), 0) from batch_cost_layers l where l.batch_id = p_batch),
           public.pos_product_cost(pu.product_id)::numeric) * pu.factor_to_base)::bigint
  from product_units pu where pu.id = p_product_unit
$$;

-- One row per product and unit is allowed (archived rows count), so a unit that comes back with a
-- different size moves the old row to "<unit> (old)"; old bills keep their quantities.
create or replace function app.move_unit_aside(p_tenant uuid, p_product uuid, p_unit uuid, p_uid uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare pu product_units; u units; old_id uuid; k int := 0; v_code text;
begin
  select * into pu from product_units where product_id = p_product and unit_id = p_unit;
  if not found then return; end if;
  select * into u from units where id = p_unit;
  loop
    v_code := u.code || '_old' || case when k = 0 then '' else '_' || k end;
    insert into units (tenant_id, code, name, created_by)
      values (p_tenant, v_code, u.name || ' (old' || case when k = 0 then '' else ' ' || k end || ')', p_uid)
      on conflict (tenant_id, code) do nothing;
    select id into old_id from units where tenant_id = p_tenant and units.code = v_code;
    exit when not exists (select 1 from product_units where product_id = p_product and unit_id = old_id);
    k := k + 1;
  end loop;
  update product_units set unit_id = old_id, archived_at = coalesce(archived_at, now()) where id = pu.id;
end $$;

create or replace function app.ensure_product_unit(p_tenant uuid, p_product uuid, p_unit uuid, p_factor bigint, p_sort int, p_uid uuid)
returns uuid
language plpgsql security definer set search_path = public, app as $$
declare pu product_units; new_id uuid;
begin
  select * into pu from product_units where product_id = p_product and unit_id = p_unit;
  if found and pu.factor_to_base = p_factor then
    update product_units set archived_at = null, sort_order = p_sort where id = pu.id;
    return pu.id;
  end if;
  perform app.move_unit_aside(p_tenant, p_product, p_unit, p_uid);
  insert into product_units (tenant_id, product_id, unit_id, factor_to_base, sort_order, created_by)
    values (p_tenant, p_product, p_unit, p_factor, p_sort, p_uid) returning id into new_id;
  return new_id;
end $$;

-- p: {per_pack, pack_name (pack/box/strip/dozen/packet/bundle), half (bool), per_carton (packs in a carton),
--     stock_in_packs (bool: the stock and prices are for whole packs now; convert them to pieces once)}
create or replace function public.set_pack_sizes(p_product uuid, p jsonb, p_session uuid default null)
returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_actor(p_session);
  tid uuid := app.tenant_id();
  br uuid := coalesce(app.device_branch_id(), (select id from branches where tenant_id = tid order by created_at limit 1));
  prod products;
  base_pu product_units;
  old_unit units;
  n bigint := app.try_bigint(p ->> 'per_pack');
  m bigint := app.try_bigint(p ->> 'per_carton');
  half boolean := coalesce((p ->> 'half')::boolean, false);
  convert boolean := coalesce((p ->> 'stock_in_packs')::boolean, false);
  pack_code text := coalesce(nullif(lower(trim(p ->> 'pack_name')), ''), 'pack');
  piece_unit uuid; pack_unit uuid; half_unit uuid; carton_unit uuid;
  piece_pu uuid; pack_pu uuid; half_pu uuid; carton_pu uuid;
  keep uuid[] := '{}';
  r record;
  pack_price bigint;
begin
  perform app.require_decision(uid, 'product.manage', br, null, null, 'other');
  select * into prod from products where id = p_product and tenant_id = tid and archived_at is null for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  if n is not null and (n < 1 or n > 100000) then raise exception 'Pieces in one pack must be between 1 and 100000' using errcode = '22023'; end if;
  if m is not null and (m < 1 or m > 10000) then raise exception 'Packs in one carton must be between 1 and 10000' using errcode = '22023'; end if;
  if half and (n is null or n < 2 or n % 2 <> 0) then raise exception 'A half pack needs an even number of pieces in the pack (2, 4, 6 ...)' using errcode = '22023'; end if;

  select * into base_pu from product_units where product_id = prod.id and factor_to_base = 1 and archived_at is null order by created_at limit 1;
  if base_pu.id is null then raise exception 'This product has no unit to sell' using errcode = 'P0002'; end if;
  select * into old_unit from units where id = base_pu.unit_id;
  insert into units (tenant_id, code, name, created_by)
    select tid, x.code, x.name, uid from (values ('piece', 'Piece'), ('half_pack', 'Half pack'), ('carton', 'Carton')) x(code, name)
    on conflict (tenant_id, code) do nothing;
  select id into piece_unit from units where tenant_id = tid and code = 'piece';
  if pack_code not in ('pack', 'box', 'strip', 'dozen', 'packet', 'bundle') then pack_code := 'pack'; end if;
  insert into units (tenant_id, code, name, created_by) values (tid, pack_code, initcap(pack_code), uid) on conflict (tenant_id, code) do nothing;
  select id into pack_unit from units where tenant_id = tid and code = pack_code;
  select id into half_unit from units where tenant_id = tid and code = 'half_pack';
  select id into carton_unit from units where tenant_id = tid and code = 'carton';

  if convert then
    if coalesce(n, 0) < 2 then raise exception 'Enter how many pieces are in one pack first' using errcode = '22023'; end if;
    if exists (select 1 from product_units where product_id = prod.id and archived_at is null and factor_to_base > 1) then
      raise exception 'The stock of this product is already counted in pieces' using errcode = 'P0001';
    end if;
    if exists (select 1 from stock_counts sc where sc.tenant_id = tid and sc.status not in ('completed', 'cancelled', 'posted', 'closed')
               and exists (select 1 from stock_count_lines scl join batches b on b.id = scl.batch_id where scl.stock_count_id = sc.id and b.product_id = prod.id)) then
      raise exception 'Finish the open stock count of this product first' using errcode = 'P0001';
    end if;
    -- The old unit becomes the pack (its prices, batch prices, barcodes and open orders were all per
    -- pack, so they stay right); a new piece unit takes its place as the smallest unit.
    if old_unit.code in ('piece', 'unit', 'item') then
      perform app.move_unit_aside(tid, prod.id, pack_unit, uid);
      update product_units set unit_id = pack_unit, factor_to_base = n, sort_order = 2 where id = base_pu.id;
    else
      update product_units set factor_to_base = n, sort_order = 2 where id = base_pu.id;
    end if;
    pack_pu := base_pu.id;
    piece_pu := app.ensure_product_unit(tid, prod.id, piece_unit, 1, 0, uid);
    for r in select * from current_product_prices where product_unit_id = pack_pu loop
      insert into product_prices (tenant_id, product_id, product_unit_id, branch_id, price_kind, amount, reason, created_by, device_id)
      values (tid, prod.id, piece_pu, r.branch_id, r.price_kind, app.div_round(r.amount::numeric, n), 'Pack size set', uid, app.ctx_device_id());
    end loop;
    update products set base_unit_id = piece_unit, reorder_level = reorder_level * n,
           max_qty_per_sale = max_qty_per_sale * n where id = prod.id;
    -- Stock: every pack on the shelf becomes n pieces (one stock correction per batch and branch).
    for r in select * from stock_balances where product_id = prod.id and qty_base <> 0 loop
      insert into stock_movements (tenant_id, branch_id, product_id, batch_id, movement_type, qty_base, reference_type, reason,
                                   occurred_at, created_by, device_id)
      values (tid, r.branch_id, prod.id, r.batch_id, 'adjust', r.qty_base * (n - 1), 'pack_size',
              format('Pack size set: 1 pack = %s pieces', n), now(), uid, app.ctx_device_id());
    end loop;
    -- Cost: the same money now buys n times the pieces (a zero-cost layer keeps the average right).
    for r in select l.batch_id, sum(l.qty_base) q from batch_cost_layers l join batches b on b.id = l.batch_id
             where b.product_id = prod.id group by l.batch_id having sum(l.qty_base) > 0 loop
      insert into batch_cost_layers (tenant_id, batch_id, source, qty_base, total_cost, occurred_at, created_by, device_id)
      values (tid, r.batch_id, 'adjustment', r.q * (n - 1), 0, now(), uid, app.ctx_device_id());
    end loop;
    insert into product_pack_changes (tenant_id, product_id, factor, created_by) values (tid, prod.id, n, uid);
    base_pu.id := piece_pu;
  end if;

  keep := array[base_pu.id];
  if coalesce(n, 0) > 1 then
    -- The pack: an active unit of that size already there (box, strip, the converted pack ...) or "Pack".
    select id into pack_pu from product_units where product_id = prod.id and archived_at is null and factor_to_base = n
      and unit_id <> half_unit and unit_id <> carton_unit order by created_at limit 1;
    if pack_pu is null then pack_pu := app.ensure_product_unit(tid, prod.id, pack_unit, n, 2, uid); end if;
    keep := keep || pack_pu;
    select amount into pack_price from current_product_prices where product_unit_id = pack_pu and price_kind = 'retail' and branch_id is null limit 1;
    if pack_price is null then
      select app.div_round(amount::numeric * n, 1) into pack_price from current_product_prices
        where product_unit_id = base_pu.id and price_kind = 'retail' and branch_id is null limit 1;
      if pack_price is not null then
        insert into product_prices (tenant_id, product_id, product_unit_id, price_kind, amount, reason, created_by, device_id)
        values (tid, prod.id, pack_pu, 'retail', pack_price, 'Pack size set', uid, app.ctx_device_id());
      end if;
    end if;
    if half then
      half_pu := app.ensure_product_unit(tid, prod.id, half_unit, n / 2, 1, uid);
      keep := keep || half_pu;
      if pack_price is not null and not exists (select 1 from current_product_prices where product_unit_id = half_pu and price_kind = 'retail') then
        insert into product_prices (tenant_id, product_id, product_unit_id, price_kind, amount, reason, created_by, device_id)
        values (tid, prod.id, half_pu, 'retail', app.div_round(pack_price::numeric, 2), 'Pack size set', uid, app.ctx_device_id());
      end if;
    end if;
    if coalesce(m, 0) > 1 then
      select id into carton_pu from product_units where product_id = prod.id and archived_at is null and factor_to_base = n * m
        and id <> pack_pu and unit_id <> half_unit order by created_at limit 1;
      if carton_pu is null then carton_pu := app.ensure_product_unit(tid, prod.id, carton_unit, n * m, 3, uid); end if;
      keep := keep || carton_pu;
      if pack_price is not null and not exists (select 1 from current_product_prices where product_unit_id = carton_pu and price_kind = 'retail') then
        insert into product_prices (tenant_id, product_id, product_unit_id, price_kind, amount, reason, created_by, device_id)
        values (tid, prod.id, carton_pu, 'retail', pack_price * m, 'Pack size set', uid, app.ctx_device_id());
      end if;
    end if;
  end if;
  -- Pack sizes no longer wanted stop being offered (old bills keep them).
  update product_units set archived_at = now()
    where product_id = prod.id and archived_at is null and not (id = any (keep));
  return jsonb_build_object('converted', convert,
    'stock', (select coalesce(sum(qty_base), 0) from stock_balances where product_id = prod.id and branch_id = br),
    'units', (select jsonb_agg(jsonb_build_object('name', u.name, 'factor', pu.factor_to_base) order by pu.factor_to_base)
              from product_units pu join units u on u.id = pu.unit_id where pu.product_id = prod.id and pu.archived_at is null));
end $$;
revoke all on function public.set_pack_sizes(uuid, jsonb, uuid) from public, anon;
grant execute on function public.set_pack_sizes(uuid, jsonb, uuid) to authenticated;
