-- 0052: the counter knows whether Nuskha AI (voice billing and the prescription reader) is in the
-- shop's plan, so it can show "Upgrade to Pro" on the mic and camera buttons instead of an error.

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
      'ai', coalesce((select f.enabled from app.tenant_feature(dev.tenant_id, 'nuskha_ai') f), false)),
    'today', app.business_date(br.id));
end $$;
