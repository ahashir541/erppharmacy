// The opening animation lives in index.html so it shows before any script loads. When the first
// real screen is ready, the ring completes, the logo glides to its place and the splash goes.
let gone = false;

export function hideSplash() {
  if (gone) return;
  gone = true;
  const w = window as unknown as { __splashSlow?: number };
  if (w.__splashSlow) window.clearTimeout(w.__splashSlow);
  const el = document.getElementById('splash');
  if (!el) return;
  el.classList.add('done');
  window.setTimeout(() => el.remove(), 900);
}
