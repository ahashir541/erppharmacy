-- 0050: a distributor's bill line (TP, its own discount %, bonus, scheme) costs what the bill says,
-- Nuskha remembers the product's discount %, and an incentive shows how much was bought toward its target.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select tests.keep('sup', to_jsonb(public.save_supplier('{"name": "Range Distributors"}')));

-- 10 boxes at TP Rs 100, 5% discount, Rs 20 scheme, 1 box bonus: net Rs 1,000 - 50 - 20 = Rs 930.
select public.post_grn(jsonb_build_object('id', tests.id('d1'), 'branch_id', tests.id('branch_a1'), 'supplier_id', tests.kept('sup') #>> '{}',
  'lines', jsonb_build_array(jsonb_build_object('product_unit_id', tests.id('product_unit_a'), 'qty', 10, 'bonus_qty', 1,
    'unit_cost', 10000, 'trade_price', 10000, 'discount_amount', 5000, 'scheme_discount', 2000))));
select is((select c.line_net from grn_line_costs c join grn_lines gl on gl.id = c.grn_line_id where gl.grn_id = tests.id('d1')),
          93000::bigint, 'the line costs TP x qty - discount - scheme');
select is((select c.trade_price from grn_line_costs c join grn_lines gl on gl.id = c.grn_line_id where gl.grn_id = tests.id('d1')),
          10000::bigint, 'TP is kept');
select is((select (x ->> 'last_disc_bp')::int from jsonb_array_elements(public.office_product_search(
             (select brand_name from products where id = tests.id('product_a')))) x where (x ->> 'id')::uuid = tests.id('product_a')),
          500, 'the next delivery of this product starts at its 5% discount');
select is((select (l ->> 'scheme')::bigint from jsonb_array_elements(public.office_grn_detail(tests.id('d1')) -> 'lines') l),
          2000::bigint, 'editing the delivery shows its scheme');

-- An incentive: buy Rs 2,000 this month; Rs 930 bought so far.
select lives_ok(format($q$select public.save_incentive(jsonb_build_object('supplier_id', %L, 'title', 'Range target', 'target', 200000,
                  'reward', '2%% back', 'starts_on', current_date - 1, 'ends_on', current_date + 30))$q$, tests.kept('sup') #>> '{}'),
                'the owner adds an incentive');
select is((public.office_incentives() -> 0 ->> 'bought')::bigint, 93000::bigint, 'it shows what was bought toward the target');
select throws_ok($q$select public.save_incentive('{"title": "No supplier", "target": 100}'::jsonb)$q$, '22023', null, 'a supplier is needed');
select lives_ok(format($q$select public.delete_incentive(%L)$q$, public.office_incentives() -> 0 ->> 'id'), 'and deletes it');
select is(jsonb_array_length(coalesce(public.office_incentives(), '[]')), 0, 'it is gone from the list');
reset role;

-- A counter PC cannot see incentives (they show purchase money).
select tests.as_device(tests.id('auth_device_a1'));
select is(tests.count_rows('supplier_incentives'), 0::bigint, 'a counter sees no incentives');
reset role;

select * from finish();
rollback;
