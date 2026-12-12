// How fast the owner's screens are on a big, busy shop: 5,000 products with stock, 60,000 bills
// (180,000 lines) over 120 days, returns and voids. Run: node scripts/perf-dashboard.mjs
// Fails (exit 1) if the dashboard takes longer than the limit.
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase');
const read = (...p) => readFileSync(join(dir, ...p), 'utf8');
const db = new PGlite({ extensions: { pg_trgm } });
await db.exec(read('test-support', 'local-supabase-stubs.sql'));
for (const f of readdirSync(join(dir, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) await db.exec(read('migrations', f));
await db.exec(read('test-support', 'pgtap-shim.sql'));
await db.exec(read('test-support', 'fixtures.sql'));
await db.exec('select tests.fixture()');

const t0 = Date.now();
await db.exec(`
set session_replication_role = replica;   -- bulk data: skip the per-row triggers, fill the caches by hand
do $$
declare ta uuid := tests.id('tenant_a'); a1 uuid := tests.id('branch_a1'); dev uuid := tests.id('device_a1'); sm uuid := tests.id('salesman_a');
        tab uuid := (select base_unit_id from products where id = tests.id('product_a'));
begin
  insert into products (id, tenant_id, brand_name, base_unit_id)
    select tests.id('pp' || g), ta, 'Item ' || g, tab from generate_series(1, 5000) g;
  insert into product_units (id, tenant_id, product_id, unit_id, factor_to_base)
    select tests.id('pu' || g), ta, tests.id('pp' || g), tab, 1 from generate_series(1, 5000) g;
  insert into product_prices (tenant_id, product_id, product_unit_id, price_kind, amount)
    select ta, tests.id('pp' || g), tests.id('pu' || g), 'retail', 1000 + g from generate_series(1, 5000) g;
  insert into batches (id, tenant_id, product_id, batch_number, expiry_date)
    select tests.id('bb' || g), ta, tests.id('pp' || g), 'B' || g, current_date + (g % 700) - 30 from generate_series(1, 5000) g;
  insert into batch_cost_layers (tenant_id, batch_id, source, qty_base, total_cost, occurred_at)
    select ta, tests.id('bb' || g), 'opening', 1000, 700000, now() - interval '200 days' from generate_series(1, 5000) g;
  insert into stock_balances (tenant_id, branch_id, batch_id, product_id, qty_base)
    select ta, a1, tests.id('bb' || g), tests.id('pp' || g), 100 + g % 50 from generate_series(1, 5000) g;
  insert into stock_movements (tenant_id, branch_id, product_id, batch_id, movement_type, qty_base, occurred_at)
    select ta, a1, tests.id('pp' || g), tests.id('bb' || g), 'opening', 1000, now() - interval '200 days' from generate_series(1, 5000) g;
  insert into sales (id, tenant_id, branch_id, device_id, local_seq, invoice_number, subtotal, grand_total, paid_total, sold_at, business_date, created_by,
                     status, voided_at, void_reason)
    select tests.id('s' || g), ta, a1, dev, 1000 + g, 'P-' || g, 3000, 3000, 3000, now() - ((g % 120) || ' days')::interval, current_date - (g % 120), sm,
           case when g % 200 = 0 then 'voided' else 'completed' end, case when g % 200 = 0 then now() end, case when g % 200 = 0 then 'test' end
    from generate_series(1, 60000) g;
  insert into sale_lines (id, tenant_id, branch_id, sale_id, line_no, product_id, product_unit_id, batch_id, qty, qty_base, list_unit_price, unit_price, line_total, created_by, created_at)
    select tests.id('l' || g || ':' || n), ta, a1, tests.id('s' || g), n, tests.id('pp' || ((g * 7 + n * 13) % 5000 + 1)), tests.id('pu' || ((g * 7 + n * 13) % 5000 + 1)),
           tests.id('bb' || ((g * 7 + n * 13) % 5000 + 1)), 1, 1, 1000, 1000, 1000, sm, now() - ((g % 120) || ' days')::interval
    from generate_series(1, 60000) g, generate_series(1, 3) n;
  insert into sale_line_costs (sale_line_id, tenant_id, cogs)
    select tests.id('l' || g || ':' || n), ta, 700 from generate_series(1, 60000) g, generate_series(1, 3) n;
  insert into stock_movements (tenant_id, branch_id, product_id, batch_id, movement_type, qty_base, reference_type, reference_id, occurred_at)
    select ta, a1, tests.id('pp' || ((g * 7 + n * 13) % 5000 + 1)), tests.id('bb' || ((g * 7 + n * 13) % 5000 + 1)), 'sale', -1, 'sale', tests.id('s' || g),
           now() - ((g % 120) || ' days')::interval
    from generate_series(1, 60000) g, generate_series(1, 3) n;
  insert into sale_returns (id, tenant_id, branch_id, device_id, local_seq, return_number, original_sale_id, refund_method, reason, refund_total, returned_at, created_by)
    select tests.id('r' || g), ta, a1, dev, 500000 + g, 'R-' || g, tests.id('s' || (g * 50)), 'cash', 'test', 1000, now() - ((g * 50 % 120) || ' days')::interval, sm
    from generate_series(1, 1000) g;
  insert into return_lines (tenant_id, sale_return_id, sale_line_id, batch_id, qty_base, refund_amount, restock)
    select ta, tests.id('r' || g), tests.id('l' || (g * 50) || ':1'), tests.id('bb' || ((g * 50 * 7 + 13) % 5000 + 1)), 1, 1000, true from generate_series(1, 1000) g;
end $$;
set session_replication_role = origin;
analyze;
`).catch(async (e) => { console.error('Seeding failed:', e.message); process.exit(2); });
console.log(`seeded in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.slice(8) ?? 1500);
async function time(label, sql, runs = 3, raw = false) {
  const ms = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await db.transaction(async (tx) => {
      await tx.exec(`select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a'))`);
      if (raw) await tx.exec('reset role');
      await tx.query(sql);
    });
    ms.push(performance.now() - s);
  }
  console.log(`${label.padEnd(28)} first ${ms[0].toFixed(0).padStart(6)} ms · then ${ms.slice(1).map((x) => x.toFixed(0)).join(' / ')} ms`);
  return ms;
}
if (process.argv.includes('--parts')) {
  const b = "array[tests.id('branch_a1')]";
  await time('facts month', `select count(*), sum(gross) from app.sale_facts(date_trunc('month', current_date)::date, current_date, ${b})`, 1, true);
  await time('facts today', `select count(*) from app.sale_facts(current_date, current_date, ${b})`, 1, true);
  await time('stock_values', `select sum(cost_value) from app.stock_values(${b})`, 1, true);
  await time('dead stock', `select count(*) from app.stock_values(${b}) v where not exists (select 1 from stock_movements m where m.batch_id = v.batch_id and m.branch_id = v.branch_id and m.movement_type = 'sale' and m.occurred_at > current_date - 90)`, 1, true);
  await time('party balances', `select sum(balance) from party_balances where party_type = 'customer_account'`, 1, true);
}
if (process.argv.includes('--explain')) {
  await db.exec(`select tests.as_owner(tests.id('auth_owner_a'), tests.id('tenant_a')); reset role;`);
  const r = await db.query(`explain (analyze, costs off) select count(*) from app.sale_facts(current_date, current_date, array[tests.id('branch_a1')])`);
  console.log(r.rows.map((x) => Object.values(x)[0]).join('\n'));
  await db.exec('load \'auto_explain\'').catch(() => {});
}
if (process.argv.includes('--pieces')) {
  await time('dash warm', 'select public.owner_dashboard()', 1);
  const b = "array[tests.id('branch_a1')]";
  await time('fill check', `select app.fill_day_cache(${b}, current_date - 70, current_date)`, 2, true);
  await time('stock figs', `select * from app.stock_figures(${b}, current_date)`, 2, true);
  await time('perm+branches', `select app.report_branches('sales.view_totals', null), app.has_perm('sales.view_profit')`, 2, true);
  await time('temp+live', `select 1`, 2, true);
  await time('udhaar', `select (select coalesce(sum(debit), 0) from ledger_entries where tenant_id = app.tenant_id() and party_type = 'customer_account' and entry_type = 'credit_sale' and entry_date = current_date)`, 2, true);
}
const d = await time('owner_dashboard', 'select public.owner_dashboard()');
await time('sales_trend', 'select public.office_sales_trend(current_date)');
const bad = Math.max(...d.slice(1)) > limit;
console.log(bad ? `FAIL: dashboard over ${limit} ms` : `ok: dashboard under ${limit} ms`);
process.exit(bad ? 1 : 0);
