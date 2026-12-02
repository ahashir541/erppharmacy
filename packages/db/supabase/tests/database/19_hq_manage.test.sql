-- Nuskha HQ: edit a pharmacy, change its plan, give a trial, stop billing, reset a feature.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_admin(tests.id('auth_admin'));
select set_config('hq.m_t', (public.platform_create_pharmacy('{"name":"Edit Me","owner_name":"A","owner_phone":"0300","city":"Lahore","plan":"test_basic","trial_days":5}') ->> 'tenant_id'), true);
reset role;

-- Only the platform owner
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select throws_ok($$select public.platform_update_pharmacy(current_setting('hq.m_t')::uuid, '{"name":"Hacked"}')$$, '42501', null, 'a pharmacy owner cannot edit pharmacies in HQ');
select throws_ok($$select public.platform_set_plan(current_setting('hq.m_t')::uuid, 'test_basic')$$, '42501', null, 'a pharmacy owner cannot change plans');
reset role;

select tests.as_admin(tests.id('auth_admin'));
-- Edit
select lives_ok($$select public.platform_update_pharmacy(current_setting('hq.m_t')::uuid, '{"name":"Shifa Pharmacy","owner_phone":"03001112222","city":"Karachi","offline_days":20}')$$, 'details can be edited');
select throws_ok($$select public.platform_update_pharmacy(current_setting('hq.m_t')::uuid, '{"name":"  "}')$$, '22023', null, 'the name cannot be blank');
select throws_ok($$select public.platform_update_pharmacy(current_setting('hq.m_t')::uuid, '{"offline_days":99}')$$, '22023', null, 'offline days stay between 1 and 60');
reset role;
select is((select name || '|' || owner_phone || '|' || city || '|' || offline_licence_days from tenants where id = current_setting('hq.m_t')::uuid),
          'Shifa Pharmacy|03001112222|Karachi|20', 'the edit is saved; fields not sent stay');
select is((select owner_name from tenants where id = current_setting('hq.m_t')::uuid), 'A', 'a field not sent is not touched');

-- Plan change while on trial (no billing)
insert into plans (code, name, price_monthly, price_yearly, trial_days) values ('test_premium', 'Test Premium', 500000, 5000000, 14);
select tests.as_admin(tests.id('auth_admin'));
select lives_ok($$select public.platform_set_plan(current_setting('hq.m_t')::uuid, 'test_premium', 'asked for AI')$$, 'plan changes without billing');
select throws_ok($$select public.platform_set_plan(current_setting('hq.m_t')::uuid, 'nope')$$, 'P0002', null, 'an unknown plan is refused');
reset role;
select is((select p.code from tenants t join plans p on p.id = t.plan_id where t.id = current_setting('hq.m_t')::uuid), 'test_premium', 'the pharmacy is on the new plan');
select is((select status from tenants where id = current_setting('hq.m_t')::uuid), 'trial', 'still on trial: changing plan does not start billing');
select is((select count(*)::int from platform_invoices where tenant_id = current_setting('hq.m_t')::uuid), 0, 'no invoice was made');

-- Billed pharmacy: plan change keeps the agreed price
select tests.as_admin(tests.id('auth_admin'));
select lives_ok($$select public.platform_start_subscription(current_setting('hq.m_t')::uuid, 'test_premium', 'monthly', 123400)$$, 'billing starts');
select lives_ok($$select public.platform_set_plan(current_setting('hq.m_t')::uuid, 'test_basic')$$, 'plan changes on a billed pharmacy');
reset role;
select is((select price from subscriptions where tenant_id = current_setting('hq.m_t')::uuid and status <> 'cancelled'), 123400::bigint, 'the agreed price stays');
select is((select p.code from subscriptions s join plans p on p.id = s.plan_id where s.tenant_id = current_setting('hq.m_t')::uuid and s.status <> 'cancelled'), 'test_basic', 'the subscription follows the plan');

-- Stop billing
select tests.as_admin(tests.id('auth_admin'));
select is(public.platform_stop_billing(current_setting('hq.m_t')::uuid, 'free for now'), 1, 'billing stops');
reset role;
select is((select count(*)::int from subscriptions where tenant_id = current_setting('hq.m_t')::uuid and status <> 'cancelled'), 0, 'no live subscription left');
select is((select count(*)::int from platform_invoices where tenant_id = current_setting('hq.m_t')::uuid and status in ('due', 'overdue')), 0, 'unpaid invoices are no longer owed');

-- Trial
select tests.as_admin(tests.id('auth_admin'));
select throws_ok($$select public.platform_set_trial(current_setting('hq.m_t')::uuid, now() - interval '1 day')$$, '22023', null, 'a trial must end in the future');
select public.platform_set_tenant_status(current_setting('hq.m_t')::uuid, 'read_only', 'test');
select lives_ok($$select public.platform_set_trial(current_setting('hq.m_t')::uuid, now() + interval '30 days', 'more time')$$, 'trial extended');
reset role;
select is((select status from tenants where id = current_setting('hq.m_t')::uuid), 'trial', 'back on trial');
select is((select read_only_from from tenants where id = current_setting('hq.m_t')::uuid), null, 'read-only is lifted');

-- Feature back to the plan
select tests.as_admin(tests.id('auth_admin'));
select public.platform_set_tenant_feature(current_setting('hq.m_t')::uuid, 'nuskha_ai', true, 50, 'try', null);
reset role;
select is((select count(*)::int from tenant_feature_overrides where tenant_id = current_setting('hq.m_t')::uuid), 1, 'a custom feature is set');
select tests.as_admin(tests.id('auth_admin'));
select public.platform_clear_tenant_feature(current_setting('hq.m_t')::uuid, 'nuskha_ai');
reset role;
select is((select count(*)::int from tenant_feature_overrides where tenant_id = current_setting('hq.m_t')::uuid), 0, 'it goes back to the plan');
select ok((select count(*) from platform_audit_log where tenant_id = current_setting('hq.m_t')::uuid
           and action in ('pharmacy_edited', 'plan_changed', 'trial_set', 'billing_stopped', 'feature_reset')) >= 5, 'every change is in the history');

select * from finish();
rollback;
