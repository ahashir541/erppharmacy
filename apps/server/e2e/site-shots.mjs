// Screenshots of the current Nuskha for the website (site/img). Demo data only: the browser
// practice pharmacy (POS dev server) for the office pages, and a scratch copy of the real program
// (release/Nuskha) for Voice, Prescription and Nuskha AI, whose AI answers are stood in for.
// Run: start the POS dev server on 5288 (npx vite --port 5288 in apps/pos), build the release,
// then: node e2e/site-shots.mjs [--only practice|ai]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../../site/img');
const raw = fs.mkdtempSync(path.join(os.tmpdir(), 'nuskha-shots-'));
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const dev = 'http://localhost:5288';
const browser = await chromium.launch({ channel: 'msedge', headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const saved = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Saves a PNG of the page; turned into .webp sizes at the end. */
async function shot(page, name, opts = {}) {
  const file = path.join(raw, `${name}.png`);
  await page.screenshot({ path: file, ...opts });
  saved.push({ name, file, sizes: opts.sizes ?? [1600, 960, 520] });
  console.log('shot', name);
}

// A week of sample sales in the practice pharmacy, so the dashboard and reports are not empty.
const SEED = `(async () => {
  const m = await import('/src/backend/local.ts');
  const b = await m.openLocalBackend();
  const db = b.db;
  const ctx = await b.context();
  const owner = ctx.staff.find((s) => s.kind === 'owner');
  const sid = crypto.randomUUID();
  await b.startSession(owner.id, sid);
  let shift = ctx.open_shift?.drawer_session_id;
  if (!shift) shift = await b.openShift(ctx.drawers[0].id, 5000, sid);
  let seq = (await b.context()).next_invoice_seq;
  const names = ['Panadol', 'Brufen', 'Risek', 'Flagyl', 'Surbex', 'Calpol', 'Disprin', 'Softin', 'Arinac', 'Gravinate', 'Motilium', 'ORS', 'Nexum', 'Hydryllin', 'Polyfax', 'Panadol Extra'];
  const pool = [];
  for (const n of names) {
    const p = (await b.search(n)).find((x) => !x.rx_required && !x.is_controlled && x.stock_base > 0);
    if (!p) continue;
    const bt = (await b.batches(p.product_id)).filter((x) => x.qty_base > 0);
    if (bt.length) pool.push({ p, bt });
  }
  const weights = [3, 2, 3, 1, 2, 2, 1, 1, 2, 1, 1, 2, 1, 1, 1, 2];
  const pick = () => { let r = Math.random() * weights.slice(0, pool.length).reduce((a, c) => a + c, 0); for (let i = 0; i < pool.length; i++) { r -= weights[i]; if (r <= 0) return pool[i]; } return pool[0]; };
  const step = ctx.settings.rounding_step || 1;
  const perDay = [9, 12, 8, 14, 11, 10, 18];
  const made = [];
  for (let d = 0; d < 7; d++) for (let k = 0; k < perDay[d]; k++) {
    const lines = []; const used = new Set();
    for (let j = 0, c = 1 + Math.floor(Math.random() * 3); j < c; j++) {
      const it = pick(); if (used.has(it.p.product_id)) continue; used.add(it.p.product_id);
      const unit = it.p.units.find((u) => u.factor > 1 && u.factor < 50) || it.p.units[0];
      const batch = it.bt[0]; const price = batch.prices[unit.product_unit_id] ?? unit.price; if (!price) continue;
      const qty = 1 + Math.floor(Math.random() * 2); if (qty * unit.factor > batch.qty_base) continue;
      lines.push({ id: crypto.randomUUID(), product_unit_id: unit.product_unit_id, batch_id: batch.batch_id, qty, unit_price: price, line_discount: 0 });
    }
    if (!lines.length) continue;
    const grand = Math.round(lines.reduce((a, l) => a + l.qty * l.unit_price, 0) / step) * step;
    const method = Math.random() < 0.7 ? 'cash' : (Math.random() < 0.5 ? 'card' : 'jazzcash');
    try {
      const r = await b.postSale({ id: crypto.randomUUID(), local_seq: seq++, sold_at: new Date().toISOString(), drawer_session_id: shift,
        customer_id: null, customer_account_id: null, bill_discount: 0, grand_total: grand, notes: null, lines,
        payments: method === 'cash' ? [{ method: 'cash', tendered: grand }] : [{ method, amount: grand }], approvals: {} }, sid);
      made.push({ id: r.sale_id, back: 6 - d, hour: 9 + Math.floor(Math.random() * 12) });
    } catch { /* skip */ }
  }
  await db.exec('set session_replication_role = replica');
  for (const s of made) if (s.back) await db.query("update sales set sold_at = date_trunc('day', sold_at) - ($2 || ' days')::interval + ($3 || ' hours')::interval, business_date = business_date - $2::int where id = $1", [s.id, String(s.back), String(s.hour)]);
  await db.exec('set session_replication_role = origin');
  await b.endSession(sid, 'logout');
  await db.close();
  return made.length;
})()`;

async function signIn(page) {
  await page.getByRole('heading', { name: 'Select your profile' }).waitFor({ timeout: 120_000 });
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
  await wait(2500);
  await shot(page, 'signin');
  await page.getByText('Syed Hashir Ali').first().click();
  await page.keyboard.type('1470');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30_000 });
}
const go = async (page, key, ms = 2500) => { await page.evaluate((k) => window.dispatchEvent(new CustomEvent('nuskha:go', { detail: k })), key); await wait(ms); };

async function practice() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('page error:', e.message));
  await page.goto(`${dev}/src/util.ts`);
  console.log('sample sales:', await page.evaluate(SEED));
  await page.goto(dev);
  await signIn(page);
  await wait(3000);
  await shot(page, 'dashboard');
  for (const [key, name] of [['products', 'products'], ['expiry', 'expiry'], ['customers', 'udhaar'], ['whatsapp', 'whatsapp'], ['reports', 'reports'], ['purchases', 'purchases'], ['invoices', 'invoices']]) {
    await go(page, key);
    if (key === 'reports') { await page.getByRole('button', { name: 'Last 7 Days' }).click().catch(() => {}); await wait(1500); }
    await shot(page, name);
  }
  // The counter with a bill on it.
  await page.getByRole('button', { name: /^Counter/ }).first().click();
  const open = page.getByRole('button', { name: 'Open shift' });
  if (await open.isVisible({ timeout: 4000 }).catch(() => false)) { await page.getByLabel(/Opening cash/).fill('5000'); await open.click(); }
  const search = page.getByPlaceholder(/medicine|search/i).first();
  await search.waitFor({ timeout: 20_000 });
  for (const q of ['Panadol 500', 'Risek', 'Surbex', 'Calpol']) {
    await search.fill(q); await page.locator('.results li').first().waitFor({ timeout: 10_000 }); await wait(300); await page.keyboard.press('Enter'); await wait(700);
  }
  await page.mouse.move(5, 5); await wait(4500);
  await shot(page, 'pos');
  await ctx.close();

  // Phone: the owner's dashboard.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const p2 = await phone.newPage();
  await p2.goto(`${dev}/src/util.ts`);
  await p2.evaluate(SEED);
  await p2.goto(dev);
  await p2.getByRole('heading', { name: 'Select your profile' }).waitFor({ timeout: 120_000 });
  await p2.getByText('Syed Hashir Ali').first().click();
  await p2.keyboard.type('1470'); await p2.keyboard.press('Enter');
  await p2.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30_000 });
  await wait(3000);
  await shot(p2, 'phone', { sizes: [780, 390] });
  await phone.close();
}

async function ai() {
  const release = path.resolve(here, '../release/Nuskha');
  const fixture = path.join(here, 'fixtures', 'inventory-karachi.csv');
  const photo = path.resolve(here, '../../pos/public/icon-512.png');
  const port = 5193; const base = `http://localhost:${port}`;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nuskha-shots-srv-'));
  const server = spawn(process.execPath, ['medflow-server.mjs', '--port', String(port), '--data', path.join(scratch, 'data'), '--backups', path.join(scratch, 'backups')], { cwd: release, stdio: 'ignore' });
  process.on('exit', () => { try { server.kill(); } catch { /* gone */ } });
  for (let i = 0; ; i++) { try { if ((await fetch(`${base}/api/status`)).ok) break; } catch { /* starting */ } if (i > 90) throw new Error('Nuskha did not start'); await wait(1000); }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, permissions: ['microphone'] });
  const page = await ctx.newPage();
  await page.route('**/api/ai', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    const result = body.task === 'voice'
      ? { text: 'do patte Panadol, ek Augmentin 625 aur ek Risek', lines: [{ name: 'Panadol Tablets', qty: 2, unit: 'strip' }, { name: 'Augmentin', strength: '625mg', qty: 1, unit: 'strip' }, { name: 'Risek', strength: '20mg', qty: 1, unit: 'strip' }] }
      : body.task === 'rx'
        ? { doctor: 'Ahmed', lines: [{ read: 'Brufen 400', name: 'Brufen', strength: '400mg', dose: '1 tablet three times a day after meals', days: 5, qty: 15, confidence: 0.92 },
                                     { read: 'Risek 20', name: 'Risek', strength: '20mg', dose: '1 capsule before breakfast', days: 14, qty: 14, confidence: 0.88 },
                                     { read: 'Klrcid ?', name: 'Klaricid', strength: '', confidence: 0.3 }] }
        : { answer: 'Aaj 23 bill bane, sale Rs 18,460 aur profit Rs 3,120.\nSab se zyada: Panadol 500mg (14 patte), Risek 20mg (9 patte).\n3 dawaiyan khatam hone wali hain: Augmentin 625, Brufen 400, Calpol Syrup.' };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result, used: 12, limit: 2000 }) });
  });
  await page.goto(base);
  await page.getByText('Set up my pharmacy or general store').click();
  await page.getByLabel('Pharmacy name *').fill('Al-Shifa Pharmacy');
  await page.getByLabel('City').fill('Lahore');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel("Owner's name *").fill('Owner');
  await page.getByLabel('Owner PIN (4–6 digits) *').fill('2580');
  await page.getByLabel('PIN again *').fill('2580');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('Bill prefix *').fill('AS');
  await page.locator('form button.btn.primary').click();
  await page.getByText('Nuskha is set up').waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Open Nuskha' }).click();
  await page.locator('.pin-input').fill('2580');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 20_000 });
  // The licence reminder is for real shops; keep it out of the pictures.
  await page.addStyleTag({ content: '.licence-bar, .lic-bar { display: none !important; }' });
  await page.getByRole('button', { name: 'Later' }).click({ timeout: 3000 }).catch(() => {});
  await page.getByRole('button', { name: 'Products & stock' }).first().click();
  await page.getByRole('button', { name: /^Import \(Excel/ }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture);
  await page.getByRole('button', { name: /^Import \d+ medicines$/ }).click();
  await page.getByText('Stock added').waitFor({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'Nuskha AI' }).first().click();
  await wait(1500);
  const box = page.getByLabel('Ask Nuskha AI');
  await box.fill('What is running low?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.getByText(/Aaj 23 bill/).waitFor({ timeout: 10_000 });
  await wait(800);
  await shot(page, 'ai');

  await page.getByRole('button', { name: /^Counter/ }).last().click();
  await page.getByLabel('Opening cash (Rs)').fill('5000');
  await page.getByRole('button', { name: 'Open shift' }).click();
  await page.getByRole('button', { name: /Speak the order/ }).click();
  await wait(1500);
  await page.getByRole('button', { name: /Stop recording/ }).click();
  await page.getByRole('heading', { name: /Voice order/ }).waitFor({ timeout: 15_000 });
  await page.getByText('Finding in stock').waitFor({ state: 'detached', timeout: 15_000 });
  await wait(600);
  await shot(page, 'voice');
  await page.getByRole('button', { name: 'Add to bill' }).click();
  await wait(1200);
  await page.locator('.ai-buttons input[type=file]').setInputFiles(photo);
  await page.getByRole('heading', { name: /^Prescription$/ }).waitFor({ timeout: 15_000 });
  await page.getByText('Finding in stock').waitFor({ state: 'detached', timeout: 15_000 });
  await wait(600);
  await shot(page, 'prescription');
  await ctx.close();
  server.kill();
}

/** PNG → .webp at each width, made by the browser itself (no extra tools). */
async function toWebp() {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent('<html><body></body></html>');
  for (const s of saved) {
    const b64 = fs.readFileSync(s.file).toString('base64');
    for (const [i, w] of s.sizes.entries()) {
      const data = await page.evaluate(async ({ b64, w }) => {
        const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
        const c = document.createElement('canvas'); c.width = w; c.height = Math.round(img.height * w / img.width);
        const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
        return c.toDataURL('image/webp', 0.86).split(',')[1];
      }, { b64, w });
      const suffix = ['', '-sm', '-xs'][i];
      fs.writeFileSync(path.join(out, `${s.name}${suffix}.webp`), Buffer.from(data, 'base64'));
    }
  }
  await ctx.close();
}

try {
  if (only !== 'ai') await practice();
  if (only !== 'practice') await ai();
  await toWebp();
  console.log(`done: ${saved.length} screens → ${out}`);
} catch (e) {
  console.error('FAILED', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
