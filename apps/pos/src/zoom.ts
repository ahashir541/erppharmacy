// Screen size for the whole software on this PC (Small … Larger), remembered per PC.
// Ctrl + / Ctrl − / Ctrl 0 change it anywhere; Settings → Display and the office top bar show it.
export const SIZES = [0.8, 0.9, 1, 1.1, 1.25] as const;
export const SIZE_NAMES: Record<number, string> = { 0.8: 'Small', 0.9: 'Compact', 1: 'Normal', 1.1: 'Large', 1.25: 'Larger' };
const KEY = 'nuskha.zoom';

export function getZoom(): number {
  try { const z = Number(localStorage.getItem(KEY)); return (SIZES as readonly number[]).includes(z) ? z : 1; } catch { return 1; }
}

export function setZoom(z: number) {
  const v = (SIZES as readonly number[]).includes(z) ? z : 1;
  try { localStorage.setItem(KEY, String(v)); } catch { /* private window */ }
  applyZoom();
  window.dispatchEvent(new CustomEvent('nuskha:zoom', { detail: v }));
}

export function applyZoom() {
  const z = getZoom();
  const root = document.getElementById('root');
  if (root) {
    (root.style as CSSStyleDeclaration & { zoom: string }).zoom = z === 1 ? '' : String(z);
  }
  document.documentElement.dataset.zoom = String(z);
}

export const stepZoom = (dir: 1 | -1) => {
  const i = SIZES.indexOf(getZoom() as (typeof SIZES)[number]);
  const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, i + dir))]!;
  setZoom(next);
  return next;
};

/** Ctrl + / Ctrl − / Ctrl 0 anywhere in Nuskha, with a short note saying the new size. */
export function installZoomKeys() {
  applyZoom();
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    let z: number | null = null;
    if (e.key === '=' || e.key === '+') z = stepZoom(1);
    else if (e.key === '-' || e.key === '_') z = stepZoom(-1);
    else if (e.key === '0') { setZoom(1); z = 1; }
    if (z === null) return;
    e.preventDefault();
    showSizeNote(z);
  }, true);
}

let noteTimer = 0;
export function showSizeNote(z: number) {
  let el = document.getElementById('zoom-note');
  if (!el) {
    el = document.createElement('div');
    el.id = 'zoom-note';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = `Screen size: ${SIZE_NAMES[z] ?? ''} ${Math.round(z * 100)}%  ·  Ctrl 0 = normal`;
  el.classList.add('on');
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => el!.classList.remove('on'), 1800);
}
