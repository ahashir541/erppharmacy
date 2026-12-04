// What kind of shop this Nuskha runs: a pharmacy (default) or a general / baby store.
// A store is the same Nuskha with shop words ("Product", "Shop") and without the medicine-only
// screens (prescriptions, controlled drugs, Rx tags, Prescription Scan). Expiry and batches stay,
// optional, because baby milk and many shop items expire too.
export type ShopType = 'pharmacy' | 'store';

let current: ShopType = 'pharmacy';
let watcher: MutationObserver | null = null;

export function setShopType(t: string | null | undefined) {
  const next: ShopType = t === 'store' ? 'store' : 'pharmacy';
  if (next === current && (next === 'pharmacy' || watcher)) return;
  current = next;
  try {
    document.documentElement.dataset.shop = current;
    if (current === 'store') startWatching(); else stopWatching();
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

/** A pharmacy text in shop words, when this is a store. */
export function shopWords(text: string): string {
  if (current !== 'store' || !QUICK.test(text)) return text;
  let s = text;
  for (const [re, to] of WORDS) s = s.replace(re, to);
  return s;
}

// Skip what people type and what the shop owns by name (product names, the shop name on bills).
const SKIP = 'input, textarea, select, [contenteditable], .raw, [translate="no"], .receipt, .receipt-paper';
const skip = (el: Element | null) => !!el && !!el.closest(SKIP);

function fixText(node: Text) {
  const v = node.nodeValue;
  if (!v || !QUICK.test(v) || skip(node.parentElement)) return;
  const n = shopWords(v);
  if (n !== v) node.nodeValue = n;
}
function fixElement(el: Element) {
  if (skip(el)) return;
  for (const a of ['placeholder', 'title', 'aria-label'] as const) {
    const v = el.getAttribute(a);
    if (v && QUICK.test(v)) { const n = shopWords(v); if (n !== v) el.setAttribute(a, n); }
  }
}
function fixTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return fixText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  fixElement(el);
  if (!QUICK.test(el.textContent ?? '') && !el.querySelector('[placeholder],[title]')) return;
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
