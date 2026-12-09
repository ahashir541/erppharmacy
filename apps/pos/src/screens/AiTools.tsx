// Nuskha AI at the counter (premium):
//   🎤 Voice — speak the order ("do patte Panadol, ek ORS"); Nuskha fills the bill.
//   📷 Prescription — a photo of the prescription; Nuskha reads it and finds each medicine in stock.
// Nothing goes on the bill until the person at the counter checks the list and presses Add.
// Fixes made by the pharmacist are remembered, so the reader gets better in this pharmacy.
import { useEffect, useRef, useState } from 'react';
import type { AiLine, PosBackend, Product } from '../backend/types.ts';
import { errorText } from '../util.ts';

export interface AiPick { product: Product; unitId: string | null; qty: number }
interface Row { line: AiLine; product: Product | null; unitId: string | null; qty: number; on: boolean; q: string; options: Product[] }

const UNIT_WORDS: Record<string, string[]> = {
  strip: ['strip', 'patta', 'patte'], box: ['box', 'dabba', 'pack'], tablet: ['tablet', 'tab', 'goli', 'golia'],
  bottle: ['bottle', 'shishi', 'syrup', 'syp'], tube: ['tube'], sachet: ['sachet'], capsule: ['capsule', 'cap'],
};
function unitFor(p: Product, unit?: string): string | null {
  const u = (unit ?? '').toLowerCase();
  if (!u) return null;
  for (const [code, words] of Object.entries(UNIT_WORDS)) {
    if (words.includes(u) || code === u) return p.units.find((x) => x.unit === code)?.product_unit_id ?? null;
  }
  return null;
}

/** Picks the stock item that best fits what was read: same strength number and form win. */
function best(line: AiLine, options: Product[]): Product[] {
  const nums = `${line.strength ?? ''} ${line.name}`.match(/\d+(\.\d+)?/g) ?? [];
  const form = `${line.form ?? ''} ${line.unit ?? ''} ${line.name}`.toLowerCase();
  const wantLiquid = /syp|syrup|susp|drop|liquid|bottle|shishi|\d\s*ml\b/.test(form);
  const wantTab = /tab|cap|goli|strip|patta/.test(form) || (!wantLiquid && /\d+\s*mg/.test(`${line.strength ?? ''} ${line.name}`.toLowerCase()));
  const score = (p: Product) => {
    const text = `${p.name} ${p.strength ?? ''} ${p.dosage_form ?? ''}`.toLowerCase();
    const textNums: string[] = text.match(/\d+(\.\d+)?/g) ?? [];
    let s = 0;
    for (const n of nums) if (textNums.includes(n)) s += 3;
    const liquid = /susp|syrup|drop|liquid|\d\s*ml\b/.test(text);
    if (wantLiquid && liquid) s += 2;
    if (wantTab && !liquid) s += 2;
    if (wantTab && liquid) s -= 2;
    if (p.stock_base > 0) s += 1;
    return s;
  };
  return [...options].sort((a, b) => score(b) - score(a));
}

/** Shrinks a photo to a size the reader handles well (long side 1600 px, JPEG). */
export async function photoData(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}
const blobData = (b: Blob) => new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(b); });

/** The two buttons beside the search box. */
/** Nuskha's own number for sales and upgrades (the same as on nuskhapk.vercel.app). */
export const NUSKHA_PHONE = '+92 331 6368566';
const NUSKHA_WA = '923316368566';

const MicIcon = () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>;
const CamIcon = () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="7" width="18" height="13" rx="3" /><circle cx="12" cy="13.5" r="3.5" /><path d="M8 7l2-3h4l2 3" /></svg>;

/** Voice billing and the prescription reader are in Nuskha Pro. Without it: what they do, and how to get them. */
export function UpgradePro(props: { kind: 'voice' | 'rx'; pharmacy: string; onClose: () => void }) {
  const what = props.kind === 'voice' ? 'Voice billing' : 'Prescription reader';
  const text = `Hello Nuskha, I would like Nuskha Pro (Voice billing and Prescription reader) for ${props.pharmacy}.`;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Upgrade to Pro" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="card pro-sheet">
        <button type="button" className="icon-btn pro-x" aria-label="Close" onClick={props.onClose}>×</button>
        <div className="pro-badge">PRO</div>
        <h2>Upgrade to Pro plan for this feature</h2>
        <p className="pro-what"><span className="pro-ico">{props.kind === 'voice' ? <MicIcon /> : <CamIcon />}</span>{what}</p>
        <ul className="pro-list">
          <li><MicIcon /><span><strong>Voice billing</strong> · bolo "do patte Panadol, ek ORS" and the bill fills itself</span></li>
          <li className="rx-only"><CamIcon /><span><strong>Prescription reader</strong> · a photo of the parchi, every medicine found in stock</span></li>
        </ul>
        <p className="muted">Contact Nuskha for these two features: <strong translate="no">{NUSKHA_PHONE}</strong></p>
        <div className="pro-actions">
          <a className="btn pay" href={`https://wa.me/${NUSKHA_WA}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Contact Nuskha on WhatsApp</a>
          <button type="button" className="btn secondary" onClick={props.onClose}>Not now</button>
        </div>
      </div>
    </div>
  );
}

export function AiButtons(props: { backend: PosBackend; pro: boolean; pharmacy: string; onLines: (kind: 'voice' | 'rx', lines: AiLine[], note: string) => void; say: (m: string) => void }) {
  const [upgrade, setUpgrade] = useState<'voice' | 'rx' | null>(null);
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [busy, setBusy] = useState<'voice' | 'rx' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const ask = async (kind: 'voice' | 'rx', payload: Record<string, unknown>) => {
    setBusy(kind);
    try {
      const r = await props.backend.ai<{ lines?: AiLine[]; text?: string; notes?: string; doctor?: string; patient?: string }>(kind, payload);
      const lines = r.result.lines ?? [];
      const note = kind === 'voice' ? (r.result.text ? `“${r.result.text}”` : '') : [r.result.doctor && `Dr ${r.result.doctor}`, r.result.patient, r.result.notes].filter(Boolean).join(' · ');
      if (!lines.length) props.say(kind === 'voice' ? 'Could not understand. Please try again.' : 'No medicine could be read from this prescription.');
      else props.onLines(kind, lines, note);
    } catch (e) {
      // Without Pro, voice has a few free uses a month: when they are used up (or off), offer Pro.
      const code = (e as { code?: string }).code;
      if (kind === 'voice' && !props.pro && (code === 'upgrade' || code === 'limit')) setUpgrade('voice');
      props.say(errorText(e));
    } finally { setBusy(null); }
  };

  const toggleVoice = async () => {
    if (rec) { rec.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRec(null);
        const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
        if (blob.size < 2000) { props.say('The recording was too short. Press Voice, speak, then press Stop.'); return; }
        await ask('voice', { audio: await blobData(blob) });
      };
      r.start();
      setRec(r);
      window.setTimeout(() => { if (r.state === 'recording') r.stop(); }, 20_000);   // at most 20 seconds
    } catch { props.say('No microphone found. Allow Nuskha in Settings → Privacy → Microphone.'); }
  };

  const readPhoto = async (f: File | Blob | null | undefined) => { if (f) await ask('rx', { image: await photoData(f) }); };
  const pickPhoto = () => { if (props.pro) fileRef.current?.click(); else setUpgrade('rx'); };

  // Ctrl+Space: speak · Ctrl+Shift+P or pasting a picture: read a prescription
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.code === 'Space') { e.preventDefault(); void toggleVoice(); }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); pickPhoto(); }
    };
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      if (item && props.pro) { e.preventDefault(); void readPhoto(item.getAsFile()); }
    };
    window.addEventListener('keydown', onKey); window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); };
  });

  return (
    <div className="ai-buttons">
      <button type="button" className={`ai-btn${rec ? ' live' : ''}${busy === 'voice' ? ' busy' : ''}`} disabled={busy !== null}
              onClick={() => void toggleVoice()} title={rec ? 'Stop and fill the bill' : props.pro ? 'Speak the order (Ctrl+Space)' : 'Speak the order (Ctrl+Space) · a few free each month, more with Nuskha Pro'}
              aria-label={rec ? 'Stop recording' : 'Speak the order'}>
        {rec ? <span className="ai-stop" aria-hidden /> : <MicIcon />}
      </button>
      <button type="button" className={`ai-btn rx-only${busy === 'rx' ? ' busy' : ''}${props.pro ? '' : ' locked'}`} disabled={busy !== null || !!rec} onClick={pickPhoto}
              title={props.pro ? 'Scan a prescription (Ctrl+Shift+P, or paste a photo)' : 'Prescription reader · Nuskha Pro'} aria-label="Scan a prescription">
        <CamIcon />
        {!props.pro && <span className="ai-lock" aria-hidden>PRO</span>}
      </button>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void readPhoto(e.target.files?.[0]); e.target.value = ''; }} />
      {upgrade && <UpgradePro kind={upgrade} pharmacy={props.pharmacy} onClose={() => setUpgrade(null)} />}
    </div>
  );
}

/** What Nuskha AI understood, matched to this shop's stock. The counter person checks, fixes and adds. */
export function AiReview(props: { backend: PosBackend; kind: 'voice' | 'rx'; lines: AiLine[]; note: string; onAdd: (picks: AiPick[]) => void; onClose: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [ready, setReady] = useState(false);
  const firstMatch = useRef<Record<number, string | null>>({});

  useEffect(() => {
    let live = true;
    void (async () => {
      const out: Row[] = [];
      for (const [i, line] of props.lines.entries()) {
        const q = [line.name, line.strength].filter(Boolean).join(' ').trim();
        let options: Product[] = [];
        try { options = q ? await props.backend.search(q) : []; } catch { /* leave empty */ }
        if (!options.length && line.name) { try { options = await props.backend.search(line.name); } catch { /* leave empty */ } }
        options = best(line, options);
        const product = options[0] ?? null;
        firstMatch.current[i] = product?.product_id ?? null;
        out.push({ line, product, options: options.slice(0, 6), unitId: product ? unitFor(product, line.unit) : null,
                   qty: Math.max(1, Math.round(Number(line.qty) || 1)), on: !!product && (line.confidence ?? 1) >= 0.5, q });
      }
      if (live) { setRows(out); setReady(true); }
    })();
    return () => { live = false; };
  }, []);

  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const research = async (i: number, q: string) => {
    set(i, { q });
    if (q.trim().length < 2) return;
    try { const options = (await props.backend.search(q.trim())).slice(0, 6); set(i, { options }); } catch { /* keep */ }
  };
  const add = () => {
    const picks = rows.filter((r) => r.on && r.product).map((r) => ({ product: r.product!, unitId: r.unitId, qty: r.qty }));
    // Teach the reader: every line where the pharmacist chose a different product than the first guess.
    const learn = rows.flatMap((r, i) => (r.on && r.product && r.line.read && r.product.product_id !== firstMatch.current[i]
      ? [{ read: r.line.read, product_id: r.product.product_id }] : []));
    const confirmed = rows.flatMap((r) => (props.kind === 'rx' && r.on && r.product && r.line.read ? [{ read: r.line.read, product_id: r.product.product_id }] : []));
    void props.backend.rxLearn([...learn, ...confirmed]).catch(() => {});
    props.onAdd(picks);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="card ai-review">
        <div className="modal-head"><h2>{props.kind === 'voice' ? 'Voice order' : 'Prescription'}</h2><button type="button" className="icon-btn" onClick={props.onClose} aria-label="Close">×</button></div>
        {props.note && <p className="muted small">{props.note}</p>}
        {!ready ? <p className="muted">Finding in stock…</p> : (
          <table className="table ai-table">
            <thead><tr><th /><th>{props.kind === 'rx' ? 'On prescription' : 'Heard'}</th><th>Match in stock</th><th className="num">Qty</th>{props.kind === 'rx' && <th>Dose</th>}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className={(r.line.confidence ?? 1) < 0.5 ? 'unsure' : ''}>
                  <td><input type="checkbox" checked={r.on} disabled={!r.product} onChange={(e) => set(i, { on: e.target.checked })} /></td>
                  <td><b>{r.line.read || r.line.name}</b>{(r.line.confidence ?? 1) < 0.5 && <div className="warn-text small">Unclear, please check</div>}</td>
                  <td>
                    <select value={r.product?.product_id ?? ''} onChange={(e) => { const p = r.options.find((o) => o.product_id === e.target.value) ?? null; set(i, { product: p, on: !!p, unitId: p ? unitFor(p, r.line.unit) : null }); }}>
                      <option value="">— not found —</option>
                      {r.options.map((o) => <option key={o.product_id} value={o.product_id}>{o.name}{o.strength ? ` ${o.strength}` : ''}{o.stock_base <= 0 ? ' (out of stock)' : ''}</option>)}
                    </select>
                    <input className="ai-find" placeholder="Search another medicine" value={r.q} onChange={(e) => void research(i, e.target.value)} />
                  </td>
                  <td className="num"><input className="num" inputMode="numeric" value={r.qty} onChange={(e) => set(i, { qty: Math.max(1, Number(e.target.value) || 1) })} /></td>
                  {props.kind === 'rx' && <td className="small">{[r.line.dose, r.line.days ? `${r.line.days} days` : ''].filter(Boolean).join(' · ')}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted small">Nuskha AI suggests; the pharmacist decides. Check each line, then add to the bill.</p>
        <div className="row-actions">
          <button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!ready || !rows.some((r) => r.on && r.product)} onClick={add}>Add to bill</button>
        </div>
      </div>
    </div>
  );
}
