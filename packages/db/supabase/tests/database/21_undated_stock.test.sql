-- Stock with no expiry date is sellable (it was shown as "Out of stock"): a new product, no batch,
-- stock set in Products → Edit, then found on the counter with that stock, dated batches first.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select public.import_products('[{"brand_name":"Undated Panadol","base_unit":"tablet","units":[{"unit":"strip","factor":10},{"unit":"box","factor":100}],"retail_price":1000,"retail_unit":"box"}]'::jsonb, null);
select set_config('t.pid', (select id::text from products where brand_name = 'Undated Panadol'), true);
select is(public.set_product_stock(tests.id('branch_a1'), current_setting('t.pid')::uuid, 1005000, 'opening', null), 1005000::bigint, 'stock set with no batch and no expiry');
reset role;

select is((select expiry_date from batches where product_id = current_setting('t.pid')::uuid), null, 'it went into a batch with no expiry date');
select is((select sellable_qty_base from product_stock where product_id = current_setting('t.pid')::uuid), 1005000::bigint, 'all of it counts as sellable');
select is((select sum(qty_base) from app.pos_stock(current_setting('t.pid')::uuid, tests.id('branch_a1'))), 1005000::numeric, 'the counter sees it');

-- A dated batch arrives later: it sells first.
insert into batches (tenant_id, product_id, batch_number, expiry_date)
values (tests.id('tenant_a'), current_setting('t.pid')::uuid, 'D1', current_date + 90);
insert into stock_movements (tenant_id, branch_id, product_id, batch_id, movement_type, qty_base, reference_type, reason, occurred_at)
select tests.id('tenant_a'), tests.id('branch_a1'), current_setting('t.pid')::uuid, id, 'adjust', 50, 'adjustment', 'test', now()
from batches where product_id = current_setting('t.pid')::uuid and batch_number = 'D1';
select is((select batch_number from app.pos_stock(current_setting('t.pid')::uuid, tests.id('branch_a1')) order by expiry_date limit 1), 'D1', 'the dated batch comes first');
select is((select nearest_expiry from product_stock where product_id = current_setting('t.pid')::uuid), current_date + 90, 'nearest expiry is the dated batch');

select * from finish();
rollback;
