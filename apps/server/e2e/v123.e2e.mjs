import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const SRV = 'D:/Nuskha/1 Code (Nuskha ka asal software)/apps/server';
const { chromium } = createRequire(SRV + '/package.json')('playwright-core');
const port = 5196, base = `http://localhost:${port}`; const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nuskha-v123-'));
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
  await page.getByLabel('Pharmacy name *').fill('Pack Test'); await page.getByLabel('City').fill('Lahore'); await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel("Owner's name *").fill('Owner'); await page.getByLabel('Owner PIN (4–6 digits) *').fill('2580'); await page.getByLabel('PIN again *').fill('2580');
  await page.getByRole('button', { name: 'Next' }).click(); await page.getByLabel('Bill prefix *').fill('PT'); await page.locator('form button.btn.primary').click();
  await page.getByText('Nuskha is set up').waitFor({ timeout: 90000 }); await page.getByRole('button', { name: 'Open Nuskha' }).click();
  await page.locator('.pin-input').fill('2580'); await page.keyboard.press('Enter'); await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Products & stock' }).first().click();
  await page.getByRole('button', { name: '+ Add product' }).click();
  await page.getByLabel('Product name *').fill('Pampers Large'); await page.locator('label.field', { hasText: 'Smallest unit' }).locator('select').selectOption('piece'); await page.getByLabel(/^Selling price/).fill('700'); await page.getByLabel(/^Purchase price/).fill('600');
  await page.getByRole('button', { name: 'Save product' }).click(); await wait(2500);
  await page.getByRole('button', { name: 'Suppliers' }).first().click();
  await page.getByRole('button', { name: '+ New supplier' }).click();
  await page.getByLabel('Name *').fill('Prince Medical'); await page.getByRole('button', { name: 'Save supplier' }).click(); await wait(1500);
  // Two deliveries with no expiry date (diapers): this crashed the counter in 1.2.22.
  await page.locator('.office-top').getByRole('button', { name: /^Counter/ }).click();
  await page.getByLabel('Opening cash (Rs)').fill('5000'); await page.getByRole('button', { name: 'Open shift' }).click();
  const search = page.getByPlaceholder(/scan|search/i).first(); await search.waitFor({ timeout: 20000 });
  for (const [bn, q] of [['A1', '2'], ['B2', '3']]) {
    await page.getByRole('button', { name: 'Delivery' }).click(); await wait(1000);
    await page.locator('.modal-backdrop select').first().selectOption({ label: 'Prince Medical' });
    await page.getByPlaceholder('Search product: name, formula or barcode, then Enter').fill('Pampers'); await page.locator('.grn-search .results li').first().waitFor({ timeout: 15000 }); await page.keyboard.press('Enter'); await wait(800);
    const grn = page.locator('.grn-table tbody tr').first();
    await grn.locator('input').nth(0).fill(q); await grn.locator('input').nth(2).fill('600'); await grn.locator('input').nth(6).fill(bn);
    await page.getByRole('button', { name: 'Save delivery (Ctrl+S)' }).click(); await wait(1200);
    ok(`delivery ${bn} without expiry saved`, /Delivery received/.test(await page.locator('body').innerText()));
    await page.keyboard.press('Escape'); await wait(400);
  }
  await search.fill('Pampers'); await page.locator('.results li').first().waitFor({ timeout: 15000 }); await page.keyboard.press('Enter'); await wait(1500);
  ok('counter did not crash on stock without expiry', !/Something went wrong|had a problem/.test(await page.locator('body').innerText()) && (await page.locator('.cart-row').count()) === 1);
  await page.keyboard.press('F12');
  ok('sold', await page.getByText('Sale complete').waitFor({ timeout: 15000 }).then(() => true, () => false));
  await page.keyboard.press('Escape'); await wait(500);
  // Pack sizes in Edit product: 10 in a pack, half pack, the 4 left were whole packs.
  await page.getByRole('button', { name: /Back office|Office/ }).first().click().catch(() => {}); await wait(1500);
  if (await page.locator('.pin-input').count()) { await page.locator('.pin-input').fill('2580'); await page.keyboard.press('Enter'); await wait(1500); }
  await page.getByRole('button', { name: 'Products & stock' }).first().click(); await wait(1500);
  await page.locator('tr', { hasText: 'Pampers Large' }).getByRole('button', { name: 'Edit' }).click(); await wait(1500);
  const dlg = page.locator('.modal-backdrop');
  await dlg.getByLabel(/s in one pack$/).fill('10');
  await dlg.locator('label.pack-chip', { hasText: 'Half pack too' }).locator('input').check();
  await dlg.locator('.pack-convert label.check').nth(1).locator('input').check();
  await dlg.locator('fieldset.pack-sizes').screenshot({ path: path.join(os.tmpdir(), 'v123-1-packs.png') });
  ok('summary shows what the counter offers', /half pack \(5\)/.test(await dlg.innerText()));
  await dlg.getByRole('button', { name: 'Save changes' }).click(); await wait(2500);
  const row = await page.locator('tr', { hasText: 'Pampers Large' }).innerText();
  ok(`stock now in pieces: 4 packs → 40 (${row.replace(/\s+/g, ' ')})`, /\b40\b/.test(row));
  // Counter: half pack takes 5 pieces.
  await page.locator('.office-top').getByRole('button', { name: /^Counter/ }).click(); await wait(1500);
  await search.fill('Pampers'); await page.locator('.results li').first().waitFor({ timeout: 15000 });
  ok('search shows piece and pack prices', /70/.test(await page.locator('.results li').first().innerText()));
  await page.keyboard.press('Enter'); await wait(1200);
  await page.locator('.cart-row select').first().selectOption({ label: /^Half pack/ }).catch(async () => {
    const opts = await page.locator('.cart-row select').first().locator('option').allInnerTexts(); const h = opts.find((o) => /half/i.test(o)); await page.locator('.cart-row select').first().selectOption({ label: h });
  });
  await wait(800);
  await page.screenshot({ path: path.join(os.tmpdir(), 'v123-2-halfpack.png') });
  await page.keyboard.press('F12');
  ok('half pack sold', await page.getByText('Sale complete').waitFor({ timeout: 15000 }).then(() => true, () => false));
  await page.keyboard.press('Escape'); await wait(500);
  await page.getByRole('button', { name: /Back office|Office/ }).first().click().catch(() => {}); await wait(1500);
  if (await page.locator('.pin-input').count()) { await page.locator('.pin-input').fill('2580'); await page.keyboard.press('Enter'); await wait(1500); }
  await page.getByRole('button', { name: 'Products & stock' }).first().click(); await wait(1500);
  ok('stock 40 → 35 after a half pack', /\b35\b/.test(await page.locator('tr', { hasText: 'Pampers Large' }).innerText()));
  // Demand for our store.
  await page.getByRole('button', { name: 'Suppliers' }).first().click(); await wait(1000); await page.getByRole('tab', { name: /Demand/ }).click(); await wait(1500);
  await page.getByRole('button', { name: '+ Create demand' }).click();
  await page.getByRole('button', { name: /For our store/ }).click();
  await page.getByLabel('Title').fill('Weekly list');
  const add = page.getByLabel('Add an item');
  await add.fill('Shopping bags'); await page.keyboard.press('Enter'); await wait(300);
  await add.fill('Pampers'); await page.locator('.return-picks li').first().waitFor({ timeout: 10000 }); await page.locator('.return-picks li').first().click(); await wait(300);
  await page.getByLabel('Quantity of Shopping bags').fill('3');
  await page.screenshot({ path: path.join(os.tmpdir(), 'v123-3-demand-form.png') });
  await page.getByRole('button', { name: 'Save demand' }).click(); await wait(1500);
  const card = page.locator('.demand-card', { hasText: 'Weekly list' });
  ok('store demand saved with a number', /SD-\d+/.test(await card.innerText()) && /Shopping bags/.test(await card.innerText()));
  await card.getByLabel('Got Shopping bags').check(); await wait(1000);
  ok('item ticked', /1\/2 got/.test(await card.innerText()));
  await page.screenshot({ path: path.join(os.tmpdir(), 'v123-4-demand.png') });
  await card.getByRole('button', { name: 'Mark done' }).click(); await wait(1200);
  ok('in the log as done', /done in the last 90 days/.test(await page.locator('body').innerText()));
  await page.getByRole('button', { name: 'Dashboard' }).first().click(); await wait(2500);
  ok('dashboard opens', /Dashboard/.test(await page.locator('body').innerText()) && !/had a problem/.test(await page.locator('body').innerText()));
  await page.screenshot({ path: path.join(os.tmpdir(), 'v123-5-dash.png') });
} catch (e) { ok('no exception: ' + e.message, false); await page.screenshot({ path: path.join(os.tmpdir(), 'v123-fail.png') }); }
ok(`no page errors ${errs.join(' | ')}`, errs.length === 0);
await b.close(); server.kill(); process.exit(0);
