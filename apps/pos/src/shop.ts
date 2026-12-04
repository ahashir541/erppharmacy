// What kind of shop this Nuskha runs: a pharmacy (default) or a general / baby store.
// A store is the same Nuskha with shop words ("Product", "Shop") and without the medicine-only
// screens (prescriptions, controlled drugs, Rx tags, Prescription Scan). Expiry and batches stay,
// optional, because baby milk and many shop items expire too.
export type ShopType = 'pharmacy' | 'store';

let current: ShopType = 'pharmacy';
let watcher: MutationObserver | null = null;

export function setShopType(t: string | null | undefined) {
  const next: ShopType = t === 'store' ? 'store' : 'pharmacy';
  if (next === current && watcher) return;
  current = next;
  try {
    document.documentElement.dataset.shop = current;
    stopWatching(); startWatching();   // re-word what is already on screen
  } catch { /* not in a browser */ }
}
export const shopType = (): ShopType => current;
export const isStore = () => current === 'store';
/** The pharmacy word, or the shop word for a store: W('Medicine', 'Product'). */
export const W = (pharmacy: string, store: string) => (current === 'store' ? store : pharmacy);

// Shop words for the screens that still say "medicine" or "pharmacy". English and Urdu.
const WORDS: Array<[RegExp, string]> = [
  [/\bMedicines\b/g, 'Products'], [/\bmedicines\b/g, 'products'], [/\bMEDICINES\b/g, 'PRODUCTS'],
  [/\bMedicine\b/g, 'Product'], [/\bmedicine\b/g, 'product'], [/\bMEDICINE\b/g, 'PRODUCT'],
  [/\bPharmacies\b/g, 'Shops'], [/\bpharmacies\b/g, 'shops'],
  [/\bPharmacy\b/g, 'Shop'], [/\bpharmacy\b/g, 'shop'], [/\bPHARMACY\b/g, 'SHOP'],
  [/\bPharmacist\b/g, 'Manager'], [/\bpharmacist\b/g, 'manager'],
  [/ or generic name/g, ' name'], [/ \/ generic\b/g, ''],
  [/دوائیں/g, 'چیزیں'], [/دوائی/g, 'چیز'], [/دوا/g, 'چیز'], [/فارمیسی/g, 'دکان'],
];
const QUICK = /edicine|EDICINE|harmac|HARMAC|generic|دوا|فارمیسی/;

// Nuskha speaks plain English everywhere: the local words for credit and the credit book become English.
const ENGLISH: Array<[RegExp, string]> = [
  [/\bUdhaar\b/g, 'Credit'], [/\budhaar\b/g, 'credit'], [/\bUDHAAR\b/g, 'CREDIT'],
  [/\bKhaata\b/g, 'Account'], [/\bkhaata\b/g, 'account'], [/\bKhata\b/g, 'Account'], [/\bkhata\b/g, 'account'],
];
const QUICK_EN = /dhaar|DHAAR|haata|hata\b|Khata/;

/** Nuskha's words as shown: always plain English, and shop words when this is a store. */
export function shopWords(text: string): string {
  let s = text;
  if (QUICK_EN.test(s)) for (const [re, to] of ENGLISH) s = s.replace(re, to);
  if (current === 'store' && QUICK.test(s)) for (const [re, to] of WORDS) s = s.replace(re, to);
  return s;
}
const anyWords = (v: string) => QUICK_EN.test(v) || (current === 'store' && QUICK.test(v));

// Skip what people type and what the shop owns by name (product names, the shop name on bills).
const SKIP = 'input, textarea, [contenteditable], .raw, [translate="no"]';
const skip = (el: Element | null) => !!el && !!el.closest(SKIP);

function fixText(node: Text) {
  const v = node.nodeValue;
  if (!v || !anyWords(v) || skip(node.parentElement)) return;
  const n = shopWords(v);
  if (n !== v) node.nodeValue = n;
}
// Placeholders and tooltips are Nuskha's own words, also on the boxes people type in.
const SKIP_ATTR = '.raw, [translate="no"]';
function fixElement(el: Element) {
  if (el.closest(SKIP_ATTR)) return;
  for (const a of ['placeholder', 'title', 'aria-label'] as const) {
    const v = el.getAttribute(a);
    if (v && anyWords(v)) { const n = shopWords(v); if (n !== v) el.setAttribute(a, n); }
  }
}
function fixTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return fixText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  fixElement(el);
  if (!anyWords(el.textContent ?? '') && !el.querySelector('[placeholder],[title]')) return;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) fixText(n as Text); else fixElement(n as Element);
  }
}
function startWatching() {
  if (watcher || typeof MutationObserver === 'undefined') return;
  fixTree(document.body);
  watcher = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') fixText(m.target as Text);
      else if (m.type === 'attributes') fixElement(m.target as Element);
      else m.addedNodes.forEach(fixTree);
    }
  });
  watcher.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title', 'aria-label'] });
}
function stopWatching() { watcher?.disconnect(); watcher = null; }

// Plain English from the first screen, before the shop type is known.
try { if (typeof document !== 'undefined' && document.body) startWatching(); else if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', () => startWatching()); } catch { /* not in a browser */ }
