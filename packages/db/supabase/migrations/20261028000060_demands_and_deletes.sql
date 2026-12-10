-- 1. Demand for a supplier: one open (draft) order per supplier and branch. Anyone signed in at the
--    counter can add to it when something runs low; people allowed to order change the quantities and
--    send it on WhatsApp as a letter (the order is then 'sent' and the next demand starts fresh).
-- 2. Delete / edit where it was missing: customers, suppliers (only when nothing is owed), money
--    accounts, expense categories, recurring expenses (stop).

create or replace function public.demand_add(p_supplier uuid, p_product_unit uuid, p_qty bigint, p_session uuid default null)
returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_actor(p_session);
  tid uuid := app.tenant_id();
  br uuid := coalesce(app.device_branch_id(), (select id from branches where tenant_id = app.tenant_id() order by created_at limit 1));
  po uuid;
  pu product_units;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Quantity must be above 0' using errcode = '22023'; end if;
  if not exists (select 1 from suppliers where id = p_supplier and tenant_id = tid and is_active and archived_at is null) then
    raise exception 'Supplier not found' using errcode = 'P0002';
  end if;
  select * into pu from product_units where id = p_product_unit and tenant_id = tid and archived_at is null;
  if not found then raise exception 'Item not found' using errcode = 'P0002'; end if;
  select id into po from purchase_orders where tenant_id = tid and branch_id = br and supplier_id = p_supplier and status = 'draft'
    order by created_at desc limit 1 for update;
  if po is null then
    po := app.uuid_v7();
    insert into purchase_orders (id, tenant_id, branch_id, supplier_id, po_number, order_date, notes, created_by)
    values (po, tid, br, p_supplier, app.next_doc_number(tid, 'purchase_order', 'PO'), app.business_date(br), 'Demand', uid);
  end if;
  update po_lines set qty = qty + p_qty where purchase_order_id = po and product_unit_id = pu.id;
  if not found then
    insert into po_lines (tenant_id, purchase_order_id, product_id, product_unit_id, qty, bonus_qty, created_by)
    values (tid, po, pu.product_id, pu.id, p_qty, 0, uid);
  end if;
  update purchase_orders set updated_at = now() where id = po;
  return po;
end $$;

-- Change a demand or order line (0 removes it) while the order has not been received.
create or replace function public.demand_set_qty(p_line uuid, p_qty bigint) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('purchases.orders'); l po_lines;
begin
  select * into l from po_lines where id = p_line and tenant_id = app.tenant_id();
  if not found then raise exception 'Item not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from purchase_orders where id = l.purchase_order_id and status in ('draft', 'sent')) then
    raise exception 'This order was already received or cancelled' using errcode = 'P0001';
  end if;
  if coalesce(p_qty, 0) <= 0 then
    -- Only a demand not yet sent loses a line; a sent order keeps its record (change the quantity or cancel it).
    if not exists (select 1 from purchase_orders where id = l.purchase_order_id and status = 'draft') then
      raise exception 'This order was already sent: change the quantity, or cancel the order' using errcode = 'P0001';
    end if;
    perform set_config('app.purge', 'on', true);
    delete from po_lines where id = l.id;
    perform set_config('app.purge', '', true);
  else update po_lines set qty = p_qty where id = l.id; end if;
  update purchase_orders set updated_at = now() where id = l.purchase_order_id;
end $$;

-- Open demands and orders with their lines and the supplier's WhatsApp, for the Demands tab.
create or replace function public.office_demands() returns jsonb
language sql stable security definer set search_path = public, app as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', po.id, 'po_number', po.po_number, 'status', po.status, 'order_date', po.order_date, 'updated_at', po.updated_at, 'sent_at', po.sent_at,
    'supplier_id', s.id, 'supplier', s.name, 'whatsapp', coalesce(nullif(s.whatsapp, ''), s.phone),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', pl.id, 'product', app.product_label(p.brand_name, p.strength),
                'unit', u.name, 'qty', pl.qty) order by pl.created_at, pl.id), '[]')
              from po_lines pl join products p on p.id = pl.product_id join product_units pu on pu.id = pl.product_unit_id join units u on u.id = pu.unit_id
              where pl.purchase_order_id = po.id)) order by po.status = 'draft' desc, po.updated_at desc), '[]')
  from purchase_orders po join suppliers s on s.id = po.supplier_id
  where po.tenant_id = app.tenant_id() and app.current_user_id() is not null
    and (po.status = 'draft' or (po.status = 'sent' and po.sent_at > now() - interval '30 days'))
$$;

-- The letter for the supplier, always from the order as it is now.
create or replace function public.demand_letter(p_po uuid) returns text
language sql stable security definer set search_path = public, app as $$
  select concat_ws(E'\n',
    'Assalam-o-Alaikum ' || s.name || ',',
    '',
    'Please send the following items to ' || t.name || coalesce(', ' || nullif(b.address, ''), '') || ':',
    '',
    (select string_agg(format('%s. %s — %s %s', ord, label, qty, case when qty = 1 or lower(unit) in ('kg', 'dozen') then lower(unit) when lower(unit) ~ '(x|s|ch|sh)$' then lower(unit) || 'es' else lower(unit) || 's' end), E'\n' order by ord)
       from (select row_number() over (order by pl.created_at, pl.id) ord, app.product_label(p.brand_name, p.strength) label, pl.qty, u.name unit
             from po_lines pl join products p on p.id = pl.product_id join product_units pu on pu.id = pl.product_unit_id join units u on u.id = pu.unit_id
             where pl.purchase_order_id = po.id) x),
    '',
    'Order ' || po.po_number || ' · ' || to_char(app.business_date(po.branch_id), 'DD Mon YYYY'),
    t.name || coalesce(' · ' || nullif(b.phone, ''), ''),
    'Thank you.')
  from purchase_orders po join suppliers s on s.id = po.supplier_id join tenants t on t.id = po.tenant_id join branches b on b.id = po.branch_id
  where po.id = p_po and po.tenant_id = app.tenant_id()
$$;

-- ---- Delete / edit -------------------------------------------------------------------------
create or replace function public.archive_customer(p_customer uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('customers.manage'); c customers; bal bigint;
begin
  select * into c from customers where id = p_customer and tenant_id = app.tenant_id() and archived_at is null;
  if not found then raise exception 'Customer not found' using errcode = 'P0002'; end if;
  select coalesce(sum(debit - credit), 0) into bal from ledger_entries where customer_account_id = c.account_id;
  if bal <> 0 then raise exception 'This customer still owes or is owed money. Settle the account first.' using errcode = 'P0001'; end if;
  update customers set archived_at = now() where id = c.id;
  update customer_accounts set archived_at = now() where id = c.account_id
    and not exists (select 1 from customers where account_id = c.account_id and archived_at is null);
end $$;

create or replace function public.archive_supplier(p_supplier uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('suppliers.manage'); bal bigint;
begin
  if not exists (select 1 from suppliers where id = p_supplier and tenant_id = app.tenant_id() and archived_at is null) then
    raise exception 'Supplier not found' using errcode = 'P0002';
  end if;
  select coalesce(sum(credit - debit), 0) into bal from ledger_entries where supplier_id = p_supplier;
  if bal <> 0 then raise exception 'Money is still owed to or by this supplier. Settle it first.' using errcode = 'P0001'; end if;
  update purchase_orders set status = 'cancelled' where supplier_id = p_supplier and status = 'draft';
  update suppliers set archived_at = now(), is_active = false where id = p_supplier;
end $$;

create or replace function public.update_bank_account(p_account uuid, p_name text) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('bank.manage');
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'The account needs a name' using errcode = '22023'; end if;
  update bank_accounts set name = trim(p_name), updated_at = now() where id = p_account and tenant_id = app.tenant_id() and archived_at is null;
  if not found then raise exception 'Account not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.archive_bank_account(p_account uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('bank.manage'); bal bigint;
begin
  if exists (select 1 from bank_accounts where id = p_account and name = 'Cash in safe') then
    raise exception 'Cash in safe is part of Nuskha and cannot be deleted' using errcode = 'P0001';
  end if;
  select coalesce((select balance from money_balances where account_kind = 'bank_account' and account_id = p_account), 0) into bal;
  if bal <> 0 then raise exception 'This account still has money in it. Move it out first.' using errcode = 'P0001'; end if;
  update bank_accounts set archived_at = now() where id = p_account and tenant_id = app.tenant_id() and archived_at is null;
  if not found then raise exception 'Account not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.archive_expense_category(p_category uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('expenses.manage');
begin
  update expense_categories set archived_at = now() where id = p_category and tenant_id = app.tenant_id() and archived_at is null;
  if not found then raise exception 'Category not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.stop_recurring_expense(p_recurring uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_begin('expenses.manage');
begin
  update recurring_expenses set paused_at = coalesce(paused_at, now()) where id = p_recurring and tenant_id = app.tenant_id();
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array['demand_add(uuid, uuid, bigint, uuid)', 'demand_set_qty(uuid, bigint)', 'office_demands()', 'demand_letter(uuid)',
    'archive_customer(uuid)', 'archive_supplier(uuid)', 'update_bank_account(uuid, text)', 'archive_bank_account(uuid)',
    'archive_expense_category(uuid)', 'stop_recurring_expense(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- The counter's list of suppliers for "Add to demand" (names only).
create or replace function public.pos_suppliers() returns jsonb
language sql stable security definer set search_path = public, app as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]')
  from suppliers where tenant_id = app.tenant_id() and is_active and archived_at is null
$$;
revoke all on function public.pos_suppliers() from public, anon;
grant execute on function public.pos_suppliers() to authenticated;
