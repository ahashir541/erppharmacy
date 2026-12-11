// Shops we supply (wholesale): shopkeepers who take goods from this store. Each has a khata and a
// weekly or monthly bill (a formal A4 PDF), sent on WhatsApp with a payment reminder.
import { useState } from 'react';
import { billPeriod, printHtml, shopBillHtml, shopBillNumber, type Letterhead, type ShopBill } from '../letter.ts';
import { errorText, rsShort, toPaisa } from '../util.ts';
import { DeleteButton, Khata } from './parties.tsx';
import { sendWa, useWaSettings } from './whatsapp.tsx';
import { dateOf, Modal, money, Skel, Stat, Table, useLoad, useSubmit, type PageProps } from './ui.tsx';

export interface ShopRow { customer_id: string; account_id: string; account_number: string; name: string; contact_name: string | null; phone: string | null;
  address: string | null; bill_cycle: 'weekly' | 'monthly'; balance: number; credit_limit: number | null; udhaar_blocked: boolean; last_sale: string | null;
  this_month: number; last_from: string; last_to: string; last_goods: number }
interface Period { from: string; to: string; running: boolean; goods: number; bills: number; closing_balance: number }

const cycleName = (c: string) => (c === 'weekly' ? 'Weekly' : 'Monthly');

/** Builds the bill and either opens it as a PDF or sends it on WhatsApp. */
function useBillActions(props: PageProps) {
  const wa = useWaSettings(props);
  const head = (): Letterhead => ({ pharmacy: wa.data?.pharmacy ?? 'Our store', address: wa.data?.address, phone: wa.data?.phone, number: wa.data?.number });
  const load = (accountId: string, from: string, to: string) => props.db.ownerCall<ShopBill>('shop_bill', accountId, from, to);
  return {
    pdf: async (accountId: string, from: string, to: string) => { printHtml(shopBillHtml(head(), await load(accountId, from, to))); },
    send: async (accountId: string, from: string, to: string) => {
      const b = await load(accountId, from, to);
      const text = [`Assalam-o-Alaikum ${b.shop.contact_name || b.shop.name},`, '',
        `Your ${b.shop.bill_cycle === 'weekly' ? 'weekly' : 'monthly'} bill from ${head().pharmacy}:`,
        `Bill no.: ${shopBillNumber(b)}`, `Period: ${billPeriod(b.from, b.to)}`,
        `Goods: ${rsShort(b.goods)} (${b.bills} invoice${b.bills === 1 ? '' : 's'})`,
        `Payments received: ${rsShort(b.payments)}`, `*Balance due: ${rsShort(b.closing_balance)}*`, '',
        'The PDF bill is attached. Thank you for your business.'].join('\n');
      await sendWa(props, 'bill', b.shop.phone, text, { related_type: 'customer_account', related_id: accountId });
    },
    remind: async (r: ShopRow) => {
      const text = [`Assalam-o-Alaikum ${r.contact_name || r.name},`, '',
        `This is a kind reminder from ${head().pharmacy} that ${rsShort(r.balance)} is due on your account (${r.account_number}).`,
        'Please arrange the payment at your earliest convenience. If you have already paid, kindly ignore this message.', '', 'Thank you.'].join('\n');
      await sendWa(props, 'udhaar_reminder', r.phone, text, { related_type: 'customer_account', related_id: r.account_id, balance: r.balance });
    },
  };
}

export function Shops(props: PageProps & { adding: boolean; onAdding: (on: boolean) => void }) {
  const { data, error, reload } = useLoad(() => props.db.office<ShopRow[]>('shops'), []);
  const [editing, setEditing] = useState<ShopRow | null>(null);
  const [open, setOpen] = useState<ShopRow | null>(null);
  const [bills, setBills] = useState<ShopRow | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const act = useBillActions(props);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ text: ok }); } catch (e) { setMsg({ text: errorText(e), bad: true }); }
  };
  const rows = data ?? [];
  const owed = rows.reduce((s, r) => s + Math.max(0, Number(r.balance)), 0);
  const ready = rows.filter((r) => Number(r.last_goods) > 0);
  return (
    <>
      <div className="stats">
        <Stat label="Shops owe you" value={money(owed)} tone="warn" />
        <Stat label="Goods this month" value={money(rows.reduce((s, r) => s + Number(r.this_month), 0))} />
        <Stat label="Shops" value={data ? rows.length : <Skel />} />
      </div>
      {ready.length > 0 && (
        <section className="panel bills-ready">
          <div className="row-between">
            <h3 className="section-title">Bills ready</h3>
            <span className="muted small">Made by themselves every Monday (weekly) and on the 1st (monthly)</span>
          </div>
          <ul className="ready-list">
            {ready.map((r) => (
              <li key={r.account_id}>
                <div><strong>{r.name}</strong><span className="muted small">{cycleName(r.bill_cycle)} · {billPeriod(r.last_from, r.last_to)}</span></div>
                <span className="num">{money(r.last_goods)}</span>
                <span className="row-actions">
                  <button type="button" className="btn small-btn" onClick={() => void run(() => act.pdf(r.account_id, r.last_from, r.last_to), 'Bill opened. Choose “Save as PDF” to keep it.')}>PDF</button>
                  <button type="button" className="btn small-btn primary" onClick={() => void run(() => act.send(r.account_id, r.last_from, r.last_to), 'Bill opened in WhatsApp. Attach the PDF and send.')}>WhatsApp</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {msg && <div className={msg.bad ? 'form-error' : 'message info'}>{msg.text}</div>}
      <Table rows={data} error={error} onRow={setOpen} empty="No shops yet. Press “+ New shop” to add a shop that takes goods from you." cols={[
        { label: 'Shop', value: (r) => <><strong>{r.name}</strong><div className="muted small">{[r.contact_name, r.phone].filter(Boolean).join(' · ')}</div></> },
        { label: 'Bill', value: (r) => cycleName(r.bill_cycle) },
        { label: 'Last goods', value: (r) => dateOf(r.last_sale) },
        { label: 'This month', value: (r) => money(r.this_month), num: true },
        { label: 'Credit limit', value: (r) => money(r.credit_limit), num: true },
        { label: 'Owes', value: (r) => <strong className={r.balance > 0 ? 'warn-text' : ''}>{money(r.balance)}</strong>, num: true },
        { label: '', value: (r) => (
          <span className="row-actions" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="btn small-btn" onClick={() => setBills(r)}>Bills</button>
            {r.balance > 0 && <button type="button" className="btn small-btn" onClick={() => void run(() => act.remind(r), 'Reminder opened in WhatsApp.')}>Remind</button>}
            <button type="button" className="btn small-btn" onClick={() => setEditing(r)}>Edit</button>
          </span>) },
      ]} />
      {(props.adding || editing) && <ShopForm {...props} row={editing} onClose={() => { setEditing(null); props.onAdding(false); }}
                                              onSaved={() => { setEditing(null); props.onAdding(false); reload(); }} />}
      {open && <Khata {...props} type="customer_account" id={open.account_id} title={`${open.name} · ${open.account_number}`} onClose={() => { setOpen(null); reload(); }} />}
      {bills && <ShopBills {...props} row={bills} onClose={() => setBills(null)} />}
    </>
  );
}

function ShopForm(props: PageProps & { row: ShopRow | null; onClose: () => void; onSaved: () => void }) {
  const r = props.row;
  const [f, setF] = useState({ name: r?.name ?? '', contact: r?.contact_name ?? '', phone: r?.phone ?? '', address: r?.address ?? '',
                               cycle: r?.bill_cycle ?? 'monthly', limit: r?.credit_limit != null ? String(r.credit_limit / 100) : '', opening: '' });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const { busy, error, submit } = useSubmit(() => props.db.ownerCall('save_shop', {
    ...(r ? { customer_id: r.customer_id } : { branch_id: props.branchId, ...(f.opening ? { opening_balance: toPaisa(f.opening) } : {}) }),
    name: f.name, contact_name: f.contact, phone: f.phone, address: f.address, bill_cycle: f.cycle,
    credit_limit: f.limit.trim() ? toPaisa(f.limit) : null }), props.onSaved);
  return (
    <Modal title={r ? `Edit ${r.name}` : 'New shop'} onClose={props.onClose} wide>
      <form className="form-grid" onSubmit={submit}>
        <label className="field"><span>Shop name *</span><input required autoFocus value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Ali Medical Store" /></label>
        <label className="field"><span>Owner / contact person</span><input value={f.contact} onChange={(e) => set('contact', e.target.value)} /></label>
        <label className="field"><span>Mobile / WhatsApp</span><input value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="03xx xxxxxxx" /></label>
        <label className="field"><span>Address</span><input value={f.address} onChange={(e) => set('address', e.target.value)} /></label>
        <label className="field"><span>Bill</span>
          <select value={f.cycle} onChange={(e) => set('cycle', e.target.value)}>
            <option value="weekly">Weekly (every Monday)</option>
            <option value="monthly">Monthly (on the 1st)</option>
          </select></label>
        <label className="field"><span>Credit limit (Rs)</span><input inputMode="decimal" value={f.limit} onChange={(e) => set('limit', e.target.value)} placeholder="Blank = no limit set" /></label>
        {!r && <label className="field"><span>Old balance they owe (Rs)</span><input inputMode="decimal" value={f.opening} onChange={(e) => set('opening', e.target.value)} /></label>}
        <p className="muted small span-2">On the counter, press “Sell to a shop”: prices start at the wholesale (trade) price and the goods go on this shop’s khata.</p>
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-between span-2">
          {r ? <DeleteButton what={r.name} run={() => props.db.ownerCall('archive_customer', r.customer_id)} onDone={props.onSaved} /> : <span />}
          <span className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save shop</button></span>
        </div>
      </form>
    </Modal>
  );
}

function ShopBills(props: PageProps & { row: ShopRow; onClose: () => void }) {
  const { data, error } = useLoad(() => props.db.ownerCall<Period[]>('shop_bill_periods', props.row.account_id), []);
  const act = useBillActions(props);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ text: ok }); } catch (e) { setMsg({ text: errorText(e), bad: true }); }
  };
  return (
    <Modal title={`${props.row.name} · ${cycleName(props.row.bill_cycle)} bills`} onClose={props.onClose} wide>
      {msg && <div className={msg.bad ? 'form-error' : 'message info'}>{msg.text}</div>}
      <Table rows={data} error={error} empty="No bills yet." cols={[
        { label: 'Period', value: (p) => <>{billPeriod(p.from, p.to)}{p.running && <span className="pill warn pill-gap">Running</span>}</> },
        { label: 'Invoices', value: (p) => p.bills, num: true },
        { label: 'Goods', value: (p) => money(p.goods), num: true },
        { label: 'Balance at end', value: (p) => <strong>{money(p.closing_balance)}</strong>, num: true },
        { label: '', value: (p) => (
          <span className="row-actions">
            <button type="button" className="btn small-btn" onClick={() => void run(() => act.pdf(props.row.account_id, p.from, p.to), 'Bill opened. Choose “Save as PDF” to keep it.')}>PDF</button>
            <button type="button" className="btn small-btn primary" onClick={() => void run(() => act.send(props.row.account_id, p.from, p.to), 'Bill opened in WhatsApp. Attach the PDF and send.')}>WhatsApp</button>
          </span>) },
      ]} />
    </Modal>
  );
}
