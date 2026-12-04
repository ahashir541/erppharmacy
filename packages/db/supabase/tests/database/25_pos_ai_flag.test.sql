-- 0052: the counter knows whether Nuskha AI is in the plan (mic and camera, else "Upgrade to Pro").
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_device(tests.id('auth_device_a1'));
select is(jsonb_typeof(public.pos_context() #> '{settings,ai}'), 'boolean', 'the counter gets the AI flag');
reset role;

-- Turned on for this shop: the counter sees it.
insert into tenant_feature_overrides (tenant_id, feature_code, enabled, limit_value, reason)
values (tests.id('tenant_a'), 'nuskha_ai', true, null, 'test')
on conflict (tenant_id, feature_code) do update set enabled = true;
select tests.as_device(tests.id('auth_device_a1'));
select is((public.pos_context() #>> '{settings,ai}')::boolean, true, 'with Nuskha AI in the plan, mic and camera work');
reset role;

select * from finish();
rollback;
