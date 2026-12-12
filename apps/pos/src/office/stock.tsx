import { isStore } from '../shop.ts';
import { useState } from 'react';
import { toPaisa } from '../util.ts';
import { ProductDrawer } from './extras.tsx';
import { ImportProducts } from './importer.tsx';
import { csvButton, dateOf, Modal, money, PageHead, Stat, Table, timeOf, useLoad, useSubmit, type Col, type PageProps, Skel } from './ui.tsx';

interface ProductRow { id: string; brand_name: string; strength: string | null; generic: string | null; company: string | null; rack_location: string | null;
                       stock: number; sellable: number; nearest_expiry: string | null; reorder_level: number | null; is_controlled: boolean; rx_required: boolean;
                       packs: string; box_price: number | null; base_unit: string }

export function Products(props: PageProps) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [stockFor, setStockFor] = useState<ProductRow | null>(null);
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [detail, setDetail] = useState<ProductRow | null>(null);
  const [importing, setImporting] = useState(false);
  // The whole list loads once; typing filters it at once on this screen (starts with > word starts with > contains).
  // Only a very big shop (1,000+ products, the list's limit) asks the server for each search.
  const all = useLoad(() => props.db.office<ProductRow[]>('products', props.branchId, ''), []);
  const big = (all.data?.length ?? 0) >= 1000;
  const server = useLoad(() => (big && q.trim() ? props.db.office<ProductRow[]>('products', props.branchId, q.trim()) : Promise.resolve(null)), [q, big]);
  const term = q.trim().toLowerCase();
  const rank = (r: ProductRow) => {
    const name = r.brand_name.toLowerCase();
    const other = `${r.generic ?? ''} ${r.company ?? ''}`.toLowerCase();
    if (name.startsWith(term)) return 0;
    if (name.split(/[^a-z0-9]+/).some((w) => w.startsWith(term))) return 1;
    if (name.includes(term)) return 2;
    if (other.split(/[^a-z0-9]+/).some((w) => w.startsWith(term)) || other.includes(term)) return 3;
    return 9;
  };
  const data = (big && term ? server.data : !term ? all.data
    : all.data?.map((r) => ({ r, k: rank(r) })).filter((x) => x.k < 9).sort((a, b) => a.k - b.k || a.r.brand_name.localeCompare(b.r.brand_name)).map((x) => x.r)) ?? null;
  const error = all.error ?? server.error;
  const reload = () => { all.reload(); server.reload(); };
  const low = (all.data ?? []).filter((r) => r.reorder_level !== null && r.sellable <= r.reorder_level);
  const cols: Col<ProductRow>[] = [
    { label: 'Medicine', value: (r) => <><strong>{r.brand_name}</strong>{r.is_controlled && <span className="tag ctl">Controlled</span>}{r.rx_required && !r.is_controlled && <span className="tag rx">Rx</span>}<div className="muted small">{[r.generic, r.company].filter(Boolean).join(' · ')}</div></>, csv: (r) => r.brand_name },
    { label: 'Packs', value: (r) => r.packs },
    { label: 'In cartons / boxes', value: (r) => cartons(r), csv: (r) => cartons(r) },
    { label: 'Rack', value: (r) => r.rack_location ?? '' },
    { label: 'Price (biggest pack)', value: (r) => money(r.box_price), num: true, csv: (r) => (r.box_price ?? 0) / 100 },
    { label: 'In stock (smallest unit)', value: (r) => <span className={r.reorder_level !== null && r.sellable <= r.reorder_level ? 'bad-text' : ''}>{r.sellable}</span>, num: true, csv: (r) => r.sellable },
    { label: 'Nearest expiry', value: (r) => dateOf(r.nearest_expiry), csv: (r) => r.nearest_expiry },
    { label: '', value: (r) => (
      <div className="row-actions">
        <button type="button" className="btn small-btn" onClick={(e) => { e.stopPropagation(); setEditing(r); }}>Edit</button>
        <button type="button" className="btn small-btn" onClick={(e) => { e.stopPropagation(); setStockFor(r); }}>Add stock</button>
      </div>), csv: () => null },
  ];
  return (
    <>
      <PageHead title="Products & stock" sub="Medicines, pack sizes, prices and what is on the shelf at this branch">
        {csvButton('products', data, cols)}
        <button type="button" className="btn" onClick={() => setImporting(true)}>Import (Excel, paste or photos)</button>
        <button type="button" className="btn primary" onClick={() => setAdding(true)}>+ Add product</button>
      </PageHead>
      <div className="stats">
        <Stat label="Medicines" value={all.data?.length ?? <Skel />} />
        <Stat label="Low stock" value={low.length} tone={low.length ? 'bad' : undefined} sub="at or below reorder level" />
        <Stat label="Out of stock" value={(all.data ?? []).filter((r) => r.sellable <= 0).length} />
      </div>
      <div className="filters"><input placeholder={isStore() ? 'Search product, brand or size' : 'Search medicine or generic'} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Table rows={data} error={error} cols={cols} onRow={setDetail} />
      {importing && <ImportProducts {...props} onClose={() => setImporting(false)} onDone={() => { setImporting(false); reload(); }} />}
      {detail && <ProductDrawer {...props} productId={detail.id} name={detail.brand_name} onClose={() => setDetail(null)} />}
      {adding && <AddMedicine {...props} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
      {editing && <EditProduct {...props} product={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {stockFor && <AddStock {...props} product={stockFor} onClose={() => setStockFor(null)} onSaved={() => { setStockFor(null); reload(); }} />}
    </>
  );
}

/** Stock in its big pack: "12 carton × 24 = 288 piece", or "—" when it has no carton or box. */
function cartons(r: ProductRow): string {
  const parts = (r.packs ?? '').split(' · ').map((x) => { const m = /^(.*?)\s+(\d+)$/.exec(x.trim()); return m ? { name: m[1]!, n: Number(m[2]) } : null; }).filter(Boolean) as Array<{ name: string; n: number }>;
  const big = parts.sort((a, b) => b.n - a.n)[0];
  if (!big || big.n <= 1) return '—';
  const base = (r.packs ?? '').split(' · ')[0]?.trim() || 'item';
  const full = Math.floor(Math.max(r.sellable, 0) / big.n), rest = Math.max(r.sellable, 0) % big.n;
  return `${full} ${big.name.toLowerCase()} × ${big.n}${rest ? ` + ${rest} ${base.toLowerCase()}` : ''} = ${r.sellable} ${base.toLowerCase()}`;
}

function AddMedicine(props: PageProps & { onClose: () => void; onSaved: () => void }) {
  const store = isStore();
  const [f, setF] = useState({ brand_name: '', generic: '', strength: '', manufacturer: '', base_unit: store ? 'piece' : 'tablet', per_strip: '10', strips: '10', per_carton: '', price: '', cost: '', rack: '', reorder: '', rx: false, controlled: false });
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const loose = !store && ['tablet', 'capsule'].includes(f.base_unit);
  const carton = store && Number(f.per_carton) > 1;
  const { busy, error, submit } = useSubmit(async () => {
    const units = store ? (carton ? [{ unit: 'carton', factor: Number(f.per_carton) }] : []) : loose ? [
      ...(Number(f.per_strip) > 1 ? [{ unit: 'strip', factor: Number(f.per_strip) }] : []),
      ...(Number(f.strips) > 1 ? [{ unit: 'box', factor: Number(f.per_strip) * Number(f.strips) }] : []),
    ] : [];
    const retailUnit = loose ? (Number(f.strips) > 1 ? 'box' : Number(f.per_strip) > 1 ? 'strip' : f.base_unit) : f.base_unit;
    const r = await props.db.ownerCall<{ errors: Array<Record<string, unknown>>; error_count: number }>('import_products', [{
      brand_name: f.brand_name.trim(), generic: store ? undefined : f.generic.trim() || undefined, strength: f.strength.trim() || undefined,
      manufacturer: f.manufacturer.trim() || undefined, base_unit: f.base_unit, units, retail_price: toPaisa(f.price) ?? undefined,
      retail_unit: retailUnit, rack: f.rack || undefined, reorder_level: f.reorder ? Number(f.reorder) : undefined,
      rx_required: !store && (f.rx || f.controlled), is_controlled: !store && f.controlled }], null);
    if (r.error_count) { const e = r.errors[0] ?? {}; throw new Error(String(e.error ?? e.message ?? JSON.stringify(e))); }
    const cost = toPaisa(f.cost);
    if (cost != null) {   // purchase price of one smallest unit, saved on the new product
      const hit = (await props.db.office<Array<{ id: string; brand_name: string }>>('products', props.branchId, f.brand_name.trim()))
        .find((p) => p.brand_name.toLowerCase() === f.brand_name.trim().toLowerCase());
      if (hit) await props.db.ownerCall('edit_product_details', hit.id, { cost }, null);
    }
  }, props.onSaved);
  return (
    <Modal title="Add product" onClose={props.onClose} wide>
      <form className="form-grid" onSubmit={submit}>
        <label className="field span-2"><span>Product name *</span><input required autoFocus value={f.brand_name} onChange={(e) => set('brand_name', e.target.value)} placeholder={store ? 'e.g. Colgate Herbal 75g' : 'e.g. Panadol 500mg Tablet'} /></label>
        {!store && <label className="field"><span>Generic / formula</span><input value={f.generic} onChange={(e) => set('generic', e.target.value)} placeholder="Paracetamol" /></label>}
        <label className="field"><span>{store ? 'Size' : 'Strength'}</span><input value={f.strength} onChange={(e) => set('strength', e.target.value)} placeholder={store ? '75g, 200ml, Medium' : '500mg'} /></label>
        <label className="field"><span>{store ? 'Brand / company' : 'Company'}</span><input value={f.manufacturer} onChange={(e) => set('manufacturer', e.target.value)} placeholder={store ? 'Colgate' : 'GSK'} /></label>
        <label className="field"><span>{store ? 'Sold as' : 'Smallest unit'}</span>
          <select value={f.base_unit} onChange={(e) => set('base_unit', e.target.value)}>
            {(store ? ['piece', 'pack', 'bottle', 'tube', 'box', 'carton', 'dozen', 'kg'] : ['tablet', 'capsule', 'bottle', 'tube', 'sachet', 'vial', 'ampoule', 'piece']).map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
        {store && f.base_unit !== 'carton' && <label className="field"><span>{f.base_unit}s in a carton (optional)</span><input inputMode="numeric" value={f.per_carton} onChange={(e) => set('per_carton', e.target.value)} placeholder="e.g. 72" /></label>}
        {loose && <>
          <label className="field"><span>Tablets in a strip</span><input inputMode="numeric" value={f.per_strip} onChange={(e) => set('per_strip', e.target.value)} /></label>
          <label className="field"><span>Strips in a box</span><input inputMode="numeric" value={f.strips} onChange={(e) => set('strips', e.target.value)} /></label>
        </>}
        <label className="field"><span>Selling price of {store ? 'one' : 'the'} {loose ? (Number(f.strips) > 1 ? 'box' : 'strip') : f.base_unit} (Rs)</span><input inputMode="decimal" value={f.price} onChange={(e) => set('price', e.target.value)} /></label>
        <label className="field"><span>Purchase price of one {loose ? (f.base_unit === 'capsule' ? 'capsule' : 'tablet') : f.base_unit} (Rs)</span><input inputMode="decimal" value={f.cost} onChange={(e) => set('cost', e.target.value)} /></label>
        <label className="field"><span>Rack</span><input value={f.rack} onChange={(e) => set('rack', e.target.value)} placeholder="R1-S2" /></label>
        <label className="field"><span>Reorder at ({store ? `${f.base_unit}s` : 'smallest units'})</span><input inputMode="numeric" value={f.reorder} onChange={(e) => set('reorder', e.target.value)} /></label>
        {!store && <label className="check rx-only"><input type="checkbox" checked={f.rx} onChange={(e) => set('rx', e.target.checked)} /> Needs a prescription</label>}
        {!store && <label className="check rx-only"><input type="checkbox" checked={f.controlled} onChange={(e) => set('controlled', e.target.checked)} /> Controlled drug</label>}
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-actions span-2"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>Save product</button></div>
      </form>
    </Modal>
  );
}

interface EditData { id: string; brand_name: string; strength: string | null; rack_location: string | null; reorder_level: number | null;
  rx_required: boolean; is_controlled: boolean; stock: number; base_unit: string | null; base_code?: string | null; generic?: string | null; company?: string | null;
  cost?: number | null; units: Array<{ id: string; name: string; code?: string; factor: number; price: number | null }> }
const PACK_NAMES = ['pack', 'box', 'strip', 'dozen', 'packet', 'bundle'];
/** Current pack sizes of a product: the first bigger unit is the pack, the next one the carton. */
function packOf(d: EditData) {
  const big = d.units.filter((u) => u.factor > 1 && u.code !== 'half_pack').sort((a, b) => a.factor - b.factor);
  const pack = big[0], carton = big[1];
  return { packUnit: pack ? (PACK_NAMES.includes(pack.code ?? '') ? pack.code! : 'pack') : 'pack', packFactor: pack ? String(pack.factor) : '',
           half: d.units.some((u) => u.code === 'half_pack'), carton: pack && carton && carton.factor % pack.factor === 0 ? String(carton.factor / pack.factor) : '' };
}
const SOLD_AS = ['piece', 'pack', 'unit', 'bottle', 'tube', 'box', 'carton', 'dozen', 'kg', 'tablet', 'capsule', 'strip', 'sachet'];

/** Fix a product entered wrong: name, rack, prices, the stock on the shelf, or delete it. */
function EditProduct(props: PageProps & { product: ProductRow; onClose: () => void; onSaved: () => void }) {
  const { data: d, error: loadError } = useLoad(() => props.db.office<EditData>('product_edit', props.product.id, props.branchId), []);
  const [f, setF] = useState<null | { name: string; strength: string; rack: string; reorder: string; rx: boolean; controlled: boolean; stock: string; reason: string; prices: Record<string, string>;
    generic: string; company: string; base: string; packUnit: string; packFactor: string; half: boolean; carton: string; convert: boolean; cost: string }>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  if (d && !f) {
    setF({ name: d.brand_name, strength: d.strength ?? '', rack: d.rack_location ?? '', reorder: d.reorder_level == null ? '' : String(d.reorder_level),
           rx: d.rx_required, controlled: d.is_controlled, stock: String(d.stock), reason: '',
           prices: Object.fromEntries(d.units.map((u) => [u.id, u.price == null ? '' : String(u.price / 100)])),
           generic: d.generic ?? '', company: d.company ?? '', base: d.base_code ?? (d.base_unit ?? 'piece').toLowerCase(),
           ...packOf(d), convert: false, cost: d.cost == null ? '' : String(d.cost / 100) });
  }
  const set = (k: string, v: unknown) => setF((x) => (x ? { ...x, [k]: v } : x));
  const { busy, error, submit } = useSubmit(async () => {
    if (!d || !f) return;
    if (!f.name.trim()) throw new Error('The product needs a name');
    await props.db.ownerCall('update_product', d.id, {
      brand_name: f.name.trim(), strength: f.strength.trim() || null, rack_location: f.rack.trim() || null,
      reorder_level: f.reorder.trim() === '' ? null : Number(f.reorder), rx_required: f.rx || f.controlled, is_controlled: f.controlled }, null);
    const details: Record<string, unknown> = { generic: f.generic, company: f.company };
    if (f.base !== (d.base_code ?? '')) details.base_unit = f.base;
    const cost = f.cost.trim() === '' ? null : toPaisa(f.cost);
    if (cost != null && cost !== d.cost) details.cost = cost;
    await props.db.ownerCall('edit_product_details', d.id, details, null);
    for (const u of d.units) {
      const want = f.prices[u.id]?.trim() ?? '';
      const paisa = want === '' ? null : toPaisa(want);
      if (paisa != null && paisa !== u.price) await props.db.ownerCall('set_price', u.id, 'retail', paisa, 'Edited in Products', null, null);
    }
    const stock = Number(f.stock);
    if (!Number.isInteger(stock) || stock < 0) throw new Error('Stock must be a whole number, 0 or more');
    if (stock !== Number(d.stock)) await props.db.ownerCall('set_product_stock', props.branchId, d.id, stock, f.reason.trim() || 'Corrected in Products', null);
    // Pack sizes last: a conversion turns the prices and stock saved above (per whole pack) into pieces.
    const n = Number(f.packFactor || 0), m = Number(f.carton || 0), was = packOf(d);
    if (f.packFactor && (!Number.isInteger(n) || n < 2)) throw new Error('Pieces in one pack must be 2 or more (leave it blank if it is not sold in packs)');
    if (f.half && n % 2 !== 0) throw new Error('A half pack needs an even number of pieces in the pack');
    if (f.convert || n !== Number(was.packFactor || 0) || (n > 1 && (f.half !== was.half || m !== Number(was.carton || 0) || f.packUnit !== was.packUnit))) {
      await props.db.ownerCall('set_pack_sizes', d.id, { per_pack: n > 1 ? n : null, pack_name: f.packUnit || 'pack', half: n > 1 && f.half,
        per_carton: n > 1 && m > 1 ? m : null, stock_in_packs: f.convert }, null);
    }
  }, props.onSaved);
  const n = Number(f?.packFactor || 0);
  const single = !!d && d.units.length === 1;
  const pk = f?.packUnit || 'pack';
  const [renaming, setRenaming] = useState(false);
  const [cartonOpen, setCartonOpen] = useState(false);
  const del = useSubmit(() => props.db.ownerCall('remove_product', props.product.id, 'Deleted in Products', null), props.onSaved);
  return (
    <Modal title={`Edit · ${props.product.brand_name}`} onClose={props.onClose} wide>
      {!f ? <p className="muted">{loadError ?? 'Loading…'}</p> : (
        <form className="form-grid" onSubmit={submit}>
          <label className="field span-2"><span>Product name *</span><input autoFocus required value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
          <label className="field"><span>{isStore() ? 'Size' : 'Strength'}</span><input value={f.strength} onChange={(e) => set('strength', e.target.value)} placeholder={isStore() ? '75g, 200ml, Medium' : '500mg'} /></label>
          <label className="field"><span>Rack</span><input value={f.rack} onChange={(e) => set('rack', e.target.value)} placeholder="R1-S2" /></label>
          {!isStore() && <label className="field"><span>Generic / formula</span><input value={f.generic} onChange={(e) => set('generic', e.target.value)} /></label>}
          <label className="field"><span>{isStore() ? 'Brand / company' : 'Company'}</span><input value={f.company} onChange={(e) => set('company', e.target.value)} /></label>
          <label className="field"><span>Sold as (one item)</span>
            <select value={f.base} onChange={(e) => set('base', e.target.value)}>{[...new Set([f.base, ...SOLD_AS])].map((u) => <option key={u} value={u}>{u}</option>)}</select></label>
          <fieldset className="pack-sizes span-2">
            <legend>Pack sizes</legend>
            <div className="pack-line">
              <span>1 {pk} =</span>
              <input inputMode="numeric" value={f.packFactor} aria-label={`${f.base}s in one ${pk}`} placeholder="—"
                onChange={(e) => { const v = e.target.value.replace(/[^0-9]/g, ''); setF((x) => (x ? { ...x, packFactor: v, half: x.half && Number(v) % 2 === 0, convert: Number(v) > 1 && x.convert } : x)); }} />
              <span>{f.base}s</span>
              {n < 2 ? <span className="muted small">Leave blank if it is only sold loose.</span>
                : renaming ? <select value={pk} aria-label="Pack name" onChange={(e) => { set('packUnit', e.target.value); setRenaming(false); }}>{PACK_NAMES.map((u) => <option key={u} value={u}>{u}</option>)}</select>
                : <button type="button" className="link-btn small" onClick={() => setRenaming(true)}>Call it box, strip…</button>}
            </div>
            {n > 1 && (
              <div className="pack-extras">
                <label className={`pack-chip${f.half ? ' on' : ''}${n % 2 ? ' off' : ''}`} title={n % 2 ? 'Needs an even number' : undefined}>
                  <input type="checkbox" checked={f.half} disabled={n % 2 !== 0} onChange={(e) => set('half', e.target.checked)} /> Half {pk} too ({n % 2 ? 'needs an even number' : `${n / 2} ${f.base}s`})</label>
                {cartonOpen || Number(f.carton) > 0
                  ? <label className="pack-chip on">1 carton =
                      <input inputMode="numeric" value={f.carton} aria-label={`${pk}s in one carton`} placeholder="6" autoFocus={cartonOpen && !f.carton}
                        onChange={(e) => set('carton', e.target.value.replace(/[^0-9]/g, ''))} /> {pk}s
                      <button type="button" className="row-x" aria-label="No carton" onClick={() => { set('carton', ''); setCartonOpen(false); }}>✕</button></label>
                  : <button type="button" className="pack-chip" onClick={() => setCartonOpen(true)}>+ Carton</button>}
              </div>
            )}
            {single && n > 1 && (
              <div className="pack-convert">
                <span className="small">The stock now ({f.stock || 0}) is counted in:</span>
                <label className="check"><input type="radio" name="convert" checked={!f.convert} onChange={() => set('convert', false)} /> {f.base}s <span className="muted small">— keep it</span></label>
                <label className="check"><input type="radio" name="convert" checked={f.convert} onChange={() => set('convert', true)} /> whole {pk}s
                  <span className="muted small">— becomes {Number(f.stock || 0) * n} {f.base}s</span></label>
              </div>
            )}
            {n > 1 && <p className="muted small">At the counter: {[f.base, f.half && n % 2 === 0 ? `half ${pk} (${n / 2})` : '', `${pk} (${n})`, Number(f.carton) > 1 ? `carton (${n * Number(f.carton)})` : ''].filter(Boolean).join(' · ')}</p>}
          </fieldset>
          <label className="field"><span>Purchase price of one {f.base} (Rs)</span><input inputMode="decimal" value={f.cost} onChange={(e) => set('cost', e.target.value)} /></label>
          {d!.units.map((u) => (
            <label key={u.id} className="field"><span>Selling price of one {u.name}{u.factor > 1 ? ` (${u.factor})` : ''} (Rs)</span>
              <input inputMode="decimal" value={f.prices[u.id] ?? ''} onChange={(e) => set('prices', { ...f.prices, [u.id]: e.target.value })} /></label>
          ))}
          <label className="field"><span>Stock on the shelf now ({d!.base_unit ?? 'smallest unit'})</span>
            <input inputMode="numeric" value={f.stock} onChange={(e) => set('stock', e.target.value.replace(/[^0-9]/g, ''))} /></label>
          <label className="field"><span>Why the stock changed (optional)</span><input value={f.reason} onChange={(e) => set('reason', e.target.value)} placeholder="Entered wrong, broken, counted again…" /></label>
          <label className="field"><span>Reorder at ({d!.base_unit ?? 'smallest unit'})</span><input inputMode="numeric" value={f.reorder} onChange={(e) => set('reorder', e.target.value.replace(/[^0-9]/g, ''))} /></label>
          {!isStore() && <label className="check rx-only"><input type="checkbox" checked={f.rx} onChange={(e) => set('rx', e.target.checked)} /> Needs a prescription</label>}
          {!isStore() && <label className="check rx-only"><input type="checkbox" checked={f.controlled} onChange={(e) => set('controlled', e.target.checked)} /> Controlled drug</label>}
          <p className="muted small span-2">A stock change is saved as a stock correction with its reason (Stock movements), so the history stays true.</p>
          {(error || del.error) && <div className="form-error span-2">{error ?? del.error}</div>}
          <div className="row-between span-2">
            {confirmDelete ? (
              <span className="row-actions"><span className="bad-text small">Delete {props.product.brand_name}? Its stock goes to 0. Old bills keep its name.</span>
                <button type="button" className="btn danger" disabled={del.busy} onClick={() => void del.submit()}>{del.busy ? 'Deleting…' : 'Yes, delete'}</button>
                <button type="button" className="btn ghost" onClick={() => setConfirmDelete(false)}>No</button></span>
            ) : <button type="button" className="btn ghost bad-text" onClick={() => setConfirmDelete(true)}>Delete product</button>}
            <span className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></span>
          </div>
        </form>
      )}
    </Modal>
  );
}

function AddStock(props: PageProps & { product: ProductRow; onClose: () => void; onSaved: () => void }) {
  const { data: units } = useLoad(() => props.db.office<{ code: string; name: string; factor: number }[]>('product_units', props.product.id), []);
  const [f, setF] = useState({ batch: '', expiry: '', qty: '', unit: '', cost: '' });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const unit = f.unit || units?.[0]?.code || props.product.base_unit;
  const { busy, error, submit } = useSubmit(async () => {
    await props.db.ownerCall('receive_opening_stock', props.branchId, [{
      product_id: props.product.id, batch_number: f.batch || null, expiry_date: f.expiry || null, qty: Number(f.qty), unit,
      total_cost: f.cost && toPaisa(f.cost) != null ? toPaisa(f.cost)! * Number(f.qty || 0) : undefined }], null);
    // Also keep it as the product's purchase price (per smallest unit), shown in Edit and on the counter.
    const per = toPaisa(f.cost); const factor = units?.find((u) => u.code === unit)?.factor ?? 1;
    if (per != null && per > 0) await props.db.ownerCall('edit_product_details', props.product.id, { cost: Math.round(per / factor) }, null);
  }, props.onSaved);
  const unitName = units?.find((u) => u.code === unit)?.name.toLowerCase() ?? unit;
  return (
    <Modal title={`Opening stock · ${props.product.brand_name}`} onClose={props.onClose}>
      <p className="muted">Stock already on the shelf when you start with Nuskha. New deliveries go through Purchases.</p>
      <form className="form-grid" onSubmit={submit}>
        <label className="field"><span>Batch no.</span><input autoFocus value={f.batch} placeholder="Optional" onChange={(e) => set('batch', e.target.value)} /></label>
        <label className="field"><span>Expiry</span><input type="date" value={f.expiry} onChange={(e) => set('expiry', e.target.value)} /></label>
        <label className="field"><span>Quantity *</span><input required inputMode="numeric" value={f.qty} onChange={(e) => set('qty', e.target.value)} /></label>
        <label className="field"><span>Unit</span>
          <select value={unit} onChange={(e) => set('unit', e.target.value)}>{(units ?? []).map((u) => <option key={u.code} value={u.code}>{u.name}{u.factor > 1 ? ` (${u.factor})` : ''}</option>)}</select>
        </label>
        <label className="field"><span>Purchase price of one {unitName} (Rs)</span><input inputMode="decimal" value={f.cost} onChange={(e) => set('cost', e.target.value)} /></label>
        <div className="field"><span>Total purchase cost</span><strong>{f.cost && f.qty ? `Rs ${((toPaisa(f.cost) ?? 0) * Number(f.qty) / 100).toLocaleString('en-PK')}` : '—'}</strong></div>
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-actions span-2"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>Add stock</button></div>
      </form>
    </Modal>
  );
}

interface ExpiryRow { brand_name: string; strength: string | null; rack_location: string | null; batch_id: string; batch_number: string; expiry_date: string; qty_base: number;
                      days_left: number; bucket: string; is_blocked: boolean }
const BUCKETS: Array<[string, string, (d: number) => boolean]> = [
  ['expired', 'Expired', (d) => d < 0], ['7', 'Within 7 days', (d) => d >= 0 && d <= 7], ['30', 'Within 30 days', (d) => d >= 0 && d <= 30],
  ['60', 'Within 60 days', (d) => d >= 0 && d <= 60], ['90', 'Within 90 days', (d) => d >= 0 && d <= 90], ['all', 'All batches', () => true],
];

export function Expiry(props: PageProps) {
  const [bucket, setBucket] = useState('90');
  const [adjust, setAdjust] = useState<ExpiryRow | null>(null);
  const { data, error, reload } = useLoad(() => props.db.office<ExpiryRow[]>('expiry', props.branchId), []);
  const test = BUCKETS.find((b) => b[0] === bucket)![2];
  const dated = (data ?? []).filter((r) => r.days_left !== null); // no expiry date = nothing to watch here
  const rows = dated.filter((r) => test(r.days_left));
  return (
    <>
      <PageHead title="Expiry" sub="Batches on the shelf by how soon they expire. Expired and recalled batches are never sold." />
      <div className="tabs">
        {BUCKETS.map(([k, label, fn]) => (
          <button key={k} type="button" className={`tab${bucket === k ? ' on' : ''}`} onClick={() => setBucket(k)}>
            {label} <span className="count">{dated.filter((r) => fn(r.days_left)).length}</span>
          </button>
        ))}
      </div>
      <Table rows={data ? rows : null} error={error} empty="Nothing in this group." cols={[
        { label: 'Medicine', value: (r) => r.brand_name },
        { label: 'Batch', value: (r) => <>{r.batch_number}{r.is_blocked && <span className="tag ctl">Recalled</span>}</> },
        { label: 'Expiry', value: (r) => dateOf(r.expiry_date) },
        { label: 'Days left', value: (r) => <span className={r.days_left < 0 ? 'bad-text' : r.days_left <= 30 ? 'warn-text' : ''}>{r.days_left < 0 ? `expired ${-r.days_left}d ago` : r.days_left}</span>, num: true },
        { label: 'Qty', value: (r) => r.qty_base, num: true },
        { label: 'Rack', value: (r) => r.rack_location ?? '' },
        { label: '', value: (r) => <button type="button" className="btn small-btn" onClick={() => setAdjust(r)}>Write off</button> },
      ]} />
      {adjust && <WriteOff {...props} row={adjust} onClose={() => setAdjust(null)} onSaved={() => { setAdjust(null); reload(); }} />}
    </>
  );
}

function WriteOff(props: PageProps & { row: ExpiryRow; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState(String(props.row.qty_base));
  const [kind, setKind] = useState(props.row.days_left < 0 ? 'expire' : 'dispose');
  const [reason, setReason] = useState(props.row.days_left < 0 ? 'Expired' : '');
  const { busy, error, submit } = useSubmit(() => props.db.ownerCall('write_off_stock', props.branchId, props.row.batch_id, Number(qty), kind, reason, null), props.onSaved);
  return (
    <Modal title={`Write off · ${props.row.brand_name} ${props.row.batch_number}`} onClose={props.onClose}>
      <form className="form-grid" onSubmit={submit}>
        <label className="field"><span>Quantity (smallest unit)</span><input autoFocus inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
        <label className="field"><span>Why</span><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="expire">Expired</option><option value="dispose">Damaged / disposed</option></select></label>
        <label className="field span-2"><span>Note</span><input required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-actions span-2"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn danger" disabled={busy}>Write off</button></div>
      </form>
    </Modal>
  );
}

interface MoveRow { occurred_at: string; brand_name: string; batch_number: string; movement_type: string; qty_base: number; reason: string | null; who: string | null; ref: string | null }

export function Movements(props: PageProps) {
  const [q, setQ] = useState('');
  const { data, error } = useLoad(() => props.db.office<MoveRow[]>('movements', props.branchId, q.trim()), [q]);
  const cols: Col<MoveRow>[] = [
    { label: 'When', value: (r) => timeOf(r.occurred_at), csv: (r) => r.occurred_at },
    { label: 'Medicine', value: (r) => r.brand_name },
    { label: 'Batch', value: (r) => r.batch_number },
    { label: 'Type', value: (r) => r.movement_type.replace('_', ' ') },
    { label: 'Qty', value: (r) => <span className={r.qty_base < 0 ? 'bad-text' : 'good-text'}>{r.qty_base > 0 ? `+${r.qty_base}` : r.qty_base}</span>, num: true, csv: (r) => r.qty_base },
    { label: 'Bill / delivery', value: (r) => r.ref ?? r.reason ?? '' },
    { label: 'By', value: (r) => r.who ?? '' },
  ];
  return (
    <>
      <PageHead title="Stock movements" sub="Every unit in and out: sales, deliveries, returns, adjustments, write-offs">{csvButton('stock-movements', data, cols)}</PageHead>
      <div className="filters"><input placeholder="Search medicine" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Table rows={data} error={error} cols={cols} />
    </>
  );
}
