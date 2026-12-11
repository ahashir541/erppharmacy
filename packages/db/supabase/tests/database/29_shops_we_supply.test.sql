-- 0063: Shops we supply. The owner adds a shop; the counter sells to it at the wholesale price (no
-- "edit price" approval while at or above cost); its bill lists the items and what it owes.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

create or replace function tests.bill(p_id text, p_seq int, p_qty int, p_price int, p_extra jsonb default '{}')
returns jsonb language sql as $$
  select jsonb_build_object(
    'id', tests.id(p_id), 'local_seq', p_seq, 'drawer_session_id', tests.id('drawer_session_a1'),
    'lines', jsonb_build_array(jsonb_build_object('id', tests.id(p_id || ':line'), 'product_unit_id', tests.id('product_unit_a'),
                                                  'batch_id', tests.id('batch_a'), 'qty', p_qty, 'unit_price', p_price)),
    'payments', '[]'::jsonb) || p_extra
$$;
grant execute on function tests.bill(text, int, int, int, jsonb) to authenticated;

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select tests.keep('shop', public.save_shop(jsonb_build_object('name', 'Ali Medical', 'contact_name', 'Ali', 'phone', '03001234567',
  'address', 'Main Bazar', 'bill_cycle', 'weekly', 'credit_limit', 5000000, 'branch_id', tests.id('branch_a1'))));
select is(jsonb_array_length(public.office_shops()), 1, 'the shop is on its page');
select is(public.office_shops() -> 0 ->> 'bill_cycle', 'weekly', 'with its bill cycle');
select ok(not exists (select 1 from jsonb_array_elements(public.office_customers('')) x where x ->> 'name' = 'Ali Medical'),
          'and not among ordinary customers');
select lives_ok(format($q$select public.save_shop(jsonb_build_object('customer_id', %L, 'name', 'Ali Medical Store', 'bill_cycle', 'monthly', 'credit_limit', 5000000))$q$,
                tests.kept('shop') ->> 'customer_id'), 'the owner edits it');
select is(public.office_shops() -> 0 ->> 'name', 'Ali Medical Store', 'name changed');
select throws_ok($q$select public.save_shop('{"name": "X", "bill_cycle": "daily"}')$q$, '22023', null, 'only weekly or monthly');
select public.set_permission_override(tests.id('salesman_a'), 'udhaar.give', true, null, false, 5000000);
reset role;

select tests.as_device(tests.id('auth_device_a1'));
select lives_ok(format($q$select public.start_staff_session(%L, %L)$q$, tests.id('salesman_a'), tests.id('sess_s')), 'salesman signs in');
select is(jsonb_array_length(public.pos_shops()), 1, 'the counter lists the shop');
select is(public.pos_customers('Ali') -> 0 ->> 'is_shop', 'true', 'customer search marks the shop');
select ok(public.pos_wholesale_price(tests.id('product_unit_a')) is not null, 'a wholesale price is offered');
-- Retail is Rs 2.50 a tablet; cost about Rs 0.91. Rs 1.50 to the shop needs no approval.
select lives_ok(format($q$select public.post_sale(tests.bill('w1', 2, 10, 150, jsonb_build_object('customer_account_id', %L)), %L)$q$,
                tests.kept('shop') ->> 'account_id', tests.id('sess_s')), 'salesman sells to the shop at the wholesale price, on khata');
select throws_ok(format($q$select public.post_sale(tests.bill('w2', 3, 10, 50, jsonb_build_object('customer_account_id', %L)), %L)$q$,
                 tests.kept('shop') ->> 'account_id', tests.id('sess_s')), '42501', null, 'below cost still needs approval');
select throws_ok(format($q$select public.post_sale(tests.bill('w3', 4, 1, 150, jsonb_build_object('payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'tendered', 150)))), %L)$q$,
                 tests.id('sess_s')), '42501', null, 'an ordinary customer still pays retail');
select is(current_setting('app.shop_sale', true), 'off', 'the wholesale switch is off after the sale');
reset role;

select is((select customer_account_id from sales where id = tests.id('w1')), (tests.kept('shop') ->> 'account_id')::uuid, 'the sale shows the shop');
select is((select qty_base from stock_balances where branch_id = tests.id('branch_a1') and batch_id = tests.id('batch_a')), 80::bigint, 'stock goes down');

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select tests.keep('bill', public.shop_bill((tests.kept('shop') ->> 'account_id')::uuid, current_date - 7, current_date));
select is(jsonb_array_length(tests.kept('bill') -> 'lines'), 1, 'the bill lists the item');
select is((tests.kept('bill') ->> 'goods')::int, 1500, 'goods Rs 15');
select is((tests.kept('bill') ->> 'closing_balance')::int, 1500, 'owes Rs 15');
select is((tests.kept('bill') ->> 'other')::int, 0, 'the bill adds up');
select is(tests.kept('bill') -> 'shop' ->> 'name', 'Ali Medical Store', 'with the shop details');
select ok(jsonb_array_length(public.shop_bill_periods((tests.kept('shop') ->> 'account_id')::uuid)) >= 1, 'bill periods are listed');
select is((public.shop_bill_periods((tests.kept('shop') ->> 'account_id')::uuid) -> 0 ->> 'goods')::int, 1500, 'this month shows the goods');
select throws_ok(format($q$select public.archive_customer(%L)$q$, tests.kept('shop') ->> 'customer_id'), 'P0001', null, 'cannot delete while it owes');
reset role;

select * from finish();
rollback;
