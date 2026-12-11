import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const SRV = 'D:/Nuskha/1 Code (Nuskha ka asal software)/apps/server';
const { chromium } = createRequire(SRV + '/package.json')('playwright-core');
const port = 5197, base = `http://localhost:${port}`; const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nuskha-shop-'));
const server = spawn(process.execPath, ['medflow-server.mjs', '--port', String(port), '--data', path.join(scratch, 'd'), '--backups', path.join(scratch, 'b')], { cwd: SRV + '/release/Nuskha', stdio: 'ignore' });
process.on('exit', () => { try { server.kill(); } catch {} });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; ; i++) { try { if ((await fetch(`${base}/api/status`)).ok) break; } catch {} if (i > 90) throw new Error('no start'); await wait(1000); }
const b = await chromium.launch({ channel: 'msedge' }); const page = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
await page.addInitScript(() => { try { localStorage.setItem('nuskha.office.menu', 'open'); } catch {} });
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
const ok = (n, c) => console.log(c ? 'PASS' : 'FAIL', n);
try {
  await page.goto(base);
  await page.getByText('Set up my pharmacy or general store').click();
  await page.getByLabel('Pharmacy name *').fill('Shop Test'); await page.getByLabel('City').fill('Lahore'); await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel("Owner's name *").fill('Owner'); await page.getByLabel('Owner PIN (4–6 digits) *').fill('2580'); await page.getByLabel('PIN again *').fill('2580');
  await page.getByRole('button', { name: 'Next' }).click(); await page.getByLabel('Bill prefix *').fill('MT'); await page.locator('form button.btn.primary').click();
  await page.getByText('Nuskha is set up').waitFor({ timeout: 90000 }); await page.getByRole('button', { name: 'Open Nuskha' }).click();
  await page.locator('.pin-input').fill('2580'); await page.keyboard.press('Enter'); await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });
  // product with purchase price
  await page.getByRole('button', { name: 'Products & stock' }).first().click();
  await page.getByRole('button', { name: 'Products & stock' }).first().click();
  await page.getByRole('button', { name: '+ Add product' }).click();
  await page.getByLabel('Product name *').fill('Test Tablet 10mg'); await page.getByLabel(/^Selling price/).fill('100'); await page.getByLabel(/^Purchase price/).fill('0.7');
  await page.getByRole('button', { name: 'Save product' }).click(); await wait(2500);
  await page.getByRole('button', { name: 'Suppliers' }).first().click();
  await page.getByRole('button', { name: '+ New supplier' }).click();
  await page.getByLabel('Name *').fill('Prince Medical'); await page.getByRole('button', { name: 'Save supplier' }).click(); await wait(1500);
  // Shops we supply: add a shop
  await page.getByRole('tab', { name: 'Shops we supply' }).click(); await wait(800);
  await page.getByRole('button', { name: '+ New shop' }).click();
  await page.getByLabel('Shop name *').fill('Ali Medical Store'); await page.getByLabel('Owner / contact person').fill('Ali');
  await page.getByLabel('Mobile / WhatsApp').fill('03001234567'); await page.getByLabel('Bill').selectOption('weekly');
  await page.getByRole('button', { name: 'Save shop' }).click(); await wait(1500);
  ok('shop added to Shops we supply', /Ali Medical Store/.test(await page.locator('table').first().innerText()) && /Weekly/.test(await page.locator('table').first().innerText()));
  await page.screenshot({ path: path.join(os.tmpdir(), 'shop-1-list.png') });
  // counter: receive a delivery, then sell to the shop
  await page.locator('.office-top').getByRole('button', { name: /^Counter/ }).click();
  await page.getByLabel('Opening cash (Rs)').fill('5000'); await page.getByRole('button', { name: 'Open shift' }).click();
  const search = page.getByPlaceholder(/scan|search/i).first(); await search.waitFor({ timeout: 20000 });
  await page.screenshot({ path: path.join(os.tmpdir(), 'shop-2-counter.png') });
  await page.getByRole('button', { name: 'Delivery' }).click(); await wait(1000);
  await page.locator('.modal-backdrop select').first().selectOption({ label: 'Prince Medical' });
  await page.getByPlaceholder('Search product: name, formula or barcode, then Enter').fill('Test'); await page.locator('.grn-search .results li').first().waitFor({ timeout: 15000 }); await page.keyboard.press('Enter'); await wait(800);
  const grn = page.locator('.grn-table tbody tr').first();
  await grn.locator('input').nth(0).fill('50'); await grn.locator('input').nth(2).fill('70');
  await page.screenshot({ path: path.join(os.tmpdir(), 'shop-3-delivery.png') });
  await page.getByRole('button', { name: 'Save delivery (Ctrl+S)' }).click(); await wait(900);
  ok('delivery received from the counter', /Delivery received/.test(await page.locator('body').innerText()));
  await page.getByRole('button', { name: 'Shop sale' }).click(); await wait(1000);
  await page.screenshot({ path: path.join(os.tmpdir(), 'shop-4-picker.png') });
  await page.locator('.shop-list button', { hasText: 'Ali Medical Store' }).click(); await wait(800);
  ok('shop chosen as customer, marked Wholesale', /Wholesale/.test(await page.locator('.posc-cust').innerText()));
  await search.fill('Test'); await page.locator('.results li').first().waitFor({ timeout: 15000 }); await page.keyboard.press('Enter'); await wait(2500);
  const price = await page.locator('.cart-row input[aria-label]').nth(1).inputValue();
  ok(`price is wholesale, not retail (${price})`, Number(price) === 7);
  await page.screenshot({ path: path.join(os.tmpdir(), 'shop-5-cart.png') });
  await page.keyboard.press('F12');
  const done = await page.getByText('Sale complete').waitFor({ timeout: 15000 }).then(() => true, () => false);
  ok('sale to the shop completes on khata', done);
  await page.keyboard.press('Escape'); await wait(800);
  // office: shop owes, bills, PDF, WhatsApp
  await page.getByRole('button', { name: /Back office|Office/ }).first().click().catch(() => {}); await wait(1500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nuskha:go', { detail: 'suppliers' }))); await wait(1500);
  await page.getByRole('tab', { name: 'Shops we supply' }).click(); await wait(1500);
  const row = await page.locator('table tbody tr').first().innerText();
  ok('the shop owes the sale', /Ali Medical Store/.test(row) && /Rs/.test(row) && /Remind/.test(row));
  await page.getByRole('button', { name: 'Bills', exact: true }).first().click(); await wait(1500);
  ok('bills list shows this week (Running)', /Running/.test(await page.locator('.modal-backdrop').innerText()));
  await page.screenshot({ path: path.join(os.tmpdir(), 'shop-6-bills.png') });
  const html = await page.evaluate(async () => { const b = await (window).__nuskhaBillProbe?.(); return b ?? null; });
  await page.locator('.modal-backdrop').getByRole('button', { name: 'PDF' }).first().click(); await wait(1500);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  const bill = frame ? await frame.locator('body').innerText().catch(() => '') : '';
  ok('PDF bill has the shop, the item and the balance', /Ali Medical Store/.test(bill) && /Test Tablet/.test(bill) && /Balance due/.test(bill));
  if (frame) { const p2 = await b.newPage(); await p2.setContent(await frame.content()); await p2.pdf?.({ path: path.join(os.tmpdir(), 'shop-bill.pdf') }).catch(() => {}); await p2.screenshot({ path: path.join(os.tmpdir(), 'shop-7-pdf.png'), fullPage: true }); await p2.close(); }
  const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }).catch(() => null), page.locator('.modal-backdrop').getByRole('button', { name: 'WhatsApp' }).first().click()]);
  await wait(1500);
  ok('WhatsApp opens to the shop with the bill', !!popup && /923001234567/.test(popup.url()) && /Balance%20due|Balance\+due|Balance/.test(decodeURIComponent(popup.url())));
  if (!popup) console.log('msg:', await page.locator('.modal-backdrop').innerText()); else console.log('url:', popup.url().slice(0, 160));
  if (popup) await popup.close();
  void html;
  ok('no screen errors', errs.length === 0); if (errs.length) console.log(errs.slice(0, 3));
} catch (e) { console.log('FAILED', e.message.split('\n')[0]); await page.screenshot({ path: path.join(os.tmpdir(), 'shop-fail.png') }); }
finally { await b.close(); server.kill(); }
