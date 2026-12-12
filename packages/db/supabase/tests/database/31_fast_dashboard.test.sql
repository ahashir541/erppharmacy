-- 0065: the dashboard keeps finished days. Its numbers must always equal a fresh count, also after a
-- bill from an earlier day is voided, a late bill arrives for an earlier day, or a return is made.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select tests.fixture();

create or replace function tests.fresh_month() returns bigint language sql security definer as $$
  select coalesce(sum(gross), 0)::bigint from app.sale_facts(date_trunc('month', current_date)::date, current_date, array[tests.id('branch_a1'), tests.id('branch_a2')])
$$;
create or replace function tests.fresh_week() returns bigint language sql security definer as $$
  select coalesce(sum(gross), 0)::bigint from app.sale_facts(date_trunc('week', current_date)::date, current_date, array[tests.id('branch_a1'), tests.id('branch_a2')])
$$;
grant execute on function tests.fresh_month(), tests.fresh_week() to authenticated;

-- A bill from 3 days ago (moved back in time for the test).
update sales set business_date = current_date - 3, sold_at = now() - interval '3 days' where id = tests.id('sale_a1');

select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select tests.keep('d1', public.owner_dashboard());
select is((tests.kept('d1') #>> '{periods,month,sales}')::bigint, tests.fresh_month(), 'month total = a fresh count');
select is((tests.kept('d1') #>> '{periods,week,sales}')::bigint, tests.fresh_week(), 'week total = a fresh count');
reset role;
select ok(exists (select 1 from sales_day_cache where branch_id = tests.id('branch_a1') and day = current_date - 3), 'the finished day is kept');
select ok(not exists (select 1 from sales_day_cache where day >= current_date), 'today is never kept');

-- The old bill is voided: its day is thrown away and counted again.
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select lives_ok(format($q$select public.void_sale(%L, 'Wrong bill')$q$, tests.id('sale_a1')), 'old bill voided');
reset role;
select ok(not exists (select 1 from sales_day_cache where branch_id = tests.id('branch_a1') and day = current_date - 3), 'its kept day is forgotten');
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select tests.keep('d2', public.owner_dashboard());
select is((tests.kept('d2') #>> '{periods,month,sales}')::bigint, tests.fresh_month(), 'after the void, month total = a fresh count');
select ok((tests.kept('d2') #>> '{periods,month,sales}')::bigint < (tests.kept('d1') #>> '{periods,month,sales}')::bigint
          or (tests.kept('d1') #>> '{periods,month,sales}')::bigint = 0, 'and it went down');
select ok((tests.kept('d2') -> 'top_products') is not null, 'top products listed');
select ok(tests.kept('d2') ? 'expiring_90_days_cost' and tests.kept('d2') ? 'dead_stock_cost', 'stock figures present');
reset role;

-- A cost filled in later for an old line forgets that day too.
insert into sales_day_cache (tenant_id, branch_id, day, sales) values (tests.id('tenant_a'), tests.id('branch_a1'), current_date - 10, 999) on conflict (branch_id, day) do update set sales = 999;
select ok(exists (select 1 from sales_day_cache where day = current_date - 10), 'a day is kept');
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
reset role;
select app.forget_day(tests.id('branch_a1'), current_date - 10);
select ok(not exists (select 1 from sales_day_cache where branch_id = tests.id('branch_a1') and day = current_date - 10), 'forget_day clears it');

-- Nobody reads the kept tables directly.
select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'));
select throws_ok('select count(*) from sales_day_cache', '42501', null, 'kept days are not readable directly');
reset role;

select * from finish();
rollback;
