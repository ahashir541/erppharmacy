-- Settings → Pharmacy: the owner edits the shop's details; another pharmacy and a counter device cannot.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok($$select public.save_shop_details(tests.id('branch_a1'),
  '{"address":"Shop 4, Main Road","phone":"042-1234567","owner_name":"Hashir","owner_phone":"0300 1234567","city":"Lahore"}')$$, 'the owner saves the shop details');
select throws_ok($$select public.save_shop_details(tests.id('branch_a1'), '{"owner_phone":"abc"}')$$, '22023', null, 'a wrong mobile number is refused');
select throws_ok($$select public.save_shop_details(tests.id('branch_a1'), '{"owner_name":"  "}')$$, '22023', null, 'the owner name cannot be blank');
select throws_ok($$select public.save_shop_details(tests.id('branch_b1'), '{"address":"x"}')$$, 'P0002', null, 'another pharmacy''s branch is not found');
reset role;
select is((select address || '|' || phone from branches where id = tests.id('branch_a1')), 'Shop 4, Main Road|042-1234567', 'address and phone saved on the branch');
select is((select owner_name || '|' || owner_phone || '|' || city from tenants where id = tests.id('tenant_a')), 'Hashir|0300 1234567|Lahore', 'owner and city saved');

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok($$select public.save_shop_details(tests.id('branch_a1'), '{"phone":""}')$$, 'clearing the shop phone works');
reset role;
select is((select phone from branches where id = tests.id('branch_a1')), null, 'an empty phone is stored as none');
select is((select address from branches where id = tests.id('branch_a1')), 'Shop 4, Main Road', 'fields not sent stay as they were');

select * from finish();
rollback;
