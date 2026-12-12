// Times app.record_sale with migrations up to --upto=<n> (to compare a release with the one before).
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase');
const read = (...p) => readFileSync(join(dir, ...p), 'utf8');
const upto = Number((process.argv.find((a) => a.startsWith('--upto=')) ?? '--upto=999').slice(7));
const db = new PGlite({ extensions: { pg_trgm } });
await db.exec(read('test-support', 'local-supabase-stubs.sql'));
for (const f of readdirSync(join(dir, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) if (Number(f.slice(8, 14)) <= upto) await db.exec(read('migrations', f));
await db.exec(read('test-support', 'pgtap-shim.sql'));
await db.exec(read('test-support', 'fixtures.sql'));
await db.exec('select tests.fixture()');
const bill = (i) => `jsonb_build_object('id', gen_random_uuid(), 'local_seq', ${i + 10}, 'drawer_session_id', tests.id('drawer_session_a1'),
  'lines', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'product_unit_id', tests.id('product_unit_a'), 'batch_id', tests.id('batch_a'), 'qty', 1, 'unit_price', 250)),
  'grand_total', 300, 'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'tendered', 300)))`;
await db.exec(`begin; select tests.as_device(tests.id('auth_device_a1')); select public.start_staff_session(tests.id('salesman_a'), tests.id('sess_s'));`);
const ms = [];
for (let i = 0; i < 60; i++) {
  await db.exec('savepoint s');
  const t = performance.now();
  await db.query(`select public.post_sale(${bill(i)}, tests.id('sess_s'))`);
  ms.push(performance.now() - t);
  await db.exec('release savepoint s');
}
ms.sort((a, b) => a - b);
console.log(`upto ${upto}: median ${ms[30].toFixed(1)} ms · 95% ${ms[57].toFixed(1)} ms`);
