/**
 * A coordinator's chat on an iPhone, in WebKit against the compiled binary: about 1,000 messages with pictures, question
 * cards, tables, long code and wide html (scripts/dev/phone-chat-fixture.ts), at 390 and 430 px with touch.
 *
 * - Nothing in the chat makes it wider than the screen, so it never slides sideways; a wide table or code block scrolls
 *   in its own box.
 * - "Show 20 earlier" leaves the message under it where it was, also when the messages that come are taller than the view.
 * - A swing up through pictures that load slowly moves the messages by the swing alone.
 * - A message that arrives moves nothing for a reader further up.
 *
 * WebKit here has no real thumb, flick or keyboard: a swing is the feed's own scroll, with a touchmove before each step.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { devices, expect, test, type Browser, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const out = resolve(process.env.PLANNOTATOR_PHONE_CHAT_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'phone-chat'));
let url = '', chat = '', last = '', port = 0, folder = '';

function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set(x % 80 < 2 ? [255, 255, 255] : rgb, 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

const say = async (body: string, attachments?: string[]) => {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: 'ses_phone_chat', reply_to: last, body, ...(attachments ? { attachments } : {}) } } }),
  });
  const text = await res.text();
  expect(text).toContain('thread_id');
};

test.beforeAll(async () => {
  test.setTimeout(400_000);
  expect(existsSync(binary)).toBe(true);
  mkdirSync(out, { recursive: true });
  const root = inboxScratch('inbox-phone-chat-');
  const [home, dataDir, bin] = [join(root, 'home'), join(root, 'data'), join(root, 'bin')];
  for (const dir of [home, dataDir, bin, join(home, 'harbor')]) mkdirSync(dir, { recursive: true });
  folder = realpathSync(join(home, 'harbor'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify(E2E_LAUNCH_OFF));
  markTourDecided(dataDir);
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: realpathSync(home), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_EXPERIMENTAL: 'coordinator',
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const fill = spawnSync('bun', ['scripts/dev/phone-chat-fixture.ts', folder, '960'], { cwd: repo, env: { ...process.env, ...env, PATH: process.env.PATH! }, encoding: 'utf8', timeout: 300_000 });
  expect(fill.status, fill.stderr).toBe(0);
  ({ chat, last } = JSON.parse(fill.stdout.trim().split('\n').at(-1)!));
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  port = (JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port;
  writeFileSync(join(folder, 'wide.png'), png(1900, 900, [70, 96, 150]));
  writeFileSync(join(folder, 'tall.png'), png(780, 1688, [120, 80, 140]));
  writeFileSync(join(folder, 'a.png'), png(1200, 800, [60, 130, 110]));
  writeFileSync(join(folder, 'b.png'), png(1200, 800, [160, 110, 60]));
  for (let i = 0; i < 12; i++) {
    await say(`Round ${i}. The wide view and the phone:\n\n![The window](wide.png)\n\nand\n\n![The phone](tall.png)\n\nBoth are from the new build.`);
    await say(`Round ${i}: which box?\n\n:::question\nWhich box goes in?\n\n- [ ] A · Line above ![A](a.png)\n- [ ] B · Filled ![B](b.png)\n\nRecommended: A · Line above\n:::`);
    await say(`Round ${i}, the plan as a block:\n\n<div style="width:900px;display:flex;gap:12px"><div style="width:440px;padding:12px;border:1px solid #888">Left column of a wide block</div><div style="width:440px;padding:12px;border:1px solid #888">Right column of a wide block</div></div>\n\n<table><tr>${'<td style="white-space:nowrap">A cell that does not wrap at all</td>'.repeat(5)}</tr></table>`);
    await say(`Round ${i}. Files with this one.\n\n| Thread | State | Owner | Checks | Last change |\n|---|---|---|---|---|\n| Documentation rebuild | In review | Claude Code | 41 of 41 green | 12 minutes ago |\n\n\`\`\`\n${'x'.repeat(240)}\n\`\`\`\n\n- [ ] Read the release notes: ${'averylongwordwithoutabreak'.repeat(4)}\n- [x] Done`, ['wide.png', 'a.png', 'b.png']);
  }
  await say('All of it is in. Nothing needs you now.');
});
test.afterAll(async () => { await removeInboxScratch(); });

const open = async (browser: Browser, width: number, how: { scheme?: 'light' | 'dark'; video?: string } = {}) => {
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15'];
  const size = { width, height: 664 };
  const context = await browser.newContext({ userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: size, colorScheme: how.scheme ?? 'light', ...(how.video ? { recordVideo: { dir: join(out, how.video), size } } : {}) });
  const page = await context.newPage();
  return { context, page, go: async () => {
    await page.goto(`${url}#thread=${chat}`);
    await expect(page.locator('section.ib-pane [data-co-head]')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.ib-pbody [data-message-article]').first()).toBeVisible();
    await page.waitForTimeout(500);
  } };
};

/** What in the chat reaches past the screen's side with no box of its own to scroll in, and how far the feed slides. */
const sideways = (page: Page) => page.evaluate(() => {
  const feed = document.querySelector<HTMLElement>('.ib-pbody')!;
  const w = document.documentElement.clientWidth;
  const wide = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>('section.ib-pane[data-co-chat] *')) {
    if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.right <= w + 1 && r.left >= -1) continue;
    let own = false;
    for (let n = el.parentElement; n && !n.matches('.ib-pbody, .ib-pane, .ib-phead, .ib-pfoot'); n = n.parentElement) own ||= getComputedStyle(n).overflowX !== 'visible';
    if (!own) wide.add(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}${el.hasAttribute('data-held-live') ? '[data-held-live]' : ''} +${Math.round(Math.max(r.right - w, -r.left))}`);
  }
  feed.scrollLeft = 300;
  const slid = feed.scrollLeft;
  feed.scrollLeft = 0;
  return { wide: [...wide], slid, page: document.documentElement.scrollWidth - w };
});
const toEnd = (page: Page) => page.evaluate(() => { const b = document.querySelector<HTMLElement>('.ib-pbody')!; b.scrollTop = b.scrollHeight; });

for (const width of [390, 430]) {
  test(`${width} px: nothing slides the chat sideways, and a wide table scrolls in its own box`, async ({ browser }) => {
    const { context, page, go } = await open(browser, width);
    try {
      await go();
      await page.locator('[data-fold-step]').first().tap();
      await page.waitForTimeout(800);
      const table = page.locator('[data-block-type="html"] table').first();
      await table.scrollIntoViewIfNeeded();
      mkdirSync(out, { recursive: true });
      await page.screenshot({ path: join(out, `${width}-wide-table.png`) });
      expect(await sideways(page)).toEqual({ wide: [], slid: 0, page: 0 });
      // All of the table can be reached: its own box slides.
      expect(await table.evaluate((el) => {
        let box: HTMLElement | null = el as HTMLElement;
        while (box && !(box.scrollWidth > box.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(box).overflowX))) box = box.parentElement;
        if (!box || box.matches('.ib-pbody')) return 'no box of its own';
        box.scrollLeft = 9999;
        return Math.round(box.querySelector('td:last-child')!.getBoundingClientRect().right) <= document.documentElement.clientWidth ? 'reached' : 'cut off';
      })).toBe('reached');
    } finally { await context.close(); }
  });

  test(`${width} px: Show earlier leaves the message under it where it was`, async ({ browser }) => {
    const { context, page, go } = await open(browser, width);
    try {
      await go();
      for (const step of [1, 2, 3]) {
        const fold = page.locator('[data-fold-step]').first();
        // Mid-view, as a reader who has just scrolled up to it, and at rest.
        await fold.evaluate((el) => { const b = el.closest<HTMLElement>('.ib-pbody')!; b.scrollTop += el.getBoundingClientRect().top - 250; });
        await page.waitForTimeout(700);
        const at = (await fold.boundingBox())!;
        await page.evaluate(() => {
          const under = [...document.querySelectorAll<HTMLElement>('.ib-pbody [data-message-article]')].find((a) => a.getBoundingClientRect().top >= document.querySelector('[data-middle-fold]')!.getBoundingClientRect().bottom - 1)!;
          const w = window as unknown as { __tops: number[]; __under: HTMLElement; __stop: boolean };
          w.__under = under; w.__tops = [Math.round(under.getBoundingClientRect().top)]; w.__stop = false;
          // After the frame is drawn, not in its callback: what is put back in between (a resize observer) is never seen.
          const drawn = new MessageChannel();
          drawn.port1.onmessage = () => { const top = Math.round(under.getBoundingClientRect().top); if (w.__tops.at(-1) !== top) w.__tops.push(top); if (!w.__stop) requestAnimationFrame(look); };
          const look = () => drawn.port2.postMessage(0);
          requestAnimationFrame(look);
        });
        await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
        await page.waitForTimeout(2_000);
        const tops = await page.evaluate(() => { const w = window as unknown as { __tops: number[]; __stop: boolean; __under: HTMLElement }; w.__stop = true; return w.__under.isConnected ? w.__tops : ['gone']; });
        console.log(`SHOW EARLIER ${width} step ${step}: ${JSON.stringify(tops)}`);
        for (const top of tops) expect.soft(Math.abs(Number(top) - Number(tops[0])), `step ${step}: the message under the fold, frame by frame: ${tops.join(', ')}`).toBeLessThanOrEqual(2);
      }
    } finally { await context.close(); }
  });

  test(`${width} px: slow pictures move nothing under a swing, and neither does an arrival`, async ({ browser }) => {
    const { context, page, go } = await open(browser, width);
    try {
      let slowed = 0;
      await page.route((u) => /\/(attachments|files|uploads)\//.test(u.pathname), async (route) => {
        if (route.request().resourceType() !== 'image') return route.continue();
        slowed += 1;
        await new Promise((done) => setTimeout(done, 900));
        await route.continue().catch(() => {});
      });
      await go();
      await page.locator('[data-fold-step]').first().tap();
      await toEnd(page);
      await page.waitForTimeout(400);
      const swing = (count: number) => page.evaluate(async (count) => {
        const b = document.querySelector<HTMLElement>('.ib-pbody')!;
        const jumps: string[] = [];
        const tick = () => new Promise((d) => requestAnimationFrame(d));
        for (let i = 0; i < count && b.scrollTop > 60; i++) {
          const view = b.getBoundingClientRect();
          const read = [...b.querySelectorAll<HTMLElement>('[data-message-article]')].find((a) => a.getBoundingClientRect().bottom > view.top + 150)!;
          const was = read.getBoundingClientRect().top, from = b.scrollTop;
          b.dispatchEvent(new Event('touchmove', { bubbles: true }));
          b.scrollTop = from - 45;
          await tick(); await tick();
          const moved = read.getBoundingClientRect().top - was;
          if (!read.isConnected || Math.abs(moved - 45) > 2) jumps.push(`step ${i}: moved ${Math.round(moved)} for 45 (${read.textContent!.slice(0, 30)})`);
        }
        return jumps;
      }, count);
      const first = await swing(70);
      console.log(`SWING ${width}: ${slowed} slowed, jumps ${JSON.stringify(first.slice(0, 8))}`);
      expect.soft(slowed, 'pictures came slowly').toBeGreaterThan(0);
      expect.soft(first).toEqual([]);
      const t0 = Date.now();
      const swinging = swing(60);
      const words = `Just in, ${width}.`;
      await say(`${words}\n\n![The window](wide.png)`);
      expect.soft(await swinging).toEqual([]);
      await expect(page.locator('.ib-pbody').getByText(words)).toHaveCount(1, { timeout: 30_000 });
      console.log(`ARRIVAL ${width}: drawn ${Date.now() - t0} ms after it was sent`);
    } finally { await context.close(); }
  });
}
