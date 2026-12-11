-- 0063: Shops we supply (wholesale). A shop that buys from this store is a customer account of kind
-- 'shop' with a bill cycle (weekly or monthly). The counter sells to it at the wholesale price (trade
-- price by default); stock, sales and the khata work as for any customer. Bills for each week / month
-- are built from the sales and the khata.

alter table customer_accounts drop constraint if exists customer_accounts_kind_check;
alter table customer_accounts add constraint customer_accounts_kind_check check (kind in ('individual', 'family', 'company', 'shop'));
alter table customer_accounts add column if not exists bill_cycle text check (bill_cycle in ('weekly', 'monthly'));
alter table customer_accounts add column if not exists contact_name text;

-- The cost of one unit of a batch (purchase price), else the product's latest cost / trade price.
create or replace function app.unit_cost(p_product_unit uuid, p_batch uuid) returns bigint
language sql stable security definer set search_path = public, app as $$
  select round(coalesce(
    (select l.total_cost::numeric / nullif(l.qty_base, 0) from batch_cost_layers l
      where l.batch_id = p_batch and l.qty_base > 0 and l.total_cost > 0 order by l.occurred_at desc limit 1),
    public.pos_product_cost(pu.product_id)::numeric) * pu.factor_to_base)::bigint
  from product_units pu where pu.id = p_product_unit
$$;

-- A sale to a shop at or above cost needs no "edit price" approval: wholesale prices are below retail.
create or replace function app.record_sale(p_sale jsonb, p_actor uuid, p_mode text) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare
  br uuid := coalesce(app.device_branch_id(), (p_sale ->> 'branch_id')::uuid);
  rid uuid;
  shop boolean;
  r jsonb;
begin
  if jsonb_typeof(p_sale -> 'prescription') = 'object' and not exists (select 1 from sales where id = (p_sale ->> 'id')::uuid) then
    rid := app.save_prescription(p_sale -> 'prescription', p_actor, br);
    p_sale := (p_sale - 'prescription') || jsonb_build_object('prescription_id', rid);
  end if;
  shop := exists (select 1 from customer_accounts a where a.tenant_id = app.tenant_id() and a.kind = 'shop' and a.archived_at is null
                    and a.id = coalesce((p_sale ->> 'customer_account_id')::uuid,
                                        (select account_id from customers where id = (p_sale ->> 'customer_id')::uuid)))
          and not exists (select 1 from jsonb_array_elements(coalesce(p_sale -> 'lines', '[]')) l
                          where (l ->> 'unit_price')::bigint < coalesce(app.unit_cost((l ->> 'product_unit_id')::uuid, (l ->> 'batch_id')::uuid), 0));
  perform set_config('app.shop_sale', case when shop then 'on' else 'off' end, true);
  r := app.record_sale_core(p_sale, p_actor, p_mode);
  perform set_config('app.shop_sale', 'off', true);
  return r;
exception when others then
  perform set_config('app.shop_sale', 'off', true);
  raise;
end $$;

create or replace function app.decision_or_flag(p_mode text, p_user uuid, p_code text, p_branch uuid, p_amount bigint,
                                                p_approval uuid, p_kind text, p_reference uuid)
returns jsonb
language plpgsql security definer set search_path = public, app as $$
begin
  -- The shop's own discount on every product (set by the owner in Settings) needs nobody's approval.
  if p_code = 'sales.discount' and p_amount is not null
     and p_amount <= coalesce((app.setting((select tenant_id from branches where id = p_branch), p_branch, 'pos.default_discount_pct') #>> '{}')::numeric * 100, 0) then
    return '[]';
  end if;
  -- Wholesale to a shop we supply, never below cost (checked in app.record_sale).
  if p_code in ('sales.edit_price', 'sales.sell_below_min') and current_setting('app.shop_sale', true) = 'on' then
    return '[]';
  end if;
  if p_mode = 'online' then
    perform app.require_decision(p_user, p_code, p_branch, p_amount, p_approval, p_kind, p_reference);
    return '[]';
  end if;
  begin
    perform app.require_decision(p_user, p_code, p_branch, p_amount, p_approval, p_kind, p_reference);
    return '[]';
  exception when others then
    return app.problem('offline', 'permission_exceeded', sqlerrm,
                       jsonb_build_object('permission', p_code, 'amount', p_amount));
  end;
end $$;

-- ---- Office: the list, add / edit ---------------------------------------------------------------
create or replace function public.office_shops() returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
begin
  perform app.require_perm('customers.view');
  return (select app.rows(jsonb_agg(to_jsonb(x) order by x.balance desc, x.name)) from (
    select c.id customer_id, a.id account_id, a.account_number, c.name, a.contact_name, c.phone, c.address,
           coalesce(a.bill_cycle, 'monthly') bill_cycle, coalesce(pb.balance, 0)::bigint balance, a.udhaar_blocked,
           (select limit_amount from credit_limits cl where cl.account_id = a.id order by effective_from desc, created_at desc limit 1) credit_limit,
           (select max(s.business_date) from sales s where s.customer_account_id = a.id and s.status = 'completed') last_sale,
           (select coalesce(sum(s.grand_total), 0) from sales s where s.customer_account_id = a.id and s.status = 'completed'
              and s.business_date >= date_trunc('month', current_date)::date)::bigint this_month,
           lp.f last_from, lp.t last_to,
           (select coalesce(sum(s.grand_total), 0) from sales s where s.customer_account_id = a.id and s.status = 'completed'
              and s.business_date between lp.f and lp.t)::bigint last_goods
    from customers c join customer_accounts a on a.id = c.account_id
    left join party_balances pb on pb.party_type = 'customer_account' and pb.party_id = a.id
    cross join lateral (select case when a.bill_cycle = 'weekly' then (date_trunc('week', current_date) - interval '7 days')::date
                                    else (date_trunc('month', current_date) - interval '1 month')::date end f,
                               case when a.bill_cycle = 'weekly' then (date_trunc('week', current_date) - interval '1 day')::date
                                    else (date_trunc('month', current_date) - interval '1 day')::date end t) lp
    where c.tenant_id = app.tenant_id() and c.archived_at is null and a.kind = 'shop') x);
end $$;

-- p: {customer_id?, name, contact_name, phone, address, bill_cycle, credit_limit?, opening_balance?, branch_id}
create or replace function public.save_shop(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_begin('customers.manage');
  tid uuid := app.tenant_id();
  c customers;
  res jsonb;
  cyc text := coalesce(nullif(p ->> 'bill_cycle', ''), 'monthly');
  lim bigint := (p ->> 'credit_limit')::bigint;
begin
  if coalesce(trim(p ->> 'name'), '') = '' then raise exception 'Shop name is required' using errcode = '22023'; end if;
  if cyc not in ('weekly', 'monthly') then raise exception 'Bill cycle must be weekly or monthly' using errcode = '22023'; end if;
  if (p ->> 'customer_id') is null then
    res := public.create_customer(jsonb_build_object('name', trim(p ->> 'name'), 'phone', nullif(trim(p ->> 'phone'), ''),
             'address', nullif(trim(p ->> 'address'), ''), 'kind', 'shop', 'branch_id', p ->> 'branch_id', 'reminders_opt_in', true)
             || case when p ? 'opening_balance' and (p ->> 'opening_balance')::bigint <> 0
                     then jsonb_build_object('opening_balance', (p ->> 'opening_balance')::bigint, 'opening_date', current_date) else '{}' end, null);
    select * into c from customers where id = (res ->> 'customer_id')::uuid;
  else
    select * into c from customers where id = (p ->> 'customer_id')::uuid and tenant_id = tid and archived_at is null;
    if not found then raise exception 'Shop not found' using errcode = 'P0002'; end if;
    if not exists (select 1 from customer_accounts where id = c.account_id and kind = 'shop') then
      raise exception 'Shop not found' using errcode = 'P0002';
    end if;
    update customers set name = trim(p ->> 'name'), phone = nullif(trim(p ->> 'phone'), ''), address = nullif(trim(p ->> 'address'), '')
    where id = c.id;
    update customer_accounts set name = trim(p ->> 'name') where id = c.account_id;
  end if;
  update customer_accounts set bill_cycle = cyc, contact_name = nullif(trim(p ->> 'contact_name'), ''), updated_at = now()
  where id = c.account_id;
  if lim is distinct from (select limit_amount from credit_limits where account_id = c.account_id order by effective_from desc, created_at desc limit 1)
     and (lim is not null or exists (select 1 from credit_limits where account_id = c.account_id)) then
    perform app.require_decision(uid, 'udhaar.set_limits', app.device_branch_id(), null, null, 'other');
    insert into credit_limits (tenant_id, account_id, limit_amount, reason, created_by, device_id)
    values (tid, c.account_id, lim, 'shop details', uid, app.ctx_device_id());
  end if;
  return jsonb_build_object('customer_id', c.id, 'account_id', c.account_id);
end $$;

-- Ordinary customers no longer list the shops (they have their own page).
create or replace function public.office_customers(p_q text) returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select app.rows(jsonb_agg(to_jsonb(x) order by x.balance desc, x.name)) from (
    select c.id customer_id, a.id account_id, a.account_number, c.name, c.phone, coalesce(pb.balance, 0)::bigint balance, a.udhaar_blocked,
           (select limit_amount from credit_limits cl where cl.account_id = a.id order by effective_from desc, created_at desc limit 1) credit_limit,
           coalesce(cs.status, 'no_limit_set') status
    from customers c join customer_accounts a on a.id = c.account_id
    left join party_balances pb on pb.party_type = 'customer_account' and pb.party_id = a.id
    left join customer_credit_status cs on cs.account_id = a.id
    where c.archived_at is null and a.kind <> 'shop'
      and (coalesce(p_q, '') = '' or c.name ilike '%' || p_q || '%' or c.phone like '%' || p_q || '%' or a.account_number ilike p_q)) x
$$;

-- ---- Counter: the shops, and the wholesale price ----------------------------------------------
create or replace function public.pos_shops() returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
begin
  if app.tenant_id() is null then raise exception 'Sign-in required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'customer_id', c.id, 'account_id', a.id, 'account_number', a.account_number, 'name', c.name, 'name_ur', c.name_ur,
      'phone', c.phone, 'can_buy_on_account', c.can_buy_on_account and not a.udhaar_blocked,
      'udhaar_status', coalesce(cs.status, 'no_limit_set'), 'available_credit', cs.available_credit, 'is_shop', true,
      'balance', coalesce(pb.balance, 0)) order by c.name), '[]')
    from customers c join customer_accounts a on a.id = c.account_id
    left join customer_credit_status cs on cs.account_id = a.id
    left join party_balances pb on pb.party_type = 'customer_account' and pb.party_id = a.id
    where c.tenant_id = app.tenant_id() and c.archived_at is null and a.kind = 'shop' and a.archived_at is null);
end $$;

-- Wholesale price of one unit: the purchase price (trade price) of that unit.
create or replace function public.pos_wholesale_price(p_product_unit uuid) returns bigint
language sql stable security definer set search_path = public, app as $$
  select coalesce((select round(public.pos_product_cost(pu.product_id)::numeric * pu.factor_to_base)::bigint),
                  app.unit_price(pu.id, null, app.device_branch_id(), 'trade'))
  from product_units pu where pu.id = p_product_unit and pu.tenant_id = app.tenant_id()
$$;

-- The counter's customer search marks a shop, so the bill switches to wholesale prices.
create or replace function public.pos_customers(p_query text, p_limit int default 10) returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare q text := trim(coalesce(p_query, ''));
begin
  if app.tenant_id() is null then raise exception 'Sign-in required' using errcode = '42501'; end if;
  if length(q) < 2 then return '[]'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'customer_id', c.id, 'account_id', a.id, 'account_number', a.account_number, 'name', c.name, 'name_ur', c.name_ur,
      'phone', c.phone, 'can_buy_on_account', c.can_buy_on_account and not a.udhaar_blocked,
      'udhaar_status', coalesce(cs.status, 'no_limit_set'), 'available_credit', cs.available_credit, 'is_shop', a.kind = 'shop')
      order by c.name), '[]')
    from (select * from customers where tenant_id = app.tenant_id() and archived_at is null
            and (name ilike '%' || q || '%' or phone like '%' || regexp_replace(q, '\D', '', 'g') || '%' and length(regexp_replace(q, '\D', '', 'g')) >= 4
                 or account_id in (select id from customer_accounts where account_number ilike q))
          order by name limit least(greatest(coalesce(p_limit, 10), 1), 30)) c
    join customer_accounts a on a.id = c.account_id
    left join customer_credit_status cs on cs.account_id = a.id);
end $$;

-- ---- Bills --------------------------------------------------------------------------------------
-- The bill of one shop for one period: every item it took, its returns and payments, and what it owes.
create or replace function public.shop_bill(p_account uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare
  tid uuid := app.tenant_id();
  a customer_accounts;
  opening bigint; closing bigint; goods bigint; paid_now bigint; returns bigint; payments bigint;
begin
  perform app.require_perm('udhaar.view_balance');
  select * into a from customer_accounts where id = p_account and tenant_id = tid;
  if not found then raise exception 'Shop not found' using errcode = 'P0002'; end if;
  select coalesce(sum(debit - credit), 0) into opening from ledger_entries
   where party_type = 'customer_account' and customer_account_id = a.id and entry_date < p_from;
  select opening + coalesce(sum(debit - credit), 0) into closing from ledger_entries
   where party_type = 'customer_account' and customer_account_id = a.id and entry_date between p_from and p_to;
  select coalesce(sum(grand_total), 0), coalesce(sum(grand_total - udhaar_amount), 0) into goods, paid_now from sales
   where customer_account_id = a.id and status = 'completed' and business_date between p_from and p_to;
  select coalesce(sum(credit) filter (where entry_type = 'sale_return'), 0),
         coalesce(sum(credit) filter (where entry_type not in ('sale_return', 'reversal')), 0)
    into returns, payments from ledger_entries
   where party_type = 'customer_account' and customer_account_id = a.id and entry_date between p_from and p_to;
  return jsonb_build_object(
    'shop', (select jsonb_build_object('name', c.name, 'contact_name', a.contact_name, 'phone', c.phone, 'address', c.address,
                                       'account_number', a.account_number, 'bill_cycle', coalesce(a.bill_cycle, 'monthly'))
             from customers c where c.account_id = a.id order by c.archived_at nulls first, c.created_at limit 1),
    'from', p_from, 'to', p_to,
    'lines', (select app.rows(jsonb_agg(jsonb_build_object(
                 'date', s.business_date, 'invoice', s.invoice_number, 'item', p.brand_name, 'unit', un.name,
                 'qty', l.qty, 'rate', l.unit_price, 'discount', l.discount_amount, 'amount', l.line_total)
               order by s.sold_at, l.line_no))
              from sales s join sale_lines l on l.sale_id = s.id join products p on p.id = l.product_id
              join product_units u on u.id = l.product_unit_id join units un on un.id = u.unit_id
              where s.customer_account_id = a.id and s.status = 'completed' and s.business_date between p_from and p_to),
    'bills', (select count(*) from sales where customer_account_id = a.id and status = 'completed' and business_date between p_from and p_to),
    'opening_balance', opening, 'goods', goods, 'paid_at_counter', paid_now, 'returns', returns, 'payments', payments,
    'other', (closing - opening) - (goods - paid_now - returns - payments), 'closing_balance', closing);
end $$;

-- The bills of one shop: one per week (Monday to Sunday) or month, newest first, with what changed.
create or replace function public.shop_bill_periods(p_account uuid) returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare
  a customer_accounts;
  weekly boolean;
  first date;
begin
  perform app.require_perm('udhaar.view_balance');
  select * into a from customer_accounts where id = p_account and tenant_id = app.tenant_id();
  if not found then raise exception 'Shop not found' using errcode = 'P0002'; end if;
  weekly := coalesce(a.bill_cycle, 'monthly') = 'weekly';
  first := least(a.created_at::date, coalesce((select min(entry_date) from ledger_entries where customer_account_id = a.id), current_date),
                 coalesce((select min(business_date) from sales where customer_account_id = a.id), current_date));
  return (select app.rows(jsonb_agg(x order by x ->> 'from' desc)) from (
    select jsonb_build_object('from', f, 'to', t, 'running', current_date <= t,
             'goods', (select coalesce(sum(grand_total), 0) from sales where customer_account_id = a.id and status = 'completed' and business_date between f and t),
             'bills', (select count(*) from sales where customer_account_id = a.id and status = 'completed' and business_date between f and t),
             'closing_balance', (select coalesce(sum(debit - credit), 0) from ledger_entries where party_type = 'customer_account'
                                  and customer_account_id = a.id and entry_date <= t)) x
    from (select g::date f, (g + case when weekly then interval '6 days' else interval '1 month - 1 day' end)::date t
          from generate_series(case when weekly then date_trunc('week', first) else date_trunc('month', first) end,
                               current_date, case when weekly then interval '1 week' else interval '1 month' end) g
          order by g desc limit case when weekly then 26 else 12 end) p
    where exists (select 1 from ledger_entries where customer_account_id = a.id and entry_date between p.f and p.t)
       or exists (select 1 from sales where customer_account_id = a.id and business_date between p.f and p.t)
       or current_date <= p.t) y(x));
end $$;

revoke all on function public.office_shops(), public.save_shop(jsonb), public.pos_shops(), public.pos_wholesale_price(uuid),
  public.shop_bill(uuid, date, date), public.shop_bill_periods(uuid) from public, anon;
grant execute on function public.office_shops(), public.save_shop(jsonb), public.pos_shops(), public.pos_wholesale_price(uuid),
  public.shop_bill(uuid, date, date), public.shop_bill_periods(uuid) to authenticated;
