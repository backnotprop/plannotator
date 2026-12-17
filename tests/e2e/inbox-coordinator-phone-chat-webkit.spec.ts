/**
 * A coordinator's chat on an iPhone, in WebKit against the compiled binary: about 1,000 messages with pictures, question
 * cards, tables, long code and wide html (scripts/dev/phone-chat-fixture.ts), at 390 and 430 px with touch.
 *
 * - Nothing in the chat makes it wider than the screen, so it never slides sideways; a wide table or code block scrolls
 *   in its own box. The same for a wide table in an ordinary thread.
 * - "Show 20 earlier" leaves the message under it where it was, in every frame drawn.
 * - Pictures that come slowly move nothing under a swing, and neither does a message that arrives.
 *
 * WebKit here has no real thumb: a slide is asked of the feed itself, so it fails on the cause and not only on what a thumb can do.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { devices, expect, test, type Browser, type Page } from './inbox-test';
import { sideways } from './sideways';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const out = resolve(process.env.PLANNOTATOR_PHONE_CHAT_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'phone-chat'));
let url = '', chat = '', plain = '', last = '', port = 0, folder = '';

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

const WIDE_TABLE = `The plan as a table:\n\n<table><tr>${'<td style="white-space:nowrap">A cell that does not wrap at all</td>'.repeat(5)}</tr></table>`;

const say = async (body: string, attachments?: string[], own?: { agent_session: string; subject: string }) => {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', ...(own ?? { agent_session: 'ses_phone_chat', reply_to: last }), body, ...(attachments ? { attachments } : {}) } } }),
  });
  const text = await res.text();
  const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6);
  return (JSON.parse(json) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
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
  plain = await say(WIDE_TABLE, undefined, { agent_session: 'ses_plain', subject: 'An ordinary thread' });
});
test.afterAll(async () => { await removeInboxScratch(); });

const open = async (browser: Browser, width: number, how: { scheme?: 'light' | 'dark'; video?: string } = {}) => {
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15'];
  const size = { width, height: 664 };
  const context = await browser.newContext({ userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: size, colorScheme: how.scheme ?? 'light', ...(how.video ? { recordVideo: { dir: join(out, how.video), size } } : {}) });
  const page = await context.newPage();
  return { context, page, go: async (thread = chat) => {
    await page.goto(`${url}#thread=${thread}`);
    await expect(page.locator(`section.ib-pane[data-thread-id="${thread}"]`)).toBeVisible({ timeout: 60_000 });
    if (thread === chat) await expect(page.locator('section.ib-pane [data-co-head]')).toBeVisible();
    await expect(page.locator('.ib-pbody [data-message-article]').first()).toBeVisible();
    await page.waitForTimeout(500);
  } };
};


const RECORDER = () => {
  const w = window as unknown as Record<string, unknown>;
  const rec: unknown[] = []; w.__rec = rec; let frame = 0;
  const now = () => Math.round(performance.now());
  const desc = (el: Element) => {
    const a = el.closest('[data-message-article]');
    const cls = typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : '';
    const data = [...el.attributes].filter((x) => x.name.startsWith('data-') && x.name !== 'data-message-article').map((x) => `[${x.name}]`).slice(0, 3).join('');
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${data}${a ? (a === el ? ' ART ' : ' in ') + (a.textContent ?? '').slice(0, 26) : ''}`;
  };
  const sd = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
  Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get() { return sd.get!.call(this); }, set(v: number) {
    if ((this as Element).classList?.contains('ib-pbody')) rec.push({ f: frame, t: now(), k: 'write', before: Math.round(sd.get!.call(this)), v: Math.round(v), sh: (this as Element).scrollHeight, stack: (new Error().stack ?? '').split('\n').slice(1, 6).join(' | ').slice(0, 500) });
    sd.set!.call(this, v);
  } });
  for (const name of ['scrollBy', 'scrollTo', 'scrollIntoView'] as const) {
    const orig = (Element.prototype as unknown as Record<string, (...a: unknown[]) => void>)[name];
    (Element.prototype as unknown as Record<string, unknown>)[name] = function (this: Element, ...args: unknown[]) {
      rec.push({ f: frame, t: now(), k: name, el: desc(this), args: JSON.stringify(args).slice(0, 80), stack: (new Error().stack ?? '').split('\n').slice(1, 5).join(' | ').slice(0, 400) });
      return orig.apply(this, args);
    };
  }
  const sizes = new WeakMap<Element, number>();
  const ro = new ResizeObserver((entries) => { for (const e of entries) {
    const h = Math.round(e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height); const was = sizes.get(e.target); sizes.set(e.target, h);
    if (was !== undefined && was !== h) rec.push({ f: frame, t: now(), k: 'size', el: desc(e.target), was, h, top: Math.round(e.target.getBoundingClientRect().top) });
  } });
  const seen = new WeakSet<Element>();
  const watch = () => { const b = document.querySelector('.ib-pbody'); if (!b) return; for (const el of [b, ...b.querySelectorAll('*')]) if (!seen.has(el)) { seen.add(el); ro.observe(el); } };
  new MutationObserver(() => watch()).observe(document, { childList: true, subtree: true });
  document.addEventListener('load', (e) => { const t = e.target as Element; if (t?.tagName === 'IMG') rec.push({ f: frame, t: now(), k: 'imgload', el: desc(t) }); }, true);
  let last = '';
  const drawn = new MessageChannel();
  drawn.port1.onmessage = () => {
    frame += 1;
    const b = document.querySelector<HTMLElement>('.ib-pbody');
    if (b) {
      const view = b.getBoundingClientRect();
      const read = [...b.querySelectorAll<HTMLElement>('[data-message-article]')].find((a) => a.getBoundingClientRect().bottom > view.top + 150);
      const room = b.querySelector<HTMLElement>('[data-fold-room]');
      const state = { st: Math.round(b.scrollTop), sh: b.scrollHeight, ch: b.clientHeight, pad: getComputedStyle(b).paddingBottom, room: room?.offsetHeight ?? -1, pill: !!document.querySelector('.ib-dm-pill'), read: read ? `${(read.textContent ?? '').slice(0, 22)}@${Math.round(read.getBoundingClientRect().top)}` : '' };
      const key = JSON.stringify(state);
      if (key !== last) { last = key; rec.push({ f: frame, t: now(), k: 'frame', ...state }); }
    }
    requestAnimationFrame(look);
  };
  const look = () => drawn.port2.postMessage(0);
  requestAnimationFrame(look);
};

const toEnd = (page: Page) => page.evaluate(() => { const b = document.querySelector<HTMLElement>('.ib-pbody')!; b.scrollTop = b.scrollHeight; });

for (const width of [390, 430]) {
  test(`${width} px: nothing slides the chat sideways, and a wide table scrolls in its own box`, async ({ browser }) => {
    const { context, page, go } = await open(browser, width);
    try {
      for (const thread of [chat, plain]) {
        await go(thread);
        if (thread === chat) {
          await page.locator('[data-fold-step]').first().tap();
          await page.waitForTimeout(800);
        }
        const table = page.locator('[data-block-type="html"] table').first();
        await table.scrollIntoViewIfNeeded();
        mkdirSync(out, { recursive: true });
        await page.screenshot({ path: join(out, `${width}-${thread === chat ? 'chat' : 'thread'}-wide-table.png`) });
        expect(await sideways(page)).toEqual({ wide: [], slid: 0, page: 0 });
        // All of the table can be reached: its own box slides.
        expect(await table.evaluate((el) => {
          let box: HTMLElement | null = el as HTMLElement;
          while (box && !(box.scrollWidth > box.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(box).overflowX))) box = box.parentElement;
          if (!box || box.matches('.ib-pbody')) return 'no box of its own';
          box.scrollLeft = 9999;
          return Math.round(box.querySelector('td:last-child')!.getBoundingClientRect().right) <= document.documentElement.clientWidth ? 'reached' : 'cut off';
        })).toBe('reached');
      }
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
      await page.addInitScript(RECORDER);
      await go();
      await page.evaluate(() => (window as unknown as { __rec: unknown[] }).__rec.push({ k: 'MARK tap fold', t: Math.round(performance.now()) }));
      await page.locator('[data-fold-step]').first().tap();
      await page.evaluate(() => (window as unknown as { __rec: unknown[] }).__rec.push({ k: 'MARK toEnd', t: Math.round(performance.now()) }));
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
          (window as unknown as { __rec: unknown[] }).__rec.push({ k: `MARK step ${i} start`, t: Math.round(performance.now()), from, was: Math.round(was), sh: b.scrollHeight, read: read.textContent!.slice(0, 22) });
          b.dispatchEvent(new Event('touchmove', { bubbles: true }));
          b.scrollTop = from - 45;
          await tick(); await tick();
          const moved = read.getBoundingClientRect().top - was;
          (window as unknown as { __rec: unknown[] }).__rec.push({ k: `MARK step ${i} end`, t: Math.round(performance.now()), st: b.scrollTop, sh: b.scrollHeight, moved: Math.round(moved) });
          if (!read.isConnected || Math.abs(moved - 45) > 2) jumps.push(`step ${i}: moved ${Math.round(moved)} for 45 (${read.textContent!.slice(0, 30)})`);
        }
        return jumps;
      }, count);
      const first = await swing(70);
      const rec = await page.evaluate(() => (window as unknown as { __rec: Array<{ k: string }> }).__rec);
      const from = rec.findIndex((r) => r.k === 'MARK tap fold'), to = rec.findIndex((r) => r.k === 'MARK step 3 start');
      mkdirSync(join(out, 'rec'), { recursive: true });
      writeFileSync(join(out, 'rec', `${width}-${first.length ? 'JUMP' : 'ok'}-${Date.now()}.json`), JSON.stringify(rec.slice(Math.max(0, from), to > 0 ? to : undefined), null, 1));
      console.log(`SWING ${width}: ${slowed} slowed, jumps ${JSON.stringify(first.slice(0, 8))}`);
      expect.soft(slowed, 'pictures came slowly').toBeGreaterThan(0);
      expect.soft(first.map((j) => `swing1 ${j}`)).toEqual([]);
      const t0 = Date.now();
      await page.evaluate(() => (window as unknown as { __rec: unknown[] }).__rec.push({ k: 'MARK swing2', t: Math.round(performance.now()) }));
      const swinging = swing(60);
      const words = `Just in, ${width}.`;
      await say(`${words}\n\n![The window](wide.png)`);
      const second = await swinging;
      const rec2 = await page.evaluate(() => (window as unknown as { __rec: Array<{ k: string }> }).__rec);
      const s2 = rec2.findIndex((r) => r.k === 'MARK swing2');
      const jumpAt = second.length ? Number(/step (\d+)/.exec(second[0]!)![1]) : 3;
      const e2 = rec2.findIndex((r, i) => i > s2 && r.k === `MARK step ${jumpAt + 2} start`);
      writeFileSync(join(out, 'rec', `${width}-swing2-${second.length ? 'JUMP' : 'ok'}-${Date.now()}.json`), JSON.stringify(rec2.slice(s2, e2 > 0 ? e2 : undefined), null, 1));
      expect.soft(second.map((j) => `swing2 ${j}`)).toEqual([]);
      await expect(page.locator('.ib-pbody').getByText(words)).toHaveCount(1, { timeout: 30_000 });
      console.log(`ARRIVAL ${width}: drawn ${Date.now() - t0} ms after it was sent`);
    } finally { await context.close(); }
  });
}
