// 1.2.0 Nuskha AI, checked in the real program. The AI's answers are stood in for (the cloud AI
// needs the provider key); everything around them is real: microphone and photo at the counter,
// matching to stock, the review, adding to the bill, learning corrections, Munshi's page, and the
// real /api/ai answer when no licence is entered.
// Run after `node build.mjs`: node e2e/v120.e2e.mjs  (E2E_SHOTS=<folder> saves screenshots)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const release = path.resolve(here, '../release/Nuskha');
const fixture = path.join(here, 'fixtures', 'inventory-karachi.csv');
const photo = path.resolve(here, '../../pos/public/icon-512.png');
const port = 5191;
const base = `http://localhost:${port}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nuskha-120-'));
const shots = process.env.E2E_SHOTS;
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

const server = spawn(process.execPath, ['medflow-server.mjs', '--port', String(port), '--data', path.join(scratch, 'data'), '--backups', path.join(scratch, 'backups')],
  { cwd: release, stdio: 'ignore' });
process.on('exit', () => { try { server.kill(); } catch { /* gone */ } });
for (let i = 0; ; i++) {
  try { if ((await fetch(`${base}/api/status`)).ok) break; } catch { /* starting */ }
  if (i > 90) { console.error('Nuskha did not start'); process.exit(1); }
  await new Promise((r) => setTimeout(r, 1000));
}

const browser = await chromium.launch({ channel: 'msedge', headless: !process.argv.includes('--headed'),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['microphone'] });
const page = await ctx.newPage();
await page.addInitScript(() => { try { localStorage.setItem('nuskha.office.menu', 'open'); } catch {} }); // full menu, as these tests click page names
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
const aiCalls = []; const learned = [];
let realAiAnswer = null;
await page.route('**/api/ai', async (route) => {
  const body = JSON.parse(route.request().postData() ?? '{}');
  aiCalls.push(body.task);
  if (body.task === 'ping') { // the real server answers this one
    const r = await route.fetch(); realAiAnswer = { status: r.status(), body: await r.text() }; return route.fulfill({ response: r });
  }
  const result = body.task === 'voice'
    ? { text: 'do patte Panadol aur ek Augmentin 625', lines: [{ name: 'Panadol Tablets', qty: 2, unit: 'strip' }, { name: 'Augmentin', strength: '625mg', qty: 1, unit: 'strip' }] }
    : body.task === 'rx'
      ? { doctor: 'Ahmed', lines: [{ read: 'Brufn 400', name: 'Brufen', strength: '400mg', dose: '1 tablet three times a day after meals', days: 5, qty: 15, confidence: 0.9 },
                                   { read: 'Klrcid ?', name: 'Klaricid', strength: '', confidence: 0.3 }] }
      : { answer: 'Focus on your best sellers.' };
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result, used: 1, limit: 2000 }) });
});
// This test shop has Nuskha Pro (in a real shop the licence from HQ says so): mic and camera are on.
await page.route('**/api/call', async (route) => {
  let fn = '';
  try { fn = JSON.parse(route.request().postData() ?? '{}').fn; } catch { /* not JSON */ }
  if (fn !== 'pos_context') return route.fallback();
  const r = await route.fetch();
  const j = await r.json();
  const ctx = j.r;
  if (ctx?.settings) ctx.settings.ai = true;
  return route.fulfill({ response: r, json: j });
});
await page.route('**/api/ai/learn', async (route) => { learned.push(JSON.parse(route.request().postData() ?? '{}')); return route.fallback(); });

try {
  await page.goto(base);
  await page.getByText('Set up my pharmacy or general store').click();
  await page.getByLabel('Pharmacy name *').fill('AI Pharmacy');
  await page.getByLabel('City').fill('Karachi');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel("Owner's name *").fill('Owner');
  await page.getByLabel('Owner PIN (4–6 digits) *').fill('2580');
  await page.getByLabel('PIN again *').fill('2580');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('Bill prefix *').fill('AI');
  await page.locator('form button.btn.primary').click();
  await page.getByText('Nuskha is set up').waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Open Nuskha' }).click();
  await page.locator('.pin-input').fill('2580');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Products & stock' }).first().click();
  await page.getByRole('button', { name: /^Import \(Excel/ }).click();
  await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles(fixture);
  await page.getByRole('button', { name: /^Import \d+ medicines$/ }).click();
  await page.getByText('Stock added').waitFor({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Done' }).click();

  // The real server without a licence: a clear message, no crash.
  realAiAnswer = await page.evaluate(async () => {
    const t = localStorage.getItem('medflow.server-token') ?? Object.values(localStorage).find((v) => /^[\w-]{20,}$/.test(String(v)));
    const r = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: JSON.stringify({ task: 'ping' }) });
    return { status: r.status, body: await r.text() };
  });
  check('without a licence, Nuskha AI says to enter the key', /licence/i.test(realAiAnswer?.body ?? ''), `${realAiAnswer?.status} ${realAiAnswer?.body?.slice(0, 80)}`);

  // ---- Munshi ----
  await page.getByRole('button', { name: 'Nuskha AI' }).first().click();
  await page.getByText('Regular customers found').waitFor();
  await page.getByLabel('Ask Nuskha AI').fill('How much did we sell today?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  check('Munshi answers everyday questions on this PC (no internet call)', await page.getByText(/^No sale yet today\./).waitFor({ timeout: 10_000 }).then(() => true, () => false)
    && !aiCalls.includes('munshi'));
  await page.getByLabel('Ask Nuskha AI').fill('How can I grow the business?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  check('Munshi answers in the chat', await page.getByText('Focus on your best sellers.', { exact: true }).waitFor({ timeout: 10_000 }).then(() => true, () => false));
  check('Munshi lists load (monthly reminders, found regulars)', await page.getByText('No regular customer').waitFor({ timeout: 15_000 }).then(() => true, () => false)
    && await page.getByText('Nothing new yet').waitFor({ timeout: 15_000 }).then(() => true, () => false));
  check('Munshi shows the uses left', await page.getByText(/1999 of 2000 Nuskha AI uses left/).isVisible());
  if (shots) await page.screenshot({ path: path.join(shots, '120-munshi.png') });

  // ---- Counter: voice ----
  await page.getByRole('button', { name: /^Counter/ }).last().click();
  await page.getByLabel('Opening cash (Rs)').fill('5000');
  await page.getByRole('button', { name: 'Open shift' }).click();
  await page.getByRole('button', { name: /Speak the order/ }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: /Speak the order/ }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: /Stop recording/ }).click();
  await page.getByRole('heading', { name: /Voice order/ }).waitFor({ timeout: 15_000 });
  await page.getByText('Finding in stock').waitFor({ state: 'detached', timeout: 15_000 });
  const voiceRows = await page.locator('.ai-table tbody tr').count();
  check('voice: what was heard is listed and matched to stock', voiceRows === 2 && (await page.locator('.ai-table select').first().inputValue()) !== '', `${voiceRows} lines`);
  if (shots) await page.screenshot({ path: path.join(shots, '120-voice-review.png') });
  await page.getByRole('button', { name: 'Add to bill' }).click();
  await page.locator('.cart .cart-row').nth(1).waitFor({ timeout: 10_000 }).catch(() => {});
  const billRows = await page.locator('.cart > .cart-row, .cart .cart-line, .cart [data-line]').count();
  check('voice: lines go on the bill', billRows >= 2, `${billRows} lines on the bill`);

  // ---- Counter: prescription photo ----
  await page.locator('.ai-buttons input[type=file]').setInputFiles(photo);
  await page.getByRole('heading', { name: /^Prescription$/ }).waitFor({ timeout: 15_000 });
  await page.getByText('Finding in stock').waitFor({ state: 'detached', timeout: 15_000 });
  check('rx: unclear line is marked and left unticked', await page.getByText('Unclear, please check').isVisible()
    && !(await page.locator('.ai-table tbody tr').nth(1).locator('input[type=checkbox]').isChecked()));
  check('rx: Brufen 400 matched to the 400 mg tablet', /400/i.test(await page.locator('.ai-table tbody tr').first().locator('select option:checked').innerText()) && !/SUSP/i.test(await page.locator('.ai-table tbody tr').first().locator('select option:checked').innerText()),
    await page.locator('.ai-table tbody tr').first().locator('select option:checked').innerText());
  check('rx: dose shown in plain words', await page.getByText(/three times a day after meals · 5 days/).isVisible());
  if (shots) await page.screenshot({ path: path.join(shots, '120-rx-review.png') });
  await page.getByRole('button', { name: 'Add to bill' }).click();
  await page.waitForTimeout(1500);
  check('rx: confirmed line is remembered for next time', learned.some((l) => (l.lines ?? []).some((x) => x.read === 'Brufn 400')), JSON.stringify(learned).slice(0, 100));
  check('no errors in the browser', problems.length === 0, problems.join(' | '));
} catch (e) {
  check('run', false, e.message);
} finally {
  await browser.close();
  console.log(`\n${results.filter(Boolean).length} passed, ${results.filter((x) => !x).length} failed`);
  process.exit(results.every(Boolean) ? 0 : 1);
}
