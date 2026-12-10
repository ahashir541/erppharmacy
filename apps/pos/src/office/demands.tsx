// Demands for suppliers: one open demand per supplier. Anyone adds what is running low (here or at the
// counter); the quantities change any time and the letter below follows; "Send on WhatsApp" sends it.
import { useEffect, useState } from 'react';
import { openWa, waPhone } from '../wa.ts';
import { errorText } from '../util.ts';
import { dateOf, Modal, useLoad, useSubmit, type PageProps } from './ui.tsx';

interface DemandLine { id: string; product: string; unit: string; qty: number }
interface Demand { id: string; po_number: string; status: 'draft' | 'sent'; order_date: string; sent_at: string | null; supplier_id: string; supplier: string;
  whatsapp: string | null; lines: DemandLine[] }
interface Pick { id: string; brand_name: string; units: Array<{ id: string; name: string; factor: number }> }

export function Demands(props: PageProps) {
  const { data, error, reload } = useLoad(() => props.db.ownerCall<Demand[]>('office_demands'), []);
  const [creating, setCreating] = useState<string | null | false>(false);   // supplier id to start with, or null
  const open = (data ?? []).filter((d) => d.status === 'draft');
  const sent = (data ?? []).filter((d) => d.status === 'sent');
  return (
    <div className="demands">
      <div className="row-between">
        <p className="muted">Add what is running low. Change the quantities any time; the letter follows. Send it on WhatsApp when you are ready.</p>
        <button type="button" className="btn primary" onClick={() => setCreating(null)}>+ Create demand</button>
      </div>
      {error && <div className="form-error">{error}</div>}
      {data && open.length === 0 && <p className="muted empty-note">No open demand. Press “Create demand”, or “Add to demand” on the counter.</p>}
      {open.map((d) => <DemandCard key={d.id} {...props} d={d} onChanged={reload} onAdd={() => setCreating(d.supplier_id)} />)}
      {sent.length > 0 && <>
        <h3 className="section-title">Sent in the last 30 days</h3>
        {sent.map((d) => <DemandCard key={d.id} {...props} d={d} onChanged={reload} />)}
      </>}
      {creating !== false && <AddToDemand {...props} supplierId={creating} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
    </div>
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
