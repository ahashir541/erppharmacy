-- 0054 (1.2.11): profile pictures. Everyone who signs in can put up their own photo (from the counter
-- or the back office); the owner can set anyone's from Team. The photo shows on the sign-in screen,
-- the counter and the back office. Stored as a small JPEG data URL (Nuskha shrinks it to 160 px first).

alter table users add column if not exists photo text
  check (photo is null or (photo like 'data:image/%' and length(photo) <= 150000));

-- From the counter: the person signed in on this PC changes their own photo.
create or replace function public.set_my_photo(p_session uuid, p_photo text) returns void
language plpgsql security definer set search_path = public, app as $$
declare
  did uuid := app.rpc_begin_device();
  uid uuid;
begin
  select user_id into uid from user_sessions where id = p_session and device_id = did and ended_at is null;
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update users set photo = nullif(p_photo, '') where id = uid;
end $$;

-- From the back office: your own photo, or (with Team rights) anyone's.
create or replace function public.set_user_photo(p_user uuid, p_photo text) returns void
language plpgsql security definer set search_path = public, app as $$
declare
  uid uuid := app.rpc_begin(null);
  target users := app.own_user(p_user);
begin
  if target.id <> uid and not app.has_perm('staff.manage') then
    raise exception 'Permission staff.manage is required' using errcode = '42501';
  end if;
  update users set photo = nullif(p_photo, '') where id = target.id;
end $$;

-- Who is signed in to the back office, with their photo (for the top bar).
create or replace function public.office_me() returns jsonb
language sql stable security definer set search_path = public, app as $$
  select jsonb_build_object('id', u.id, 'name', u.full_name, 'photo', u.photo) from users u where u.id = app.current_user_id()
$$;

revoke all on function public.set_my_photo(uuid, text) from public, anon;
revoke all on function public.set_user_photo(uuid, text) from public, anon;
revoke all on function public.office_me() from public, anon;
grant execute on function public.set_my_photo(uuid, text) to authenticated;
grant execute on function public.set_user_photo(uuid, text) to authenticated;
grant execute on function public.office_me() to authenticated;

create or replace function public.office_team() returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select app.rows(jsonb_agg(to_jsonb(x) order by x.kind desc, x.full_name)) from (
    select u.id, u.full_name, u.kind, u.status, u.phone, u.photo,
           (select string_agg(r.name || coalesce(' @ ' || b.name, ' (all branches)'), ', ') from user_roles ur join roles r on r.id = ur.role_id
              left join branches b on b.id = ur.branch_id where ur.user_id = u.id and ur.archived_at is null) roles,
           u.id in (select public.staff_with_pin()) has_pin,
           -- The role shown in Edit (staff have one; Nuskha keeps it that way).
           (select ur.role_id from user_roles ur where ur.user_id = u.id and ur.archived_at is null order by ur.created_at desc limit 1) role_id,
           (select ur.branch_id is null from user_roles ur where ur.user_id = u.id and ur.archived_at is null order by ur.created_at desc limit 1) all_branches,
           (select max(coalesce(last_active_at, started_at)) from user_sessions s where s.user_id = u.id) last_seen
    from users u where u.archived_at is null) x
$$;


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
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name, 'kind', u.kind, 'photo', u.photo,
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
      'writable', app.tenant_is_writable(dev.tenant_id),
      -- Nuskha AI (voice billing, prescription reader) is in the plan: else the counter shows "Upgrade to Pro".
      'ai', coalesce((select f.enabled from app.tenant_feature(dev.tenant_id, 'nuskha_ai') f), false),
      -- The shop's discount on every product (Settings → Bills & receipts), 0 = none. Each line can still be changed.
      'default_discount_pct', coalesce((app.setting(dev.tenant_id, br.id, 'pos.default_discount_pct') #>> '{}')::numeric, 0)),
    'today', app.business_date(br.id));
end $$;

