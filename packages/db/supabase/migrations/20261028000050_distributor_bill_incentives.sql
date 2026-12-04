-- 0050 (1.2.9): purchases the way a distributor's bill reads.
--   * Each line: TP (trade price), its own discount %, bonus and scheme. Nuskha remembers each
--     product's last discount %. (The database kept TP and scheme since 0009; the screen now uses them.)
--   * Supplier incentives: a company's target for a period (buy Rs X of its range, get a reward),
--     with how much has been bought so far. No tax features.

create or replace function public.office_grn_detail(p_grn uuid) returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select jsonb_build_object(
    'id', g.id, 'grn_number', g.grn_number, 'supplier_id', g.supplier_id, 'purchase_order_id', g.purchase_order_id,
    'invoice_no', coalesce(pi.supplier_invoice_number, g.supplier_invoice_number), 'invoice_date', pi.invoice_date, 'paid', pi.paid_at_receipt,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
        'product_id', gl.product_id, 'brand_name', p.brand_name, 'unit_id', gl.product_unit_id, 'qty', gl.qty, 'bonus', gl.bonus_qty,
        'batch', nullif(b.batch_number, '-'), 'expiry', b.expiry_date, 'cost', c.unit_cost, 'discount', c.discount_amount, 'scheme', c.scheme_discount, 'trade_price', c.trade_price, 'retail', b.retail_price,
        'units', (select json_agg(json_build_object('id', pu.id, 'name', u.name, 'factor', pu.factor_to_base) order by pu.factor_to_base desc)
                  from product_units pu join units u on u.id = pu.unit_id where pu.product_id = p.id and pu.archived_at is null))
        order by gl.created_at), '[]')
      from grn_lines gl join products p on p.id = gl.product_id join batches b on b.id = gl.batch_id
      left join grn_line_costs c on c.grn_line_id = gl.id where gl.grn_id = g.id))
  from grns g left join purchase_invoices pi on pi.grn_id = g.id and pi.status = 'posted'
  where g.id = p_grn
$$;

create or replace function public.office_product_search(p_q text) returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select app.rows(jsonb_agg(to_jsonb(x) order by x.rank, x.brand_name)) from (
    select p.id, p.brand_name,
           case when lower(p.brand_name) like lower(p_q) || '%' then 0 else 1 end rank,
           (select json_agg(json_build_object('id', pu.id, 'name', u.name, 'factor', pu.factor_to_base) order by pu.factor_to_base desc)
              from product_units pu join units u on u.id = pu.unit_id where pu.product_id = p.id and pu.archived_at is null) units,
           last.product_unit_id last_unit_id, last.unit_cost last_cost, last.batch_number last_batch, last.expiry_date last_expiry,
           last.retail_price last_retail,
           -- The discount % this product came with last time (distributors give each product its own).
           case when last.qty > 0 and last.unit_cost > 0 then round(last.discount_amount * 10000.0 / (last.qty * last.unit_cost))::int end last_disc_bp
    from products p
    left join lateral (
      select gl.product_unit_id, glc.unit_cost, glc.discount_amount, gl.qty, b.batch_number, b.expiry_date, b.retail_price
      from grn_lines gl join batches b on b.id = gl.batch_id left join grn_line_costs glc on glc.grn_line_id = gl.id
      where gl.product_id = p.id order by gl.created_at desc limit 1) last on true
    where p.archived_at is null
      and (p.brand_name ilike '%' || p_q || '%'
           or exists (select 1 from generics g where g.id = p.generic_id and g.name ilike '%' || p_q || '%')
           or exists (select 1 from barcodes bc where bc.product_id = p.id and bc.code = trim(p_q) and bc.archived_at is null))
    order by 3, p.brand_name limit 12) x
$$;

create table supplier_incentives (
  id            uuid primary key default app.uuid_v7(),
  tenant_id     uuid not null references tenants (id),
  supplier_id   uuid not null,
  title         text not null check (length(trim(title)) > 0),
  target        bigint not null check (target > 0),        -- purchases to reach, paisa (at net cost)
  reward        text,                                       -- e.g. "2% back", "Rs 5,000", "1 carton free"
  starts_on     date not null,
  ends_on       date not null check (ends_on >= starts_on),
  received_at   timestamptz,                                -- the reward was received
  notes         text,
  archived_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid references users (id),
  device_id     uuid references devices (id),
  unique (tenant_id, id),
  foreign key (tenant_id, supplier_id) references suppliers (tenant_id, id)
);
select app.standardize('supplier_incentives', 'master');
create index supplier_incentives_supplier on supplier_incentives (tenant_id, supplier_id);
alter table supplier_incentives enable row level security;
create policy read on supplier_incentives for select to authenticated
  using (tenant_id = (select app.tenant_id()) and (select app.has_perm('purchases.view_cost')));

-- What was bought from a supplier in a period, at net cost (after discounts and schemes, bonus free).
create or replace function app.supplier_bought(p_supplier uuid, p_from date, p_to date) returns bigint
language sql stable security definer set search_path = public, app as $$
  select coalesce(sum(c.line_net), 0)::bigint
  from grns g join grn_lines gl on gl.grn_id = g.id join grn_line_costs c on c.grn_line_id = gl.id
  where g.tenant_id = app.tenant_id() and g.supplier_id = p_supplier and g.status <> 'voided'
    and g.received_at >= p_from and g.received_at < p_to + 1
$$;

create or replace function public.office_incentives() returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
begin
  perform app.require_perm('purchases.view_cost');
  return (select app.rows(jsonb_agg(to_jsonb(x) order by x.ends_on desc, x.title)) from (
    select i.id, i.supplier_id, s.name supplier, i.title, i.target, i.reward, i.starts_on, i.ends_on, i.received_at, i.notes,
           app.supplier_bought(i.supplier_id, i.starts_on, i.ends_on) bought
    from supplier_incentives i join suppliers s on s.id = i.supplier_id
    where i.tenant_id = app.tenant_id() and i.archived_at is null) x);
end $$;

create or replace function public.save_incentive(p jsonb) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_begin('suppliers.manage');
  tid uuid := app.tenant_id();
  iid uuid := (p ->> 'id')::uuid;
  tgt bigint := app.try_bigint(p ->> 'target');
begin
  if not exists (select 1 from suppliers where id = (p ->> 'supplier_id')::uuid and tenant_id = tid) then
    raise exception 'Choose the supplier' using errcode = '22023';
  end if;
  if coalesce(trim(p ->> 'title'), '') = '' then raise exception 'Give the incentive a name' using errcode = '22023'; end if;
  if tgt is null or tgt <= 0 then raise exception 'Enter the target amount' using errcode = '22023'; end if;
  if (p ->> 'starts_on') is null or (p ->> 'ends_on') is null or (p ->> 'ends_on')::date < (p ->> 'starts_on')::date then
    raise exception 'The end date must be on or after the start date' using errcode = '22023';
  end if;
  if iid is not null and exists (select 1 from supplier_incentives where id = iid and tenant_id = tid) then
    update supplier_incentives set supplier_id = (p ->> 'supplier_id')::uuid, title = trim(p ->> 'title'), target = tgt,
           reward = nullif(trim(p ->> 'reward'), ''), starts_on = (p ->> 'starts_on')::date, ends_on = (p ->> 'ends_on')::date,
           notes = nullif(trim(p ->> 'notes'), ''),
           received_at = case when (p ->> 'received')::boolean then coalesce(received_at, now()) else null end
    where id = iid;
  else
    insert into supplier_incentives (id, tenant_id, supplier_id, title, target, reward, starts_on, ends_on, notes, received_at, created_by)
    values (coalesce(iid, app.uuid_v7()), tid, (p ->> 'supplier_id')::uuid, trim(p ->> 'title'), tgt, nullif(trim(p ->> 'reward'), ''),
            (p ->> 'starts_on')::date, (p ->> 'ends_on')::date, nullif(trim(p ->> 'notes'), ''),
            case when (p ->> 'received')::boolean then now() end, uid)
    returning id into iid;
  end if;
  return iid;
end $$;

create or replace function public.delete_incentive(p_id uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('suppliers.manage');
begin
  update supplier_incentives set archived_at = now() where id = p_id and tenant_id = app.tenant_id() and archived_at is null;
  if not found then raise exception 'Incentive not found' using errcode = 'P0002'; end if;
end $$;

revoke all on function public.office_incentives() from public, anon;
revoke all on function public.save_incentive(jsonb) from public, anon;
revoke all on function public.delete_incentive(uuid) from public, anon;
revoke all on function app.supplier_bought(uuid, date, date) from public, anon, authenticated;
grant execute on function public.office_incentives() to authenticated;
grant execute on function public.save_incentive(jsonb) to authenticated;
grant execute on function public.delete_incentive(uuid) to authenticated;

grant select on supplier_incentives to authenticated;
