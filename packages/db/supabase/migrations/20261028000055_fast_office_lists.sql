-- Back-office lists were slow on Nuskha Local: without planner statistics (PGlite has no autovacuum,
-- and 1.2.9 removed ANALYZE because it slowed product search) Postgres guessed "1 row" and joined
-- stock to batches row by row, again for every product. 178 products took 23 s, and the owner view
-- repeated it, keeping the PC busy. Hash joins do not depend on those guesses: these functions use
-- them (office_products 23 s -> 0.3 s on a real shop copy).
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public'
             and (p.proname like 'office\_%' or p.proname in ('owner_dashboard', 'party_ageing', 'report_profit', 'report_sales'))
  loop
    execute format('alter function %s set enable_nestloop = off', f.sig);
  end loop;
end $$;

-- The owner views checked the owner's branches once per sale (852 sales: 4-5 s for 30 days of bills).
-- As a sub-select it runs once per query, like the table policies already do.
create or replace view owner_sales with (security_barrier) as
  select s.* from sales s
  where s.tenant_id = app.tenant_id() and app.current_user_id() is not null
    and s.branch_id = any ((select app.branches_with('sales.view_totals'))::uuid[]);
create or replace view owner_sale_returns with (security_barrier) as
  select r.* from sale_returns r
  where r.tenant_id = app.tenant_id() and app.current_user_id() is not null
    and r.branch_id = any ((select app.branches_with('sales.view_totals'))::uuid[]);
