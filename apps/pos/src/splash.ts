// The opening animation lives in index.html so it shows before any script loads: the Nuskha logo,
// its ring filling, and "Welcome" with the shop's name. It stays until the first real screen is
// ready (never a blank screen), and comes back whenever a screen is still loading.
import { useLayoutEffect } from 'react';

const NAME_KEY = 'nuskha.shopName';
const MIN_MS = 1900;           // long enough to read the welcome
const started = performance.now();
let gone = false;
let holds = 0;

const el = () => document.getElementById('splash');

// The shop's name from last time, at once (the server answers a moment later).
try {
  const saved = localStorage.getItem(NAME_KEY);
  const shop = el()?.querySelector('.shop');
  if (shop && saved) shop.textContent = saved;
} catch { /* private window */ }

// Only if opening takes unusually long, say so (feedback without noise). Here, not inline in index.html:
// Nuskha's security policy allows no inline scripts.
const slowTimer = window.setTimeout(() => { if (!gone) el()?.classList.add('slow'); }, 7000);

/** The shop's name for the welcome (kept for the next start). */
export function setSplashName(name: string | null | undefined) {
  const n = (name ?? '').trim();
  if (!n) return;
  try { localStorage.setItem(NAME_KEY, n); } catch { /* ignore */ }
  const shop = el()?.querySelector('.shop');
  if (shop && shop.textContent !== n) shop.textContent = n;
}

export function hideSplash() {
  if (gone || holds > 0) return;
  gone = true;
  window.clearTimeout(slowTimer);
  const wait = Math.max(0, MIN_MS - (performance.now() - started));
  window.setTimeout(() => {
    if (!gone) return;             // a screen started loading again meanwhile
    const s = el();
    if (!s) return;
    s.classList.add('done');
    window.setTimeout(() => { if (gone) s.hidden = true; }, 900);
  }, wait);
}

function showSplash() {
  const s = el();
  if (!s) return;
  gone = false;
  s.hidden = false;
  s.classList.remove('done', 'slow');
}

/** While mounted, the opening animation covers the screen (for screens that are still loading). */
export function useSplashWhileLoading() {
  useLayoutEffect(() => {
    holds++;
    showSplash();
    return () => { holds--; hideSplash(); };
  }, []);
}

/** A loading screen that is never blank: the logo and the welcome. */
export function SplashHold() {
  useSplashWhileLoading();
  return null;
}
