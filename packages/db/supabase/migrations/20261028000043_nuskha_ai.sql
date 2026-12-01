-- 0043: Nuskha AI (premium): prescription reader, voice billing and Munshi, plus Munshi's
-- monthly-regulars finder (no AI needed for that one).
--   * 'nuskha_ai' is a plan feature. Its limit is AI uses per month (null = no limit). Turn it on
--     for the Premium plan in Nuskha HQ → Plans.
--   * The cloud AI function counts uses per pharmacy per month (app.ai_usage) and stops at the limit.
--   * Regulars: a customer who bought the same medicine in 3 or more of the last 6 months.

insert into features (code, module, name, description, kind) values
  ('nuskha_ai', 'ai', 'Nuskha AI', 'Prescription reader, voice billing and Munshi. Limit = AI uses per month.', 'limit')
on conflict (code) do nothing;

create table if not exists app.ai_usage (
  key     text not null,          -- tenant id (or a cloud user id)
  month   date not null,          -- first day of the month
  n       int not null default 0,
  primary key (key, month)
);
alter table app.ai_usage enable row level security;

-- Counts one AI use; false when the month's limit is already reached. Only the AI function calls it.
create or replace function public.ai_take(p_key text, p_limit bigint) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare m date := date_trunc('month', now())::date; used int;
begin
  insert into app.ai_usage (key, month, n) values (p_key, m, 0) on conflict (key, month) do nothing;
  select n into used from app.ai_usage where key = p_key and month = m for update;
  if p_limit is not null and used >= p_limit then
    return jsonb_build_object('ok', false, 'used', used, 'limit', p_limit);
  end if;
  update app.ai_usage set n = n + 1 where key = p_key and month = m;
  return jsonb_build_object('ok', true, 'used', used + 1, 'limit', p_limit);
end $$;
revoke all on function public.ai_take(text, bigint) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ai_take(text, bigint) to service_role';
  end if;
end $$;

-- Is Nuskha AI in this cloud user's plan, and with what monthly limit?
create or replace function public.ai_plan() returns jsonb
language sql stable security definer set search_path = public, app as $$
  select jsonb_build_object('tenant_id', app.tenant_id(), 'enabled', coalesce(f.enabled, false), 'limit', f.limit_value)
  from app.tenant_feature(app.tenant_id(), 'nuskha_ai') f
$$;
revoke all on function public.ai_plan() from public, anon;
grant execute on function public.ai_plan() to authenticated;

-- Munshi: customers who buy the same medicine every month, not yet on their regular list.
create or replace function public.office_regular_suggestions(p_today date) returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select app.rows(jsonb_agg(to_jsonb(x) order by x.next_due, x.name)) from (
    select c.id customer_id, c.name, nullif(c.phone, '') phone, p.id product_id, app.product_label(p.brand_name, p.strength) medicine,
           count(distinct date_trunc('month', s.business_date))::int months,
           round(avg(extract(day from s.business_date)))::int usual_day,
           max(s.business_date) last_bought,
           (max(s.business_date) + 30) next_due
    from sales s
    join sale_lines sl on sl.sale_id = s.id
    join customers c on c.id = s.customer_id
    join products p on p.id = sl.product_id
    where s.status = 'completed' and s.customer_id is not null and s.business_date > p_today - 185
      and not exists (select 1 from customer_regular_medicines r
                      where r.customer_id = c.id and r.product_id = p.id and r.archived_at is null)
    group by c.id, c.name, c.phone, p.id, p.brand_name, p.strength
    having count(distinct date_trunc('month', s.business_date)) >= 3) x
$$;
revoke all on function public.office_regular_suggestions(date) from public, anon;
grant execute on function public.office_regular_suggestions(date) to authenticated;

-- Rx reader learns from the pharmacist: what it read → which product it really was.
create table if not exists rx_learned (
  tenant_id   uuid not null references tenants (id),
  read_text   text not null,              -- lower-case, trimmed
  product_id  uuid not null,
  times       int not null default 1,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, read_text, product_id)
);
alter table rx_learned enable row level security;
create policy rx_learned_tenant on rx_learned for all to authenticated
  using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
grant select, insert, update on rx_learned to authenticated;

create or replace function public.rx_learn(p jsonb) returns void
language plpgsql security definer set search_path = public, app as $$
declare l jsonb; tid uuid := app.tenant_id();
begin
  if tid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  for l in select * from jsonb_array_elements(coalesce(p, '[]')) loop
    continue when coalesce(trim(l ->> 'read'), '') = '' or (l ->> 'product_id') is null;
    insert into rx_learned (tenant_id, read_text, product_id) values (tid, lower(trim(l ->> 'read')), (l ->> 'product_id')::uuid)
    on conflict (tenant_id, read_text, product_id) do update set times = rx_learned.times + 1, updated_at = now();
  end loop;
end $$;

-- What this pharmacy taught the reader, most used first (sent to the AI as hints, and used for matching).
create or replace function public.office_rx_hints() returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select app.rows(jsonb_agg(to_jsonb(x))) from (
    select r.read_text "read", p.id product_id, app.product_label(p.brand_name, p.strength) product, r.times
    from rx_learned r join products p on p.id = r.product_id
    where r.tenant_id = app.tenant_id() and p.archived_at is null
    order by r.times desc, r.updated_at desc limit 200) x
$$;
revoke all on function public.rx_learn(jsonb) from public, anon;
revoke all on function public.office_rx_hints() from public, anon;
grant execute on function public.rx_learn(jsonb) to authenticated;
grant execute on function public.office_rx_hints() to authenticated;
