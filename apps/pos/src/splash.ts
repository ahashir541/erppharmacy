// The opening animation lives in index.html so it shows before any script loads. When the first
// real screen is ready, the ring completes, the logo glides to its place and the splash goes.
let gone = false;

// Only if opening takes unusually long, say so (feedback without noise). Here, not inline in index.html:
// Nuskha's security policy allows no inline scripts.
const slowTimer = window.setTimeout(() => { if (!gone) document.getElementById('splash')?.classList.add('slow'); }, 7000);

export function hideSplash() {
  if (gone) return;
  gone = true;
  window.clearTimeout(slowTimer);
  const el = document.getElementById('splash');
  if (!el) return;
  el.classList.add('done');
  window.setTimeout(() => el.remove(), 900);
}
