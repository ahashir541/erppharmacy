// Nuskha AI on Nuskha Local: the PC passes the request to Nuskha Cloud's AI function with its
// HQ-signed licence (the plan decides if Nuskha AI is on, and the monthly limit). The pharmacy's
// product names and learned prescription spellings go along, so answers match this shop's stock.
// For Munshi, the owner's numbers for today go along too. Selling never waits for any of this.
import type { PGlite } from '@electric-sql/pglite';
import { ApiError, asPrincipal, callFunction, type Claims } from './db.ts';

declare const __NUSKHA_CLOUD__: { url: string; anon_key: string } | undefined;
const CLOUD = typeof __NUSKHA_CLOUD__ !== 'undefined' ? __NUSKHA_CLOUD__ : undefined;

/** The shop's products for the AI to match against: what sold recently first, then the rest. */
async function productNames(db: PGlite): Promise<string[]> {
  const r = await db.query<{ n: string }>(`
    select app.product_label(p.brand_name, p.strength) n
    from products p left join (select product_id, count(*) c from sale_lines group by product_id) s on s.product_id = p.id
    where p.archived_at is null order by coalesce(s.c, 0) desc, p.brand_name limit 400`);
  return r.rows.map((x) => x.n);
}

async function hints(db: PGlite): Promise<Array<{ read: string; product: string }>> {
  const r = await db.query<{ read: string; product: string }>(`
    select r.read_text "read", app.product_label(p.brand_name, p.strength) product
    from rx_learned r join products p on p.id = r.product_id where p.archived_at is null
    order by r.times desc, r.updated_at desc limit 120`);
  return r.rows;
}

/** Today's numbers for Munshi: what the owner sees on the dashboard and lists, kept small. */
async function munshiData(db: PGlite, owner: Claims) {
  const ctx = (await db.query<{ branch_id: string; today: string }>(
    'select b.id branch_id, app.business_date(b.id)::text today from branches b order by b.created_at limit 1')).rows[0];
  if (!ctx) return {};
  const t = ctx.today; const br = ctx.branch_id;
  const from = new Date(Date.parse(`${t}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  const calls: Array<[string, unknown[], boolean]> = [
    ['owner_dashboard', [], false], ['office_sales_trend', [t], false], ['office_expiry', [br], false],
    ['office_reorder_list', [br], false], ['office_udhaar_reminders', [t], false], ['office_refills_due', [t, 7], false],
    ['office_regular_suggestions', [t], false], ['office_suppliers', [], false], ['office_invoices', [from, t, 'all', ''], false],
  ];
  const out: Record<string, unknown> = { today: t };
  for (const [fn, args, rows] of calls) {
    try {
      let v = await asPrincipal(db, owner, (tx) => callFunction(tx, fn, args, rows));
      if (Array.isArray(v)) v = v.slice(0, fn === 'office_invoices' ? 40 : 25);   // small = fast answers
      out[fn.replace(/^office_/, '')] = v;
    } catch { /* a list this owner cannot see: leave it out */ }
  }
  return out;
}

export async function aiCall(db: PGlite, licenceToken: string | null, owner: Claims | null, body: Record<string, unknown>) {
  if (!CLOUD) throw new ApiError('This Nuskha was built without Nuskha Cloud', 400);
  if (!licenceToken) throw new ApiError('Enter your Nuskha licence key first (Settings → Nuskha licence)', 403);
  const task = String(body.task ?? '');
  if (!['ping', 'rx', 'voice', 'munshi', 'stock'].includes(task)) throw new ApiError('Unknown task', 400);
  if (task === 'stock' && !owner) throw new ApiError('Reading medicines from photos is for the owner. Sign in as the owner.', 403);
  if (task === 'munshi' && !owner) throw new ApiError('Nuskha AI chat is for the owner. Sign in as the owner.', 403);
  const payload: Record<string, unknown> = { task, licence: licenceToken };
  if (task === 'stock') payload.image = body.image;
  if (task === 'rx' || task === 'voice') {
    payload.products = await productNames(db);
    payload.hints = await hints(db).catch(() => []);
    if (task === 'rx') payload.image = body.image; else payload.audio = body.audio;
  }
  if (task === 'munshi') {
    payload.question = body.question; payload.history = body.history;
    payload.data = await munshiData(db, owner!);
  }
  let res: Response;
  try {
    res = await fetch(`${CLOUD.url}/functions/v1/nuskha-ai`, {
      method: 'POST', signal: AbortSignal.timeout(task === 'munshi' ? 25_000 : 60_000),
      headers: { 'Content-Type': 'application/json', apikey: CLOUD.anon_key, Authorization: `Bearer ${CLOUD.anon_key}` },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new ApiError('Nuskha AI needs internet. Billing works as usual without it.', 503);
  }
  const out = await res.json().catch(() => ({})) as { error?: string; code?: string };
  if (!res.ok) throw new ApiError(out.error ?? `Nuskha AI could not answer (${res.status})`, res.status, out.code ?? '');
  return out;
}

/** The pharmacist corrected what the reader read: remember it for next time. */
export async function rxLearn(db: PGlite, claims: Claims, lines: unknown) {
  await asPrincipal(db, claims, (tx) => callFunction(tx, 'rx_learn', [lines], false));
}
