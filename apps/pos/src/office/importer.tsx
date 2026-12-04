// Import the pharmacy's whole medicine list from Excel or CSV: choose the file, check which column
// is which (Nuskha guesses), see the first rows and any problems, then import in batches.
// Importing the same file again changes nothing; existing medicines are updated, never duplicated.
import { buildImportRows, chunk, IMPORT_FIELDS, suggestMapping, type ColumnMapping, type ImportField } from '@medflow/core';
import { useState } from 'react';
import { errorText } from '../util.ts';
import { readSpreadsheet } from './sheet.ts';
import { Modal, type PageProps } from './ui.tsx';
import { isStore, W } from '../shop.ts';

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
  const built = data ? buildImportRows(body, mapping, { priceIsPer, ...(isStore() ? { defaultBaseUnit: 'piece' } : {}) }) : null;

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null); setResult(null);
    try {
      const rows = await readSpreadsheet(f);
      if (rows.length < 2) throw new Error('The file has no rows under the header');
      setData(rows);
      setFileName(f.name);
      setMapping(suggestMapping(rows[0]!));
    } catch (err) { setError(errorText(err)); }
  };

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
        for (const [k, x] of withStock.entries()) {
          setProgress(`Adding stock ${k + 1} of ${withStock.length}…`);
          const name = x.r.brand_name.toLowerCase();
          if (!ids.has(name)) for (const p of await props.db.office<P[]>('products', props.branchId, x.r.brand_name)) ids.set(p.brand_name.toLowerCase(), p.id);
          const id = ids.get(name);
          if (!id) { total.errors.push({ row: x.n + 1, error: 'medicine not found after import, stock not added' }); continue; }
          try {
            await props.db.ownerCall('receive_opening_stock', props.branchId, [{ product_id: id, ...x.r.stock }], null);
            total.stocked++;
          } catch (err) { total.errors.push({ row: x.n + 1, error: `stock not added: ${errorText(err)}` }); }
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
    <Modal title={W('Import medicines from Excel', 'Import products from Excel')} onClose={props.onClose} wide>
      {!data && (
        <div className="stack">
          <p className="muted">Choose your medicine list as an Excel (.xlsx) or CSV file. The first row must be the column names. Up to tens of thousands of medicines.</p>
          <label className="dropzone">
            <input type="file" accept=".xlsx,.csv,.txt" onChange={(e) => void pick(e.target.files?.[0])} />
            <span className="dz-icon" aria-hidden>⇪</span>
            <strong>Choose a file</strong>
            <span className="muted small">.xlsx or .csv</span>
          </label>
          <button type="button" className="btn ghost" onClick={downloadTemplate}>Download a sample file</button>
        </div>
      )}
      {data && !result && built && (
        <div className="stack">
          <div className="muted">{fileName} · {body.length} rows</div>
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
          <div className="panel-title">First rows</div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>{W('Medicine', 'Product')}</th><th>{W('Generic', 'Company')}</th><th>Packs</th><th className="num">Price</th><th className="num">Stock</th></tr></thead>
              <tbody>{built.rows.slice(0, 5).map((r, i) => (
                <tr key={i}><td>{r.brand_name}</td><td>{isStore() ? (r.manufacturer ?? '') : (r.generic ?? '')}</td><td>{r.base_unit}{r.units.map((u) => ` · ${u.unit} ${u.factor}`).join('')}</td>
                  <td className="num">{r.retail_price !== undefined ? `Rs ${(r.retail_price / 100).toFixed(2)} / ${r.retail_unit}` : ''}</td>
                  <td className="num">{r.stock ? `${r.stock.qty} ${r.stock.unit}${r.stock.expiry_date ? ` · exp ${r.stock.expiry_date}` : ''}` : ''}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className={built.problems.length ? 'message error' : 'message info'}>
            {built.rows.length} {W('medicines', 'products')} ready{built.problems.length ? ` · ${built.problems.length} rows have problems (they will be skipped): ` + built.problems.slice(0, 3).map((p) => `row ${p.row + 1}: ${p.error}`).join('; ') : ''}
          </div>
          {mapping.brand_name === undefined && <div className="form-error">Choose which column has the {W('medicine', 'product')} name.</div>}
          {error && <div className="form-error">{error}</div>}
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => setData(null)}>Choose another file</button>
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
