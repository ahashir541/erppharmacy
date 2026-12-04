// The picture that goes with an udhaar reminder on WhatsApp: the Nuskha logo, "Payment Reminder",
// how much the customer has to give, and the shop's name at the bottom. Drawn on a canvas (no
// network, no fonts to download), 1200 × 760 so it stays sharp on any phone.

const NAVY = '#1a1446';
const GOLD = '#f5a623';
const FONT = 'Inter, "Segoe UI", system-ui, sans-serif';

/** Rs. 1,200 (whole rupees, as people say it). */
export const rupees = (paisa: number) => `Rs. ${Math.round(Number(paisa) / 100).toLocaleString('en-US')}`;

function round(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** The Nuskha logo: navy circle, white smile, gold dot. (x, y) is the top left, s the size. */
function logo(c: CanvasRenderingContext2D, x: number, y: number, s: number) {
  const k = s / 64;
  c.save();
  c.translate(x, y);
  c.scale(k, k);
  c.fillStyle = NAVY;
  c.beginPath(); c.arc(32, 32, 32, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#fff'; c.lineWidth = 7; c.lineCap = 'round';
  c.beginPath(); c.moveTo(15, 28); c.bezierCurveTo(15, 44, 22, 50, 32, 50); c.bezierCurveTo(42, 50, 49, 44, 49, 28); c.stroke();
  c.fillStyle = GOLD;
  c.beginPath(); c.arc(32, 22, 5.5, 0, Math.PI * 2); c.fill();
  c.restore();
}

/** A bell in a soft circle, tilted, like a ringing reminder. */
function bell(c: CanvasRenderingContext2D, cx: number, cy: number) {
  c.save();
  c.fillStyle = '#fff4dc';
  c.beginPath(); c.arc(cx, cy, 92, 0, Math.PI * 2); c.fill();
  c.translate(cx, cy); c.rotate(-0.28);
  c.strokeStyle = NAVY; c.lineWidth = 9; c.lineJoin = 'round'; c.lineCap = 'round';
  c.beginPath();
  c.moveTo(-42, 26); c.lineTo(42, 26);
  c.moveTo(-34, 26); c.bezierCurveTo(-34, -6, -30, -40, 0, -42); c.bezierCurveTo(30, -40, 34, -6, 34, 26);
  c.stroke();
  c.fillStyle = GOLD;
  c.beginPath(); c.arc(0, 40, 11, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(0, -50, 7, 0, Math.PI * 2); c.fillStyle = NAVY; c.fill();
  // ringing lines
  c.strokeStyle = GOLD; c.lineWidth = 7;
  c.beginPath(); c.arc(0, -4, 66, -0.5, 0.25); c.stroke();
  c.beginPath(); c.arc(0, -4, 66, Math.PI - 0.25, Math.PI + 0.5); c.stroke();
  c.restore();
}

/** Shrinks the font until the text fits the width. */
function fit(c: CanvasRenderingContext2D, text: string, weight: number, size: number, max: number) {
  let s = size;
  do { c.font = `${weight} ${s}px ${FONT}`; s -= 2; } while (c.measureText(text).width > max && s > 18);
}

export function udhaarCard(p: { amountPaisa: number; pharmacy: string }): Promise<Blob> {
  const W = 1200, H = 760;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d')!;

  // Page and card
  c.fillStyle = '#f3f2fb'; c.fillRect(0, 0, W, H);
  c.save();
  c.shadowColor = 'rgba(26,20,70,.14)'; c.shadowBlur = 50; c.shadowOffsetY = 18;
  round(c, 60, 56, W - 120, H - 112, 44); c.fillStyle = '#fff'; c.fill();
  c.restore();
  // Top band in brand navy, with a gold edge
  c.save();
  round(c, 60, 56, W - 120, H - 112, 44); c.clip();
  c.fillStyle = NAVY; c.fillRect(60, 56, W - 120, 132);
  c.fillStyle = GOLD; c.fillRect(60, 188, W - 120, 6);
  c.restore();

  // Logo + name on the band
  c.save();
  c.fillStyle = '#fff'; c.beginPath(); c.arc(140, 122, 40, 0, Math.PI * 2); c.fill();
  c.restore();
  logo(c, 106, 88, 68);
  c.fillStyle = '#fff'; c.font = `800 44px ${FONT}`; c.textBaseline = 'middle';
  c.fillText('Nuskha', 200, 122);
  c.font = `600 24px ${FONT}`; c.fillStyle = 'rgba(255,255,255,.7)'; c.textAlign = 'right';
  c.fillText(new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }), W - 110, 122);
  c.textAlign = 'left';

  // Body
  c.textBaseline = 'alphabetic';
  c.fillStyle = NAVY; c.font = `800 52px ${FONT}`;
  c.fillText('Payment Reminder', 120, 300);
  c.fillStyle = '#5b6678'; c.font = `500 34px ${FONT}`;
  c.fillText('Amount due', 120, 372);
  const amount = rupees(p.amountPaisa);
  fit(c, amount, 800, 120, 640);
  c.fillStyle = '#13202e';
  c.fillText(amount, 116, 498);
  bell(c, 930, 390);

  // Shop name at the bottom
  c.fillStyle = '#eceef4'; c.fillRect(120, 560, W - 240, 3);
  const shop = (p.pharmacy || '').toUpperCase();
  c.fillStyle = '#45556a';
  fit(c, shop, 700, 34, W - 240);
  if ('letterSpacing' in c) (c as unknown as { letterSpacing: string }).letterSpacing = '3px';
  c.fillText(shop, 120, 630);

  return new Promise((ok, fail) => cv.toBlob((b) => (b ? ok(b) : fail(new Error('Could not make the picture'))), 'image/png'));
}
