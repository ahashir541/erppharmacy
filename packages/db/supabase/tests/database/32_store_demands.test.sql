-- 0066: a demand for our own store: items from stock or typed, a number and date, ticks, close.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select throws_ok($q$select public.store_demand_save('{"lines": []}')$q$, '22023', null, 'needs an item');
select throws_ok($q$select public.store_demand_save('{"lines": [{"item": "Tape", "qty": 0}]}')$q$, '22023', null, 'needs a quantity');
select tests.keep('sd', public.store_demand_save(jsonb_build_object('title', 'Shop needs', 'lines', jsonb_build_array(
  jsonb_build_object('product_unit_id', tests.id('product_unit_a'), 'qty', 5),
  jsonb_build_object('item', 'Shopping bags', 'unit', 'packet', 'qty', 2, 'note', 'medium size')))));
select ok(tests.kept('sd') ->> 'number' like 'SD-%', 'it gets a number');
select is(jsonb_array_length(public.office_store_demands()), 1, 'listed');
select is(public.office_store_demands() #>> '{0,lines,0,item}', 'Panadol 500mg', 'stock item by name');
select is(public.office_store_demands() #>> '{0,lines,1,unit}', 'packet', 'typed item with its unit');
select lives_ok(format($q$select public.store_demand_tick(%L, true)$q$, public.office_store_demands() #>> '{0,lines,1,id}'), 'bags ticked');
select lives_ok(format($q$select public.store_demand_save(jsonb_build_object('id', %L, 'title', 'Shop needs', 'lines', jsonb_build_array(
  jsonb_build_object('item', 'Shopping bags', 'unit', 'packet', 'qty', 3), jsonb_build_object('item', 'Tape', 'qty', 1))))$q$, tests.kept('sd') ->> 'id'), 'edited');
select is(public.office_store_demands() #>> '{0,lines,0,got}', 'true', 'the tick is kept after editing');
select is(jsonb_array_length(public.office_store_demands() #> '{0,lines}'), 2, 'two items now');
select lives_ok(format($q$select public.store_demand_close(%L)$q$, tests.kept('sd') ->> 'id'), 'closed');
select is(public.office_store_demands() #>> '{0,status}', 'done', 'kept in the log as done');
select throws_ok(format($q$select public.store_demand_save(jsonb_build_object('id', %L, 'lines', jsonb_build_array(jsonb_build_object('item', 'X', 'qty', 1))))$q$,
  tests.kept('sd') ->> 'id'), 'P0001', null, 'a closed demand cannot be changed');
reset role;
select tests.as_owner(tests.id('auth_owner_b'), tests.id('tenant_b'));
select is(jsonb_array_length(public.office_store_demands()), 0, 'another pharmacy does not see it');
reset role;
select * from finish();
rollback;
