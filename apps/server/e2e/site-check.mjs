// Full-page pictures of the website (desktop and phone) and a check for errors and sideways scrolling.
// Serve site/ on 5310 first. Run: node e2e/site-check.mjs /,/features.html  [out folder as SHOTS env]
import { chromium } from 'playwright-core';
const out = (process.env.SHOTS || (await import('node:os')).tmpdir()) + '/';
const pages = (process.argv[2] || '/').split(',');
const b = await chromium.launch({ channel: 'msedge' });
for (const [label, vp] of [['d', { width: 1366, height: 860 }], ['m', { width: 390, height: 844 }]]) {
  const c = await b.newContext({ viewport: vp, reducedMotion: 'reduce' });
  const p = await c.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  for (const path of pages) {
    await p.goto('http://localhost:5310' + path, { waitUntil: 'networkidle' });
    await p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } window.scrollTo(0, 0); });
    await p.waitForTimeout(600);
    const name = `${label}${path.replace(/[\/.]/g, '_')}.png`;
    await p.screenshot({ path: out + name, fullPage: true });
    const w = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    console.log(name, 'height', await p.evaluate(() => document.body.scrollHeight), w ? 'HORIZONTAL SCROLL' : '', errs.splice(0).join(' | '));
  }
  await c.close();
}
await b.close();
