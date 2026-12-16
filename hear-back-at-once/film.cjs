const { chromium, devices } = require('playwright'); const fs = require('fs');
const font = ':root{--font-sans:"Inter Variable","Inter",system-ui,sans-serif!important}';
(async () => {
  fs.mkdirSync('shots', { recursive: true }); const b = await chromium.launch(); const errs = [];
  const open = async (hash, opt) => { const c = await b.newContext({ timezoneId: 'America/New_York', ...opt }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto('file://' + process.cwd() + '/out/hear-back-at-once.html' + hash); await p.addStyleTag({ content: 'body{font-family:"Inter Variable","Inter",system-ui,sans-serif!important}' }); await p.waitForTimeout(1500); const f = p.frames().find((x) => x !== p.mainFrame()); await f.addStyleTag({ content: font }); return { c, p, f }; };
  const tell = (p, m) => p.evaluate((m) => document.querySelector('iframe').contentWindow.postMessage({ frSet: m }, '*'), m);
  /* pictures: the window alone */
  const pics = async (o, pre, list) => { for (const [name, v, long, s, wait] of list) { await tell(o.p, { v, long, speed: 1 }); await o.p.waitForTimeout(300); await tell(o.p, { send: s }); await o.p.waitForTimeout(wait * 1000); await o.p.mouse.move(900, 4); await o.p.waitForTimeout(150); await o.p.screenshot({ path: `shots/${pre}${name}.png` }); } };
  const Q = 'Where are we with the goals with pictures?', K = 'The permission card is still cut off on my phone.';
  const L = [['today', 'today', true, Q, 1], ['1', '1', false, Q, 19], ['1-long', '1', true, Q, 1], ['2', '2', true, Q, 4], ['3', '3', true, Q, 1], ['together-line', 'mix', true, Q, 4.5], ['together-answer', 'mix', false, Q, 19]];
  const a = await open('#bare', { viewport: { width: 1900, height: 1000 }, deviceScaleFactor: 2 }); await pics(a, '', L); await a.c.close();
  const { defaultBrowserType, ...iphone } = devices['iPhone 15']; const ph = await open('#bare', iphone); await pics(ph, 'phone-', [['together', 'mix', true, Q, 4.5]]); await ph.c.close();
  /* the film */
  const o = await open('', { viewport: { width: 1900, height: 1080 }, recordVideo: { dir: 'shots/film', size: { width: 1900, height: 1080 } } }); const { p, f } = o;
  const scene = async (v, long, speed, words, total) => {
    await p.locator(`[data-k=long] [data-v="${long}"]`).click(); await p.locator(`[data-k=v] [data-v="${v}"]`).click(); await p.waitForTimeout(400); await tell(p, { speed });
    const t = f.locator('.ib-pfoot textarea'); await t.click(); await p.waitForTimeout(500); await t.pressSequentially(words, { delay: 32 }); await p.waitForTimeout(400); await t.press('Enter'); await p.waitForTimeout(total * 1000);
  };
  await scene('today', '1', 60, Q, 13.5); await scene('mix', '', 1, Q, 22); await scene('mix', '1', 6, K, 13);
  const path = await p.video().path(); await o.c.close(); fs.renameSync(path, 'shots/film.webm');
  console.log('errors', JSON.stringify(errs)); await b.close();
})();
