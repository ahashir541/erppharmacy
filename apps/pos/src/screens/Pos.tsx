import type { PaymentMethod, ReceiptData } from '@medflow/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppProps, Session } from '../App.tsx';
import { PosError, type AiLine, type CustomerHit, type HeldBill, type Product } from '../backend/types.ts';
import { APPROVAL_KEY, emptyCart, priceCart, salePayload, settle, unitOf, type CartLine, type CartState } from '../cart.ts';
import { errorText, isDemo, rs, rsShort, shortDate, toPaisa, uuid } from '../util.ts';
import { ApprovalDialog, HeldDialog, PrescriptionDialog, ReceiptDialog, receiptData, type PrescriptionInfo } from './Dialogs.tsx';
import { ReturnDialog } from './ReturnDialog.tsx';
import { CloseShift } from './Shift.tsx';
import { AiButtons, AiReview, type AiPick } from './AiTools.tsx';
import { W } from '../shop.ts';
import { ModeSwitch } from '../modeswitch.tsx';
import { WindowControls } from '../winframe.tsx';
import { PhotoButton } from '../photo.tsx';
import { ReceiveDelivery } from '../office/purchases.tsx';
import type { PageProps } from '../office/ui.tsx';

const ONLINE: PaymentMethod[] = ['jazzcash', 'easypaisa', 'bank_transfer'];
const METHODS: Array<{ id: PaymentMethod; key: 'sale.cash' | 'sale.card' | 'sale.jazzcash' | 'sale.easypaisa' | 'pos.bank_transfer' }> = [
  { id: 'cash', key: 'sale.cash' }, { id: 'bank_transfer', key: 'pos.bank_transfer' }, { id: 'easypaisa', key: 'sale.easypaisa' },
  { id: 'jazzcash', key: 'sale.jazzcash' }, { id: 'card', key: 'sale.card' },
];

/** Whole days from today to an expiry date (negative = already expired). */
const daysTo = (date: string | null | undefined) => {
  if (!date) return null;
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00`);
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - t0.getTime()) / 86_400_000);
};
/** Expiry signal: red within 7 days, amber within 30, otherwise plain. */
const expiryTone = (date: string | null | undefined) => {
  const n = daysTo(date);
  return n === null ? '' : n <= 7 ? ' exp-red' : n <= 30 ? ' exp-amber' : '';
};

interface Toast { id: number; text: string; tone: 'ok' | 'warn'; undo?: (() => void) | undefined }

type Dialog =
  | { kind: 'approval'; permission: string; amount: number | null }
  | { kind: 'prescription' }
  | { kind: 'held'; bills: HeldBill[] }
  | { kind: 'receipt'; data: ReceiptData }
  | { kind: 'close_shift' }
  | { kind: 'return' }
  | { kind: 'keys' }
  | { kind: 'ai'; ai: 'voice' | 'rx'; lines: AiLine[]; note: string }
  | null;

/** The cart as stored in a held bill (enough to rebuild it; stock and prices are read again on resume). */
interface HeldCart { lines: Array<{ product: Product; unitId: string; qty: number; discountPct: number; priceOverride: number | null }>;
                     billDiscount: number; customer: CustomerHit | null; note: string }

export function Pos(props: AppProps & { session: Session; onSignOut: () => void; onToggleLang: () => void; onBackOffice?: (() => void) | undefined; perms?: string[] | null }) {
  const { t, ctx, backend, session, lang } = props;
  // The open bill survives a screen error or a reload (same window, same person).
  const cartKey = `nuskha.cart.${props.session.staff.id || 'owner'}`;
  const [cart, setCart] = useState<CartState>(() => {
    try { const c = JSON.parse(sessionStorage.getItem(cartKey) ?? 'null') as CartState | null; return c && Array.isArray(c.lines) ? { ...emptyCart(), ...c } : emptyCart(); } catch { return emptyCart(); }
  });
  useEffect(() => {
    try { if (cart.lines.length || cart.customer) sessionStorage.setItem(cartKey, JSON.stringify(cart)); else sessionStorage.removeItem(cartKey); } catch { /* storage full */ }
  }, [cart, cartKey]);
  const [selected, setSelected] = useState(0);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [active, setActive] = useState(0);
  const [searched, setSearched] = useState('');
  const [custQuery, setCustQuery] = useState('');
  const [custResults, setCustResults] = useState<CustomerHit[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null);
  // "Add to demand": something is running low; put it on the supplier's open demand from the counter.
  const [demandFor, setDemandFor] = useState<CartLine | null>(null);
  // Wholesale: selling to a shop we supply, and receiving a delivery from the counter.
  const [shopPick, setShopPick] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const canReceive = props.session.staff.kind === 'owner' || (props.perms ?? []).includes('purchases.receive');
  const [whole, setWhole] = useState<Record<string, number | null>>({});
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info'; demand?: Product } | null>(null);
  const [busy, setBusy] = useState(false);
  const [approvals, setApprovals] = useState<Record<string, string>>({});
  const [prescription, setPrescription] = useState<PrescriptionInfo | null>(null);
  const [nextSeq, setNextSeq] = useState(ctx.next_invoice_seq);
  const [returnSeq, setReturnSeq] = useState(ctx.next_return_seq);
  const [billDiscountText, setBillDiscountText] = useState('');
  const [cashText, setCashText] = useState('');
  const [discMode, setDiscMode] = useState<'rs' | 'pct'>('rs');
  const [heldCount, setHeldCount] = useState(0);
  const refreshHeld = () => { backend.heldBills().then((b) => setHeldCount(b.length)).catch(() => {}); };
  useEffect(refreshHeld, []);
  const [toast, setToast] = useState<Toast | null>(null);
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const searchRef = useRef<HTMLInputElement>(null);
  const custRef = useRef<HTMLInputElement>(null);
  const billDiscRef = useRef<HTMLInputElement>(null);
  const cashRef = useRef<HTMLInputElement>(null);
  const rowInputs = useRef(new Map<string, HTMLInputElement>());
  const saleId = useRef(uuid());

  // The shop's discount on every product (Settings), as the start of each new line.
  const baseDisc = Math.max(0, Math.min(100, Number(ctx.settings.default_discount_pct ?? 0) || 0));
  const priced = useMemo(() => priceCart(cart, ctx.settings.rounding_step), [cart, ctx.settings.rounding_step]);
  const grand = priced.bill?.grandTotal ?? 0;
  const settlement = useMemo(() => {
    try { return grand > 0 ? settle(cart, grand) : null; } catch { return null; }
  }, [cart, grand]);

  const say = (text: string, tone: 'error' | 'info' = 'error') => setMessage({ text, tone });
  // Feedback that does not get in the way: a short note at the bottom, with Undo where it helps.
  const notify = (text: string, tone: Toast['tone'] = 'ok', undo?: () => void) => {
    window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), text, tone, undo });
    toastTimer.current = window.setTimeout(() => setToast(null), undo ? 7000 : tone === 'warn' ? 6000 : 2200);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  // Focus moves at once (a barcode scanner types faster than a timer fires), and again after React
  // has re-drawn, in case the search box was re-rendered.
  const focusSearch = () => { searchRef.current?.focus(); window.setTimeout(() => searchRef.current?.focus(), 0); };
  useEffect(() => { focusSearch(); }, []);

  // ---- Search ----
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults([]); setSearched(''); return; }
    const timer = window.setTimeout(async () => {
      try {
        const r = await backend.search(q);
        setResults(r);
        setActive(0);
        setSearched(q);
        // A full barcode scan adds the item at once.
        if (r.length === 1 && r[0]!.barcode_unit_id && /^\d{8,14}$/.test(q)) {
          await addProduct(r[0]!, r[0]!.barcode_unit_id);
        }
      } catch (err) { say(errorText(err)); }
    }, /^\d{8,14}$/.test(q) ? 0 : 140);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Purchase price per smallest unit, shown to the owner and managers next to each item (never on the bill).
  const seeCost = props.session.staff.kind === 'owner' || props.session.staff.roles.some((r) => /manager/i.test(r));
  const [costs, setCosts] = useState<Record<string, number | null>>({});
  const addProduct = useCallback(async (p: Product, unitId?: string | null) => {
    if (seeCost && !(p.product_id in costs)) void backend.productCost(p.product_id).then((c) => setCosts((m) => ({ ...m, [p.product_id]: c ?? null }))).catch(() => {});
    setMessage(null);
    // Clear the search at once: the next scan may already be arriving while batches load.
    setQuery('');
    setResults([]);
    focusSearch();
    if (p.stock_base <= 0) { setMessage({ text: `${p.name}: ${t('pos.out_of_stock')}`, tone: 'error', demand: p }); return; }
    const batches = await backend.batches(p.product_id);
    const preferred = unitId ?? p.units.find((u) => u.unit === 'strip')?.product_unit_id
      ?? [...p.units].sort((a, b) => a.factor - b.factor)[0]!.product_unit_id;
    const key = uuid();
    setCart((c) => {
      const existing = c.lines.findIndex((l) => l.product.product_id === p.product_id && l.unitId === preferred);
      if (existing >= 0) {
        const lines = c.lines.map((l, i) => (i === existing ? { ...l, qty: l.qty + 1, batches } : l));
        setSelected(existing);
        setFlashKey(c.lines[existing]!.key);
        return { ...c, lines };
      }
      setSelected(c.lines.length);
      setFlashKey(key);
      const line: CartLine = { key, product: p, unitId: preferred, qty: 1, batches, priceOverride: null, discountPct: baseDisc };
      return { ...c, lines: [...c.lines, line] };
    });
    const name = lang === 'ur' && p.name_ur ? p.name_ur : p.name;
    const soon = daysTo(p.nearest_expiry);
    if (soon !== null && soon >= 0 && soon <= 7) notify(soon === 0 ? t('pos.expires_today', { name }) : t('pos.expires_soon', { name, n: soon }), 'warn');
    else notify(`✓ ${t('pos.added', { name })}`);
  }, [backend, t, lang]);

  // Nuskha AI: many lines at once (voice or prescription), after the counter person checked them.
  const addMany = async (picks: AiPick[]) => {
    for (const pk of picks) {
      if (pk.product.stock_base <= 0) { say(`${pk.product.name}: ${t('pos.out_of_stock')}`); continue; }
      const batches = await backend.batches(pk.product.product_id);
      const unitId = pk.unitId ?? pk.product.units.find((u) => u.unit === 'strip')?.product_unit_id
        ?? [...pk.product.units].sort((a, b) => a.factor - b.factor)[0]!.product_unit_id;
      setCart((c) => {
        const at = c.lines.findIndex((l) => l.product.product_id === pk.product.product_id && l.unitId === unitId);
        if (at >= 0) return { ...c, lines: c.lines.map((l, i) => (i === at ? { ...l, qty: l.qty + pk.qty, batches } : l)) };
        return { ...c, lines: [...c.lines, { key: uuid(), product: pk.product, unitId, qty: pk.qty, batches, priceOverride: null, discountPct: baseDisc }] };
      });
    }
    focusSearch();
  };

  // A shop's bill starts at the wholesale (trade) price; a price typed on the line stays as typed.
  const isShop = cart.customer?.is_shop === true;
  useEffect(() => {
    if (!isShop) return;
    const need = [...new Set(cart.lines.filter((l) => l.priceOverride === null && !(l.unitId in whole)).map((l) => l.unitId))];
    for (const u of need) {
      setWhole((m) => ({ ...m, [u]: null }));
      void backend.wholesalePrice(u).then((v) => setWhole((m) => ({ ...m, [u]: v ?? null }))).catch(() => {});
    }
    if (cart.lines.some((l) => l.priceOverride === null && whole[l.unitId] != null)) {
      setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.priceOverride === null && whole[l.unitId] != null ? { ...l, priceOverride: whole[l.unitId]! } : l)) }));
    }
  }, [isShop, cart.lines, whole]);
  const pickShop = (c: CustomerHit) => {
    setCart((s) => ({ ...s, customer: c, lines: s.lines.map((l) => ({ ...l, priceOverride: null })) }));
    setShopPick(false);
    notify(`Selling to ${c.name} at wholesale prices`);
    focusSearch();
  };
  const clearCustomer = () => setCart((c) => ({ ...c, customer: null, lines: c.customer?.is_shop ? c.lines.map((l) => ({ ...l, priceOverride: null })) : c.lines }));
  const pageProps: PageProps = useMemo(() => ({ db: backend as unknown as PageProps['db'], branchId: ctx.branch.id, today: ctx.today, go: () => {} }), [backend, ctx]);
  const updateLine = (i: number, patch: Partial<CartLine>) => setCart((c) => ({ ...c, lines: c.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const removeLine = (i: number) => {
    const before = cart;
    const gone = cart.lines[i];
    setCart((c) => ({ ...c, lines: c.lines.filter((_, j) => j !== i) }));
    setSelected((s) => Math.max(0, Math.min(s, cart.lines.length - 2)));
    if (gone) notify(t('pos.removed', { name: gone.product.name }), 'ok', () => { setCart(before); setToast(null); focusSearch(); });
  };

  // ---- Customer ----
  useEffect(() => {
    const q = custQuery.trim();
    if (q.length < 2) { setCustResults([]); return; }
    const timer = window.setTimeout(() => { backend.customers(q).then(setCustResults).catch((err) => say(errorText(err))); }, 150);
    return () => window.clearTimeout(timer);
  }, [custQuery]);

  const resetSale = () => {
    setCart(emptyCart());
    setSelected(0);
    setApprovals({});
    setPrescription(null);
    setBillDiscountText('');
    setCashText('');
    setCustQuery('');
    setMessage(null);
    saleId.current = uuid();
    focusSearch();
  };

  const clearBill = () => {
    const before = { cart, billDiscountText, cashText, prescription, approvals };
    resetSale();
    notify(t('pos.cleared'), 'ok', () => {
      setCart(before.cart); setBillDiscountText(before.billDiscountText); setCashText(before.cashText);
      setPrescription(before.prescription); setApprovals(before.approvals); setToast(null); focusSearch();
    });
  };

  // Bill discount in % follows the bill: recalculated whenever the lines change (7).
  const afterLines = (priced.bill?.grossTotal ?? 0) - (priced.bill?.discountTotal ?? 0);
  useEffect(() => {
    if (discMode !== 'pct') return;
    const pct = Number(billDiscountText || '0');
    const amount = Number.isFinite(pct) ? Math.round(afterLines * Math.max(0, Math.min(100, pct)) / 100) : 0;
    setCart((c) => (c.billDiscount === amount ? c : { ...c, billDiscount: amount }));
  }, [discMode, billDiscountText, afterLines]);

  // ---- Completing the sale ----
  const needsRx = cart.lines.some((l) => l.product.rx_required || l.product.is_controlled);
  const needsPharmacist = cart.lines.some((l) => l.product.is_controlled);

  const complete = async (extraApprovals: Record<string, string> = approvals, rx: PrescriptionInfo | null = prescription) => {
    if (busy || !cart.lines.length) return;
    if (priced.problems.length) { say(priced.problems[0]!); return; }
    if (!priced.bill || !settlement) { say('Check the bill'); return; }
    if (settlement.udhaar > 0 && !cart.customer) { say(t('sale.udhaar_choose_customer')); custRef.current?.focus(); return; }
    // Prescription medicines are recorded quietly (patient = the customer, or walk-in). Only controlled
    // medicines stop the sale, for the pharmacist's PIN; patient and doctor stay optional under "More".
    if (needsRx && !rx) {
      if (needsPharmacist) { setDialog({ kind: 'prescription' }); return; }
      rx = { id: crypto.randomUUID(), patient_name: cart.customer?.name?.trim() || 'Walk-in customer', doctor_name: 'Not given', pharmacist_id: null };
      setPrescription(rx);
    }
    setBusy(true);
    setMessage(null);
    try {
      // The bill number is this PC's next number. If another window or a linked PC used it meanwhile,
      // take the next free one and try again instead of stopping the sale.
      let seq = nextSeq;
      let result: Awaited<ReturnType<typeof backend.postSale>> | null = null;
      for (let tries = 0; !result; tries++) {
        const payload = salePayload(cart, priced, settlement, { saleId: saleId.current, seq, drawerSessionId: ctx.open_shift!.drawer_session_id },
          extraApprovals, uuid);
        const withRx = rx ? { ...payload, prescription: { id: rx.id, patient_name: rx.patient_name, doctor_name: rx.doctor_name, pharmacist_id: rx.pharmacist_id } } : payload;
        try {
          result = await backend.postSale(withRx, session.sessionId);
        } catch (e) {
          if (tries < 50 && /already used on this PC/i.test((e as Error)?.message ?? '')) { seq++; continue; }
          throw e;
        }
      }
      setNextSeq(seq + 1);
      const receipt = await backend.receipt(result.sale_id);
      setDialog({ kind: 'receipt', data: receiptData(receipt, session.staff.name, cart.customer?.name ?? null, ctx.settings.receipt_footer) });
    } catch (err) {
      if (err instanceof PosError && err.needsApproval && err.detail) {
        const amount = err.detail === 'sales.discount' ? priced.bill.discountBp : err.detail === 'udhaar.give' ? settlement.udhaar : null;
        setDialog({ kind: 'approval', permission: err.detail, amount });
      } else {
        say(errorText(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const hold = async () => {
    if (!cart.lines.length) return;
    const held: HeldCart = { lines: cart.lines.map((l) => ({ product: l.product, unitId: l.unitId, qty: l.qty, discountPct: l.discountPct, priceOverride: l.priceOverride })),
                             billDiscount: cart.billDiscount, customer: cart.customer, note: cart.note };
    const label = cart.customer?.name ?? `${cart.lines[0]!.product.name}${cart.lines.length > 1 ? ` +${cart.lines.length - 1}` : ''}`;
    try {
      await backend.holdBill(uuid(), label, held, session.sessionId);
      resetSale();
      refreshHeld();
      say(`${t('sale.hold')}: ${label}`, 'info');
    } catch (err) { say(errorText(err)); }
  };

  const showHeld = async () => {
    try { setDialog({ kind: 'held', bills: await backend.heldBills() }); } catch (err) { say(errorText(err)); }
  };

  const resume = async (bill: HeldBill) => {
    const held = bill.cart as HeldCart;
    try {
      const lines: CartLine[] = [];
      for (const l of held.lines) {
        lines.push({ key: uuid(), product: l.product, unitId: l.unitId, qty: l.qty, discountPct: l.discountPct, priceOverride: l.priceOverride,
                     batches: await backend.batches(l.product.product_id) });
      }
      await backend.resumeBill(bill, session.sessionId);
      resetSale();
      refreshHeld();
      setCart({ ...emptyCart(), lines, billDiscount: held.billDiscount, customer: held.customer, note: held.note });
      setBillDiscountText(held.billDiscount ? String(held.billDiscount / 100) : '');
      setDialog(null);
    } catch (err) { say(errorText(err)); }
  };

  // ---- Keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog) return;
      const line = cart.lines[selected];
      const focusCell = (col: 'qty' | 'price' | 'disc') => {
        if (!line) return;
        const el = rowInputs.current.get(`${line.key}:${col}`);
        el?.focus();
        el?.select();
      };
      const k = e.key;
      const handled = () => { e.preventDefault(); e.stopPropagation(); };
      if (k === 'F2') { handled(); searchRef.current?.focus(); searchRef.current?.select(); }
      else if (k === 'F3') { handled(); focusCell('qty'); }
      else if (k === 'F4') { handled(); custRef.current?.focus(); }
      else if (k === 'F5') { handled(); focusCell('price'); }
      else if (k === 'F6') { handled(); focusCell('disc'); }
      else if (k === 'F7') { handled(); billDiscRef.current?.focus(); billDiscRef.current?.select(); }
      else if (k === 'F8') { handled(); void hold(); }
      else if (k === 'F9') { handled(); void showHeld(); }
      else if (k === 'F10') {
        handled();
        const focusCash = () => { cashRef.current?.focus(); cashRef.current?.select(); };
        if (cart.method === 'cash') focusCash(); else { setCart((c) => ({ ...c, method: 'cash' })); window.setTimeout(focusCash, 0); }
      }
      else if (k === 'F12') { handled(); void complete(); }
      else if (k === 'F11') { handled(); setDialog({ kind: 'return' }); }
      else if (k === '?' && !(document.activeElement instanceof HTMLInputElement)) { handled(); setDialog({ kind: 'keys' }); }
      else if (e.ctrlKey && (k === 'u' || k === 'U')) {
        handled();
        if (line) {
          const units = line.product.units;
          const i = units.findIndex((u) => u.product_unit_id === line.unitId);
          updateLine(selected, { unitId: units[(i + 1) % units.length]!.product_unit_id, priceOverride: null });
        }
      } else if (e.ctrlKey && (k === 'm' || k === 'M')) {
        handled();
        setCart((c) => ({ ...c, method: c.method === 'cash' ? 'card' : c.method === 'card' ? 'jazzcash' : 'cash', cashReceived: null }));
        setCashText('');
      } else if (e.ctrlKey && k === 'Delete') { handled(); if (line) removeLine(selected); }
      else if ((k === 'ArrowDown' || k === 'ArrowUp') && document.activeElement !== searchRef.current && document.activeElement !== custRef.current) {
        if (!cart.lines.length) return;
        handled();
        setSelected((s) => Math.max(0, Math.min(cart.lines.length - 1, s + (k === 'ArrowDown' ? 1 : -1))));
      } else if (k === 'Escape') {
        if (query) { setQuery(''); setResults([]); } else if (document.activeElement !== searchRef.current) { handled(); searchRef.current?.focus(); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const customerStatus = (c: CustomerHit) =>
    !c.can_buy_on_account || c.udhaar_status === 'blocked' ? t('pos.udhaar_blocked')
      : c.udhaar_status === 'over_limit' ? t('pos.udhaar_over')
        : c.available_credit !== null ? t('pos.udhaar_up_to', { amount: rsShort(c.available_credit) }) : t('pos.udhaar_allowed');

  const unitLabel = (u: { unit_name: string; unit_name_ur: string | null }) => (lang === 'ur' && u.unit_name_ur ? u.unit_name_ur : u.unit_name);

  const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const TILE = ['#ecebf8:#1a1446', '#fdf3dc:#8a5a00', '#e6f1fb:#1d4f91', '#e7f6ec:#15803d', '#fde8e7:#b42318'];
  const tileOf = (name: string) => { const [bg, fg] = TILE[(name.charCodeAt(0) + name.length) % TILE.length]!.split(':'); return { background: bg, color: fg }; };
  const shiftTitle = `${t('pos.shift_by', { name: ctx.open_shift?.opened_by_name ?? '' })} · ${new Date(ctx.open_shift!.opened_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  const itemCount = cart.lines.reduce((s, l) => s + l.qty, 0);
  const Ico = (props: { d: string }) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={props.d} /></svg>;

  const shiftSince = ctx.open_shift ? new Date(ctx.open_shift.opened_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const udhaarOn = cart.method === 'cash' && cart.cashReceived === 0;
  const pickMethod = (m: PaymentMethod | 'udhaar') => {
    if (m === 'udhaar') {
      setCashText('0'); setCart((c) => ({ ...c, method: 'cash', cashReceived: 0 }));
      if (!cart.customer) { say(t('sale.udhaar_choose_customer'), 'info'); custRef.current?.focus(); }
      return;
    }
    setCashText(''); setCart((c) => ({ ...c, method: m, cashReceived: null }));
    if (m === 'cash') window.setTimeout(() => cashRef.current?.focus(), 0);
  };
  const PAY: Array<[PaymentMethod | 'udhaar', string]> = [['cash', 'Cash'], ['jazzcash', 'JazzCash'], ['easypaisa', 'Easypaisa'], ['card', 'Card'], ['bank_transfer', 'Bank'], ['udhaar', 'Udhaar']];
  const gross = priced.bill?.grossTotal ?? 0;
  const saved = Math.max(0, gross - grand);
  const money = (n: number) => rs(n).replace(/\.00$/, '');

  return (
    <div className="pos posc">
      {/* Calm split (chosen by the owner): a slim menu, the bill in the middle, customer and payment on the right. */}
      <nav className="posc-rail" aria-label="Counter menu">
        {props.onBackOffice
          ? <button type="button" className="posc-logo" title="Dashboard" aria-label="Dashboard" onClick={props.onBackOffice}><span /></button>
          : <div className="posc-logo" title={ctx.pharmacy}><span /></div>}
        <button type="button" className="posc-nav on" onClick={focusSearch}><Ico d="M3 4h18v16H3zM7 9h10M7 13h6" />Sale</button>
        <button type="button" className="posc-nav" onClick={() => setDialog({ kind: 'return' })} title="Return (F11)"><Ico d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />Return</button>
        <button type="button" className="posc-nav" onClick={() => void showHeld()} title="Held bills (F9)"><Ico d="M6 3h12v18H6zM9 7h6M9 11h6" />Held
          {heldCount > 0 && <span className="posc-badge">{heldCount}</span>}</button>
        <button type="button" className={`posc-nav${isShop ? ' on-soft' : ''}`} onClick={() => setShopPick(true)} title="Sell to a shop you supply (wholesale)"><Ico d="M3 9l1.5-5h15L21 9M3 9h18v11H3zM9 20v-6h6v6" />Shop sale</button>
        {canReceive && <button type="button" className="posc-nav" onClick={() => setReceiving(true)} title="Receive a delivery from a supplier"><Ico d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10" />Delivery</button>}
        {props.onBackOffice && <button type="button" className="posc-nav" onClick={props.onBackOffice} aria-label="Back office" title="Back office"><Ico d="M4 20V10M10 20V4M16 20v-7M22 20H2" />Office</button>}
        <span className="posc-fill" />
        <button type="button" className="posc-nav danger" onClick={() => setDialog({ kind: 'close_shift' })} title="Count the cash and end this shift"><Ico d="M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0" />Close</button>
        <span title={shiftTitle}>
          <PhotoButton className="posc-me" name={session.staff.name} photo={session.staff.photo}
                       save={async (p) => { await backend.setMyPhoto(session.sessionId, p); session.staff.photo = p; }} />
        </span>
      </nav>

      <main className="posc-main">
        <header className="posc-head">
          <div>
            <h1>New sale</h1>
            <p>{[ctx.branch.name, ctx.device.name, session.staff.name, shiftSince && `Shift since ${shiftSince}`].filter(Boolean).join(' · ')}</p>
          </div>
          {props.onBackOffice && <ModeSwitch mode="counter" onOffice={props.onBackOffice} onCounter={() => {}} />}
          <div className="posc-head-tools">
            <span className={`posc-sync${isDemo(ctx) ? ' practice' : ''}`}>● {isDemo(ctx) ? t('pos.practice') : t('sync.synced')}</span>
            <button type="button" className="posc-pill" onClick={props.onSignOut} title="Lock this counter (your shift stays open)">{t('pos.lock')}</button>
            <WindowControls inline />
          </div>
        </header>

        <div className="posc-searchrow">
          <div className="search-wrap posc-search">
            <span className="search-icon" aria-hidden><Ico d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-3.5-3.5" /></span>
            <input
              ref={searchRef}
              className="search"
              value={query}
              placeholder={t('pos.search_placeholder').replace(/…?\s*\(F2\)/, '')}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)); }
                if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
                if (e.key === 'Enter' && results[active]) { e.preventDefault(); void addProduct(results[active]!, results[active]!.barcode_unit_id); }
              }}
              aria-label={t('pos.search_placeholder')}
            />
            <kbd className="posc-key">F2</kbd>
            {query.trim() && (results.length > 0 || searched === query.trim()) && (
              <ul className="results" role="listbox">
                {results.length === 0 && <li className="no-results">{t('pos.no_results', { q: query })}</li>}
                {results.map((p, i) => (
                  <li key={p.product_id} role="option" aria-selected={i === active} className={i === active ? 'active' : ''}
                      onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); void addProduct(p, p.barcode_unit_id); }}>
                    <div className="r-main">
                      <span className="r-name">{lang === 'ur' && p.name_ur ? p.name_ur : p.name}</span>
                      {p.rx_required && !p.is_controlled && <span className="tag rx">{t('pos.rx')}</span>}
                      {p.is_controlled && <span className="tag ctl">{t('pos.controlled')}</span>}
                      <div className="r-sub">{[p.generic, p.manufacturer, p.rack].filter(Boolean).join(' · ')}</div>
                    </div>
                    <div className="r-side">
                      <span className="r-price">{p.units.map((u) => `${unitLabel(u)} ${rsShort(u.price ?? 0)}`).slice(0, 2).join(' · ')}</span>
                      <span className={`${p.stock_base > 0 ? 'r-stock' : 'r-stock out'}${expiryTone(p.nearest_expiry)}`}>
                        {p.stock_base > 0 ? t('pos.in_stock', { n: p.stock_base }) : t('pos.out_of_stock')}
                        {p.nearest_expiry ? ` · ${t('pos.expires', { date: shortDate(p.nearest_expiry) })}` : ''}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <AiButtons backend={backend} pro={ctx.settings.ai === true} pharmacy={ctx.pharmacy} say={(m) => say(m)} onLines={(ai, lines, note) => setDialog({ kind: 'ai', ai, lines, note })} />
        </div>

        <section className="posc-bill" aria-label="Bill">
          <div className="posc-cols" aria-hidden>
            <span>{W('Medicine', 'Product')}</span><span>Unit</span><span className="c">Qty</span><span className="r">Price</span><span className="r">Disc</span><span className="r">Total</span><span />
          </div>
          <div className="cart">
            {cart.lines.length === 0 && (
              <div className="cart-empty">
                <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8" /></svg>
                <span>{t('pos.empty_cart')}</span>
              </div>
            )}
            {priced.rows.map((r, i) => {
              const l = r.line;
              const first = r.allocations[0];
              const name = lang === 'ur' && l.product.name_ur ? l.product.name_ur : l.product.name;
              const qtyRef = (el: HTMLInputElement | null) => { if (el) rowInputs.current.set(`${l.key}:qty`, el); };
              const sub = [l.product.generic, first?.batchNumber && `Batch ${first.batchNumber}`].filter(Boolean).join(' · ');
              return (
                <div key={l.key} className={`cart-row${i === selected ? ' selected' : ''}${r.short > 0 ? ' short' : ''}${flashKey === l.key ? ' flash' : ''}`}
                     onAnimationEnd={() => setFlashKey(null)} onClick={() => setSelected(i)}>
                  <div className="c-item">
                    <div className="c-name">{name}
                      {l.product.is_controlled && <span className="tag ctl">{t('pos.controlled')}</span>}
                      {l.product.rx_required && !l.product.is_controlled && <span className="tag rx">{t('pos.rx')}</span>}
                      {seeCost && costs[l.product.product_id] != null && <span className="tag cost-tag" title="Purchase price (not on the bill)">
                        Cost {money(costs[l.product.product_id]! * (l.product.units.find((u) => u.product_unit_id === l.unitId)?.factor ?? 1))}</span>}
                      <button type="button" className="demand-link" title="Running low? Add it to a supplier's demand" onClick={(e) => { e.stopPropagation(); setDemandFor(l); }}>+ Demand</button>
                    </div>
                    <div className="c-sub">
                      {sub}{sub ? ' · ' : ''}
                      <span className={first ? expiryTone(first.expiry) : ''}>{first ? (first.expiry ? `exp ${shortDate(first.expiry)}` : 'no expiry') : t('pos.out_of_stock')}</span>
                    </div>
                  </div>
                  <select className="c-unit" value={l.unitId} onChange={(e) => updateLine(i, { unitId: e.target.value, priceOverride: null })} aria-label={t('pos.col_unit')} onClick={(e) => e.stopPropagation()}>
                    {l.product.units.map((u) => <option key={u.product_unit_id} value={u.product_unit_id}>{unitLabel(u)}{u.factor > 1 ? ` of ${u.factor}` : ''}</option>)}
                  </select>
                  <div className="stepper" onClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-label="One less" onClick={() => updateLine(i, { qty: Math.max(1, l.qty - 1) })}>−</button>
                    <input inputMode="numeric" value={l.qty} aria-label={t('pos.col_qty')} ref={qtyRef}
                           onChange={(e) => { const q = parseInt(e.target.value.replace(/\D/g, ''), 10); updateLine(i, { qty: Number.isFinite(q) && q > 0 ? q : 1 }); }}
                           onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusSearch(); } }} />
                    <button type="button" className="plus" aria-label="One more" onClick={() => updateLine(i, { qty: l.qty + 1 })}>+</button>
                  </div>
                  <label className="c-cell" title="Price (F5)"><span>Rs</span>
                    <input inputMode="decimal" aria-label={t('pos.col_price')}
                           ref={(el) => { if (el) rowInputs.current.set(`${l.key}:price`, el); }}
                           value={l.priceOverride !== null ? String(l.priceOverride / 100) : r.unitPrice !== null ? String(r.unitPrice / 100) : ''}
                           onChange={(e) => { const v = toPaisa(e.target.value); updateLine(i, { priceOverride: v }); }}
                           onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusSearch(); } }} /></label>
                  <label className={`c-cell${l.discountPct > 0 ? ' on' : ''}`} title="Discount % (F6)">
                    <input inputMode="decimal" aria-label={t('pos.col_disc')} value={l.discountPct || ''} placeholder="0"
                           ref={(el) => { if (el) rowInputs.current.set(`${l.key}:disc`, el); }}
                           onChange={(e) => { const v = Number(e.target.value); updateLine(i, { discountPct: Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0 }); }}
                           onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusSearch(); } }} /><span>%</span></label>
                  <strong className="c-total">{money(r.total)}</strong>
                  <button type="button" className="row-x" aria-label="Remove" onClick={(e) => { e.stopPropagation(); removeLine(i); }}>✕</button>
                </div>
              );
            })}
          </div>
          {message && <div className={`message ${message.tone}`} role="status">{message.text}
            {message.demand && <> <button type="button" className="btn small-btn" onClick={() => {
              const p = message.demand!; const u = p.units[p.units.length - 1] ?? p.units[0];
              if (u) setDemandFor({ key: 'demand', product: p, unitId: u.product_unit_id, qty: 1, batches: [], priceOverride: null, discountPct: 0 });
            }}>Add to demand</button></>}</div>}
          {demandFor && <DemandDialog backend={backend} line={demandFor} sessionId={session.sessionId} onClose={() => setDemandFor(null)}
                                      onDone={(m) => { setDemandFor(null); say(m, 'info'); }} />}
          <div className="posc-chips">
            <span>F3 qty</span><span>F6 disc %</span>
            <button type="button" onClick={() => void hold()} disabled={!cart.lines.length}>F8 hold</button>
            <button type="button" onClick={() => setDialog({ kind: 'return' })}>F11 return</button>
            <button type="button" onClick={clearBill} disabled={!cart.lines.length}>{t('pos.clear')}</button>
            <button type="button" onClick={() => setDialog({ kind: 'keys' })}>? all keys</button>
          </div>
        </section>
      </main>

      <aside className="posc-side" aria-label="Customer and payment">
        <div className="posc-card posc-cust">
          <div className="posc-label">{t('pos.customer')} · F4</div>
          {cart.customer ? (
            <div className="posc-who" title={cart.customer.account_number}>
              <span className="posc-avatar" aria-hidden>{initials(cart.customer.name)}</span>
              <div><strong>{cart.customer.name}</strong><span>{isShop && <span className="tag wholesale-tag">Wholesale</span>}{[cart.customer.phone, customerStatus(cart.customer)].filter(Boolean).join(' · ')}</span></div>
              <button type="button" onClick={() => { clearCustomer(); window.setTimeout(() => custRef.current?.focus(), 0); }}>Change</button>
            </div>
          ) : (
            <span className="search-wrap cust-wrap">
              <input ref={custRef} className="cust-search" placeholder={t('pos.customer_search').replace(/\s*\(F4\)/, '')} value={custQuery} aria-label={t('pos.customer_search')}
                     onChange={(e) => setCustQuery(e.target.value)}
                     onKeyDown={(e) => { if (e.key === 'Enter' && custResults[0]) { setCart((c) => ({ ...c, customer: custResults[0]! })); setCustQuery(''); setCustResults([]); } }} />
              {custResults.length > 0 && (
                <ul className="results small-results">
                  {custResults.map((c) => (
                    <li key={c.customer_id} onMouseDown={(e) => { e.preventDefault(); setCart((s) => ({ ...s, customer: c })); setCustQuery(''); setCustResults([]); }}>
                      <div className="r-main"><span className="r-name">{c.name}</span><div className="r-sub">{c.account_number} · {c.phone}</div></div>
                      <span className={`r-stock${c.udhaar_status === 'allowed' || c.udhaar_status === 'no_limit_set' ? '' : ' out'}`}>{customerStatus(c)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </span>
          )}
        </div>

        <div className="posc-card posc-pay" aria-label="Total and payment">
          <div className="posc-line"><span>{itemCount} {itemCount === 1 ? 'item' : 'items'}</span><span>{money(gross)}</span></div>
          <div className="posc-line">
            <span>Discount · F7</span>
            <span className="posc-disc" title="Bill discount (F7)">
              <span className="seg" role="radiogroup" aria-label={t('pos.disc_mode')}>
                {(['rs', 'pct'] as const).map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={discMode === m} className={discMode === m ? 'on' : ''}
                          onClick={() => { setDiscMode(m); setBillDiscountText(''); setCart((c) => ({ ...c, billDiscount: 0 })); billDiscRef.current?.focus(); }}>
                    {m === 'rs' ? 'Rs' : '%'}</button>
                ))}
              </span>
              <input id="bill-disc" ref={billDiscRef} inputMode="decimal" value={billDiscountText} placeholder="0" aria-label={t('pos.bill_discount')}
                     onChange={(e) => { setBillDiscountText(e.target.value); if (discMode === 'rs') setCart((c) => ({ ...c, billDiscount: toPaisa(e.target.value || '0') ?? 0 })); }}
                     onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusSearch(); } }} />
            </span>
          </div>
          {saved > 0 && <div className="posc-line saved"><span>You save</span><span>− {money(saved)}</span></div>}
          <div className="posc-rule" />
          <div className="posc-total"><span>{t('sale.total')}</span><strong>{money(grand)}</strong></div>

          <div className="posc-methods" role="radiogroup" aria-label={t('pos.payment_method')}>
            {PAY.map(([k, label]) => {
              const on = k === 'udhaar' ? udhaarOn : k === 'cash' ? cart.method === 'cash' && !udhaarOn : cart.method === k;
              return <button key={k} type="button" role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => pickMethod(k)}>{label}</button>;
            })}
          </div>

          <div className="posc-cashrow">
            <label>
              <span>{cart.method === 'cash' ? (udhaarOn ? 'Paid now' : t('pos.cash_received')) : 'Amount paid'}</span>
              <span className="cash-input">
                <input ref={cashRef} inputMode="decimal" value={cashText}
                       placeholder={cart.method === 'cash' ? (cart.customer ? '0' : t('pos.exact_hint')) : 'Blank = full'}
                       onChange={(e) => { setCashText(e.target.value); setCart((c) => ({ ...c, cashReceived: e.target.value.trim() ? toPaisa(e.target.value) : null })); }}
                       onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void complete(); } }} />
                <button type="button" className="exact-chip" disabled={!grand}
                        onClick={() => { setCashText(String(grand / 100)); setCart((c) => ({ ...c, cashReceived: grand })); cashRef.current?.focus(); }}>{t('pos.exact')}</button>
              </span>
            </label>
            <div className="posc-change">
              {settlement && settlement.udhaar > 0
                ? <><span>{t('pos.on_khata')}</span><strong className={cart.customer ? 'warn' : 'bad'}>{money(settlement.udhaar)}</strong></>
                : <><span>{t('sale.change')}</span><strong>{money(settlement?.change ?? 0)}</strong></>}
            </div>
          </div>
          {settlement && settlement.udhaar > 0 && !cart.customer && <p className="posc-warn">{t('sale.udhaar_choose_customer')}</p>}
          <span className="posc-fill" />
          <button type="button" className="btn pay posc-complete" disabled={busy || !cart.lines.length} onClick={() => void complete()}>
            {busy ? t('pos.saving') : `${t('pos.complete').replace(/\s*\(F12\)/, '')} · F12`}
          </button>
        </div>
      </aside>

      {dialog?.kind === 'approval' && (
        <ApprovalDialog {...props} permission={dialog.permission} amount={dialog.amount}
          summary={`${cart.lines.length} items · ${rs(grand)}${cart.customer ? ` · ${cart.customer.name}` : ''}`}
          onCancel={() => { setDialog(null); focusSearch(); }}
          onApproved={(id) => {
            const key = APPROVAL_KEY[dialog.permission] ?? dialog.permission;
            const next = { ...approvals, [key]: id };
            setApprovals(next);
            setDialog(null);
            void complete(next);
          }} />
      )}
      {dialog?.kind === 'prescription' && (
        <PrescriptionDialog {...props} needsPharmacist={needsPharmacist} customerName={cart.customer?.name ?? null} onCancel={() => { setDialog(null); focusSearch(); }}
          onDone={(rx) => { setPrescription(rx); setDialog(null); void complete(approvals, rx); }} />
      )}
      {dialog?.kind === 'ai' && <AiReview backend={backend} kind={dialog.ai} lines={dialog.lines} note={dialog.note}
        onAdd={(picks) => { setDialog(null); void addMany(picks); }} onClose={() => { setDialog(null); focusSearch(); }} />}
      {dialog?.kind === 'held' && <HeldDialog {...props} bills={dialog.bills} onResume={(b) => void resume(b)} onClose={() => { setDialog(null); focusSearch(); }} />}
      {shopPick && <ShopPicker backend={backend} onPick={pickShop} onClose={() => { setShopPick(false); focusSearch(); }} />}
      {receiving && <ReceiveDelivery {...pageProps} order={null} onClose={() => { setReceiving(false); focusSearch(); }}
                                     onSaved={() => { setReceiving(false); notify('✓ Delivery received. Stock is updated.'); focusSearch(); }} />}
      {dialog?.kind === 'receipt' && <ReceiptDialog {...props} receipt={dialog.data} phone={cart.customer?.phone ?? null} onClose={() => { setDialog(null); resetSale(); }} />}
      {dialog?.kind === 'close_shift' && (
        <CloseShift {...props} session={session} onCancel={() => setDialog(null)}
          onClosed={async () => { setDialog(null); await props.reload(); props.onSignOut(); }} />
      )}
      {dialog?.kind === 'return' && (
        <ReturnDialog {...props} session={session} seq={returnSeq} onClose={() => { setDialog(null); focusSearch(); }}
          onDone={(text) => { setReturnSeq((n) => n + 1); setDialog(null); say(text, 'info'); focusSearch(); }} />
      )}
      {toast && (
        <div key={toast.id} className={`pos-toast ${toast.tone}`} role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.undo && <button type="button" onClick={toast.undo}>{t('pos.undo')}</button>}
        </div>
      )}
      {dialog?.kind === 'keys' && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t('pos.keys_title')} onMouseDown={(e) => { if (e.target === e.currentTarget) { setDialog(null); focusSearch(); } }}>
          <div className="card keys-sheet">
            <div className="modal-head"><h2>{t('pos.keys_title')}</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => { setDialog(null); focusSearch(); }}>×</button></div>
            <ul>{t('pos.shortcuts').split(' · ').map((x) => { const [k, ...w] = x.split(' '); return <li key={x}><kbd>{k}</kbd><span>{w.join(' ')}</span></li>; })}</ul>
          </div>
        </div>
      )}
      <div id="print-area" aria-hidden />
    </div>
  );
}

/** Counter: add the item to a supplier's open demand (the office sends it on WhatsApp). */
function DemandDialog(props: { backend: AppProps['backend']; line: CartLine; sessionId: string; onClose: () => void; onDone: (msg: string) => void }) {
  const [sups, setSups] = useState<Array<{ id: string; name: string }> | null>(null);
  const [sup, setSup] = useState('');
  const [qty, setQty] = useState(String(props.line.qty));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { props.backend.suppliersForDemand().then((s) => { setSups(s ?? []); setSup(s?.[0]?.id ?? ''); }).catch((e) => setErr(errorText(e))); }, []);
  const unit = props.line.product.units.find((u) => u.product_unit_id === props.line.unitId);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await props.backend.demandAdd(sup, props.line.unitId, Math.max(1, parseInt(qty, 10) || 1), props.sessionId);
      props.onDone(`${props.line.product.name} added to the demand for ${sups?.find((s) => s.id === sup)?.name ?? 'the supplier'}`);
    } catch (e) { setErr(errorText(e)); setBusy(false); }
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onKeyDown={(e) => { if (e.key === 'Escape') props.onClose(); }}>
      <div className="card">
        <h2>Add to demand</h2>
        <p className="muted">{props.line.product.name}</p>
        {sups && sups.length === 0 ? <p className="muted">No supplier yet. The owner adds suppliers in Office → Suppliers.</p> : (
          <div className="form-grid">
            <label className="field span-2"><span>Supplier</span>
              <select autoFocus value={sup} onChange={(e) => setSup(e.target.value)}>{(sups ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className="field"><span>Quantity ({unit ? unit.unit_name.toLowerCase() : 'item'})</span>
              <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></label>
          </div>
        )}
        {err && <div className="form-error">{err}</div>}
        <div className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={busy || !sup} onClick={() => void save()}>{busy ? 'Adding…' : 'Add to demand'}</button></div>
      </div>
    </div>
  );
}

/** Sell to a shop we supply: pick the shop; the bill switches to wholesale prices and its khata. */
function ShopPicker(props: { backend: AppProps['backend']; onPick: (c: CustomerHit) => void; onClose: () => void }) {
  const [shops, setShops] = useState<Array<CustomerHit & { balance: number }> | null>(null);
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { props.backend.shops().then((s) => setShops(s ?? [])).catch((e) => setErr(errorText(e))); }, []);
  const list = (shops ?? []).filter((s) => !q.trim() || `${s.name} ${s.phone ?? ''} ${s.account_number}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onKeyDown={(e) => { if (e.key === 'Escape') props.onClose(); }}>
      <div className="card shop-picker">
        <h2>Sell to a shop</h2>
        <p className="muted">Prices start at the wholesale (trade) price. You can change a price on the line; the goods go on the shop’s khata.</p>
        {shops && shops.length === 0 ? <p className="muted">No shops yet. The owner adds them in Office → Suppliers → Shops we supply.</p> : <>
          <input autoFocus className="shop-search" placeholder="Search shop name or mobile" value={q} onChange={(e) => setQ(e.target.value)}
                 onKeyDown={(e) => { if (e.key === 'Enter' && list[0]) props.onPick(list[0]); }} />
          <ul className="shop-list">
            {shops === null && <li className="muted">Loading…</li>}
            {shops !== null && list.length === 0 && <li className="muted">No shop matches “{q}”.</li>}
            {list.map((s) => (
              <li key={s.customer_id}><button type="button" onClick={() => props.onPick(s)}>
                <span><strong>{s.name}</strong><small>{[s.account_number, s.phone].filter(Boolean).join(' · ')}</small></span>
                <span className={Number(s.balance) > 0 ? 'owes' : 'muted'}>{Number(s.balance) > 0 ? `Owes ${rsShort(Number(s.balance))}` : 'Nothing due'}</span>
              </button></li>
            ))}
          </ul>
        </>}
        {err && <div className="form-error">{err}</div>}
        <div className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button></div>
      </div>
    </div>
  );
}
