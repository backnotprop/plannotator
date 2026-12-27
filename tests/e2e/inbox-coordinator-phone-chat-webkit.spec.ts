/**
 * A coordinator's chat on an iPhone, in WebKit against the compiled binary: about 1,000 messages with pictures, question
 * cards, tables, long code and wide html (scripts/dev/phone-chat-fixture.ts), at 390 and 430 px with touch.
 *
 * - Nothing in the chat makes it wider than the screen, so it never slides sideways; a wide table or code block scrolls
 *   in its own box. The same for a wide table in an ordinary thread.
 * - "Show 20 earlier" leaves the message under it where it was, in every frame drawn.
 * - A thread full of code, on a phone and a computer: the code getting its colours moves nothing.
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

const say = async (body: string, attachments?: string[], own?: { agent_session: string; subject?: string; reply_to?: string }) => {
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

const toEnd = (page: Page) => page.evaluate(() => { const b = document.querySelector<HTMLElement>('.ib-pbody')!; b.scrollTop = b.scrollHeight; });

for (const wide of [false, true]) test(`a thread full of code, scrolled to its end as it opens (${wide ? 'computer' : 'phone'}): the code getting its colours leaves the view there`, async ({ browser }) => {
  test.setTimeout(120_000);
  const code = Array.from({ length: 14 }, (_, k) => `export async function step${k}(input: string, retries = ${k}): Promise<{ ok: boolean }> { return { ok: input.length > retries }; }`).join('\n');
  const thread = await say(Array.from({ length: 6 }, (_, i) => `Part ${i}: the worker reads the event and writes the row.\n\n\`\`\`ts\n${code}\n\`\`\``).join('\n\n'), undefined, { agent_session: `ses_code_${wide}`, subject: 'The worker, step by step' });
  let before = 0;
  for (const k of [1, 2, 3, 4]) {
    const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15'];
    const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: { width: 390, height: 664 } });
    try {
      const page = await context.newPage();
      await page.goto(`${url}#thread=${thread}`);
      await expect(page.locator('.ib-pbody pre code').last()).toBeAttached({ timeout: 60_000 });
      const seen = await page.evaluate(async () => {
        const b = document.querySelector<HTMLElement>('.ib-pbody')!, code = [...b.querySelectorAll('pre code')].at(-1)!, end = () => b.scrollHeight - b.clientHeight;
        const coloured = () => code.childElementCount > 0, frame = () => new Promise((done) => requestAnimationFrame(done)), until = performance.now() + 15_000;
        b.dispatchEvent(new Event('touchstart', { bubbles: true }));
        while (b.scrollTop < end() - 1 && performance.now() < until) { b.scrollTop += 300; await frame(); }
        const plain = !coloured();
        let off = 0, more = 20;
        while (performance.now() < until && more > 0) { await frame(); off = Math.max(off, end() - b.scrollTop); if (coloured()) more -= 1; }
        return { plain, coloured: coloured(), off: Math.round(off) };
      });
      console.log(`CODE ${wide ? 'computer' : 'phone'} ${k}: ${JSON.stringify(seen)}`);
      expect(seen.coloured).toBe(true);
      if (seen.plain) before += 1;
      expect.soft(seen.off, `thrown back, time ${k}`).toBeLessThanOrEqual(2);
    } finally { await context.close(); }
  }
  expect(before, 'was at the end before the colours came').toBeGreaterThan(0);
});

for (const wide of [false, true]) test(`a thread of code messages (${wide ? 'computer' : 'phone'}) opens at its latest message`, async ({ browser }) => {
  const fence = (n: number) => `\`\`\`ts\n${Array.from({ length: 14 }, (_, k) => `export const row${n}_${k} = (input: string) => input.length > ${k};`).join('\n')}\n\`\`\``;
  const by = { agent_session: `ses_latest_${wide}` };
  const thread = await say('The parts follow.', undefined, { ...by, subject: `Latest code ${wide}` });
  for (let i = 0; i < 5; i++) await say(`Part ${i}.\n\n${fence(i)}\n\nBetween them.\n\n${fence(i + 10)}`, undefined, { ...by, reply_to: thread });
  // Read: a thread with something new opens at that instead.
  const { serverSession } = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads?archived=exclude`)).json()) as { serverSession: string };
  const read = await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${thread}/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession }) });
  expect(read.status).toBe(200);
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15'];
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: { width: 390, height: 664 } });
  try {
    const page = await context.newPage();
    await page.goto(`${url}#thread=${thread}`);
    await expect(page.locator('.ib-pbody pre code').last()).toBeAttached({ timeout: 60_000 });
    await page.waitForTimeout(800);
    const place = await page.evaluate(() => {
      const b = document.querySelector<HTMLElement>('.ib-pbody')!, latest = [...b.querySelectorAll<HTMLElement>('[data-message-article]')].at(-1)!;
      return { top: Math.round(b.scrollTop), wanted: Math.min(b.scrollHeight - b.clientHeight, latest.offsetTop) };
    });
    console.log(`LATEST ${wide ? 'computer' : 'phone'}: ${JSON.stringify(place)}`);
    expect(place.wanted, 'the latest message is below the first view').toBeGreaterThan(40);
    expect(Math.abs(place.top - place.wanted)).toBeLessThanOrEqual(8);
  } finally { await context.close(); }
});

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
          const w = window as unknown as { __tops: number[]; __under: HTMLElement };
          // This step's own list: a sampler of the step before, ended a frame late, never writes in it.
          const tops = [Math.round(under.getBoundingClientRect().top)];
          w.__under = under; w.__tops = tops;
          // After the frame is drawn, not in its callback: what is put back in between (a resize observer) is never seen.
          const drawn = new MessageChannel();
          drawn.port1.onmessage = () => { const top = Math.round(under.getBoundingClientRect().top); if (w.__tops !== tops) return; if (tops.at(-1) !== top) tops.push(top); requestAnimationFrame(look); };
          const look = () => drawn.port2.postMessage(0);
          requestAnimationFrame(look);
        });
        await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
        await page.waitForTimeout(2_000);
        const tops = await page.evaluate(() => { const w = window as unknown as { __tops: number[]; __under: HTMLElement }; const tops = w.__tops; w.__tops = []; return w.__under.isConnected ? tops : ['gone']; });
        console.log(`SHOW EARLIER ${width} step ${step}: ${JSON.stringify(tops)}`);
        for (const top of tops) expect.soft(Math.abs(Number(top) - Number(tops[0])), `step ${step}: the message under the fold, frame by frame: ${tops.join(', ')}`).toBeLessThanOrEqual(2);
      }
    } finally { await context.close(); }
  });

  test(`${width} px: Show earlier, then a swing up at once: the thread only goes where the swing takes it`, async ({ browser }) => {
    test.setTimeout(180_000);
    for (const k of [1, 2, 3, 4]) {
      const { context, page, go } = await open(browser, width);
      try {
        await go();
        const shown = await page.locator('.ib-pbody [data-message-article]').count();
        await page.locator('[data-fold-step]').first().tap();
        await expect.poll(() => page.locator('.ib-pbody [data-message-article]').count()).toBeGreaterThan(shown);
        await toEnd(page);
        await page.waitForTimeout(400);
        const back = await page.evaluate(async () => {
          const b = document.querySelector<HTMLElement>('.ib-pbody')!;
          const back: number[] = [];
          b.dispatchEvent(new Event('touchstart', { bubbles: true }));
          for (let i = 0, was = b.scrollTop; i < 120 && b.scrollTop > 60; i++) {
            b.scrollTop -= 45;
            for (let f = 0; f < 2; f++) {
              await new Promise((done) => requestAnimationFrame(done));
              if (b.scrollTop > was + 2) back.push(Math.round(b.scrollTop - was));
              was = b.scrollTop;
            }
          }
          return back;
        });
        expect.soft(back, `thrown back, time ${k}`).toEqual([]);
      } finally { await context.close(); }
    }
  });

  // Safari 27 has scroll anchoring of its own. It is off from Show earlier until the person touches the thread: till then
  // the thread makes up for every change above, and as it goes back on nothing moves.
  if (width === 390) for (const slow of [0, 60]) test(`Show earlier, then nobody touches the thread: a line comes, a message grows, the line goes, nothing moves; nor does the first touch or key (frames ${slow} ms slower)`, async ({ browser }) => {
    test.setTimeout(240_000);
    for (const how of ['touchstart', 'keydown'] as const) for (const wait of [300, 2_000]) {
      const { context, page, go } = await open(browser, width);
      try {
        await go();
        const fold = page.locator('[data-fold-step]').first();
        await fold.evaluate((el) => { const b = el.closest<HTMLElement>('.ib-pbody')!; b.scrollTop += el.getBoundingClientRect().top - 250; });
        await page.waitForTimeout(700);
        await page.evaluate((slow) => {
          const w = window as unknown as { __under: HTMLElement; __busy: boolean };
          w.__busy = slow > 0;
          const busy = () => { const t = performance.now(); while (performance.now() - t < slow); if (w.__busy) setTimeout(() => requestAnimationFrame(busy), 20); };
          if (slow) requestAnimationFrame(busy);
          w.__under = [...document.querySelectorAll<HTMLElement>('.ib-pbody [data-message-article]')].find((a) => a.getBoundingClientRect().top >= document.querySelector('[data-middle-fold]')!.getBoundingClientRect().bottom - 1)!;
        }, slow);
        await fold.tap();
        await page.waitForTimeout(wait);
        const seen = await page.evaluate(async (how) => {
          const w = window as unknown as { __under: HTMLElement; __busy: boolean };
          const body = document.querySelector<HTMLElement>('.ib-pbody')!;
          const was = w.__under.getBoundingClientRect().top;
          const watch = async (ms: number) => {
            let off = 0;
            const until = performance.now() + ms;
            while (performance.now() < until) {
              await new Promise<void>((done) => requestAnimationFrame(() => done()));
              await new Promise<void>((done) => { const c = new MessageChannel(); c.port1.onmessage = () => done(); c.port2.postMessage(0); });
              const now = w.__under.getBoundingClientRect().top - was;
              if (Math.abs(now) > Math.abs(off)) off = now;
            }
            return Math.round(off);
          };
          const all = [...body.querySelectorAll<HTMLElement>('[data-message-article]')];
          const above = all.slice(0, all.indexOf(w.__under)).reverse().map((a) => a.querySelector<HTMLElement>('.ib-msg')).find((m) => m && m.getBoundingClientRect().height > 30)!;
          const tall = (el: Element) => el.getBoundingClientRect().height;
          const line = document.createElement('div'), more = document.createElement('div');
          line.style.height = '33px';
          more.style.height = '90px';
          const got: Record<string, number> = {};
          above.closest('[data-message-article]')!.before(line);
          got.comes = await watch(400);
          const came = tall(line) === 33, short = tall(above);
          above.append(more);
          got.grows = await watch(400);
          const grew = tall(above) - short >= 90;
          line.remove();
          got.goes = await watch(400);
          w.__under.dispatchEvent(how === 'keydown' ? new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }) : new Event('touchstart', { bubbles: true }));
          const given = getComputedStyle(body).overflowAnchor;
          got.touch = await watch(2_500);
          w.__busy = false;
          return { got, really: [came, grew], given };
        }, how);
        console.log(`HELD ${how} slow=${slow} wait=${wait}: ${JSON.stringify(seen)}`);
        expect(seen.really, 'both took their room').toEqual([true, true]);
        expect(seen.given, 'the browser has it from the touch on').toBe('auto');
        for (const [what, off] of Object.entries(seen.got)) expect.soft(Math.abs(off), `${what} (${how}, ${wait} ms after the tap)`).toBeLessThanOrEqual(2);
      } finally { await context.close(); }
    }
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
      // `until`: words that arrive meanwhile; the swing goes on until they are drawn and a few steps after.
      const swing = (count: number, until = '') => page.evaluate(async ({ count, until }) => {
        const b = document.querySelector<HTMLElement>('.ib-pbody')!;
        const jumps: string[] = [];
        const tick = () => new Promise((d) => requestAnimationFrame(d));
        let drawn = 0;
        for (let i = 0; (i < count || (until && drawn < 4)) && i < 300 && b.scrollTop > 60; i++) {
          if (until && [...b.querySelectorAll('[data-message-article]')].at(-1)?.textContent?.includes(until)) drawn += 1;
          const view = b.getBoundingClientRect();
          const read = [...b.querySelectorAll<HTMLElement>('[data-message-article]')].find((a) => a.getBoundingClientRect().bottom > view.top + 150)!;
          const was = read.getBoundingClientRect().top, from = b.scrollTop;
          b.dispatchEvent(new Event('touchmove', { bubbles: true }));
          b.scrollTop = from - 45;
          await tick(); await tick();
          const moved = read.getBoundingClientRect().top - was;
          if (!read.isConnected || Math.abs(moved - 45) > 2) jumps.push(`step ${i}: moved ${Math.round(moved)} for 45 (${read.textContent!.slice(0, 30)})`);
        }
        if (until && !drawn) jumps.push('the arrival was not drawn during the swing');
        return jumps;
      }, { count, until });
      const first = await swing(70);
      console.log(`SWING ${width}: ${slowed} slowed, jumps ${JSON.stringify(first.slice(0, 8))}`);
      expect.soft(slowed, 'pictures came slowly').toBeGreaterThan(0);
      expect.soft(first).toEqual([]);
      const t0 = Date.now();
      const words = `Just in, ${width}.`;
      const swinging = swing(60, words);
      await say(`${words}\n\n![The window](wide.png)`);
      expect.soft(await swinging).toEqual([]);
      // The message itself: the one it answers, when shown, has a link with the same words.
      await expect(page.locator('.ib-pbody .ib-body').getByText(words)).toHaveCount(1, { timeout: 30_000 });
      console.log(`ARRIVAL ${width}: drawn ${Date.now() - t0} ms after it was sent`);
    } finally { await context.close(); }
  });
}
