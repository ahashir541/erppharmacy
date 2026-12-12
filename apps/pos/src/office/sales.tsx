import { useEffect, useState } from 'react';
import type { Receipt } from '../backend/types.ts';
import { receiptData } from '../screens/Dialogs.tsx';
import { ReceiptView } from '../screens/ReceiptView.tsx';
import { NavIcon } from './icons.tsx';
import { WhatsAppToday } from './whatsapp.tsx';
import { REPORT_OPEN_KEY } from './money.tsx';
import { csvButton, DateRange, dateOf, Modal, money, PageHead, Stat, Table, timeOf, useLoad, type Col, type PageProps } from './ui.tsx';

interface Dash {
  date: string;
  periods: Record<'today' | 'week' | 'month', { sales: number; bills: number; previous_sales: number; change_bp: number | null; gross_profit?: number; margin_bp?: number | null; lines_cost_pending?: number }>;
  top_products: Array<{ name: string; sales: number; qty: number }>;
  top_by_profit?: Array<{ name: string; profit: number }>;
  attention: { voids_today: number; discounts_today: number; returns_today: number; open_flags: number; pending_approvals: number };
  cash_in_open_drawers?: number;
  udhaar_receivable?: number;
  udhaar_given_today?: number;
  udhaar_collected_today?: number;
  supplier_payable?: number;
  expiring_90_days_cost?: number;
  dead_stock_cost?: number;
  cash_short_over_month?: Array<{ staff: string; variance: number; closings: number }>;
}

/** % change pill: green up, red down, nothing when there is nothing to compare with. */
function ChangePill(props: { bp: number | null | undefined; light?: boolean | undefined }) {
  if (props.bp === null || props.bp === undefined) return <span className={`kpi-pill none${props.light ? ' light' : ''}`} title="Nothing earlier to compare with" aria-hidden>—</span>;
  const up = props.bp >= 0;
  return <span className={`kpi-pill ${up ? 'up' : 'down'}${props.light ? ' light' : ''}`} title="Compared with the same time before">{up ? '+' : '−'}{Math.abs(props.bp / 100).toFixed(1)}%</span>;
}

function Kpi(props: { label: string; value: string; sub: string; icon: string; bp?: number | null | undefined; hero?: boolean; onClick?: () => void }) {
  return (
    <button type="button" className={`kpi${props.hero ? ' hero' : ''}`} onClick={props.onClick} disabled={!props.onClick}
            aria-label={`${props.label}: ${props.value}. ${props.sub}${props.bp !== undefined && props.bp !== null ? `, ${props.bp >= 0 ? 'up' : 'down'} ${Math.abs(props.bp / 100).toFixed(1)}%` : ''}`}>
      <span className="kpi-top">
        <span className="kpi-icon"><NavIcon name={props.icon} /></span>
        {props.bp !== undefined && <ChangePill bp={props.bp} light={props.hero} />}
      </span>
      <span className="kpi-label">{props.label}</span>
      <span className="kpi-value">{props.value}</span>
      <span className="kpi-sub">{props.sub}</span>
    </button>
  );
}

const bills = (n: number) => `${n} bill${n === 1 ? '' : 's'}`;

// Nuskha colours, alternating so neighbours never look alike: gold, navy, violet, light gold, lavender.
const RING = ['#f5a623', 'var(--mark-1, #1a1446)', 'var(--mark-3, #6b63c4)', '#f8c35c', 'var(--mark-4, #b7b2ec)'];

/** A donut slice with rounded corners: outer radius R, inner radius r, from angle a0 to a1 (radians, 0 = top). */
function slice(a0: number, a1: number, R: number, r: number, k: number) {
  const pt = (rad: number, a: number) => [100 + rad * Math.sin(a), 100 - rad * Math.cos(a)];
  // Corners are cut by k (pixels) along each edge and rounded with a quadratic curve.
  const kO = k / R, kI = k / r;
  const large = (x0: number, x1: number) => (x1 - x0 > Math.PI ? 1 : 0);
  const [o0x, o0y] = pt(R, a0 + kO), [o1x, o1y] = pt(R, a1 - kO);
  const [i1x, i1y] = pt(r, a1 - kI), [i0x, i0y] = pt(r, a0 + kI);
  const [c0x, c0y] = pt(R, a0), [c1x, c1y] = pt(R, a1), [c2x, c2y] = pt(r, a1), [c3x, c3y] = pt(r, a0);
  const [e0x, e0y] = pt(R - k, a0), [e1x, e1y] = pt(R - k, a1), [e2x, e2y] = pt(r + k, a1), [e3x, e3y] = pt(r + k, a0);
  return [
    `M ${e0x} ${e0y}`, `Q ${c0x} ${c0y} ${o0x} ${o0y}`,
    `A ${R} ${R} 0 ${large(a0 + kO, a1 - kO)} 1 ${o1x} ${o1y}`,
    `Q ${c1x} ${c1y} ${e1x} ${e1y}`, `L ${e2x} ${e2y}`, `Q ${c2x} ${c2y} ${i1x} ${i1y}`,
    `A ${r} ${r} 0 ${large(a0 + kI, a1 - kI)} 0 ${i0x} ${i0y}`,
    `Q ${c3x} ${c3y} ${e3x} ${e3y}`, 'Z',
  ].join(' ');
}

/** The amount in the donut's centre: smaller type for long amounts, so it always fits. */
const fit = (text: string) => {
  const n = text.replace(/\.00$/, '').length;
  return { fontSize: n > 13 ? 14 : n > 11 ? 16 : 19 };
};

/** Best sellers this month: a full donut of the top 5 (each slice its share), the total in a soft centre,
 *  and the list beside it. Pointing at a slice or a name shows that product; clicking opens Reports. */
function TopRings(props: { items: Dash['top_products']; monthSales: number; bills: number; go: (k: string) => void }) {
  const top = props.items.slice(0, 5);
  const total = top.reduce((s, t) => s + Number(t.sales), 0);
  const share = Math.round((total / Math.max(1, props.monthSales)) * 100);
  const [hover, setHover] = useState<number | null>(null);
  const open = () => { try { sessionStorage.setItem(REPORT_OPEN_KEY, 'sales_product'); } catch { /* ignore */ } props.go('reports'); };
  const h = hover !== null ? top[hover] : undefined;
  // Slices: each at least a sliver, a small gap between them.
  const GAP = top.length > 1 ? 0.06 : 0;
  const fr = top.map((t) => Math.max(Number(t.sales) / Math.max(1, total), 0.04));
  const sum = fr.reduce((a, b) => a + b, 0);
  let at = 0;
  const arcs = fr.map((f) => {
    const span = (f / sum) * (2 * Math.PI - GAP * top.length);
    const a0 = at + GAP / 2; at += span + GAP;
    return [a0, a0 + span] as const;
  });
  return (
    <section className="panel dash-card rings-card" aria-label="Best sellers this month">
      <div className="dash-head"><div><div className="dash-title">Best sellers</div><div className="muted small">This month · top {top.length}</div></div>
        <button type="button" className="link-btn small" onClick={open}>Details →</button></div>
      {top.length === 0 ? <div className="empty">No sales this month yet. Make a sale on the POS.</div> : (
        <div className="best">
          <button type="button" className="donut" onClick={open} onMouseLeave={() => setHover(null)}
                  aria-label={`Best sellers: ${top.map((t, i) => `${i + 1}. ${t.name} ${money(t.sales)}`).join(', ')}. Open the details.`}>
            <svg viewBox="0 0 200 200" aria-hidden>
              {top.length === 1
                ? <circle cx="100" cy="100" r="80" fill="none" stroke={RING[0]} strokeWidth="32" />
                : arcs.map(([a0, a1], i) => (
                  <path key={top[i]!.name} d={slice(a0, a1, 96, 64, 6)} fill={RING[i]} className={`donut-slice${hover !== null && hover !== i ? ' dim' : ''}${hover === i ? ' on' : ''}`}
                        style={{ animationDelay: `${i * 90}ms` }} onMouseEnter={() => setHover(i)} />
                ))}
              <circle cx="100" cy="100" r="58" className="donut-hole" />
            </svg>
            <span className="donut-center">
              {h ? <><span className="raw">{h.name}</span><strong className="raw" style={fit(money(h.sales))}>{money(h.sales).replace(/\.00$/, '')}</strong><em>{Math.round((Number(h.sales) / Math.max(1, total)) * 100)}% of top 5</em></>
                 : <><span>Top 5 sales</span><strong style={fit(money(total))}>{money(total).replace(/\.00$/, '')}</strong><em>{share}% of the month</em></>}
            </span>
          </button>
          <ol className="ring-legend">
            {top.map((t, i) => (
              <li key={t.name} className={hover !== null && hover !== i ? 'dim' : ''} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <i style={{ background: RING[i] }} /><span className="name" title={t.name}>{t.name}</span><span className="amt">{money(t.sales).replace(/\.00$/, '')}</span>
              </li>))}
          </ol>
        </div>
      )}
    </section>
  );
}

/** Last 7 days of sales: rounded bars, today in navy, a tooltip on the day you point at. */
type Trend = Array<{ day: string; sales: number; bills: number }>;
function WeekBars(props: PageProps & { data: Trend | null }) {
  const data = props.data;
  const [hover, setHover] = useState<number | null>(null);
  if (!data) return <section className="panel dash-card"><div className="skeleton" style={{ height: 230 }} /></section>;
  const max = Math.max(1, ...data.map((d) => Number(d.sales)));
  const total = data.reduce((s, d) => s + Number(d.sales), 0);
  const ticks = [1, 0.75, 0.5, 0.25, 0].map((f) => Math.round((max * f) / 100));
  return (
    <section className="panel dash-card" aria-label="Sales in the last 7 days">
      <div className="dash-head"><div><div className="dash-title">Sales this week</div><div className="muted small">{money(total)} · {bills(data.reduce((s, d) => s + Number(d.bills), 0))} in 7 days</div></div>
        <span className="legend"><span className="dot" style={{ background: 'var(--mark-1, #1a1446)' }} />Today <span className="dot" style={{ background: 'var(--mark-soft, #b9b5e6)' }} />Other days</span></div>
      <div className="week-chart">
        <div className="y-axis" aria-hidden>{ticks.map((t, i) => <span key={i}>{t >= 1000 ? `${Math.round(t / 1000)}k` : t}</span>)}</div>
        <div className="week-bars">
          {data.map((d, i) => {
            const h = Math.round((Number(d.sales) / max) * 100);
            const today = d.day.slice(0, 10) === props.today;
            return (
              <div key={d.day} className="wb-col" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}
                   aria-label={`${dateOf(d.day)}: ${money(d.sales)}, ${d.bills} bills`}>
                {hover === i && <div className="wb-tip"><span><i style={{ background: '#fff' }} />{money(d.sales).replace(/\.00$/, '')}</span><span><i style={{ background: '#f5a623' }} />{d.bills} bills</span></div>}
                <div className="wb-track"><div className={`wb-bar${today ? ' today' : ''}`} style={{ height: `${Math.max(h, Number(d.sales) ? 4 : 0)}%`, animationDelay: `${i * 50}ms` }} /></div>
                <span className="wb-label">{new Date(d.day).toLocaleDateString('en-GB', { weekday: 'short' })}</span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** Money that needs watching, each with a bar to compare their size. */
function MoneyWatch(props: { data: Dash; go: (k: string) => void }) {
  const rows = [
    { label: 'Credit to collect', v: Number(props.data.udhaar_receivable ?? 0), icon: 'customers', page: 'customers', color: '#f5a623' },
    { label: 'Cash in open drawers', v: Number(props.data.cash_in_open_drawers ?? 0), icon: 'expenses', page: 'shifts', color: 'var(--mark-1, #1a1446)' },
    { label: 'Owed to suppliers', v: Number(props.data.supplier_payable ?? 0), icon: 'suppliers', page: 'suppliers', color: 'var(--mark-3, #5b52c9)' },
    { label: 'Expiring in 90 days', v: Number(props.data.expiring_90_days_cost ?? 0), icon: 'expiry', page: 'expiry', color: '#d14343' },
  ];
  const max = Math.max(1, ...rows.map((r) => r.v));
  return (
    <section className="panel dash-card" aria-label="Money to watch">
      <div className="dash-head"><div><div className="dash-title">Money to watch</div><div className="muted small">Click one to open it</div></div></div>
      <ul className="watch">
        {rows.map((r) => (
          <li key={r.label}><button type="button" onClick={() => props.go(r.page)}>
            <span className="kpi-icon small"><NavIcon name={r.icon} /></span>
            <span className="w-main"><span className="w-label">{r.label}</span>
              <span className="w-bar"><span style={{ width: `${Math.max((r.v / max) * 100, r.v ? 3 : 0)}%`, background: r.color }} /></span></span>
            <span className="w-amt">{money(r.v).replace(/\.00$/, '')}</span>
          </button></li>
        ))}
      </ul>
    </section>
  );
}

// ---- Dashboard 1.2.13: total sales with three tiles, a bills line, striped weekly bars, top products ----
const short = (paisa: number | string | null | undefined) => money(paisa).replace(/\.00$/, '');
const PERIOD_LABEL = { today: ['Today', 'yesterday'], week: ['This week', 'last week'], month: ['This month', 'last month'] } as const;

/** Total sales for the chosen period, how it compares, and three tinted tiles: profit, bills, average bill. */
function SalesCard(props: { data: Dash; go: (k: string) => void }) {
  const [per, setPer] = useState<'today' | 'week' | 'month'>('today');
  const x = props.data.periods[per];
  const [label, before] = PERIOD_LABEL[per];
  const bp = x.change_bp;
  const line = !x.bills ? `No sales yet ${label.toLowerCase()}.`
    : bp === null || bp === undefined ? `${x.bills} bill${x.bills === 1 ? '' : 's'} so far. Nothing earlier to compare with.`
    : `${bp >= 0 ? 'Up' : 'Down'} ${Math.abs(bp / 100).toFixed(1)}% from the same time ${before} (${short(x.previous_sales)}).`;
  const avg = x.bills ? Math.round(Number(x.sales) / x.bills) : 0;
  const margin = x.margin_bp !== null && x.margin_bp !== undefined ? `${(x.margin_bp / 100).toFixed(1)}% margin` : '';
  return (
    <section className="panel dash-card d2-sales" aria-label="Total sales">
      <div className="dash-head">
        <div className="dash-title">Total sales</div>
        <div className="seg" role="tablist" aria-label="Period">
          {(['today', 'week', 'month'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={per === k} className={per === k ? 'on' : ''} onClick={() => setPer(k)}>{PERIOD_LABEL[k][0]}</button>
          ))}
        </div>
      </div>
      <button type="button" className="d2-big" onClick={() => props.go('invoices')}>
        <strong>{short(x.sales)}</strong>
        {bp !== null && bp !== undefined && x.bills > 0 && <ChangePill bp={bp} />}
      </button>
      <p className="muted small d2-line">{line}</p>
      <div className="d2-tiles">
        <button type="button" className="d2-tile gold" onClick={() => props.go('reports')}><span>Profit</span><strong>{short(x.gross_profit)}</strong>{margin && <em>{margin}</em>}</button>
        <button type="button" className="d2-tile violet" onClick={() => props.go('invoices')}><span>Bills</span><strong>{x.bills.toLocaleString('en-PK')}</strong><em>{label}</em></button>
        <button type="button" className="d2-tile navy" onClick={() => props.go('invoices')}><span>Average bill</span><strong>{short(avg)}</strong><em>per customer</em></button>
      </div>
    </section>
  );
}

/** A smooth line through the points (Catmull-Rom as cubic Béziers). */
function smooth(pts: Array<[number, number]>) {
  if (pts.length < 2) return '';
  let d = `M ${pts[0]![0]} ${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[i + 2] ?? p2;
    d += ` C ${p1[0] + (p2[0] - p0[0]) / 6} ${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6} ${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]} ${p2[1]}`;
  }
  return d;
}

/** Bills in the last 7 days: the number, and a soft line with today marked. */
function BillsLine(props: { data: Dash; trend: Trend | null; today: string; go: (k: string) => void }) {
  const t = props.trend ?? [];
  const max = Math.max(1, ...t.map((d) => Number(d.bills)));
  const pts = t.map((d, i) => [10 + (i * 280) / Math.max(1, t.length - 1), 92 - (Number(d.bills) / max) * 72] as [number, number]);
  const ti = t.findIndex((d) => d.day.slice(0, 10) === props.today);
  const week = props.data.periods.week;
  const path = smooth(pts);
  return (
    <section className="panel dash-card d2-bills" aria-label="Bills this week">
      <div className="dash-head"><div className="dash-title">Bills this week</div>
        <button type="button" className="d2-icon" onClick={() => props.go('invoices')} aria-label="Open sales and invoices"><NavIcon name="invoices" /></button></div>
      <div className="d2-bills-num"><strong>{week.bills.toLocaleString('en-PK')}</strong>{week.change_bp !== null && week.change_bp !== undefined && <ChangePill bp={week.change_bp} />}</div>
      <p className="muted small">{props.data.periods.today.bills} today · {short(week.sales)} in sales</p>
      <div className="d2-line-wrap">
      <svg className="d2-line-chart" viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden>
        <defs><linearGradient id="d2fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--d2-line, #6b63c4)" stopOpacity=".28" /><stop offset="1" stopColor="var(--d2-line, #6b63c4)" stopOpacity="0" /></linearGradient></defs>
        {path && <path d={`${path} L 290 100 L 10 100 Z`} fill="url(#d2fill)" />}
        {path && <path d={path} fill="none" stroke="var(--d2-line, #6b63c4)" strokeWidth="2.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
        {ti >= 0 && pts[ti] && <line x1={pts[ti]![0]} x2={pts[ti]![0]} y1={pts[ti]![1]} y2="100" stroke="var(--d2-line, #6b63c4)" strokeOpacity=".35" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
      </svg>
      {ti >= 0 && pts[ti] && <span className="d2-dot" style={{ left: `${(pts[ti]![0] / 300) * 100}%`, top: `${pts[ti]![1]}%` }} aria-hidden />}
      </div>
    </section>
  );
}

// Each day its own colour from Nuskha's palette, striped like the sample.
const DAY_TONE = ['gold', 'violet', 'lav', 'navy', 'gold2', 'violet', 'lav'];

/** Sales in the last 7 days: tall rounded striped bars with a dot on top, dashed guide lines. */
function WeekPills(props: { data: Trend | null; today: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const data = props.data;
  if (!data) return <section className="panel dash-card"><div className="skeleton" style={{ height: 260 }} /></section>;
  const max = Math.max(1, ...data.map((d) => Number(d.sales)));
  const top = Math.ceil(max / 100 / 1000) * 1000 || 1000;       // a round top in rupees
  const ticks = [1, 0.75, 0.5, 0.25, 0].map((f) => Math.round(top * f));
  const total = data.reduce((s, d) => s + Number(d.sales), 0);
  return (
    <section className="panel dash-card d2-week" aria-label="Sales in the last 7 days">
      <div className="dash-head"><div><div className="dash-title">Weekly sales</div><div className="muted small">{short(total)} · {bills(data.reduce((s, d) => s + Number(d.bills), 0))} in 7 days</div></div></div>
      <div className="d2-chart">
        <div className="d2-grid" aria-hidden>{ticks.map((t) => <div key={t}><span>{t >= 1000 ? `${Math.round(t / 1000)}k` : t}</span></div>)}</div>
        <div className="d2-bars">
          {data.map((d, i) => {
            const h = (Number(d.sales) / 100 / top) * 100;
            const today = d.day.slice(0, 10) === props.today;
            return (
              <div key={d.day} className={`d2-col tone-${DAY_TONE[i % DAY_TONE.length]}${today ? ' today' : ''}`} tabIndex={0}
                   onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                   aria-label={`${dateOf(d.day)}: ${money(d.sales)}, ${d.bills} bills`}>
                <div className="d2-slot">
                  {hover === i && <div className="wb-tip"><span>{short(d.sales)}</span><span>{d.bills} bills</span></div>}
                  {Number(d.sales) > 0 && <div className="d2-pill" style={{ height: `${Math.max(h, 10)}%`, animationDelay: `${i * 60}ms` }}><i /></div>}
                </div>
                <span className="d2-day">{today ? 'Today' : new Date(d.day).toLocaleDateString('en-GB', { weekday: 'short' })}</span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** Top selling products this month: rank, name, quantity, sales and a share bar. */
function TopTable(props: { items: Dash['top_products']; go: (k: string) => void }) {
  const rows = props.items.slice(0, 6);
  const max = Math.max(1, ...rows.map((r) => Number(r.sales)));
  const open = () => { try { sessionStorage.setItem(REPORT_OPEN_KEY, 'sales_product'); } catch { /* ignore */ } props.go('reports'); };
  return (
    <section className="panel dash-card d2-top" aria-label="Top selling products this month">
      <div className="dash-head"><div><div className="dash-title">Top selling products</div><div className="muted small">This month</div></div>
        <button type="button" className="link-btn small" onClick={open}>All products →</button></div>
      {rows.length === 0 ? <div className="empty">No sales this month yet.</div> : (
        <table className="d2-table">
          <thead><tr><th>#</th><th>Product</th><th className="num">Quantity</th><th className="num">Sales</th><th aria-label="Share" /></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.name} onClick={open}>
              <td><span className={`d2-rank r${i}`}>{i + 1}</span></td>
              <td className="name">{r.name}</td>
              <td className="num">{Number(r.qty).toLocaleString('en-PK')}</td>
              <td className="num strong">{short(r.sales)}</td>
              <td className="d2-share"><span><i style={{ width: `${(Number(r.sales) / max) * 100}%` }} /></span></td>
            </tr>))}</tbody>
        </table>
      )}
    </section>
  );
}

export function Dashboard(props: PageProps) {
  // The last dashboard shows at once (kept for this window only) while the fresh one loads.
  const cacheKey = `nuskha.dash.${props.branchId}`;
  const [cached] = useState(() => { try { return JSON.parse(sessionStorage.getItem(cacheKey) ?? 'null') as { dash: Dash; trend: Trend | null } | null; } catch { return null; } });
  const fresh = useLoad(() => props.db.ownerCall<Dash>('owner_dashboard'), []);
  // The week's bars load at the same time as the rest, not after it.
  const trendLoad = useLoad(() => props.db.office<Trend>('sales_trend', props.today), []);
  useEffect(() => {
    if (fresh.data) try { sessionStorage.setItem(cacheKey, JSON.stringify({ dash: fresh.data, trend: trendLoad.data ?? null })); } catch { /* full */ }
  }, [fresh.data, trendLoad.data, cacheKey]);
  const data = fresh.data ?? (cached?.dash.date === props.today ? cached.dash : null);
  const trend = { data: trendLoad.data ?? (data === cached?.dash ? cached?.trend ?? null : null) };
  const error = data ? null : fresh.error;
  if (error) return <div className="form-error">{error}</div>;
  if (!data) return <div className="dash-grid" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="kpi"><span className="skeleton skel-cell" style={{ width: '40%' }} /><span className="skeleton skel-big" /></div>)}</div>;
  const p = data.periods;
  const margin = p.today.margin_bp !== null && p.today.margin_bp !== undefined ? `${(p.today.margin_bp / 100).toFixed(1)}% margin` : 'no sales yet';
  return (
    <>
      <PageHead title="Dashboard" showSub sub={`${new Date(data.date).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`} />
      <div className="dash2">
        <SalesCard data={data} go={props.go} />
        <BillsLine data={data} trend={trend.data ?? null} today={props.today} go={props.go} />
        <TopRings items={data.top_products} monthSales={Number(p.month.sales)} bills={p.month.bills} go={props.go} />
        <WeekPills data={trend.data ?? null} today={props.today} />
        <TopTable items={data.top_products} go={props.go} />
        <MoneyWatch data={data} go={props.go} />
      </div>
      <WhatsAppToday {...props} />
      <section className="panel dash-card">
        <div className="dash-head"><div className="dash-title">Needs attention</div></div>
        <ul className="attention-chips">
          <li className={data.attention.pending_approvals ? 'warn' : ''}><strong>{data.attention.pending_approvals}</strong><span>approvals waiting</span></li>
          <li><strong>{data.attention.voids_today}</strong><span>voids today</span></li>
          <li><strong>{data.attention.returns_today}</strong><span>returns today</span></li>
          <li><strong>{money(data.attention.discounts_today).replace(/\.00$/, '')}</strong><span>discounts today</span></li>
          <li className={data.attention.open_flags ? 'warn' : ''}><strong>{data.attention.open_flags}</strong><span>offline flags</span></li>
        </ul>
        {data.cash_short_over_month && data.cash_short_over_month.length > 0 && (
          <ul className="attention" style={{ marginTop: 12 }}>
            {data.cash_short_over_month.map((s) => (
              <li key={s.staff}><span>Cash short / over · {s.staff} ({s.closings} closings)</span><strong className={s.variance < 0 ? 'bad-text' : ''}>{money(s.variance)}</strong></li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

interface InvoiceRow { id: string; invoice_number: string; sold_at: string; status: string; grand_total: number; udhaar_amount: number; discount_total: number;
                       cashier: string; customer: string | null }

export function Invoices(props: PageProps) {
  const [from, setFrom] = useState(props.today);
  const [to, setTo] = useState(props.today);
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<InvoiceRow | null>(null);
  const { data, error } = useLoad(() => props.db.office<InvoiceRow[]>('invoices', from, to, status, q.trim()), [from, to, status, q]);
  const done = (data ?? []).filter((r) => r.status === 'completed');
  const cols: Col<InvoiceRow>[] = [
    { label: 'Bill', value: (r) => r.invoice_number },
    { label: 'Time', value: (r) => timeOf(r.sold_at), csv: (r) => r.sold_at },
    { label: 'Customer', value: (r) => r.customer ?? 'Walk-in' },
    { label: 'Cashier', value: (r) => r.cashier },
    { label: 'Status', value: (r) => (r.status === 'voided' ? <span className="pill bad">Void</span> : r.udhaar_amount > 0 ? <span className="pill warn">Udhaar</span> : <span className="pill good">Paid</span>),
      csv: (r) => (r.status === 'voided' ? 'void' : r.udhaar_amount > 0 ? 'udhaar' : 'paid') },
    { label: 'Total', value: (r) => money(r.grand_total), num: true, csv: (r) => r.grand_total / 100 },
  ];
  return (
    <>
      <PageHead title="Sales & invoices" sub="Every bill, who sold it, and how it was paid">{csvButton('invoices', data, cols)}</PageHead>
      <div className="stats">
        <Stat label="Sales" value={money(done.reduce((s, r) => s + r.grand_total, 0))} />
        <Stat label="Bills" value={done.length} />
        <Stat label="On udhaar" value={money(done.reduce((s, r) => s + r.udhaar_amount, 0))} tone="warn" />
        <Stat label="Discounts" value={money(done.reduce((s, r) => s + r.discount_total, 0))} />
      </div>
      <div className="filters">
        <DateRange from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All bills</option><option value="paid">Paid</option><option value="udhaar">Udhaar</option><option value="voided">Void</option>
        </select>
        <input placeholder="Bill number, customer or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Table rows={data} error={error} cols={cols} onRow={setOpen} empty="No bills in these dates." />
      {open && <InvoiceModal {...props} invoice={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function InvoiceModal(props: PageProps & { invoice: InvoiceRow; onClose: () => void }) {
  const { data } = useLoad(() => props.db.ownerCall<Receipt>('get_receipt', props.invoice.id), [props.invoice.id]);
  return (
    <Modal title={`Bill ${props.invoice.invoice_number}`} onClose={props.onClose}>
      {data ? <div className="receipt-stage"><ReceiptView r={receiptData(data, props.invoice.cashier, props.invoice.customer, null)} /></div>
            : <div className="loading-row"><span className="spinner small" /></div>}
    </Modal>
  );
}

interface ShiftRow { id: string; drawer: string; opened_by: string; closed_by: string | null; opened_at: string; closed_at: string | null; status: string;
                     opening_float: number; counted_cash: number | null; expected_cash: number | null; variance: number | null; in_drawer_now: number | null; bills: number }

export function Shifts(props: PageProps) {
  const [from, setFrom] = useState(props.today.slice(0, 8) + '01');
  const [to, setTo] = useState(props.today);
  const { data, error } = useLoad(() => props.db.office<ShiftRow[]>('shifts', from, to), [from, to]);
  return (
    <>
      <PageHead title="Shifts" sub="Each cashier's drawer: what was counted and what was expected. Staff never see the expected amount." />
      <div className="filters"><DateRange from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} /></div>
      <Table rows={data} error={error} empty="No shifts in these dates." cols={[
        { label: 'Opened', value: (r) => timeOf(r.opened_at) },
        { label: 'Cashier', value: (r) => r.opened_by },
        { label: 'Drawer', value: (r) => r.drawer },
        { label: 'Bills', value: (r) => r.bills, num: true },
        { label: 'Opening cash', value: (r) => money(r.opening_float), num: true },
        { label: 'Expected', value: (r) => (r.status === 'open' ? money(r.in_drawer_now) : money(r.expected_cash)), num: true },
        { label: 'Counted', value: (r) => (r.status === 'open' ? <span className="pill good">Open now</span> : money(r.counted_cash)), num: true },
        { label: 'Short / over', value: (r) => (r.variance === null ? '—' : <strong className={r.variance < 0 ? 'bad-text' : r.variance > 0 ? 'warn-text' : 'good-text'}>{money(r.variance)}</strong>), num: true },
      ]} />
    </>
  );
}
