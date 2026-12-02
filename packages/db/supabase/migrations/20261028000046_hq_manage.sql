-- Nuskha HQ: manage a pharmacy without work-arounds.
--   * platform_update_pharmacy  : edit name, owner, mobile, email, city, offline days
--   * platform_set_plan         : move a pharmacy to another plan (trial or billed); billing price stays
--   * platform_set_trial        : give or extend a free trial until a date
--   * platform_stop_billing     : stop invoicing (the pharmacy and its plan stay)
--   * platform_clear_tenant_feature : a feature goes back to what the plan says
-- Every change goes into the HQ history with who did it.

create or replace function public.platform_update_pharmacy(p_tenant uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, app as $$
declare
  aid uuid := app.platform_admin();
  t tenants;
begin
  select * into t from tenants where id = p_tenant for update;
  if not found then raise exception 'Pharmacy not found' using errcode = 'P0002'; end if;
  if p ? 'name' and coalesce(trim(p ->> 'name'), '') = '' then raise exception 'Pharmacy name is required' using errcode = '22023'; end if;
  if p ? 'offline_days' and ((p ->> 'offline_days')::int not between 1 and 60) then
    raise exception 'Offline days must be between 1 and 60' using errcode = '22023';
  end if;
  update tenants set
    name                 = case when p ? 'name' then trim(p ->> 'name') else name end,
    owner_name           = case when p ? 'owner_name' then coalesce(trim(p ->> 'owner_name'), '') else owner_name end,
    owner_phone          = case when p ? 'owner_phone' then coalesce(trim(p ->> 'owner_phone'), '') else owner_phone end,
    owner_email          = case when p ? 'owner_email' and coalesce(trim(p ->> 'owner_email'), '') <> '' then trim(p ->> 'owner_email') else owner_email end,
    city                 = case when p ? 'city' then coalesce(trim(p ->> 'city'), '') else city end,
    offline_licence_days = case when p ? 'offline_days' then (p ->> 'offline_days')::int else offline_licence_days end
  where id = p_tenant;
  perform app.platform_log(aid, p_tenant, 'pharmacy_edited', p);
end $$;

create or replace function public.platform_set_plan(p_tenant uuid, p_plan_code text, p_reason text default '') returns void
language plpgsql security definer set search_path = public, app as $$
declare
  aid uuid := app.platform_admin();
  pl plans;
  old text;
begin
  select * into pl from plans where code = p_plan_code and archived_at is null;
  if not found then raise exception 'Unknown plan %', p_plan_code using errcode = 'P0002'; end if;
  select p.code into old from tenants t join plans p on p.id = t.plan_id where t.id = p_tenant;
  if not found then raise exception 'Pharmacy not found' using errcode = 'P0002'; end if;
  update tenants set plan_id = pl.id where id = p_tenant;
  -- A billed pharmacy keeps its agreed price; only the plan (what it may use) changes.
  update subscriptions set plan_id = pl.id where tenant_id = p_tenant and status <> 'cancelled';
  perform app.platform_log(aid, p_tenant, 'plan_changed', jsonb_build_object('from', old, 'to', p_plan_code, 'reason', coalesce(p_reason, '')));
end $$;

create or replace function public.platform_set_trial(p_tenant uuid, p_until timestamptz, p_reason text default '') returns void
language plpgsql security definer set search_path = public, app as $$
declare aid uuid := app.platform_admin();
begin
  if p_until is null or p_until <= now() then raise exception 'Choose a date in the future' using errcode = '22023'; end if;
  update tenants set status = 'trial', trial_ends_at = p_until, grace_ends_at = null, read_only_from = null,
                     cancelled_at = null, purge_after = null
  where id = p_tenant;
  if not found then raise exception 'Pharmacy not found' using errcode = 'P0002'; end if;
  perform app.platform_log(aid, p_tenant, 'trial_set', jsonb_build_object('until', p_until, 'reason', coalesce(p_reason, '')));
end $$;

create or replace function public.platform_stop_billing(p_tenant uuid, p_reason text default '') returns int
language plpgsql security definer set search_path = public, app as $$
declare
  aid uuid := app.platform_admin();
  n int;
begin
  update subscriptions set status = 'cancelled', cancel_at = now() where tenant_id = p_tenant and status <> 'cancelled';
  get diagnostics n = row_count;
  -- Invoices not yet paid are no longer owed.
  update platform_invoices set status = 'void' where tenant_id = p_tenant and status in ('due', 'overdue');
  perform app.platform_log(aid, p_tenant, 'billing_stopped', jsonb_build_object('reason', coalesce(p_reason, '')));
  return n;
end $$;

create or replace function public.platform_clear_tenant_feature(p_tenant uuid, p_feature text) returns void
language plpgsql security definer set search_path = public, app as $$
declare aid uuid := app.platform_admin();
begin
  delete from tenant_feature_overrides where tenant_id = p_tenant and feature_code = p_feature;
  perform app.platform_log(aid, p_tenant, 'feature_reset', jsonb_build_object('feature', p_feature));
end $$;
