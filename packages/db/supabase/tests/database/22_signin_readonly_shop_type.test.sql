-- 0049: a read-only shop (trial over, no licence yet) still lets the owner sign in at the counter,
-- to enter the licence key; staff get a clear message; selling stays blocked. Shop type and the
-- "what each salesman sold" report.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

-- Shop type: a pharmacy unless set.
select tests.as_device(tests.id('auth_device_a1'));
select is(public.pos_context() -> 'settings' ->> 'shop_type', 'pharmacy', 'a shop is a pharmacy by default');
select is((public.pos_context() -> 'settings' ->> 'writable')::boolean, true, 'an active shop is writable');
reset role;

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok($q$select public.set_setting('shop.type', '"store"'::jsonb, null)$q$, 'the owner makes it a general store');
reset role;
select tests.as_device(tests.id('auth_device_a1'));
select is(public.pos_context() -> 'settings' ->> 'shop_type', 'store', 'the counter sees a general store');
reset role;

-- Read-only: the owner signs in, staff do not, and nothing can be sold or changed.
update tenants set status = 'read_only' where id = tests.id('tenant_a');
select tests.as_device(tests.id('auth_device_a1'));
select is((public.pos_context() -> 'settings' ->> 'writable')::boolean, false, 'the counter knows the shop is read-only');
select lives_ok(format($q$select public.start_staff_session(%L, %L)$q$, tests.id('owner_a'), tests.id('session_1')),
                'the owner still signs in on a read-only shop');
select lives_ok(format($q$select public.end_staff_session(%L, 'logout')$q$, tests.id('session_1')), 'and signs out');
select throws_ok(format($q$select public.start_staff_session(%L)$q$, tests.id('manager_a')),
                 'P0001', 'Nuskha is paused for this shop (free trial over or licence not active). Ask the owner to sign in and enter the licence key in Settings.',
                 'staff get a clear "paused" message');
reset role;
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select throws_ok($q$select public.create_staff('Late hire')$q$, 'P0001',
                 'Nuskha is paused for this shop: the free trial is over or the licence is not active. The owner can sign in and enter the licence key in Settings.',
                 'changes stay blocked, with the clear message');
reset role;
update tenants set status = 'active' where id = tests.id('tenant_a');

-- What each salesman sold: the report runs and its total equals Sales by staff.
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok($q$select * from public.report_staff_products(current_date - 30, current_date, null, null)$q$, 'the salesman-by-product report runs');
select is((select coalesce(sum(sales), 0) from public.report_staff_products(current_date - 30, current_date, null, null)),
          (select coalesce(sum(sales), 0) from public.report_sales(current_date - 30, current_date, 'staff', null)),
          'it adds up to the same total as Sales by staff');
reset role;

-- HQ sees the type.
select tests.as_admin(tests.id('auth_admin'));
select is((select x ->> 'shop_type' from jsonb_array_elements(public.platform_pharmacies()) x where (x ->> 'id')::uuid = tests.id('tenant_a')),
          'store', 'HQ sees the shop is a general store');
reset role;

select * from finish();
rollback;
