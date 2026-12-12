-- Demands for our own store: a list of what the shop needs (to buy from the market, for the shop
-- itself, or before deciding the supplier). Kept as a log with a number and date, printed as a PDF,
-- items ticked off as they come. Supplier demands stay as they were (purchase orders).

create table if not exists store_demands (
  id          uuid primary key default app.uuid_v7(),
  tenant_id   uuid not null references tenants (id),
  branch_id   uuid not null,
  number      text not null,
  title       text not null default '',
  note        text not null default '',
  status      text not null default 'open' check (status in ('open', 'done')),
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid references users (id),
  unique (tenant_id, number),
  foreign key (tenant_id, branch_id) references branches (tenant_id, id)
);
create table if not exists store_demand_lines (
  id               uuid primary key default app.uuid_v7(),
  tenant_id        uuid not null references tenants (id),
  demand_id        uuid not null references store_demands (id),
  line_no          int not null,
  product_id       uuid,
  product_unit_id  uuid,
  item             text not null,
  unit             text not null default '',
  qty              bigint not null check (qty > 0),
  note             text not null default '',
  got              boolean not null default false,
  created_at       timestamptz not null default now()
);
create index if not exists store_demand_lines_demand on store_demand_lines (demand_id, line_no);
alter table store_demands enable row level security;
alter table store_demand_lines enable row level security;
revoke all on store_demands, store_demand_lines from public, anon, authenticated;

-- p: {id?, title, note, lines: [{product_unit_id?, item?, qty, note?}]}. Saving replaces the lines
-- (ticks are kept for the same item).
create or replace function public.store_demand_save(p jsonb, p_session uuid default null) returns jsonb
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_actor(p_session);
  tid uuid := app.tenant_id();
  br uuid := coalesce(app.device_branch_id(), (select id from branches where tenant_id = tid order by created_at limit 1));
  d store_demands;
  l jsonb;
  i int := 0;
  v_pu uuid; v_prod uuid; v_unit text; v_brand text; v_strength text;
  nm text;
  got_before jsonb := '{}';
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then
    raise exception 'Add at least one item' using errcode = '22023';
  end if;
  if jsonb_array_length(p -> 'lines') > 300 then raise exception 'At most 300 items in one demand' using errcode = '22023'; end if;
  if p ? 'id' and nullif(p ->> 'id', '') is not null then
    select * into d from store_demands where id = (p ->> 'id')::uuid and tenant_id = tid for update;
    if not found then raise exception 'Demand not found' using errcode = 'P0002'; end if;
    if d.status = 'done' then raise exception 'This demand is closed' using errcode = 'P0001'; end if;
    select coalesce(jsonb_object_agg(lower(item), got), '{}') into got_before from store_demand_lines where demand_id = d.id;
    delete from store_demand_lines where demand_id = d.id;
    update store_demands set title = left(trim(coalesce(p ->> 'title', '')), 120), note = left(trim(coalesce(p ->> 'note', '')), 500), updated_at = now()
      where id = d.id returning * into d;
  else
    insert into store_demands (tenant_id, branch_id, number, title, note, created_by)
    values (tid, br, app.next_doc_number(tid, 'store_demand', 'SD'), left(trim(coalesce(p ->> 'title', '')), 120), left(trim(coalesce(p ->> 'note', '')), 500), uid)
    returning * into d;
  end if;
  for l in select * from jsonb_array_elements(p -> 'lines') loop
    if coalesce(app.try_bigint(l ->> 'qty'), 0) <= 0 then raise exception 'Each item needs a quantity above 0' using errcode = '22023'; end if;
    v_pu := null; v_prod := null; v_unit := null;
    if nullif(l ->> 'product_unit_id', '') is not null then
      select x.id, x.product_id, p2.brand_name, p2.strength, u.name into v_pu, v_prod, v_brand, v_strength, v_unit
        from product_units x join products p2 on p2.id = x.product_id join units u on u.id = x.unit_id
       where x.id = (l ->> 'product_unit_id')::uuid and x.tenant_id = tid;
      if v_pu is null then raise exception 'Item not found' using errcode = 'P0002'; end if;
      nm := app.product_label(v_brand, v_strength);
    else
      nm := left(trim(coalesce(l ->> 'item', '')), 160);
      if nm = '' then raise exception 'Each item needs a name' using errcode = '22023'; end if;
    end if;
    i := i + 1;
    insert into store_demand_lines (tenant_id, demand_id, line_no, product_id, product_unit_id, item, unit, qty, note, got)
    values (tid, d.id, i, v_prod, v_pu, nm, coalesce(v_unit, left(trim(coalesce(l ->> 'unit', '')), 30)),
            (l ->> 'qty')::bigint, left(trim(coalesce(l ->> 'note', '')), 200), coalesce((got_before ->> lower(nm))::boolean, false));
  end loop;
  return jsonb_build_object('id', d.id, 'number', d.number);
end $$;

create or replace function public.store_demand_tick(p_line uuid, p_got boolean, p_session uuid default null) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_actor(p_session);
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update store_demand_lines set got = coalesce(p_got, false) where id = p_line and tenant_id = app.tenant_id();
  if not found then raise exception 'Item not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.store_demand_close(p_demand uuid, p_open boolean default false, p_session uuid default null) returns void
language plpgsql security definer set search_path = public, app as $$
declare uid uuid := app.rpc_actor(p_session);
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update store_demands set status = case when p_open then 'open' else 'done' end, done_at = case when p_open then null else now() end, updated_at = now()
   where id = p_demand and tenant_id = app.tenant_id();
  if not found then raise exception 'Demand not found' using errcode = 'P0002'; end if;
end $$;

-- Open demands, and the last 90 days of closed ones (the log).
create or replace function public.office_store_demands() returns jsonb
language sql stable security definer set search_path = public, app as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id, 'number', d.number, 'title', d.title, 'note', d.note, 'status', d.status, 'created_at', d.created_at, 'done_at', d.done_at,
    'by', (select full_name from users where id = d.created_by),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'product_unit_id', l.product_unit_id, 'item', l.item, 'unit', l.unit,
                'qty', l.qty, 'note', l.note, 'got', l.got) order by l.line_no), '[]') from store_demand_lines l where l.demand_id = d.id))
    order by d.status = 'open' desc, d.created_at desc), '[]')
  from store_demands d
  where d.tenant_id = app.tenant_id()
    and (d.status = 'open' or d.created_at > now() - interval '90 days')
$$;

revoke all on function public.store_demand_save(jsonb, uuid), public.store_demand_tick(uuid, boolean, uuid),
  public.store_demand_close(uuid, boolean, uuid), public.office_store_demands() from public, anon;
grant execute on function public.store_demand_save(jsonb, uuid), public.store_demand_tick(uuid, boolean, uuid),
  public.store_demand_close(uuid, boolean, uuid), public.office_store_demands() to authenticated;
