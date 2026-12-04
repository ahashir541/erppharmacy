-- 0053: one discount for the whole shop. The owner sets "Discount on every product" in Settings →
-- Bills & receipts; every new line on the counter starts with it (the counter can still change a line),
-- and a bill at or under it needs no manager's approval.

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

create or replace function public.office_settings(p_branch uuid) returns jsonb
language sql stable security invoker set search_path = public, app as $$
  select jsonb_build_object(
    'business', (select to_jsonb(x) from (
       select t.name, t.owner_name, t.owner_phone, t.city, t.status, t.trial_ends_at, b.name branch, b.address, b.phone,
              (select value #>> '{}' from settings where key = 'pos.receipt_footer' and branch_id is null limit 1) footer,
              (select (value #>> '{}')::int from settings where key = 'pos.receipt_width' and branch_id is null limit 1) width,
              (select (value #>> '{}')::int from settings where key = 'pos.bill_rounding_minor' and branch_id is null limit 1) rounding,
              (select (value #>> '{}')::numeric from settings where key = 'pos.default_discount_pct' and branch_id is null limit 1) default_discount
       from tenants t join branches b on b.tenant_id = t.id where b.id = p_branch) x),
    'rules', (select app.rows(jsonb_agg(jsonb_build_object('kind', kind, 'enabled', enabled, 'threshold', threshold))) from alert_rules),
    'devices', (select app.rows(jsonb_agg(jsonb_build_object('name', name, 'last_seen_at', last_seen_at, 'last_sync_at', last_sync_at,
                  'app_version', app_version, 'status', status) order by name)) from devices where archived_at is null))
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
      'writable', app.tenant_is_writable(dev.tenant_id),
      -- Nuskha AI (voice billing, prescription reader) is in the plan: else the counter shows "Upgrade to Pro".
      'ai', coalesce((select f.enabled from app.tenant_feature(dev.tenant_id, 'nuskha_ai') f), false),
      -- The shop's discount on every product (Settings → Bills & receipts), 0 = none. Each line can still be changed.
      'default_discount_pct', coalesce((app.setting(dev.tenant_id, br.id, 'pos.default_discount_pct') #>> '{}')::numeric, 0)),
    'today', app.business_date(br.id));
end $$;

-- The dashboard's "Sales this week" bars: read straight from sales by its (tenant, branch, day) index,
-- with the owner's branches worked out once (the owner_sales view checked them row by row).
create or replace function public.office_sales_trend(p_today date) returns jsonb
language plpgsql stable security definer set search_path = public, app as $$
declare
  tid uuid := app.tenant_id();
  brs uuid[];
begin
  if app.current_user_id() is null then raise exception 'Owner sign-in is required' using errcode = '42501'; end if;
  brs := app.branches_with('sales.view_totals');
  return (
    select app.rows(jsonb_agg(jsonb_build_object('day', d.day, 'sales', coalesce(t.sales, 0), 'bills', coalesce(t.bills, 0)) order by d.day))
    from generate_series(p_today - 6, p_today, interval '1 day') d(day)
    left join (select s.business_date, sum(s.grand_total) sales, count(*) bills from sales s
               where s.tenant_id = tid and s.branch_id = any (brs) and s.status = 'completed'
                 and s.business_date between p_today - 6 and p_today
               group by s.business_date) t on t.business_date = d.day::date);
end $$;
