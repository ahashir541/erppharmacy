// Import the pharmacy's whole medicine list three ways: an Excel or CSV file, cells pasted straight from
// Excel (any version, old .xls too), or photos of boxes, bills or lists read by Nuskha AI. Nuskha finds the
// column names even under a title, guesses which column is which, shows the rows, then imports in batches.
// Importing the same file again changes nothing; existing medicines are updated, never duplicated.
import { buildImportRows, chunk, findHeaderRow, IMPORT_FIELDS, parsePasted, suggestMapping, type ColumnMapping, type ImportField } from '@medflow/core';
import { useState } from 'react';
import { errorText } from '../util.ts';
import { readSpreadsheet } from './sheet.ts';
import { Modal, type PageProps } from './ui.tsx';
import { isStore, W } from '../shop.ts';
import { photoData } from '../screens/AiTools.tsx';

/** What Nuskha AI reads from one photo. */
interface PhotoItem { name?: string; generic?: string; strength?: string; form?: string; company?: string; per_strip?: number | null;
  strips_per_box?: number | null; price?: number | null; price_per?: string; qty?: number | null; qty_unit?: string; batch?: string; expiry?: string; cost?: number | null }
const PHOTO_HEAD = ['Medicine name', 'Generic', 'Strength', 'Form', 'Company', 'Tablets per strip', 'Strips per box', 'Selling price', 'Quantity', 'Quantity unit', 'Batch', 'Expiry', 'Cost price'];
const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
/** "2027-03" → "03/2027" (Nuskha reads month/year); everything else as read. */
const expiryText = (e: unknown) => { const m = /^(\d{4})-(\d{1,2})$/.exec(txt(e)); return m ? `${m[2]}/${m[1]}` : txt(e); };
function photoRows(items: PhotoItem[]): string[][] {
  return [PHOTO_HEAD, ...items.filter((i) => txt(i.name)).map((i) => [txt(i.name), txt(i.generic), txt(i.strength), txt(i.form), txt(i.company),
    txt(i.per_strip), txt(i.strips_per_box), txt(i.price), txt(i.qty), txt(i.qty_unit), txt(i.batch), expiryText(i.expiry), txt(i.cost)])];
}

// The columns most lists have, shown first; everything else is under "More columns".
const MAIN: ImportField[] = ['brand_name', 'retail_price', 'stock_qty', 'manufacturer', 'barcode', 'category'];
// Medicine-only columns, hidden for a general store.
const PHARMACY_ONLY: ImportField[] = ['generic', 'strength', 'dosage_form', 'units_per_strip', 'strips_per_box', 'is_controlled', 'rx_required'];

const LABEL: Record<ImportField, string> = {
  brand_name: 'Medicine name *', brand_name_ur: 'Name in Urdu', generic: 'Generic / formula', strength: 'Strength', dosage_form: 'Form',
  manufacturer: 'Company', category: 'Category', barcode: 'Barcode', base_unit: 'Smallest unit', units_per_strip: 'Tablets per strip',
  strips_per_box: 'Strips per box', retail_price: 'Selling price', rack: 'Rack', reorder_level: 'Reorder level', min_stock: 'Min stock',
  max_stock: 'Max stock', is_controlled: 'Controlled (yes/no)', rx_required: 'Needs prescription (yes/no)',
  stock_qty: 'Quantity in stock', stock_unit: 'Quantity is in (box / strip / tablet)', batch_number: 'Batch no.', expiry_date: 'Expiry', unit_cost: 'Cost price (per quantity unit)',
};

const TEMPLATE = 'Medicine name,Generic,Strength,Company,Barcode,Smallest unit,Tablets per strip,Strips per box,Selling price,Price per,Rack,Reorder level,Controlled,Prescription,Quantity,Quantity unit,Batch,Expiry,Cost price\r\n'
  + 'Panadol 500mg Tablet,Paracetamol,500mg,Haleon,8961000000001,tablet,10,20,380,box,R1-S1,50,no,no,12,box,PD2401,2027-06-30,330\r\n'
  + 'Calpol Syrup 120mg/5ml,Paracetamol,120mg/5ml,Haleon,8961000000002,bottle,,,145,bottle,R2-S3,5,no,no,20,bottle,CP118,03/2027,125\r\n';

export function ImportProducts(props: PageProps & { onClose: () => void; onDone: () => void }) {
  const [data, setData] = useState<string[][] | null>(null);
  const [source, setSource] = useState<'file' | 'paste' | 'photo'>('file');
  const [way, setWay] = useState<'choose' | 'paste' | 'photo'>('choose');
  const [pasted, setPasted] = useState('');
  const [skipped, setSkipped] = useState(0);
  const [fileName, setFileName] = useState('');
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [priceIsPer, setPriceIsPer] = useState<'base' | 'strip' | 'box'>(isStore() ? 'base' : 'box');
  const label = (f: ImportField) => (f === 'brand_name' ? W('Medicine name *', 'Product name *') : f === 'stock_unit' ? W('Quantity is in (box / strip / tablet)', 'Quantity is in (piece / box)') : LABEL[f]);
  const fields = IMPORT_FIELDS.filter((f) => f !== 'brand_name_ur' && !(isStore() && PHARMACY_ONLY.includes(f)));
  const mainFields = fields.filter((f) => MAIN.includes(f));
  const moreFields = fields.filter((f) => !MAIN.includes(f));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState<{ created: number; updated: number; unchanged: number; stocked: number; errors: Array<{ row: number; error: string }> } | null>(null);

  const headers = data?.[0] ?? [];
  const body = data?.slice(1) ?? [];
  const built = data ? buildImportRows(body, mapping, { priceIsPer, bigPack: /carton/i.test(headers[mapping.strips_per_box ?? -1] ?? '') ? 'carton' : 'box', ...(isStore() ? { defaultBaseUnit: 'piece' } : {}) }) : null;

  /** Rows from any source: the column names may sit under a title, Nuskha finds them. */
  const load = (all: string[][], name: string, from: 'file' | 'paste' | 'photo') => {
    const h = findHeaderRow(all);
    const rows = all.slice(h);
    if (rows.length < 2) throw new Error('There are no rows under the column names');
    setData(rows); setSkipped(h); setFileName(name); setSource(from); setMapping(suggestMapping(rows[0]!));
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null); setResult(null);
    try { load(await readSpreadsheet(f), f.name, 'file'); } catch (err) { setError(errorText(err)); }
  };
  const usePasted = () => {
    setError(null);
    try {
      const rows = parsePasted(pasted);
      if (rows.length < 2) throw new Error('Copy the column names too, and at least one row: select them in Excel, press Ctrl+C, then paste here.');
      load(rows, 'Pasted from Excel', 'paste');
    } catch (err) { setError(errorText(err)); }
  };
  const readPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null); setBusy(true);
    const items: PhotoItem[] = []; const per: string[] = []; const notes: string[] = [];
    try {
      for (const [n, f] of [...files].entries()) {
        setProgress(`Reading photo ${n + 1} of ${files.length}…`);
        try {
          const r = await props.db.ai<{ items?: PhotoItem[]; notes?: string }>('stock', { image: await photoData(f) });
          for (const it of r.result.items ?? []) { items.push(it); if (it.price_per) per.push(it.price_per); }
          if (r.result.notes) notes.push(r.result.notes);
        } catch (err) {
          if (n === 0) throw err;   // the first photo failing (no internet, no Pro) stops; later ones are skipped
          notes.push(`photo ${n + 1}: ${errorText(err)}`);
        }
      }
      if (!items.length) throw new Error(`No medicine could be read from ${files.length === 1 ? 'this photo' : 'these photos'}. Take it closer, in good light, with the text straight.`);
      const top = ['box', 'strip', 'unit'].map((k) => [k, per.filter((x) => x === k).length] as const).sort((a, b) => b[1] - a[1])[0];
      if (top && top[1] > 0) setPriceIsPer(top[0] === 'unit' ? 'base' : (top[0] as 'box' | 'strip'));
      load(photoRows(items), `${files.length} photo${files.length === 1 ? '' : 's'}${notes.length ? ` · ${notes.slice(0, 2).join(' · ')}` : ''}`, 'photo');
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); setProgress(''); }
  };
  const dropRow = (i: number) => setData((d) => (d ? [d[0]!, ...d.slice(1).filter((_, k) => k !== i)] : d));

  const run = async () => {
    if (!built) return;
    setBusy(true); setError(null);
    const total = { created: 0, updated: 0, unchanged: 0, stocked: 0, errors: [...built.problems] };
    try {
      const parts = chunk(built.rows, 1000);
      for (const [i, part] of parts.entries()) {
        setProgress(`Importing ${Math.min((i + 1) * 1000, built.rows.length)} of ${built.rows.length}…`);
        const r = await props.db.ownerCall<{ created: number; updated: number; unchanged?: number; errors: Array<Record<string, unknown>> }>('import_products', part, null);
        total.created += Number(r.created ?? 0);
        total.updated += Number(r.updated ?? 0);
        total.unchanged += Number(r.unchanged ?? 0);
        for (const e of r.errors ?? []) total.errors.push({ row: Number(e.row ?? 0) + i * 1000, error: String(e.error ?? e.message ?? JSON.stringify(e)) });
      }
      // Opening stock for the rows that had a quantity: find each medicine, then add its batch.
      const withStock = built.rows.map((r, n) => ({ r, n })).filter((x) => x.r.stock);
      if (withStock.length) {
        setProgress('Adding stock…');
        type P = { id: string; brand_name: string };
        const ids = new Map<string, string>();
        for (const p of await props.db.office<P[]>('products', props.branchId, '')) ids.set(p.brand_name.toLowerCase(), p.id);
        const ready: Array<{ n: number; line: Record<string, unknown> }> = [];
        for (const [k, x] of withStock.entries()) {
          if (k % 50 === 0) setProgress(`Finding medicines ${k + 1} of ${withStock.length}…`);
          const name = x.r.brand_name.toLowerCase();
          if (!ids.has(name)) for (const p of await props.db.office<P[]>('products', props.branchId, x.r.brand_name)) ids.set(p.brand_name.toLowerCase(), p.id);
          const id = ids.get(name);
          if (!id) { total.errors.push({ row: x.n + 1, error: 'medicine not found after import, stock not added' }); continue; }
          ready.push({ n: x.n, line: { product_id: id, ...x.r.stock } });
        }
        // Many at a time; if a group fails, its rows go one by one so only the bad row is left out.
        for (const [g, group] of chunk(ready, 100).entries()) {
          setProgress(`Adding stock ${Math.min((g + 1) * 100, ready.length)} of ${ready.length}…`);
          try {
            await props.db.ownerCall('receive_opening_stock', props.branchId, group.map((x) => x.line), null);
            total.stocked += group.length;
          } catch {
            for (const x of group) {
              try { await props.db.ownerCall('receive_opening_stock', props.branchId, [x.line], null); total.stocked++; }
              catch (err) { total.errors.push({ row: x.n + 1, error: `stock not added: ${errorText(err)}` }); }
            }
          }
        }
      }
      setResult(total);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); setProgress(''); }
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob(['﻿' + TEMPLATE], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'medflow-medicines-template.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  const mapField = (f: ImportField) => (
    <label key={f} className="field">
      <span>{label(f)}</span>
      <select value={mapping[f] ?? ''} onChange={(e) => setMapping((m) => { const n = { ...m }; if (e.target.value === '') delete n[f]; else n[f] = Number(e.target.value); return n; })}>
        <option value="">— not in file —</option>
        {headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
      </select>
    </label>
  );

  return (
    <Modal title={W('Import medicines', 'Import products')} onClose={props.onClose} wide>
      {!data && way === 'choose' && (
        <div className="stack">
          <p className="muted">Bring in your whole list at once. Nuskha finds the column names itself, even under a title or your supplier's address.</p>
          <div className="import-ways">
            <label className="import-way">
              <input type="file" accept=".xlsx,.csv,.txt" onChange={(e) => void pick(e.target.files?.[0])} />
              <span className="iw-icon" aria-hidden>⇪</span>
              <strong>Excel or CSV file</strong>
              <span className="muted small">.xlsx or .csv, up to tens of thousands of rows</span>
            </label>
            <button type="button" className="import-way" onClick={() => { setError(null); setWay('paste'); }}>
              <span className="iw-icon" aria-hidden>⎘</span>
              <strong>Paste from Excel</strong>
              <span className="muted small">Select the cells, Ctrl+C, paste. Works with any Excel, old .xls too</span>
            </button>
            <label className={`import-way${busy ? ' busy' : ''}`}>
              <input type="file" accept="image/*" multiple capture="environment" disabled={busy} onChange={(e) => { void readPhotos(e.target.files); e.target.value = ''; }} />
              <span className="iw-icon" aria-hidden>
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="18" height="13" rx="3" /><circle cx="12" cy="13.5" r="3.5" /><path d="M8 7l2-3h4l2 3" /></svg>
              </span>
              <strong>{busy ? progress || 'Reading…' : 'From photos'}</strong>
              <span className="muted small">Medicine boxes, a supplier's bill or a stock list. Nuskha AI reads them (Pro)</span>
            </label>
          </div>
          <button type="button" className="btn ghost" onClick={downloadTemplate}>Download a sample file</button>
        </div>
      )}
      {!data && way === 'paste' && (
        <div className="stack">
          <p className="muted">In Excel, select your list <strong>with the column names</strong>, press <kbd>Ctrl</kbd>+<kbd>C</kbd>, then click below and press <kbd>Ctrl</kbd>+<kbd>V</kbd>.</p>
          <textarea className="paste-box" autoFocus rows={10} value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={'Medicine name\tPrice\tQuantity\nPanadol 500mg Tablet\t380\t12'} />
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => { setWay('choose'); setError(null); }}>Back</button>
            <button type="button" className="btn primary" disabled={!pasted.trim()} onClick={usePasted}>Next</button>
          </div>
        </div>
      )}
      {data && !result && built && (
        <div className="stack">
          <div className="muted">{fileName} · {body.length} rows{skipped ? ` · the column names were on row ${skipped + 1}, the lines above were skipped` : ''}</div>
          {source === 'photo' && <div className="message info">Check each line against the photo. Remove anything wrong with ×; prices and stock can also be fixed later.</div>}
          <div className="panel-title">Which column is which?</div>
          <p className="muted small">Only the name is needed. Price, stock, expiry and the rest are optional and can be added later.</p>
          <div className="mapping">
            {mainFields.map((f) => mapField(f))}
            <label className="field"><span>The price is for one…</span>
              <select value={priceIsPer} onChange={(e) => setPriceIsPer(e.target.value as 'base' | 'strip' | 'box')}>
                {isStore() ? <><option value="base">piece (one item)</option><option value="box">box / carton</option></>
                  : <><option value="box">box</option><option value="strip">strip</option><option value="base">tablet / bottle (smallest unit)</option></>}
              </select>
            </label>
          </div>
          <details className="more-cols" open={moreFields.some((f) => mapping[f] !== undefined)}>
            <summary>More columns ({moreFields.filter((f) => mapping[f] !== undefined).length} found in your file)</summary>
            <div className="mapping">{moreFields.map((f) => mapField(f))}</div>
          </details>
          <div className="panel-title">{source === 'photo' ? 'What Nuskha read' : 'First rows'}</div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>{W('Medicine', 'Product')}</th><th>{W('Generic', 'Company')}</th><th>Packs</th><th className="num">Price</th><th className="num">Stock</th>{source === 'photo' && <th aria-label="Remove" />}</tr></thead>
              <tbody>{built.rows.slice(0, source === 'photo' ? 300 : 5).map((r, i) => (
                <tr key={i}><td>{r.brand_name}</td><td>{isStore() ? (r.manufacturer ?? '') : (r.generic ?? '')}</td><td>{r.base_unit}{r.units.map((u) => ` · ${u.unit} ${u.factor}`).join('')}</td>
                  <td className="num">{r.retail_price !== undefined ? `Rs ${(r.retail_price / 100).toFixed(2)} / ${r.retail_unit}` : ''}</td>
                  <td className="num">{r.stock ? `${r.stock.qty} ${r.stock.unit}${r.stock.expiry_date ? ` · exp ${r.stock.expiry_date}` : ''}` : ''}</td>
                  {source === 'photo' && <td><button type="button" className="icon-btn" aria-label={`Remove ${r.brand_name}`} onClick={() => dropRow(body.findIndex((b) => b[mapping.brand_name ?? 0] === r.brand_name))}>×</button></td>}</tr>
              ))}</tbody>
            </table>
          </div>
          <div className={built.problems.length ? 'message error' : 'message info'}>
            {built.rows.length} {W('medicines', 'products')} ready{built.problems.length ? ` · ${built.problems.length} rows have problems (they will be skipped): ` + built.problems.slice(0, 3).map((p) => `row ${p.row + 1}: ${p.error}`).join('; ') : ''}
          </div>
          {mapping.brand_name === undefined && <div className="form-error">Choose which column has the {W('medicine', 'product')} name.</div>}
          {error && <div className="form-error">{error}</div>}
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => { setData(null); setWay('choose'); }}>Start again</button>
            <button type="button" className="btn primary" disabled={busy || !built.rows.length || mapping.brand_name === undefined} onClick={() => void run()}>
              {busy ? progress || 'Importing…' : `Import ${built.rows.length} ${W('medicines', 'products')}`}
            </button>
          </div>
        </div>
      )}
      {result && (
        <div className="stack">
          <div className="stats">
            <div className="stat good"><div className="stat-label">New medicines</div><div className="stat-value">{result.created}</div></div>
            <div className="stat"><div className="stat-label">Updated</div><div className="stat-value">{result.updated}</div></div>
            <div className="stat"><div className="stat-label">Stock added</div><div className="stat-value">{result.stocked}</div></div>
            <div className={`stat${result.errors.length ? ' bad' : ''}`}><div className="stat-label">Rows with problems</div><div className="stat-value">{result.errors.length}</div></div>
          </div>
          {result.errors.length > 0 && (
            <div className="table-wrap"><table className="table"><thead><tr><th className="num">Row</th><th>Problem</th></tr></thead>
              <tbody>{result.errors.slice(0, 200).map((e, i) => <tr key={i}><td className="num">{e.row + 1}</td><td>{e.error}</td></tr>)}</tbody></table></div>
          )}
          <p className="muted small">{result.stocked ? 'Stock is on the shelf in Nuskha. New deliveries go through Purchases.' : 'Next: add stock with "Add stock" on each medicine, or put Quantity, Batch and Expiry columns in the file.'}</p>
          <div className="row-actions"><button type="button" className="btn primary" onClick={props.onDone}>Done</button></div>
        </div>
      )}
      {!data && error && <div className="form-error">{error}</div>}
    </Modal>
  );
}
