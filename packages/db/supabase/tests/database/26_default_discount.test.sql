-- 0053: the owner's discount on every product reaches the counter, and a bill at or under it
-- needs no approval (above it, the usual rules still apply).
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok($q$select public.set_setting('pos.default_discount_pct', '5', null)$q$, 'the owner sets 5 % on every product');
select is((public.office_settings(tests.id('branch_a1')) #>> '{business,default_discount}')::numeric, 5::numeric, 'Settings shows it');
select is(jsonb_array_length(public.office_sales_trend(current_date)), 7, 'the week chart has 7 days');
reset role;

select tests.as_device(tests.id('auth_device_a1'));
select is((public.pos_context() #>> '{settings,default_discount_pct}')::numeric, 5::numeric, 'the counter gets it');
reset role;

set local role postgres;
select is(app.decision_or_flag('offline', tests.id('salesman_a'), 'sales.discount', tests.id('branch_a1'), 500, null, 'discount', null), '[]'::jsonb,
          '5 % needs no approval');
select isnt(app.decision_or_flag('offline', tests.id('salesman_a'), 'sales.discount', tests.id('branch_a1'), 5000, null, 'discount', null), '[]'::jsonb,
            '50 % still needs approval');
reset role;

select * from finish();
rollback;
