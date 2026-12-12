// Demands for suppliers: one open demand per supplier. Anyone adds what is running low (here or at the
// counter); the quantities change any time and the letter below follows; "Send on WhatsApp" sends it.
import { useEffect, useState } from 'react';
import { openWa, waPhone } from '../wa.ts';
import { errorText } from '../util.ts';
import { dateOf, Modal, useLoad, useSubmit, type PageProps } from './ui.tsx';
import { printHtml, storeDemandHtml, type StoreDemand } from '../letter.ts';
import { useWaSettings } from './whatsapp.tsx';

interface DemandLine { id: string; product: string; unit: string; qty: number }
interface Demand { id: string; po_number: string; status: 'draft' | 'sent'; order_date: string; sent_at: string | null; supplier_id: string; supplier: string;
  whatsapp: string | null; lines: DemandLine[] }
interface Pick { id: string; brand_name: string; units: Array<{ id: string; name: string; factor: number }> }

type StoreDemandRow = Omit<StoreDemand, 'lines'> & { id: string; lines: Array<StoreDemand['lines'][number] & { id: string; product_unit_id: string | null }> };

export function Demands(props: PageProps) {
  const { data, error, reload } = useLoad(() => props.db.ownerCall<Demand[]>('office_demands'), []);
  const store = useLoad(() => props.db.ownerCall<StoreDemandRow[]>('office_store_demands'), []);
  const [creating, setCreating] = useState<string | null | false>(false);   // supplier id to start with, or null
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState<StoreDemandRow | 'new' | null>(null);
  const open = (data ?? []).filter((d) => d.status === 'draft');
  const sent = (data ?? []).filter((d) => d.status === 'sent');
  const ours = (store.data ?? []).filter((d) => d.status === 'open');
  const log = (store.data ?? []).filter((d) => d.status === 'done');
  return (
    <div className="demands">
      <div className="row-between">
        <p className="muted">Add what is running low, for a supplier or for our own store. Change it any time; send it on WhatsApp or print it.</p>
        <button type="button" className="btn primary" onClick={() => setChoosing(true)}>+ Create demand</button>
      </div>
      {error && <div className="form-error">{error}</div>}
      {store.error && <div className="form-error">{store.error}</div>}
      {ours.length > 0 && <>
        <h3 className="section-title">For our store</h3>
        {ours.map((d) => <StoreDemandCard key={d.id} {...props} d={d} onChanged={store.reload} onEdit={() => setEditing(d)} />)}
      </>}
      {(ours.length > 0 || open.length > 0) && <h3 className="section-title">For suppliers</h3>}
      {data && open.length === 0 && ours.length === 0 && <p className="muted empty-note">No open demand. Press “Create demand”, or “Add to demand” on the counter.</p>}
      {open.map((d) => <DemandCard key={d.id} {...props} d={d} onChanged={reload} onAdd={() => setCreating(d.supplier_id)} />)}
      {sent.length > 0 && <>
        <h3 className="section-title">Sent in the last 30 days</h3>
        {sent.map((d) => <DemandCard key={d.id} {...props} d={d} onChanged={reload} />)}
      </>}
      {log.length > 0 && <>
        <h3 className="section-title">Our store · done in the last 90 days</h3>
        {log.map((d) => <StoreDemandCard key={d.id} {...props} d={d} onChanged={store.reload} />)}
      </>}
      {creating !== false && <AddToDemand {...props} supplierId={creating} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
      {choosing && (
        <Modal title="Create demand" onClose={() => setChoosing(false)}>
          <p className="muted">Who is this demand for?</p>
          <div className="demand-choice">
            <button type="button" className="choice-card" autoFocus onClick={() => { setChoosing(false); setCreating(null); }}>
              <strong>For a supplier</strong><span className="muted small">Items to order from a distributor, sent to them on WhatsApp</span></button>
            <button type="button" className="choice-card" onClick={() => { setChoosing(false); setEditing('new'); }}>
              <strong>For our store</strong><span className="muted small">A list of what the shop needs, kept in the log and printed as a PDF</span></button>
          </div>
        </Modal>
      )}
      {editing && <StoreDemandForm {...props} d={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); store.reload(); }} />}
    </div>
  );
}

/** One demand for our own store: tick items as they come, print it, close it. */
function StoreDemandCard(props: PageProps & { d: StoreDemandRow; onChanged: () => void; onEdit?: () => void }) {
  const { d } = props;
  const wa = useWaSettings(props);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setMsg(null); try { await fn(); props.onChanged(); return true; } catch (e) { setMsg(errorText(e)); return false; } };
  const [ticks, setTicks] = useState<Record<string, boolean>>({});   // shows a tick at once, before the save returns
  const isGot = (l: { id: string; got: boolean }) => ticks[l.id] ?? l.got;
  const got = d.lines.filter(isGot).length;
  const pdf = () => printHtml(storeDemandHtml({ pharmacy: wa.data?.pharmacy ?? 'Our store', address: wa.data?.address, phone: wa.data?.phone }, d));
  return (
    <section className={`panel demand-card${d.status === 'done' ? ' is-done' : ''}`}>
      <div className="row-between">
        <div><strong>{d.title || 'Items needed'}</strong> <span className="muted small">· {d.number} · {dateOf(d.created_at.slice(0, 10))}{d.by ? ` · ${d.by}` : ''} · {got}/{d.lines.length} got</span></div>
        <div className="row-actions">
          <button type="button" className="btn small-btn" onClick={pdf}>Print / PDF</button>
          {d.status === 'open' && props.onEdit && <button type="button" className="btn small-btn" onClick={props.onEdit}>Edit</button>}
          {d.status === 'open'
            ? <button type="button" className="btn small-btn primary" onClick={() => void run(() => props.db.ownerCall('store_demand_close', d.id, false, null))}>Mark done</button>
            : <button type="button" className="btn small-btn ghost" onClick={() => void run(() => props.db.ownerCall('store_demand_close', d.id, true, null))}>Open again</button>}
        </div>
      </div>
      <table className="table">
        <thead><tr><th className="got-col">Got</th><th>Item</th><th className="num">Quantity</th><th>Note</th></tr></thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id} className={isGot(l) ? 'line-got' : ''}>
              <td className="got-col"><input type="checkbox" checked={isGot(l)} disabled={d.status === 'done'} aria-label={`Got ${l.item}`}
                onChange={(e) => { const v = e.target.checked; setTicks((t) => ({ ...t, [l.id]: v }));
                  void run(() => props.db.ownerCall('store_demand_tick', l.id, v, null)).then((saved) => { if (!saved) setTicks((t) => { const { [l.id]: _, ...rest } = t; return rest; }); }); }} /></td>
              <td>{l.item}</td>
              <td className="num">{l.qty} <span className="muted small">{l.unit.toLowerCase()}</span></td>
              <td className="muted small">{l.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.note && <p className="muted small">Note: {d.note}</p>}
      {msg && <div className="form-error">{msg}</div>}
    </section>
  );
}

interface FormLine { product_unit_id: string | null; item: string; unit: string; qty: string; note: string; units?: Pick['units'] }

/** Make or change a demand for our store: items from stock (search) or typed in. */
function StoreDemandForm(props: PageProps & { d: StoreDemandRow | null; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(props.d?.title ?? '');
  const [note, setNote] = useState(props.d?.note ?? '');
  const [lines, setLines] = useState<FormLine[]>(props.d?.lines.map((l) => ({ product_unit_id: l.product_unit_id, item: l.item, unit: l.unit, qty: String(l.qty), note: l.note })) ?? []);
  const [q, setQ] = useState('');
  const hits = useLoad(() => (q.trim().length < 2 ? Promise.resolve([] as Pick[]) : props.db.office<Pick[]>('product_search', q.trim())), [q]);
  const upd = (i: number, patch: Partial<FormLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const addStock = (h: Pick) => { const u = h.units[h.units.length - 1]; setLines((ls) => [...ls, { product_unit_id: u?.id ?? null, item: h.brand_name, unit: u?.name ?? '', qty: '1', note: '', units: h.units }]); setQ(''); };
  const addTyped = () => { if (!q.trim()) return; setLines((ls) => [...ls, { product_unit_id: null, item: q.trim(), unit: '', qty: '1', note: '' }]); setQ(''); };
  const { busy, error, submit } = useSubmit(async () => {
    if (!lines.length) throw new Error('Add at least one item');
    if (lines.some((l) => !(parseInt(l.qty, 10) > 0))) throw new Error('Each item needs a quantity above 0');
    await props.db.ownerCall('store_demand_save', { id: props.d?.id, title, note, lines: lines.map((l) => ({ product_unit_id: l.product_unit_id, item: l.item, unit: l.unit, qty: parseInt(l.qty, 10), note: l.note })) }, null);
  }, props.onSaved);
  return (
    <Modal title={props.d ? `Edit demand · ${props.d.number}` : 'Demand for our store'} onClose={props.onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="form-grid">
          <label className="field"><span>Title</span><input autoFocus value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Weekly market list" /></label>
          <label className="field"><span>Note (optional)</span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Buy from the wholesale market" /></label>
        </div>
        <label className="field"><span>Add an item</span>
          <input value={q} placeholder="Type 2 letters to search stock, or type any item and press Enter" onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const h = hits.data?.[0]; if (h && h.brand_name.toLowerCase() === q.trim().toLowerCase()) addStock(h); else addTyped(); } }} /></label>
        {q.trim().length >= 1 && (
          <ul className="results small-results return-picks" role="listbox">
            {(hits.data ?? []).slice(0, 6).map((h) => <li key={h.id} role="option" aria-selected={false} onClick={() => addStock(h)}>{h.brand_name}</li>)}
            <li role="option" aria-selected={false} onClick={addTyped}><span className="muted">Add “{q.trim()}” as typed</span></li>
          </ul>
        )}
        {lines.length > 0 && (
          <table className="table store-demand-lines">
            <thead><tr><th>Item</th><th className="num">Quantity</th><th>Unit</th><th>Note</th><th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.item}</td>
                  <td className="num"><input className="qty-input" inputMode="numeric" value={l.qty} aria-label={`Quantity of ${l.item}`} onChange={(e) => upd(i, { qty: e.target.value.replace(/\D/g, '') })} /></td>
                  <td>{l.units && l.units.length > 1
                    ? <select value={l.product_unit_id ?? ''} aria-label={`Unit of ${l.item}`} onChange={(e) => upd(i, { product_unit_id: e.target.value, unit: l.units!.find((u) => u.id === e.target.value)?.name ?? '' })}>
                        {l.units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.factor > 1 ? ` (${u.factor})` : ''}</option>)}</select>
                    : l.product_unit_id ? <span>{l.unit}</span>
                    : <input className="unit-input" value={l.unit} maxLength={30} placeholder="pcs, kg…" aria-label={`Unit of ${l.item}`} onChange={(e) => upd(i, { unit: e.target.value })} />}</td>
                  <td><input value={l.note} maxLength={200} aria-label={`Note for ${l.item}`} onChange={(e) => upd(i, { note: e.target.value })} /></td>
                  <td><button type="button" className="row-x" aria-label={`Remove ${l.item}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {error && <div className="form-error">{error}</div>}
        <div className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : props.d ? 'Save changes' : 'Save demand'}</button></div>
      </form>
    </Modal>
  );
}

function DemandCard(props: PageProps & { d: Demand; onChanged: () => void; onAdd?: () => void }) {
  const { d } = props;
  const [letter, setLetter] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linesKey = d.lines.map((l) => `${l.id}:${l.qty}`).join(',');
  useEffect(() => { props.db.ownerCall<string>('demand_letter', d.id).then((t) => setLetter(t ?? '')).catch(() => {}); }, [d.id, linesKey]);
  const setQty = async (l: DemandLine, qty: number) => {
    setMsg(null);
    try { await props.db.ownerCall('demand_set_qty', l.id, Math.max(0, Math.round(qty))); props.onChanged(); } catch (e) { setMsg(errorText(e)); }
  };
  const send = async () => {
    setMsg(null); setBusy(true);
    try {
      const phone = waPhone(d.whatsapp);
      if (!phone) throw new Error(`Add ${d.supplier}'s WhatsApp number first (Suppliers → Edit).`);
      const text = await props.db.ownerCall<string>('demand_letter', d.id);
      await props.db.ownerCall('send_purchase_order', d.id, 'whatsapp');
      openWa(phone, text);
      props.onChanged();
    } catch (e) { setMsg(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="panel demand-card">
      <div className="row-between">
        <div><strong>{d.supplier}</strong> <span className="muted small">· {d.po_number} · {d.status === 'sent' ? `sent ${dateOf((d.sent_at ?? d.order_date).slice(0, 10))}` : 'open'}</span></div>
        <div className="row-actions">
          {props.onAdd && <button type="button" className="btn small-btn" onClick={props.onAdd}>+ Add item</button>}
          <button type="button" className="btn small-btn primary" disabled={busy || d.lines.length === 0} onClick={() => void send()}>
            {d.status === 'sent' ? 'Send again on WhatsApp' : 'Send on WhatsApp'}</button>
        </div>
      </div>
      <div className="demand-body">
        <table className="table">
          <thead><tr><th>Item</th><th className="num">Quantity</th><th /></tr></thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.product}</td>
                <td className="num">
                  <span className="stepper">
                    <button type="button" aria-label="One less" onClick={() => void setQty(l, l.qty - 1)} disabled={l.qty <= 1}>−</button>
                    <input inputMode="numeric" defaultValue={l.qty} key={l.qty} aria-label={`Quantity of ${l.product}`}
                           onBlur={(e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v) && v !== l.qty) void setQty(l, v); }} />
                    <button type="button" className="plus" aria-label="One more" onClick={() => void setQty(l, l.qty + 1)}>+</button>
                  </span> <span className="muted small">{l.unit.toLowerCase()}</span>
                </td>
                <td>{d.status === 'draft' && <button type="button" className="row-x" aria-label={`Remove ${l.product}`} onClick={() => void setQty(l, 0)}>✕</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <pre className="demand-letter" aria-label="Letter to the supplier">{letter}</pre>
      </div>
      {msg && <div className="form-error">{msg}</div>}
    </section>
  );
}

/** Create a demand or add an item to one: supplier, item, pack and quantity. */
export function AddToDemand(props: PageProps & { supplierId?: string | null; onClose: () => void; onSaved: () => void }) {
  const sups = useLoad(() => props.db.office<Array<{ id: string; name: string }>>('suppliers'), []);
  const [f, setF] = useState({ supplier: props.supplierId ?? '', q: '', unit: '', qty: '1' });
  const [pick, setPick] = useState<Pick | null>(null);
  const hits = useLoad(() => (f.q.trim().length < 2 || pick ? Promise.resolve([] as Pick[]) : props.db.office<Pick[]>('product_search', f.q.trim())), [f.q, pick]);
  const supplier = f.supplier || sups.data?.[0]?.id || '';
  const { busy, error, submit } = useSubmit(async () => {
    if (!supplier) throw new Error('Add a supplier first (Suppliers → + New supplier)');
    if (!pick) throw new Error('Search and choose an item');
    await props.db.ownerCall('demand_add', supplier, f.unit || pick.units[pick.units.length - 1]?.id, Math.max(1, parseInt(f.qty, 10) || 1), null);
  }, props.onSaved);
  return (
    <Modal title="Add to demand" onClose={props.onClose}>
      <form className="form-grid" onSubmit={submit}>
        <label className="field span-2"><span>Supplier</span>
          <select value={supplier} onChange={(e) => setF((x) => ({ ...x, supplier: e.target.value }))}>{(sups.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field span-2"><span>Item</span>
          {pick ? <div className="row-between"><strong>{pick.brand_name}</strong><button type="button" className="btn small-btn ghost" onClick={() => { setPick(null); setF((x) => ({ ...x, unit: '' })); }}>Change</button></div>
            : <input autoFocus value={f.q} placeholder="Type 2 letters of the name" onChange={(e) => setF((x) => ({ ...x, q: e.target.value }))} />}
        </label>
        {!pick && (hits.data ?? []).length > 0 && (
          <ul className="results small-results return-picks span-2" role="listbox">
            {(hits.data ?? []).slice(0, 8).map((h) => <li key={h.id} role="option" aria-selected={false} onClick={() => setPick(h)}>{h.brand_name}</li>)}
          </ul>
        )}
        {pick && <>
          <label className="field"><span>Pack</span>
            <select value={f.unit || pick.units[pick.units.length - 1]?.id} onChange={(e) => setF((x) => ({ ...x, unit: e.target.value }))}>
              {pick.units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.factor > 1 ? ` (${u.factor})` : ''}</option>)}</select></label>
          <label className="field"><span>Quantity</span><input inputMode="numeric" value={f.qty} onChange={(e) => setF((x) => ({ ...x, qty: e.target.value.replace(/\D/g, '') }))} /></label>
        </>}
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-actions span-2"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>Add to demand</button></div>
      </form>
    </Modal>
  );
}
