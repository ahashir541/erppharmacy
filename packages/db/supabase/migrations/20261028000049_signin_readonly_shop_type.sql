-- 0049 (1.2.8):
--   * Signing in works when the shop is read-only (trial over, no licence yet): the owner gets in to
--     enter the licence key and see the records; staff get a clear message. Selling stays blocked.
--   * Shop type: 'pharmacy' (default) or 'store' (general / baby store), in settings 'shop.type'.
--   * Report: what each salesman sold, product by product.

create or replace function app.tenant_is_writable(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, app as $$
  select exists (select 1 from tenants where id = p_tenant and status in ('trial', 'active', 'grace'))
$$;

create or replace function app.assert_tenant_writable(p_tenant uuid) returns void
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.tenant_is_writable(p_tenant) then
    raise exception 'Nuskha is paused for this shop: the free trial is over or the licence is not active. The owner can sign in and enter the licence key in Settings.'
      using errcode = 'P0001', hint = 'tenant_read_only';
  end if;
end $$;

-- A registered PC, without the writable check (signing in and out only).
create or replace function app.rpc_begin_device_signin() returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  did uuid := app.current_device_id();
begin
  if did is null or not app.is_device() then
    raise exception 'A registered pharmacy PC is required' using errcode = '42501';
  end if;
  perform set_config('app.device_id', did::text, true);
  return did;
end $$;

create or replace function public.start_staff_session(p_user uuid, p_session_id uuid default null,
                                                      p_started_at timestamptz default now())
returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  did uuid := app.rpc_begin_device_signin();
  br uuid := app.device_branch_id();
  target users := app.own_user(p_user);
  sid uuid := coalesce(p_session_id, app.uuid_v7());
begin
  -- Read-only (trial over, licence not active): the owner still signs in, to enter the licence key
  -- and to see and export the records. Staff wait until the shop is active again.
  if not app.tenant_is_writable(target.tenant_id) and target.kind <> 'owner' then
    raise exception 'Nuskha is paused for this shop (free trial over or licence not active). Ask the owner to sign in and enter the licence key in Settings.'
      using errcode = 'P0001', hint = 'tenant_read_only';
  end if;
  if target.status <> 'active' or target.archived_at is not null then
    raise exception 'This staff member is disabled' using errcode = '42501';
  end if;
  if not exists (select 1 from user_roles
                 where user_id = target.id and archived_at is null
                   and (branch_id is null or branch_id = br)) then
    raise exception 'This staff member does not work at this branch' using errcode = '42501';
  end if;
  if exists (select 1 from user_allowed_devices where user_id = target.id)
     and not exists (select 1 from user_allowed_devices where user_id = target.id and device_id = did) then
    raise exception 'This staff member may not use this PC' using errcode = '42501';
  end if;
  perform set_config('app.user_id', target.id::text, true);
  insert into user_sessions (id, tenant_id, user_id, branch_id, device_id, method, started_at, last_active_at)
  values (sid, target.tenant_id, target.id, br, did, 'pin', p_started_at, p_started_at)
  on conflict (id) do nothing;
  perform app.log_event('login', 'user_sessions', sid, jsonb_build_object('method', 'pin'), br);
  return sid;
end $$;

create or replace function public.end_staff_session(p_session uuid, p_reason text default 'logout',
                                                    p_ended_at timestamptz default now())
returns void
language plpgsql security definer set search_path = public, app as $$
declare
  did uuid := app.rpc_begin_device_signin();
  s user_sessions;
begin
  if p_reason not in ('logout', 'idle_lock', 'expired') then
    raise exception 'Unknown reason %', p_reason using errcode = '22023';
  end if;
  update user_sessions set ended_at = p_ended_at, end_reason = p_reason
  where id = p_session and device_id = did and ended_at is null
  returning * into s;
  if found then
    perform set_config('app.user_id', s.user_id::text, true);
    perform app.log_event('logout', 'user_sessions', s.id, jsonb_build_object('reason', p_reason), s.branch_id);
  end if;
end $$;

create or replace function public.pos_context() returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare
  dev devices;
  br branches;
begin
  select * into dev from devices where id = app.current_device_id();
  if dev.id is null then raise exception 'A registered pharmacy PC is required' using errcode = '42501'; end if;
  select * into br from branches where id = dev.branch_id;
  return jsonb_build_object(
    'pharmacy', (select name from tenants where id = dev.tenant_id),
    'language', (select default_language from tenants where id = dev.tenant_id),
    'branch', jsonb_build_object('id', br.id, 'code', br.code, 'name', br.name, 'address', br.address, 'phone', br.phone),
    'device', jsonb_build_object('id', dev.id, 'code', dev.code, 'name', dev.name, 'invoice_prefix', dev.invoice_prefix),
    'drawers', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name) order by d.name), '[]')
                from cash_drawers d where d.device_id = dev.id and d.archived_at is null),
    'open_shift', (select jsonb_build_object('drawer_session_id', ds.id, 'opened_by', ds.opened_by, 'opened_at', ds.opened_at,
                                             'opened_by_name', (select full_name from users where id = ds.opened_by))
                   from drawer_sessions ds join cash_drawers d on d.id = ds.cash_drawer_id
                   where d.device_id = dev.id and ds.status = 'open' order by ds.opened_at desc limit 1),
    'next_invoice_seq', coalesce((select max(local_seq) from sales where device_id = dev.id), 0) + 1,
    'next_return_seq', coalesce((select max(local_seq) from sale_returns where device_id = dev.id), 0) + 1,
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name, 'kind', u.kind,
                'pin_hash', p.pin_hash, 'locked_until', p.locked_until, 'idle_lock_seconds', u.idle_lock_seconds,
                'roles', (select coalesce(jsonb_agg(distinct r.name), '[]') from user_roles ur join roles r on r.id = ur.role_id
                          where ur.user_id = u.id and ur.archived_at is null and (ur.branch_id is null or ur.branch_id = br.id)),
                'can_approve', app.permission_decision(u.id, 'approvals.decide', br.id) = 'allow')
                order by u.kind desc, u.full_name), '[]')
              from users u join user_pins p on p.user_id = u.id
              where u.tenant_id = dev.tenant_id and u.status = 'active' and u.archived_at is null
                and (u.is_primary_owner or u.kind = 'owner'
                     or exists (select 1 from user_roles ur where ur.user_id = u.id and ur.archived_at is null
                                and (ur.branch_id is null or ur.branch_id = br.id)))),
    'settings', jsonb_build_object(
      'rounding_step', coalesce((app.setting(dev.tenant_id, br.id, 'pos.bill_rounding_minor') #>> '{}')::int, 100),
      'receipt_width', coalesce((app.setting(dev.tenant_id, br.id, 'pos.receipt_width') #>> '{}')::int, 80),
      'receipt_footer', app.setting(dev.tenant_id, br.id, 'pos.receipt_footer') #>> '{}',
      -- 'pharmacy' or 'store' (a general or baby store): the same Nuskha with shop words and no medicine-only screens.
      'shop_type', coalesce(app.setting(dev.tenant_id, null, 'shop.type') #>> '{}', 'pharmacy'),
      'writable', app.tenant_is_writable(dev.tenant_id)),
    'today', app.business_date(br.id));
end $$;

create or replace function public.owner_context() returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare
  uid uuid := app.current_user_id();
  t tenants;
begin
  if uid is null then raise exception 'Owner sign-in with 2FA is required' using errcode = '42501'; end if;
  select * into t from tenants where id = app.tenant_id();
  return jsonb_build_object(
    'pharmacy', t.name, 'language', t.default_language, 'status', t.status, 'trial_ends_at', t.trial_ends_at,
    'shop_type', coalesce(app.setting(t.id, null, 'shop.type') #>> '{}', 'pharmacy'),
    'owner', (select jsonb_build_object('id', id, 'name', full_name) from users where id = uid),
    'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'address', b.address, 'phone', b.phone,
                   'today', app.business_date(b.id)) order by b.code), '[]')
                 from branches b where b.tenant_id = t.id and b.archived_at is null and b.id = any (app.visible_branches())));
end $$;

revoke all on function app.rpc_begin_device_signin() from public, anon, authenticated;

-- What each salesman sold, product by product (returns taken off). The shop's total stays one:
-- the same bills as Sales by staff and Sales by product, split both ways.
create or replace function public.report_staff_products(p_from date, p_to date, p_staff uuid default null, p_branch uuid default null)
returns table (salesman text, product text, bills bigint, qty_base bigint, sales bigint, returns bigint)
language plpgsql stable security definer set search_path = public, app as $$
#variable_conflict use_column
declare b uuid[] := app.report_branches('reports.sales', p_branch);
begin
  return query
  select app.key_label('staff', ks.key), app.key_label('product', kp.key),
         count(distinct f.sale_id) filter (where f.kind = 'sale'),
         sum(f.qty_base)::bigint, sum(f.gross)::bigint,
         coalesce(-sum(f.gross) filter (where f.kind = 'return'), 0)::bigint
  from app.sale_facts(p_from, p_to, b) f
  cross join lateral (select app.fact_key('staff', f) as key) ks
  cross join lateral (select app.fact_key('product', f) as key) kp
  where p_staff is null or ks.key = p_staff::text
  group by ks.key, kp.key
  order by 1, 5 desc;
end $$;
revoke all on function public.report_staff_products(date, date, uuid, uuid) from public, anon;
grant execute on function public.report_staff_products(date, date, uuid, uuid) to authenticated;

-- HQ: each shop's type, so HQ counts pharmacies and general stores apart.
create or replace function public.platform_pharmacies() returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare aid uuid := app.platform_admin();
begin
  return (select coalesce(jsonb_agg(x order by x.created_at desc), '[]') from (
    select t.id, t.name, t.owner_name, t.owner_phone, t.city, t.status, t.trial_ends_at, t.grace_ends_at, t.read_only_from, t.created_at,
           pl.code plan, pl.name plan_name,
           (select s.price from subscriptions s where s.tenant_id = t.id and s.status <> 'cancelled') price,
           (select s.billing_cycle from subscriptions s where s.tenant_id = t.id and s.status <> 'cancelled') cycle,
           (select max(i.last_checkin_at) from local_installs i where i.tenant_id = t.id) last_checkin_at,
           (select i.app_version from local_installs i where i.tenant_id = t.id order by i.last_checkin_at desc limit 1) app_version,
           (select count(*) from local_installs i where i.tenant_id = t.id)::int installs,
           (select coalesce(sum(amount), 0) from platform_invoices pi where pi.tenant_id = t.id and pi.status in ('due', 'overdue', 'submitted')) unpaid,
           (select k.key_hint from licence_keys k where k.tenant_id = t.id and k.revoked_at is null) key_hint,
           -- Pharmacy or general store: the cloud setting, or what the shop's PC said at its last check-in.
           coalesce(app.setting(t.id, null, 'shop.type') #>> '{}',
                    (select i.stats ->> 'shop_type' from local_installs i where i.tenant_id = t.id and i.stats ? 'shop_type' order by i.last_checkin_at desc limit 1),
                    'pharmacy') shop_type
    from tenants t join plans pl on pl.id = t.plan_id) x);
end $$;
