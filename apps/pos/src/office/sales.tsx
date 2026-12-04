import { useState } from 'react';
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

// No. 1 in Nuskha gold, then navy from strong to light: one clear order.
const RING = ['#f5a623', 'var(--mark-1, #1a1446)', 'var(--mark-2, #3d3590)', 'var(--mark-3, #6b63c4)', 'var(--mark-4, #a7a2e3)'];

/** Best sellers this month: only the rings (each ring = a product against the No. 1 seller, in Nuskha's
 *  navy and gold). Pointing at a ring shows its name and amount; clicking opens Reports → sales by product. */
function TopRings(props: { items: Dash['top_products']; monthSales: number; bills: number; go: (k: string) => void }) {
  const top = props.items.slice(0, 5);
  const best = Math.max(1, ...top.map((t) => Number(t.sales)));
  const share = Math.round((top.reduce((s, t) => s + Number(t.sales), 0) / Math.max(1, props.monthSales)) * 100);
  const [hover, setHover] = useState<number | null>(null);
  const open = () => { try { sessionStorage.setItem(REPORT_OPEN_KEY, 'sales_product'); } catch { /* ignore */ } props.go('reports'); };
  const h = hover !== null ? top[hover] : undefined;
  return (
    <section className="panel dash-card rings-card" aria-label="Best sellers this month">
      <div className="dash-head"><div><div className="dash-title">Best sellers</div><div className="muted small">This month · top {top.length}</div></div>
        <button type="button" className="link-btn small" onClick={open}>Details →</button></div>
      {top.length === 0 ? <div className="empty">No sales this month yet. Make a sale on the POS.</div> : (
        <div className="best">
        <button type="button" className="rings rings-only" onClick={open} onMouseLeave={() => setHover(null)}
                aria-label={`Best sellers: ${top.map((t, i) => `${i + 1}. ${t.name} ${money(t.sales)}`).join(', ')}. Open the details.`}>
          <svg viewBox="0 0 200 200" aria-hidden>
            {top.map((t, i) => {
              const r = 92 - i * 12;   // thin rings with a clear centre for the figure
              const c = 2 * Math.PI * r;
              const part = Math.min(1, Number(t.sales) / best) * 0.92;   // No. 1 is almost a full circle
              return (
                <g key={t.name} transform="rotate(-90 100 100)" onMouseEnter={() => setHover(i)} className={hover !== null && hover !== i ? 'dim' : ''}>
                  <circle cx="100" cy="100" r={r} fill="none" stroke="var(--ring-track, #eef0f6)" strokeWidth="8" />
                  <circle className="ring-arc" cx="100" cy="100" r={r} fill="none" stroke={RING[i]} strokeWidth="8" strokeLinecap="round"
                          strokeDasharray={`${Math.max(part * c, 3)} ${c}`} style={{ ['--c' as string]: `${c}`, animationDelay: `${i * 110}ms` }} />
                </g>
              );
            })}
          </svg>
          <span className="rings-center">
            {h ? <><strong className="raw">{money(h.sales).replace(/\.00$/, '')}</strong><span className="raw">{h.name}</span></>
               : <><strong>{share}%</strong><span>of sales</span></>}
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

export function Dashboard(props: PageProps) {
  const { data, error } = useLoad(() => props.db.ownerCall<Dash>('owner_dashboard'), []);
  // The week's bars load at the same time as the rest, not after it.
  const trend = useLoad(() => props.db.office<Trend>('sales_trend', props.today), []);
  if (error) return <div className="form-error">{error}</div>;
  if (!data) return <div className="dash-grid" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="kpi"><span className="skeleton skel-cell" style={{ width: '40%' }} /><span className="skeleton skel-big" /></div>)}</div>;
  const p = data.periods;
  const margin = p.today.margin_bp !== null && p.today.margin_bp !== undefined ? `${(p.today.margin_bp / 100).toFixed(1)}% margin` : 'no sales yet';
  return (
    <>
      <PageHead title="Dashboard" showSub sub={`${new Date(data.date).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`} />
      <div className="dash-grid">
        <div className="kpi-grid">
          <Kpi hero label="Sales today" value={money(p.today.sales).replace(/\.00$/, '')} sub={`${bills(p.today.bills)} · vs yesterday`} icon="pos" bp={p.today.change_bp} onClick={() => props.go('invoices')} />
          <Kpi label="Profit today" value={money(p.today.gross_profit).replace(/\.00$/, '')} sub={margin} icon="reports" onClick={() => props.go('reports')} />
          <Kpi label="This week" value={money(p.week.sales).replace(/\.00$/, '')} sub={`${bills(p.week.bills)} · vs last week`} icon="invoices" bp={p.week.change_bp} onClick={() => props.go('invoices')} />
          <Kpi label="This month" value={money(p.month.sales).replace(/\.00$/, '')} sub={`Profit ${money(p.month.gross_profit).replace(/\.00$/, '')}`} icon="dashboard" bp={p.month.change_bp} onClick={() => props.go('reports')} />
        </div>
        <TopRings items={data.top_products} monthSales={Number(p.month.sales)} bills={p.month.bills} go={props.go} />
        <WeekBars {...props} data={trend.data ?? null} />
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
