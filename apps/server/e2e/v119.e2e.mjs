import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { createRequire } from 'node:module';
const SRV = 'D:/Nuskha/1 Code (Nuskha ka asal software)/apps/server';
const { chromium } = createRequire(SRV + '/package.json')('playwright-core');
const port = 5196, base = `http://localhost:${port}`; const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nuskha-mgr-'));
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
  await page.getByLabel('Pharmacy name *').fill('Mgr Test'); await page.getByLabel('City').fill('Lahore'); await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel("Owner's name *").fill('Owner'); await page.getByLabel('Owner PIN (4–6 digits) *').fill('2580'); await page.getByLabel('PIN again *').fill('2580');
  await page.getByRole('button', { name: 'Next' }).click(); await page.getByLabel('Bill prefix *').fill('MT'); await page.locator('form button.btn.primary').click();
  await page.getByText('Nuskha is set up').waitFor({ timeout: 90000 }); await page.getByRole('button', { name: 'Open Nuskha' }).click();
  await page.locator('.pin-input').fill('2580'); await page.keyboard.press('Enter'); await page.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });
  // product with purchase price
  await page.getByRole('button', { name: 'Products & stock' }).first().click();
  await page.getByRole('button', { name: '+ Add product' }).click();
  await page.getByLabel('Product name *').fill('Test Tablet 10mg'); await page.getByLabel(/^Selling price/).fill('100'); await page.getByLabel(/^Purchase price/).fill('7');
  await page.getByRole('button', { name: 'Save product' }).click(); await wait(2500); await page.screenshot({ path: path.join(os.tmpdir(), 'mgr-1.png') }); console.log('after save, rows:', await page.locator('table tbody tr').count(), 'errors on screen:', (await page.locator('.form-error').allInnerTexts()).join('|'));
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click(); await wait(1500);
  ok('purchase price saved on Add product (Edit shows 7)', (await page.getByLabel(/^Purchase price/).inputValue()) === '7');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click().catch(() => {});
  // supplier with WhatsApp
  await page.getByRole('button', { name: 'Suppliers' }).first().click();
  await page.getByRole('button', { name: '+ New supplier' }).click();
  await page.getByLabel('Name *').fill('Prince Medical'); await page.getByLabel('Mobile / WhatsApp').fill('03001234567');
  await page.getByRole('button', { name: 'Save supplier' }).click(); await wait(1500);
  // demand from Suppliers -> Demands
  await page.getByRole('tab', { name: 'Demands' }).click(); await wait(800);
  await page.getByRole('button', { name: '+ Create demand' }).click(); await page.getByRole('button', { name: /For a supplier/ }).click();
  await page.getByPlaceholder('Type 2 letters of the name').fill('Test'); await wait(1500);
  await page.locator('.results li').first().click(); await page.locator('.modal input[inputmode=numeric], [role=dialog] input[inputmode=numeric]').last().fill('3');
  await page.getByRole('button', { name: 'Add to demand' }).last().click(); await wait(2000);
  ok('demand created with the item', (await page.locator('.demand-card').count()) === 1 && /Test Tablet/.test(await page.locator('.demand-letter').innerText()));
  await page.getByRole('button', { name: 'One more' }).first().click(); await wait(2000);
  ok('qty + updates the letter (4)', /— 4 /.test(await page.locator('.demand-letter').innerText()));
  const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }).catch(() => null), page.getByRole('button', { name: 'Send on WhatsApp' }).click()]);
  await wait(1500);
  ok('send opens WhatsApp to the supplier', !!popup && /wa\.me\/923001234567|whatsapp/.test(popup.url()));
  if (popup) await popup.close();
  ok('demand moves to Sent', /Sent in the last 30 days/.test(await page.locator('.demands').innerText()));
  // counter: add to demand
  await page.locator('.office-top').getByRole('button', { name: /^Counter/ }).click();
  await page.getByLabel('Opening cash (Rs)').fill('5000'); await page.getByRole('button', { name: 'Open shift' }).click();
  const search = page.getByPlaceholder(/scan|search/i).first(); await search.waitFor({ timeout: 20000 });
  await search.fill('Test'); await wait(1200); await page.keyboard.press('Enter'); await wait(1200);
  await page.locator('.message').getByRole('button', { name: 'Add to demand' }).click(); await wait(1200);
  await page.locator('.modal-backdrop').getByRole('button', { name: 'Add to demand' }).click(); await wait(1500);
  ok('counter adds to demand', /added to the demand for Prince Medical/.test(await page.locator('body').innerText()));
  // expense add, edit, delete
  await page.getByRole('button', { name: /Back office|Office/ }).first().click().catch(() => {}); await wait(1500);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nuskha:go', { detail: 'expenses' }))); await wait(1500);
  await page.getByRole('button', { name: '+ Add expense' }).click(); await page.getByLabel('What for *').fill('Tea'); await page.getByLabel('Amount (Rs) *').fill('300');
  await page.getByRole('button', { name: 'Save expense' }).click(); await wait(1500);
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click(); await page.getByLabel('Amount (Rs) *').fill('450'); await page.getByRole('button', { name: 'Save expense' }).click(); await wait(2000);
  const etext = await page.locator('main, .office-content').first().innerText();
  ok('expense edited (450 shown, old one deleted)', /450/.test(etext) && /deleted/.test(etext));
  // customers: add one with no balance and delete it
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('nuskha:go', { detail: 'customers' }))); await wait(1500);
  await page.getByRole('button', { name: '+ New customer' }).click(); await page.getByLabel('Name *').fill('Delete Me'); await page.getByRole('button', { name: 'Save customer' }).click(); await wait(1500);
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click(); await page.getByRole('button', { name: 'Yes, delete' }).click(); await wait(1500);
  ok('customer deleted', !/Delete Me/.test(await page.locator('table').first().innerText().catch(() => '')));
  ok('no screen errors', errs.length === 0); if (errs.length) console.log(errs.slice(0, 3));
} catch (e) { console.log('FAILED', e.message.split('\n')[0]); await page.screenshot({ path: path.join(os.tmpdir(), 'mgr-fail.png') }); }
finally { await b.close(); server.kill(); }
