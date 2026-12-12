-- 0064: Pack sizes. A product entered as whole packs is converted once to pieces; the counter then
-- sells a piece, a half pack or a pack and the stock goes down in pieces. Old bills still return right.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

create or replace function tests.pu(p_product text, p_unit text) returns uuid language sql as $$
  select pu.id from product_units pu join units u on u.id = pu.unit_id join products p on p.id = pu.product_id
  where p.brand_name = p_product and u.code = p_unit and pu.archived_at is null
$$;
create or replace function tests.sale(p_id text, p_seq int, p_lines jsonb) returns jsonb language sql as $$
  select jsonb_build_object('id', tests.id(p_id), 'local_seq', p_seq, 'drawer_session_id', tests.id('drawer_session_a1'),
    'lines', p_lines, 'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'tendered', 1000000)))
$$;
create or replace function tests.stock(p_product text) returns bigint language sql as $$
  select coalesce(sum(sb.qty_base), 0)::bigint from stock_balances sb join products p on p.id = sb.product_id
  where p.brand_name = p_product and sb.branch_id = tests.id('branch_a1')
$$;
grant execute on function tests.pu(text, text), tests.sale(text, int, jsonb), tests.stock(text) to authenticated;

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select public.import_products(jsonb_build_array(
  jsonb_build_object('brand_name', 'Pampers Large', 'base_unit', 'piece', 'retail_price', 70000, 'retail_unit', 'piece'),
  jsonb_build_object('brand_name', 'Soap Bar', 'base_unit', 'piece', 'retail_price', 5000, 'retail_unit', 'piece')), null);
select public.receive_opening_stock(tests.id('branch_a1'), jsonb_build_array(
  jsonb_build_object('product_id', (select id from products where brand_name = 'Pampers Large'), 'qty', 3, 'unit', 'piece', 'total_cost', 180000),
  jsonb_build_object('product_id', (select id from products where brand_name = 'Soap Bar'), 'qty', 24, 'unit', 'piece', 'total_cost', 96000)), null);
select is(tests.stock('Pampers Large'), 3::bigint, 'three packs entered as "pieces"');
reset role;

-- One pack sold before the change.
select tests.as_device(tests.id('auth_device_a1'));
select public.start_staff_session(tests.id('salesman_a'), tests.id('sess_s'));
select lives_ok(format($q$select public.post_sale(tests.sale('old', 2, jsonb_build_array(jsonb_build_object('id', tests.id('old:1'),
  'product_unit_id', %L, 'batch_id', (select batch_id from stock_balances sb join products p on p.id = sb.product_id where p.brand_name = 'Pampers Large' limit 1),
  'qty', 1, 'unit_price', 70000))), %L)$q$, tests.pu('Pampers Large', 'piece'), tests.id('sess_s')), 'one pack sold the old way');
reset role;
select is(tests.stock('Pampers Large'), 2::bigint, 'two packs left');

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select throws_ok(format($q$select public.set_pack_sizes(%L, '{"per_pack": 9, "half": true}')$q$, (select id from products where brand_name = 'Pampers Large')),
  '22023', null, 'a half pack needs an even pack size');
select throws_ok(format($q$select public.set_pack_sizes(%L, '{"stock_in_packs": true}')$q$, (select id from products where brand_name = 'Pampers Large')),
  '22023', null, 'converting needs the pack size');
select lives_ok(format($q$select public.set_pack_sizes(%L, '{"per_pack": 10, "half": true, "per_carton": 6, "stock_in_packs": true}')$q$,
  (select id from products where brand_name = 'Pampers Large')), 'owner sets 10 pieces a pack and converts the stock');
select is(tests.stock('Pampers Large'), 20::bigint, '2 packs are now 20 pieces');
select is((select string_agg(u.code || ':' || pu.factor_to_base, ',' order by pu.factor_to_base) from product_units pu join units u on u.id = pu.unit_id
           join products p on p.id = pu.product_id where p.brand_name = 'Pampers Large' and pu.archived_at is null),
          'piece:1,half_pack:5,pack:10,carton:60', 'piece, half pack, pack and carton');
select is((select amount from current_product_prices where product_unit_id = tests.pu('Pampers Large', 'pack') and price_kind = 'retail'), 70000::bigint, 'pack keeps Rs 700');
select is((select amount from current_product_prices where product_unit_id = tests.pu('Pampers Large', 'piece') and price_kind = 'retail'), 7000::bigint, 'a piece is Rs 70');
select is((select amount from current_product_prices where product_unit_id = tests.pu('Pampers Large', 'half_pack') and price_kind = 'retail'), 35000::bigint, 'half pack Rs 350');
select is((select amount from current_product_prices where product_unit_id = tests.pu('Pampers Large', 'carton') and price_kind = 'retail'), 420000::bigint, 'carton Rs 4,200');
select is(public.pos_product_cost((select id from products where brand_name = 'Pampers Large')), 6000::bigint, 'cost of a piece is Rs 60 (Rs 600 a pack)');
select throws_ok(format($q$select public.set_pack_sizes(%L, '{"per_pack": 10, "stock_in_packs": true}')$q$, (select id from products where brand_name = 'Pampers Large')),
  'P0001', null, 'it cannot be converted twice');
reset role;

-- The counter sells 3 pieces and a half pack: 8 pieces off.
select tests.as_device(tests.id('auth_device_a1'));
select is((select unit_name from jsonb_to_recordset(public.pos_search('Pampers', 5) -> 0 -> 'units') x(unit_name text, factor int) where factor = 5), 'Half pack', 'the counter offers a half pack');
select lives_ok(format($q$select public.post_sale(tests.sale('new', 3, jsonb_build_array(
  jsonb_build_object('id', tests.id('new:1'), 'product_unit_id', %L, 'batch_id', (select batch_id from sale_lines where id = tests.id('old:1')), 'qty', 3, 'unit_price', 7000),
  jsonb_build_object('id', tests.id('new:2'), 'product_unit_id', %L, 'batch_id', (select batch_id from sale_lines where id = tests.id('old:1')), 'qty', 1, 'unit_price', 35000))), %L)$q$,
  tests.pu('Pampers Large', 'piece'), tests.pu('Pampers Large', 'half_pack'), tests.id('sess_s')), 'sells 3 loose pieces and a half pack');
reset role;
select is(tests.stock('Pampers Large'), 12::bigint, '20 - 3 - 5 = 12 pieces left');
select is((select cogs from sale_line_costs where sale_line_id = tests.id('new:1')), 18000::bigint, 'cost of 3 pieces is Rs 180');

-- Voiding the bill from before the change puts a whole pack back (10 pieces).
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok(format($q$select public.void_sale(%L, 'Customer brought it back')$q$, tests.id('old')), 'old bill voided');
select is(tests.stock('Pampers Large'), 22::bigint, 'a whole pack (10 pieces) went back');

-- Not converted: soap was already counted in pieces; adding a box of 12 keeps the stock.
select lives_ok(format($q$select public.set_pack_sizes(%L, '{"per_pack": 12, "pack_name": "box"}')$q$, (select id from products where brand_name = 'Soap Bar')), 'soap gets a box of 12');
select is(tests.stock('Soap Bar'), 24::bigint, 'stock unchanged');
select is((select amount from current_product_prices where product_unit_id = tests.pu('Soap Bar', 'box') and price_kind = 'retail'), 60000::bigint, 'box price = 12 pieces');
select lives_ok(format($q$select public.set_pack_sizes(%L, '{}')$q$, (select id from products where brand_name = 'Soap Bar')), 'pack size removed');
select is((select count(*) from product_units pu join products p on p.id = pu.product_id where p.brand_name = 'Soap Bar' and pu.archived_at is null), 1::bigint, 'only the piece is sold');
select lives_ok(format($q$select public.set_pack_sizes(%L, '{"per_pack": 6, "pack_name": "box"}')$q$, (select id from products where brand_name = 'Soap Bar')), 'a box of a different size later');
select is((select factor_to_base from product_units where id = tests.pu('Soap Bar', 'box')), 6::bigint, 'the new box size is used');
reset role;

select * from finish();
rollback;
