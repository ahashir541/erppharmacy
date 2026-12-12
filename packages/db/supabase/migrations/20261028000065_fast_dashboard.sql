-- The owner's dashboard took over a minute on a busy shop (60,000 bills): every open re-counted every
-- bill of the last two months about twenty times, and the stock figures looked at every batch twice.
-- On Nuskha Local that also held up the counter, which waits for the same database.
--
-- Now finished days are added up once and kept (sales_day_cache, sales_day_product_cache); only today
-- is counted live. A kept day is thrown away (and counted again next time) whenever anything about it
-- changes: a bill voided, a late bill synced, a cost filled in, a return. Stock figures are kept for
-- 15 minutes. The numbers are the same as before, only faster.

create table if not exists sales_day_cache (
  tenant_id  uuid not null,
  branch_id  uuid not null,
  day        date not null,
  sales      bigint not null default 0,
  revenue    bigint not null default 0,
  cogs       bigint not null default 0,
  pending    int not null default 0,
  bills      int not null default 0,
  discounts  bigint not null default 0,
  returns    int not null default 0,
  primary key (branch_id, day)
);
create table if not exists sales_day_product_cache (
  tenant_id  uuid not null,
  branch_id  uuid not null,
  day        date not null,
  product_id uuid not null,
  sales      bigint not null default 0,
  profit     bigint not null default 0,
  qty        bigint not null default 0,
  primary key (branch_id, day, product_id)
);
create table if not exists stock_figures_cache (
  branch_id     uuid primary key,
  tenant_id     uuid not null,
  day           date not null,
  expiring_90   bigint not null,
  dead_stock    bigint not null,
  computed_at   timestamptz not null default now()
);
-- Only the functions below read or write these (security definer); nobody reads them directly.
alter table sales_day_cache enable row level security;
alter table sales_day_product_cache enable row level security;
alter table stock_figures_cache enable row level security;
revoke all on sales_day_cache, sales_day_product_cache, stock_figures_cache from public, anon, authenticated;

create index if not exists sale_returns_returned_at on sale_returns (tenant_id, returned_at);
create index if not exists sales_voided_at on sales (tenant_id, voided_at) where status = 'voided';

-- Returns are found by time first (index), then by their business day in the branch's time zone.
create or replace function app.sale_facts(p_from date, p_to date, p_branches uuid[])
returns table (kind text, branch_id uuid, business_date date, at timestamptz, sale_id uuid, invoice_number text, staff_id uuid,
               product_id uuid, category_id uuid, manufacturer_id uuid, qty_base bigint, gross bigint, discount bigint, tax bigint,
               revenue bigint, cogs bigint)
language sql stable security definer set search_path = public, app as $$
  select 'sale', s.branch_id, s.business_date, s.sold_at, s.id, s.invoice_number, s.created_by,
         sl.product_id, p.category_id, p.manufacturer_id, sl.qty_base, sl.line_total, sl.discount_amount, sl.tax_amount,
         sl.line_total - sl.tax_amount, c.cogs
  from sales s
  join sale_lines sl on sl.sale_id = s.id
  join products p on p.id = sl.product_id
  left join sale_line_costs c on c.sale_line_id = sl.id
  where s.tenant_id = app.tenant_id() and s.status = 'completed' and s.branch_id = any (p_branches)
    and s.business_date between p_from and p_to
  union all
  select 'return', r.branch_id, app.business_date(r.branch_id, r.returned_at), r.returned_at, s.id, r.return_number, r.created_by,
         sl.product_id, p.category_id, p.manufacturer_id, -rl.qty_base, -rl.refund_amount, 0,
         -app.div_round(rl.refund_amount::numeric * sl.tax_amount, nullif(sl.line_total, 0))::bigint,
         -(rl.refund_amount - coalesce(app.div_round(rl.refund_amount::numeric * sl.tax_amount, nullif(sl.line_total, 0)), 0))::bigint,
         case when rl.restock then -app.div_round(c.cogs::numeric * rl.qty_base, sl.qty_base)::bigint else 0 end
  from sale_returns r
  join return_lines rl on rl.sale_return_id = r.id
  join sale_lines sl on sl.id = rl.sale_line_id
  join sales s on s.id = sl.sale_id
  join products p on p.id = sl.product_id
  left join sale_line_costs c on c.sale_line_id = sl.id
  where r.tenant_id = app.tenant_id() and r.status = 'completed' and r.branch_id = any (p_branches)
    and r.returned_at >= (p_from - 2)::timestamptz and r.returned_at < (p_to + 3)::timestamptz
    and app.business_date(r.branch_id, r.returned_at) between p_from and p_to
$$;

-- ---- Keeping the kept days true ----
create or replace function app.forget_day(p_branch uuid, p_day date) returns void
language sql security definer set search_path = public, app as $$
  delete from sales_day_cache where branch_id = p_branch and day = p_day;
  delete from sales_day_product_cache where branch_id = p_branch and day = p_day;
$$;

create or replace function app.forget_sale_day() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status or new.business_date is distinct from old.business_date then
    perform app.forget_day(new.branch_id, new.business_date);
    if tg_op = 'UPDATE' and old.business_date is distinct from new.business_date then perform app.forget_day(old.branch_id, old.business_date); end if;
  end if;
  return null;
end $$;
drop trigger if exists trg_forget_sale_day on sales;
create trigger trg_forget_sale_day after insert or update on sales for each row execute function app.forget_sale_day();

create or replace function app.forget_return_day() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  perform app.forget_day(new.branch_id, app.business_date(new.branch_id, new.returned_at));
  return null;
end $$;
drop trigger if exists trg_forget_return_day on sale_returns;
create trigger trg_forget_return_day after insert or update on sale_returns for each row execute function app.forget_return_day();

-- A cost filled in later changes the profit of the bill's day and of any return of that line.
create or replace function app.forget_cost_day() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare r record;
begin
  for r in select s.branch_id, s.business_date d from sale_lines sl join sales s on s.id = sl.sale_id where sl.id = new.sale_line_id
           union
           select rt.branch_id, app.business_date(rt.branch_id, rt.returned_at) from return_lines rl join sale_returns rt on rt.id = rl.sale_return_id
            where rl.sale_line_id = new.sale_line_id loop
    perform app.forget_day(r.branch_id, r.d);
  end loop;
  return null;
end $$;
drop trigger if exists trg_forget_cost_day on sale_line_costs;
create trigger trg_forget_cost_day after insert or update on sale_line_costs for each row execute function app.forget_cost_day();

-- ---- Filling kept days ----
-- Days before p_cutoff (today) that are not kept yet are added up in one pass and kept.
create or replace function app.fill_day_cache(p_branches uuid[], p_from date, p_cutoff date) returns void
language plpgsql security definer set search_path = public, app set enable_nestloop = on as $$
declare
  tid uuid := app.tenant_id();
  lo date;
  hi date := p_cutoff - 1;
begin
  if p_from > hi then return; end if;
  select min(x.d)::date into lo
  from unnest(p_branches) br(id) cross join generate_series(p_from, hi, interval '1 day') x(d)
  where not exists (select 1 from sales_day_cache c where c.branch_id = br.id and c.day = x.d::date);
  if lo is null then return; end if;
  create temp table if not exists _day_facts (kind text, branch_id uuid, business_date date, sale_id uuid, invoice_number text,
    product_id uuid, qty_base bigint, gross bigint, discount bigint, revenue bigint, cogs bigint) on commit drop;
  truncate _day_facts;
  insert into _day_facts select f.kind, f.branch_id, f.business_date, f.sale_id, f.invoice_number, f.product_id, f.qty_base, f.gross, f.discount, f.revenue, f.cogs
    from app.sale_facts(lo, hi, p_branches) f;
  delete from _day_facts f where exists (select 1 from sales_day_cache c where c.branch_id = f.branch_id and c.day = f.business_date);
  insert into sales_day_cache (tenant_id, branch_id, day, sales, revenue, cogs, pending, bills, discounts, returns)
  select tid, br.id, x.d::date,
         coalesce(sum(f.gross), 0), coalesce(sum(f.revenue), 0), coalesce(sum(f.cogs), 0),
         count(f.kind) filter (where f.cogs is null), count(distinct f.sale_id) filter (where f.kind = 'sale'),
         coalesce(sum(f.discount) filter (where f.kind = 'sale'), 0), count(distinct f.invoice_number) filter (where f.kind = 'return')
  from unnest(p_branches) br(id) cross join generate_series(lo, hi, interval '1 day') x(d)
  left join _day_facts f on f.branch_id = br.id and f.business_date = x.d::date
  where not exists (select 1 from sales_day_cache c where c.branch_id = br.id and c.day = x.d::date)
  group by br.id, x.d
  on conflict (branch_id, day) do nothing;
  insert into sales_day_product_cache (tenant_id, branch_id, day, product_id, sales, profit, qty)
  select tid, f.branch_id, f.business_date, f.product_id, sum(f.gross), sum(f.revenue - coalesce(f.cogs, 0)), sum(f.qty_base)
  from _day_facts f group by f.branch_id, f.business_date, f.product_id
  on conflict (branch_id, day, product_id) do nothing;
end $$;

-- Totals for [p_from, p_to]: kept days plus today's bills counted live (_dash_live).
create or replace function app.dash_totals(p_branches uuid[], p_from date, p_to date, p_cutoff date)
returns table (sales bigint, revenue bigint, cogs bigint, pending bigint, bills bigint)
language plpgsql security definer set search_path = public, app as $$
begin
  return query
  select coalesce(k.sales, 0) + coalesce(l.sales, 0), coalesce(k.revenue, 0) + coalesce(l.revenue, 0), coalesce(k.cogs, 0) + coalesce(l.cogs, 0),
         coalesce(k.pending, 0) + coalesce(l.pending, 0), coalesce(k.bills, 0) + coalesce(l.bills, 0)
  from (select sum(c.sales)::bigint sales, sum(c.revenue)::bigint revenue, sum(c.cogs)::bigint cogs, sum(c.pending)::bigint pending, sum(c.bills)::bigint bills
          from sales_day_cache c where c.branch_id = any (p_branches) and c.day between p_from and least(p_to, p_cutoff - 1)) k,
       (select sum(f.gross)::bigint sales, sum(f.revenue)::bigint revenue, sum(f.cogs)::bigint cogs, count(*) filter (where f.cogs is null)::bigint pending,
               count(distinct f.sale_id) filter (where f.kind = 'sale')::bigint bills
          from _dash_live f where f.branch_id = any (p_branches) and f.business_date between greatest(p_from, p_cutoff) and p_to) l;
end $$;

-- Stock figures for the dashboard, kept 15 minutes per branch: cost of stock expiring within 90 days,
-- and of stock not sold for 90 days (same figures as app.stock_values, in one pass).
create or replace function app.stock_figures(p_branches uuid[], p_day date) returns table (expiring_90 bigint, dead_stock bigint)
language plpgsql security definer set search_path = public, app set enable_nestloop = off as $$
declare tid uuid := app.tenant_id(); br uuid;
begin
  foreach br in array p_branches loop
    if not exists (select 1 from stock_figures_cache c where c.branch_id = br and c.day = p_day and c.computed_at > now() - interval '15 minutes') then
      insert into stock_figures_cache as x (branch_id, tenant_id, day, expiring_90, dead_stock, computed_at)
      select br, tid, p_day,
             coalesce(sum(v.value) filter (where v.expiry_date <= p_day + 90), 0),
             coalesce(sum(v.value) filter (where not v.sold_recently), 0), now()
      from (select b.expiry_date, app.div_round(sb.qty_base::numeric * c.total, c.qty)::bigint as value, (r.batch_id is not null) as sold_recently
              from stock_balances sb
              join batches b on b.id = sb.batch_id
              join (select l.batch_id, sum(l.total_cost) total, sum(l.qty_base) qty from batch_cost_layers l
                     where l.tenant_id = tid
                       and not exists (select 1 from grn_lines gl join grns g on g.id = gl.grn_id where gl.id = l.grn_line_id and g.status = 'voided')
                     group by l.batch_id having sum(l.qty_base) > 0) c on c.batch_id = sb.batch_id
              left join (select distinct m.batch_id from stock_movements m
                          where m.tenant_id = tid and m.branch_id = br and m.movement_type = 'sale' and m.occurred_at > p_day - 90) r on r.batch_id = sb.batch_id
             where sb.tenant_id = tid and sb.branch_id = br and sb.qty_base > 0) v
      on conflict (branch_id) do update set tenant_id = excluded.tenant_id, day = excluded.day, expiring_90 = excluded.expiring_90,
        dead_stock = excluded.dead_stock, computed_at = excluded.computed_at;
    end if;
  end loop;
  return query select coalesce(sum(c.expiring_90), 0)::bigint, coalesce(sum(c.dead_stock), 0)::bigint
    from stock_figures_cache c where c.branch_id = any (p_branches);
end $$;

-- ---- The dashboard: same figures as before, from kept days + today live ----
create or replace function public.owner_dashboard(p_date date default null, p_branch uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = public, app set enable_nestloop = on as $$
declare
  b uuid[] := app.report_branches('sales.view_totals', p_branch);
  d date := coalesce(p_date, app.business_date(coalesce(p_branch, (select id from branches where id = any (b) order by code limit 1))));
  cutoff date;
  profit boolean := app.has_perm('sales.view_profit');
  periods jsonb := '{}';
  p record;
  cur record;
  prev record;
  m0 date := date_trunc('month', d)::date;
  result jsonb;
begin
  -- Today (per branch time zone) and later are counted live; days before are kept.
  select least(min(app.business_date(x)), d + 1) into cutoff from unnest(b) x;
  cutoff := coalesce(cutoff, d + 1);
  perform app.fill_day_cache(b, least((m0 - interval '1 month')::date, date_trunc('week', d)::date - 7, d - 1), cutoff);
  create temp table if not exists _dash_live (kind text, branch_id uuid, business_date date, sale_id uuid, invoice_number text,
    product_id uuid, qty_base bigint, gross bigint, discount bigint, revenue bigint, cogs bigint) on commit drop;
  truncate _dash_live;
  if cutoff <= d then
    insert into _dash_live select f.kind, f.branch_id, f.business_date, f.sale_id, f.invoice_number, f.product_id, f.qty_base, f.gross, f.discount, f.revenue, f.cogs
      from app.sale_facts(cutoff, d, b) f;
  end if;

  for p in select * from (values
      ('today', d, d, d - 1, d - 1),
      ('week', date_trunc('week', d)::date, d, date_trunc('week', d)::date - 7, d - 7),
      ('month', m0, d, (m0 - interval '1 month')::date,
       least((m0 - interval '1 month')::date + (d - m0), m0 - 1))
    ) x(name, f, t, pf, pt) loop
    select * into cur from app.dash_totals(b, p.f, p.t, cutoff);
    select * into prev from app.dash_totals(b, p.pf, p.pt, cutoff);
    periods := periods || jsonb_build_object(p.name, jsonb_build_object(
      'from', p.f, 'to', p.t, 'sales', cur.sales, 'bills', cur.bills, 'previous_sales', prev.sales,
      'change_bp', case when prev.sales > 0 then app.div_round((cur.sales - prev.sales)::numeric * 10000, prev.sales) end)
      || case when profit then jsonb_build_object(
           'gross_profit', cur.revenue - cur.cogs, 'margin_bp', case when cur.revenue > 0 then app.div_round((cur.revenue - cur.cogs)::numeric * 10000, cur.revenue) end,
           'previous_gross_profit', prev.revenue - prev.cogs, 'lines_cost_pending', cur.pending) else '{}' end);
  end loop;

  result := jsonb_build_object('date', d, 'periods', periods,
    'branches', (select coalesce(jsonb_agg(jsonb_build_object('branch_id', br.id, 'name', br.name,
                   'sales_today', (select t.sales from app.dash_totals(array[br.id], d, d, cutoff) t),
                   'sales_month', (select t.sales from app.dash_totals(array[br.id], m0, d, cutoff) t))
                   order by br.code), '[]')
                 from branches br where br.id = any (b)),
    'top_products', (select coalesce(jsonb_agg(x order by x.sales desc), '[]') from (
                      select pr.brand_name as name, sum(t.sales) as sales, sum(t.qty) as qty
                      from (select c.product_id, c.sales, c.qty from sales_day_product_cache c
                             where c.branch_id = any (b) and c.day between m0 and least(d, cutoff - 1)
                            union all
                            select f.product_id, f.gross, f.qty_base from _dash_live f where f.business_date between greatest(m0, cutoff) and d) t
                      join products pr on pr.id = t.product_id
                      group by pr.brand_name order by sum(t.sales) desc limit 10) x),
    'attention', jsonb_build_object(
      'voids_today', (select count(*) from sales where tenant_id = app.tenant_id() and branch_id = any (b) and status = 'voided'
                      and voided_at > (d - 2)::timestamptz and app.business_date(branch_id, voided_at) = d),
      'discounts_today', coalesce((select sum(c.discounts) from sales_day_cache c where c.branch_id = any (b) and c.day = d and d < cutoff), 0)
                         + coalesce((select sum(f.discount) from _dash_live f where f.kind = 'sale' and f.business_date = d), 0),
      'returns_today', coalesce((select sum(c.returns) from sales_day_cache c where c.branch_id = any (b) and c.day = d and d < cutoff), 0)
                       + (select count(distinct f.invoice_number) from _dash_live f where f.kind = 'return' and f.business_date = d),
      'open_flags', (select count(*) from sync_flags where tenant_id = app.tenant_id() and branch_id = any (b) and status = 'open'),
      'pending_approvals', (select count(*) from approval_requests where tenant_id = app.tenant_id() and branch_id = any (b)
                            and status = 'pending' and (expires_at is null or expires_at > now()))));
  if profit then
    result := result || jsonb_build_object('top_by_profit', (select coalesce(jsonb_agg(x order by x.profit desc), '[]') from (
                select pr.brand_name as name, sum(t.profit) as profit
                from (select c.product_id, c.profit from sales_day_product_cache c
                       where c.branch_id = any (b) and c.day between m0 and least(d, cutoff - 1)
                      union all
                      select f.product_id, f.revenue - coalesce(f.cogs, 0) from _dash_live f where f.business_date between greatest(m0, cutoff) and d) t
                join products pr on pr.id = t.product_id
                group by pr.brand_name order by 2 desc limit 10) x));
  end if;
  if app.has_perm('cash.view') then
    result := result || jsonb_build_object('cash_in_open_drawers', (select coalesce(sum(mb.balance), 0) from money_balances mb
                join drawer_sessions ds on ds.id = mb.account_id
                where mb.account_kind = 'drawer_session' and ds.status = 'open' and ds.branch_id = any (b)));
  end if;
  if app.has_perm('cash.view_variance') then
    result := result || jsonb_build_object('cash_short_over_month', (select coalesce(jsonb_agg(x), '[]') from (
                select u.full_name as staff, sum(r.variance) as variance, count(*) as closings
                from drawer_session_reconciliations r join drawer_sessions ds on ds.id = r.drawer_session_id
                join users u on u.id = coalesce(ds.closed_by, ds.opened_by)
                where ds.branch_id = any (b) and ds.closed_at > (m0 - 2)::timestamptz
                  and app.business_date(ds.branch_id, ds.closed_at) between m0 and d
                group by u.full_name) x));
  end if;
  if app.has_perm('udhaar.view_balance') then
    result := result || jsonb_build_object(
      'udhaar_receivable', (select coalesce(sum(balance), 0) from party_balances where tenant_id = app.tenant_id()
                            and party_type = 'customer_account' and balance > 0),
      'udhaar_given_today', (select coalesce(sum(debit), 0) from ledger_entries where tenant_id = app.tenant_id()
                             and party_type = 'customer_account' and entry_type = 'credit_sale' and entry_date = d),
      'udhaar_collected_today', (select coalesce(sum(credit), 0) from ledger_entries where tenant_id = app.tenant_id()
                                 and party_type = 'customer_account' and entry_type = 'payment' and entry_date = d));
  end if;
  if app.has_perm('payables.view') then
    result := result || jsonb_build_object('supplier_payable', (select coalesce(sum(balance), 0) from party_balances
                where tenant_id = app.tenant_id() and party_type = 'supplier' and balance > 0));
  end if;
  if app.has_perm('reports.stock_value') then
    result := result || (select jsonb_build_object('expiring_90_days_cost', s.expiring_90, 'dead_stock_cost', s.dead_stock) from app.stock_figures(b, d) s);
  end if;
  return result;
end $$;
revoke all on function public.owner_dashboard(date, uuid) from public, anon;
grant execute on function public.owner_dashboard(date, uuid) to authenticated;
create index if not exists ledger_entries_day on ledger_entries (tenant_id, entry_date) where party_type = 'customer_account';
