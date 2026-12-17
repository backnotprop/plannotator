import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { serve, ARGS } from './serve.mjs';
const srv = await serve();
const browser = await chromium.launch({ args: ARGS });
mkdirSync('out/shots', { recursive: true });
const step = async (p, frames, ms = 1000 / 60) => { for (let i = 0; i < frames; i++) await p.evaluate((m) => window.__cd.step(m), ms); };
const only = process.env.VIEWS ? process.env.VIEWS.split(',') : null;
const views0 = [
  ['desk', 1900, 1000, 1, false], ['laptop', 1440, 900, 2, false], ['ipad', 1180, 820, 2, true], ['ipad-tall', 820, 1180, 2, true], ['phone', 390, 844, 2, true],
];
const views = only ? views0.filter((v) => only.includes(v[0])) : views0;
for (const mode of (process.env.MODES || 'drawable,overlay').split(',')) {
  for (const [name, w, h, dsf, touch] of views) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf, isMobile: name === 'phone', hasTouch: touch, colorScheme: 'dark' });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ' ' + m.text()); });
    await p.goto(srv.url + `?record=1&mode=${mode}`);
    await p.waitForFunction(() => window.__cd && document.fonts.status === 'loaded', null, { timeout: 15000 });
    await p.waitForTimeout(600);
    await step(p, 100);
    const tag = `${mode}-${name}`;
    const shot = async (label) => { await step(p, 2); await p.screenshot({ path: `out/shots/${tag}-${label}.png` }); };
    await shot('1-card');
    console.log(tag, JSON.stringify(await p.evaluate(() => window.__cd.state())));
    if (name === 'desk' || name === 'phone') try {
      // a real click on the first choice's words
      const L = await p.evaluate(() => window.__cd.state());
      await p.evaluate(() => window.__cd.toggleMenu(true)); await step(p, 30); await shot('2-menu');
      await p.evaluate(() => window.__cd.toggleMenu(false)); await step(p, 20);
      await p.evaluate(() => window.__cd.pivot('thread'));
      for (const f of [6, 12, 20]) { await step(p, f === 6 ? 6 : f === 12 ? 6 : 8); await shot(`3-pivot-f${f}`); }
      await step(p, 80); await shot('3-thread');
      await p.evaluate(() => window.__cd.scrollBy(-2000, true)); await step(p, 40); await shot('3-thread-top');
      await p.evaluate(() => window.__cd.pivot('card')); await step(p, 100); await shot('4-back');
      await p.evaluate(() => window.__cd.openFirstPic()); await step(p, 10); await shot('5-lb-f10'); await step(p, 70); await shot('5-lightbox');
      await p.evaluate(() => window.__cd.zoomAt(innerWidth * 0.55, innerHeight * 0.45, 2.4)); await step(p, 60); await shot('5-zoomed');
      await p.evaluate(() => window.__cd.closeLB()); await step(p, 80);
      await p.evaluate(() => window.__cd.openBased(0)); await step(p, 80); await shot('6-based-full');
      await p.evaluate(() => window.__cd.closeLB()); await step(p, 80);
      // pick by clicking the second choice's label area
      const box = await p.evaluate(() => { const c = document.querySelector('.panel[data-key="cart:lab1"]'); return c ? c.dataset.key : null; });
      await p.keyboard.press('2'); await step(p, 30); await shot('7-picked');
      console.log(tag, 'go label after pick:', await p.textContent('#go'));
      await p.evaluate(() => window.__cd.go(1)); await step(p, 12); await shot('8-next-f12'); await step(p, 90); await shot('8-next');
      await p.evaluate(() => window.__cd.go(4)); await step(p, 100); await shot('9-multi');
      await p.evaluate(() => window.__cd.go(5)); await step(p, 100); await shot('10-going-ahead');
      await p.evaluate(() => window.__cd.go(0)); await step(p, 100);
      // real mouse: click tile A's label region
      const r = await p.evaluate(() => { const n = document.querySelector('.panel[data-key="cart:lab0"]'); const s = getComputedStyle(n); return { t: n.style.transform, w: n.offsetWidth, h: n.offsetHeight }; });
      console.log(tag, 'lab0', JSON.stringify(r));
    } catch (e) { console.log(tag, 'FAILED', String(e).split('\n').slice(0, 4).join(' / ')); console.log(tag, JSON.stringify(await p.evaluate(() => window.__cd.state()).catch(() => null))); }
    console.log(tag, 'errors:', errs.slice(0, 8).join(' | ') || 'none');
    await ctx.close();
  }
}
await browser.close(); srv.close();
