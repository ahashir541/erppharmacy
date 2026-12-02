// The website's share picture (site/img/og.jpg, 1200×630) made from the current screenshots.
// Run after site-shots.mjs: node e2e/site-og.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const img = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../site/img');
const b64 = (f) => `data:image/${f.endsWith('png') ? 'png' : 'webp'};base64,${fs.readFileSync(path.join(img, f)).toString('base64')}`;
const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(`<html><head><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; overflow: hidden; font-family: 'Segoe UI', system-ui, sans-serif;
         background: radial-gradient(900px 500px at 85% 10%, #2f2785 0%, #1a1446 60%); color: #fff; position: relative; }
  .copy { position: absolute; left: 64px; top: 70px; width: 470px; display: grid; gap: 22px; }
  .logo { display: flex; align-items: center; gap: 14px; font-weight: 700; font-size: 34px; }
  .logo img { width: 58px; height: 58px; }
  h1 { font-size: 54px; line-height: 1.08; font-weight: 700; letter-spacing: -.01em; }
  h1 span { color: #f5a623; }
  p { font-size: 24px; color: rgba(255,255,255,.8); }
  .chips { display: flex; gap: 10px; flex-wrap: wrap; }
  .chips b { font-size: 18px; font-weight: 600; padding: 8px 16px; border-radius: 999px; background: rgba(255,255,255,.12); }
  .shot { position: absolute; left: 590px; top: 92px; width: 700px; border-radius: 18px; overflow: hidden; box-shadow: 0 30px 80px rgba(0,0,0,.45); border: 1px solid rgba(255,255,255,.2); }
  .phone { position: absolute; left: 545px; top: 300px; width: 170px; border-radius: 24px; overflow: hidden; border: 6px solid #0f0b30; box-shadow: 0 24px 60px rgba(0,0,0,.5); }
  .phone img { display: block; width: 100%; height: 310px; object-fit: cover; object-position: top; }
  .shot img { display: block; width: 100%; }
</style></head><body>
  <div class="copy">
    <div class="logo"><img src="${b64('icon-192.png')}">Nuskha</div>
    <h1>Every strip. Every rupee. <span>Counted.</span></h1>
    <p>Pharmacy software for Pakistan</p>
    <div class="chips"><b>Windows</b><b>Mac</b><b>Cloud</b><b>14 days free</b></div>
  </div>
  <div class="shot"><img src="${b64('dashboard-sm.webp')}"></div>
  <div class="phone"><img src="${b64('phone-sm.webp')}"></div>
</body></html>`);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(img, 'og.jpg'), type: 'jpeg', quality: 86 });
await browser.close();
console.log('og.jpg written');
