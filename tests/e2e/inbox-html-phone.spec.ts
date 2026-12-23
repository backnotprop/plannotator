/**
 * HTML attachments on a phone, first step (approval
 * "inbox-html-attachments-phone"), proved against the compiled binary under a
 * temp data dir, on an iPhone 15 (WebKit) and a Pixel 7 (Chromium), plus a
 * desktop, which opens with the pen off as a phone does and otherwise keeps its own ways.
 *
 * What each engine can show, and what is forced here:
 * - Chromium gets real input through the DevTools protocol: a real pinch, and
 *   the browser's own long press, which selects a word in the frame.
 * - WebKit has no such channel. A tap (Playwright's `tap`) is its own tap event.
 *   On Linux (CI) it keeps iOS's rule: a tap clicks only an element that, or
 *   whose ancestor up to body, listens for clicks. The pin tests guard the
 *   bridge's armed body listener with it; macOS WebKit clicks either way.
 *   It cannot pinch and it cannot make a touch selection, so on WebKit the
 *   selection is set by script and the zoom is a stubbed `visualViewport.scale`.
 *   Those two are FORCED, and the tests that use them say so in their names.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-html-phone.spec.ts`.
 */

import { chromium, devices, expect, test, webkit, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { longPress, pinch, png } from './phone-touch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const sections = Array.from(
  { length: 30 },
  (_, i) => `<section id="s${i}"><h2>Part ${i + 1}</h2><p id="p${i}">Part ${i + 1} says one plain thing about the report, in a sentence long enough to select some words out of it with a finger.</p><ul><li><span id="n${i}">${i * 37} ms</span> first hop</li></ul></section>`,
).join('');
const pageOf = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px/1.5 system-ui;margin:20px;color:#18181b;background:#fafaf7}</style></head><body><h1>${title}</h1><button id="tap" onclick="this.textContent='tapped'">Tap me</button>${sections}</body></html>`;

const iPhone = (() => {
  const { defaultBrowserType: _ignored, ...device } = devices['iPhone 15'];
  return device;
})();
const pixel = (() => {
  const { defaultBrowserType: _ignored, ...device } = devices['Pixel 7'];
  return device;
})();

interface World {
  root: string;
  /** Where the sent files are on disk: a test can change one after it was sent. */
  dir: string;
  url: string;
  agent: SimAgent;
  thread: string;
  ids: Record<string, string>;
}

async function world(): Promise<World> {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-html-phone-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'report');
  const dir = join(project, 'files');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'report.html'), pageOf('Latency report'));
  writeFileSync(join(dir, 'second.html'), pageOf('Second page'));
  writeFileSync(join(dir, 'shot.png'), png(780, 1600, [70, 130, 240]));
  const agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  const names = ['report.html', 'second.html', 'shot.png'];
  const sent = await agent.send({ project_path: project, subject: 'The report', attachments: names.map((n) => `files/${n}`), body: 'The report, a second page, and a picture.' });
  const ids = Object.fromEntries((sent.attachments as { id: string; name: string }[]).map((a) => [a.name, a.id])) as Record<string, string>;
  return { root, dir, url, agent, thread: sent.thread_id as string, ids };
}

const launch = (engine: 'webkit' | 'chromium'): Promise<Browser> => (engine === 'webkit' ? webkit.launch({ args: [] }) : chromium.launch());

async function withPhone(engine: 'webkit' | 'chromium', run: (w: World, page: Page, context: BrowserContext) => Promise<void>, device: Record<string, unknown> = engine === 'webkit' ? iPhone : pixel) {
  const w = await world();
  const browser = await launch(engine);
  try {
    const context = await browser.newContext({ ...device });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await run(w, page, context);
    expect(errors).toEqual([]);
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await w.agent.close().catch(() => {});
    await removeInboxScratch(w.root);
  }
}

async function open(w: World, page: Page, name: string) {
  await page.goto(`${w.url}#thread=${w.thread}&file=${w.ids[name]}`);
  await expect(pane(page)).toHaveAttribute('data-attachment-pane', w.ids[name]!);
  if (name.endsWith('.html')) await expect(frame(page).locator('#tap')).toBeVisible();
}

const pane = (page: Page) => page.locator('[data-attachment-pane]');
const frame = (page: Page) => page.frameLocator('.ib-htmlframe iframe');
const bar = (page: Page) => page.locator('[data-full-view-bar]');
const pen = (page: Page) => bar(page).locator('button[aria-pressed]').first();
const card = (page: Page) => page.locator('[data-html-comment]');
const field = (page: Page) => card(page).locator('textarea');
const target = (page: Page) => page.locator('[data-html-comment-target]');
const replyPill = (page: Page) => page.locator('[data-fcomp-pill]');
const composer = (page: Page) => page.locator('[data-fcomp]');
const tools = (page: Page) => pane(page).getAttribute('data-tools');
const scale = (page: Page) => page.evaluate(() => window.visualViewport!.scale);

/** Text set by script in the frame: a FORCED selection (no finger made it). */
const forceSelection = (page: Page, id: string, from: number, to: number) =>
  frame(page)
    .locator(`#${id}`)
    .evaluate(
      (el, [a, b]) => {
        const range = document.createRange();
        range.setStart(el.firstChild!, a!);
        range.setEnd(el.firstChild!, b!);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      },
      [from, to],
    );

/** A real pinch over the frame, out from the middle. */
const pinchIn = (page: Page) => pinch(page, [{ x: 170, y: 300 }, { x: 230, y: 300 }], [{ x: 130, y: 300 }, { x: 270, y: 300 }]);
const pinchOut = (page: Page) => pinch(page, [{ x: 120, y: 300 }, { x: 280, y: 300 }], [{ x: 180, y: 300 }, { x: 220, y: 300 }]);

/** How much of the window's height stands clear above whatever floats on the page. */
const clearShare = async (page: Page) => {
  const height = page.viewportSize()!.height;
  const barBox = (await bar(page).boundingBox())!;
  const pillBox = (await replyPill(page).boundingBox())!;
  return Math.min(barBox.y, pillBox.y) / height;
};

for (const phone of [
  { name: 'iPhone 15 (WebKit)', engine: 'webkit' as const },
  { name: 'Pixel 7 (Chromium)', engine: 'chromium' as const },
]) {
  test(`${phone.name}: HTML opens clear, the reply in the pill on the toolbar's row, and a tap reaches the page`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      // The frame takes the window, nothing but the toolbar's row sits on it.
      await expect(replyPill(page)).toBeVisible();
      await expect(composer(page)).toHaveCount(0);
      const barBox = (await bar(page).boundingBox())!;
      const pillBox = (await replyPill(page).boundingBox())!;
      expect(Math.abs(pillBox.y + pillBox.height - (barBox.y + barBox.height))).toBeLessThanOrEqual(2);
      expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(barBox.x);
      expect(await clearShare(page)).toBeGreaterThan(0.88);

      // The pen starts off: the tap is the page's.
      await expect(pen(page)).toHaveAttribute('aria-pressed', 'false');
      await frame(page).locator('#tap').tap();
      await expect(frame(page).locator('#tap')).toHaveText('tapped');
      await expect(card(page)).toHaveCount(0);

      // The pill opens the reply. Its ⌄ gathers the card with the toolbar into the corner control (approval
      // "inbox-fullscreen-gather"); one tap brings both back, the card open.
      await replyPill(page).tap();
      await expect(composer(page)).toBeVisible();
      await page.locator('[data-fcomp-minimize]').tap();
      await expect.poll(() => tools(page)).toBe('tucked');
      await expect(composer(page)).toBeHidden();
      await expect(bar(page)).toBeHidden();
      await expect(replyPill(page)).toHaveCount(0);
      await page.locator('[data-full-view-handle]').tap();
      await expect.poll(() => tools(page)).toBe('pinned');
      await expect(composer(page)).toBeVisible();
      await expect(bar(page)).toBeVisible();
    });
  });

  test(`${phone.name}: a pin opens the bottom card, with thumb-sized targets, focus in the field, and the page in sight`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      await pen(page).tap();
      await frame(page).locator('#n2').scrollIntoViewIfNeeded();
      await frame(page).locator('#n2').tap();

      await expect(card(page)).toBeVisible();
      await expect(card(page)).toHaveAttribute('data-html-comment', 'compose');
      await expect(target(page)).toHaveText('74 ms');
      await expect(page.locator('[data-fcomp-mode="comment"]')).toHaveAttribute('aria-checked', 'true');
      await expect(field(page)).toBeFocused();

      // No dimmed box over the page: the frame still has the window, the card takes the bottom.
      await expect(page.locator('.ib-htmlframe [role="dialog"]')).toHaveCount(0);
      const cardBox = (await composer(page).boundingBox())!;
      const height = page.viewportSize()!.height;
      expect(cardBox.y).toBeGreaterThan(height * 0.6);

      for (const control of ['[data-html-comment-step="parent"]', '[data-html-comment-step="child"]', '[data-html-comment-save]', '[data-fcomp-mode="comment"]', '[data-fcomp-mode="reply"]', '[data-fcomp-minimize]']) {
        const box = (await page.locator(control).boundingBox())!;
        expect(box.height, control).toBeGreaterThanOrEqual(44);
        expect(box.width, control).toBeGreaterThanOrEqual(44);
      }

      // The toolbar makes room for the card, and comes back after it.
      await expect(bar(page)).toBeHidden();

      // Parent and Child move the pin, keep the words and keep focus in the field.
      await field(page).fill('This hop is slow');
      await page.locator('[data-html-comment-step="parent"]').tap();
      await expect(target(page)).not.toHaveText('74 ms');
      await expect(field(page)).toHaveValue('This hop is slow');
      await expect(field(page)).toBeFocused();
      await page.locator('[data-html-comment-step="child"]').tap();
      await expect(target(page)).toHaveText('74 ms');
      await expect(field(page)).toBeFocused();

      await page.locator('[data-html-comment-save]').tap();
      await expect(card(page)).toHaveCount(0);
      await expect(bar(page).getByRole('button', { name: /^Comments, 1/ })).toBeVisible();
      // Back as it found it: the toolbar, the page clear, the reply in the pill.
      await expect(composer(page)).toHaveCount(0);
      await expect(replyPill(page)).toBeVisible();
    });
  });

  test(`${phone.name}: a pin under the card comes up above it`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      await pen(page).tap();
      // At the foot of the window, with the page scrolled to put it there.
      await frame(page).locator('#p3').evaluate((el) => {
        const box = el.getBoundingClientRect();
        document.scrollingElement!.scrollTop += box.bottom - window.innerHeight + 6;
      });
      await frame(page).locator('#p3').tap({ position: { x: 20, y: 6 } });
      await expect(card(page)).toBeVisible();
      await expect.poll(async () => {
        const pinned = (await frame(page).locator('#p3').boundingBox())!;
        const cover = (await composer(page).boundingBox())!;
        return pinned.y + pinned.height <= cover.y;
      }).toBe(true);
    });
  });

  test(`${phone.name}: Hide on a comment with no words drops it, with words it stays`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      await pen(page).tap();
      await frame(page).locator('#n1').tap();
      await expect(card(page)).toBeVisible();
      // ⌄ gathers everything into the corner control (approval "inbox-fullscreen-gather"); the comment with no words is dropped.
      await page.locator('[data-fcomp-minimize]').tap();
      await expect.poll(() => tools(page)).toBe('tucked');
      await expect(card(page)).toHaveCount(0);
      await expect(composer(page)).toBeHidden();
      await page.locator('[data-full-view-handle]').tap();
      await expect.poll(() => tools(page)).toBe('pinned');

      await frame(page).locator('#n1').tap();
      await field(page).fill('Keep this');
      await page.locator('[data-fcomp-minimize]').tap();
      await expect.poll(() => tools(page)).toBe('tucked');
      await expect(composer(page)).toBeHidden();
      // With words it stays: one tap on the corner control brings the card back on them.
      await page.locator('[data-full-view-handle]').tap();
      await expect.poll(() => tools(page)).toBe('pinned');
      await page.locator('[data-fcomp-mode="comment"]').tap();
      await expect(field(page)).toHaveValue('Keep this');

      // Words waiting: a step to the next file goes at once (nothing asks), and the words wait as report.html's
      // draft, back on the same pin when it opens again. (The Reply tab brings the toolbar back; the pin's draft is held.)
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await bar(page).locator('[data-full-view-position]').tap();
      await page.locator('[data-image-peek-sheet]').getByRole('gridcell', { name: /^second\.html/ }).tap();
      await expect(pane(page)).toHaveAttribute('data-attachment-pane', w.ids['second.html']!);
      await expect(page.locator('.ib-stepguard, [data-step-guard]')).toHaveCount(0);
      await bar(page).locator('[data-full-view-position]').tap();
      await page.locator('[data-image-peek-sheet]').getByRole('gridcell', { name: /^report\.html/ }).tap();
      await expect(pane(page)).toHaveAttribute('data-attachment-pane', w.ids['report.html']!);
      await expect(field(page)).toHaveValue('Keep this');
    });
  });

  test(`${phone.name}: one tap on the corner control after Hide tools brings the reply back working (#2484)`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      await bar(page).getByRole('button', { name: 'Hide tools' }).tap();
      await expect.poll(() => tools(page)).toBe('tucked');
      await expect(replyPill(page)).toBeHidden();
      await page.locator('[data-full-view-handle]').tap();
      await expect.poll(() => tools(page)).toBe('pinned');
      await expect(page.locator('[data-fcomp-pillwrap]')).not.toHaveAttribute('inert', /.*/);
      await replyPill(page).tap();
      await expect(composer(page)).toBeVisible();
      // The card opens on Comment (no reply draft waits), as an image's does.
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await page.locator('[data-fcomp-field] textarea').fill('Still typing');
      await expect(page.locator('[data-fcomp-field] textarea')).toHaveValue('Still typing');
    });
  });

  test(`${phone.name}: forced selection (set by script): it opens the card once it rests, without taking focus`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      // Pen off on purpose: selecting works in Interact, as a drag does on a desktop.
      await expect(pen(page)).toHaveAttribute('aria-pressed', 'false');
      await forceSelection(page, 'p1', 5, 20);
      await page.waitForTimeout(250);
      await expect(card(page)).toHaveCount(0);
      await expect(card(page)).toBeVisible();
      await expect(card(page)).toHaveAttribute('data-html-comment', 'selection');
      await expect(target(page)).toHaveText('2 says one plai');
      await expect(page.locator('[data-html-comment-step]')).toHaveCount(0);
      await expect(field(page)).not.toBeFocused();
      await forceSelection(page, 'p1', 5, 30);
      await expect(target(page)).toHaveText('2 says one plain thing ab');
      await field(page).fill('About these words');
      await page.locator('[data-html-comment-save]').tap();
      await expect(card(page)).toHaveCount(0);
      await expect(bar(page).getByRole('button', { name: /^Comments, 1/ })).toBeVisible();
    });
  });

  test(`${phone.name}: a reply card opened, then a pin, then the next file: the next page still opens clear`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'report.html');
      await replyPill(page).tap();
      await expect(composer(page)).toBeVisible();
      await pen(page).tap();
      await frame(page).locator('#n1').tap();
      await expect(card(page)).toBeVisible();
      // The Reply tab brings the toolbar back; the pin's draft, with no words, is still held.
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await bar(page).locator('[data-full-view-position]').tap();
      await page.locator('[data-image-peek-sheet]').getByRole('gridcell', { name: /^second\.html/ }).tap();
      await expect(pane(page)).toHaveAttribute('data-attachment-pane', w.ids['second.html']!);
      await expect(frame(page).locator('#tap')).toBeVisible();
      await expect(replyPill(page)).toBeVisible();
      await expect(composer(page)).toHaveCount(0);
    });
  });

  test(`${phone.name}: an image on the same thread keeps its card and its Comment tab`, async () => {
    await withPhone(phone.engine, async (w, page) => {
      await open(w, page, 'shot.png');
      await expect(composer(page)).toBeVisible();
      await expect(page.locator('[data-fcomp-mode="comment"]')).toHaveAttribute('aria-checked', 'true');
    });
  });
}

// (A later tap does not clear Chromium's emulated long-press selection, so closing by a tap on the page is left to a real phone.)
test('Pixel 7 (Chromium), real long press: a finger selects a word and the card opens on it, focus left in the page', async () => {
  // Chromium on Linux (CI) recognizes no long press from DevTools touches: a held
  // synthesizeTapGesture, or a touchStart held 1.5 s, ends as pointerup and touchend
  // with no contextmenu and no selection, so there is nothing for the bridge to read.
  // The forced-selection tests above cover the bridge there; this one runs on macOS.
  test.skip(process.platform === 'linux', 'Chromium on Linux makes no long press from DevTools touches');
  await withPhone('chromium', async (w, page) => {
    await open(w, page, 'report.html');
    const box = (await frame(page).locator('#p1').boundingBox())!;
    await longPress(page, { x: box.x + 60, y: box.y + 12 });
    await expect(card(page)).toBeVisible({ timeout: 4_000 });
    await expect(card(page)).toHaveAttribute('data-html-comment', 'selection');
    await expect(target(page)).toHaveText('says');
    await expect(field(page)).not.toBeFocused();
  });
});

test('Pixel 7 (Chromium), real pinch: the tools tuck while zoomed and come back, a pinch does not change the choice, and a comment stays', async () => {
  await withPhone('chromium', async (w, page) => {
    await open(w, page, 'report.html');
    expect(await tools(page)).toBe('pinned');
    await pinchIn(page);
    await expect.poll(() => scale(page)).toBeGreaterThan(1.05);
    await expect.poll(() => tools(page)).toBe('tucked');
    await pinchOut(page);
    await expect.poll(() => scale(page)).toBeLessThanOrEqual(1.05);
    await expect.poll(() => tools(page)).toBe('pinned');

    // Hidden by hand stays hidden through a pinch.
    await bar(page).getByRole('button', { name: 'Hide tools' }).tap();
    await pinchIn(page);
    await expect.poll(() => scale(page)).toBeGreaterThan(1.05);
    await pinchOut(page);
    await expect.poll(() => scale(page)).toBeLessThanOrEqual(1.05);
    await expect.poll(() => tools(page)).toBe('tucked');
    await page.locator('[data-full-view-handle]').tap();

    // Zoomed with a comment open, the card stays: the person is writing.
    await pen(page).tap();
    await frame(page).locator('#n1').tap();
    await expect(card(page)).toBeVisible();
    await pinchIn(page);
    await expect.poll(() => scale(page)).toBeGreaterThan(1.05);
    await expect(card(page)).toHaveCount(1);
    expect(await tools(page)).not.toBe('tucked');
  });
});

test('Pixel 7 (Chromium), real pinch: the next file opens at full view, and pinch still works there, twice in a row', async () => {
  await withPhone('chromium', async (w, page) => {
    await open(w, page, 'report.html');
    const before = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name=viewport]')!.content);
    await pinchIn(page);
    await expect.poll(() => scale(page)).toBeGreaterThan(1.05);
    // The tools are out of the view, where a tap by locator hangs: these three clicks are dispatched. A finger pans to them.
    await page.locator('[data-full-view-handle]').dispatchEvent('click');
    await expect.poll(() => tools(page)).not.toBe('tucked');
    await bar(page).locator('[data-full-view-position]').dispatchEvent('click');
    await page.locator('[data-image-peek-sheet]').getByRole('gridcell', { name: /^second\.html/ }).dispatchEvent('click');
    await expect(pane(page)).toHaveAttribute('data-attachment-pane', w.ids['second.html']!);
    await expect.poll(() => scale(page)).toBeLessThanOrEqual(1.05);
    await expect.poll(() => tools(page)).not.toBe('tucked');
    // The lever put the meta back: zoom is not switched off.
    await expect.poll(() => page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name=viewport]')!.content)).toBe(before);
    await pinchIn(page);
    await expect.poll(() => scale(page)).toBeGreaterThan(1.05);
    // And again, back to the first file: a `maximum-scale=1` clamp was often not taken in the second time.
    await page.locator('[data-full-view-handle]').dispatchEvent('click');
    await expect.poll(() => tools(page)).not.toBe('tucked');
    await bar(page).locator('[data-full-view-position]').dispatchEvent('click');
    await page.locator('[data-image-peek-sheet]').getByRole('gridcell', { name: /^report\.html/ }).dispatchEvent('click');
    await expect(pane(page)).toHaveAttribute('data-attachment-pane', w.ids['report.html']!);
    await expect.poll(() => scale(page)).toBeLessThanOrEqual(1.05);
    await pinchIn(page);
    await expect.poll(() => scale(page)).toBeGreaterThan(1.05);
  });
});

test('Pixel 7 (Chromium): words in the card wait for their version: the other version opens at once, and back on this one the card holds them', async () => {
  await withPhone('chromium', async (w, page) => {
    writeFileSync(join(w.dir, 'report.html'), pageOf('Latency report, rewritten'));
    await open(w, page, 'report.html');
    await pen(page).tap();
    await frame(page).locator('#n1').tap();
    await field(page).fill('Keep this');
    // Gather the tools, then open the saved copy through More.
    await page.locator('[data-fcomp-minimize]').tap();
    await expect.poll(() => tools(page)).toBe('tucked');
    await expect(page.locator('.ib-fvver-t')).toHaveCount(0);
    await page.locator('[data-full-view-handle]').tap();
    // The pin card comes back with its draft. Reply makes room for the toolbar again.
    await expect(field(page)).toHaveValue('Keep this');
    await page.locator('[data-fcomp-mode="reply"]').tap();
    await bar(page).locator('[data-full-view-more]').tap();
    await page.locator('[data-full-view-version]').tap();
    // Nothing asks: the sent version opens on that tap.
    await expect(page.locator('.ib-fvver-t')).toHaveText('Showing the sent version');
    await expect(page.locator('.ib-stepguard')).toHaveCount(0);
    // Back on the file as it is now: the page pins the same element again, and the card holds the words.
    await page.getByRole('button', { name: 'View current file' }).tap();
    await expect(page.locator('.ib-fvver-t')).toHaveCount(0);
    await expect(field(page)).toHaveValue('Keep this');
  });
});

test('iPhone 15 (WebKit): forced zoom (a stubbed visualViewport.scale): the parent reads it and the tools tuck', async () => {
  await withPhone('webkit', async (w, page) => {
    await open(w, page, 'report.html');
    expect(await tools(page)).toBe('pinned');
    const zoom = (value: number) =>
      page.evaluate((v) => {
        Object.defineProperty(window.visualViewport!, 'scale', { configurable: true, get: () => v });
        window.visualViewport!.dispatchEvent(new Event('resize'));
      }, value);
    await zoom(1.04);
    await page.waitForTimeout(150);
    expect(await tools(page)).toBe('pinned');
    await zoom(1.5);
    await expect.poll(() => tools(page)).toBe('tucked');
    await zoom(1);
    await expect.poll(() => tools(page)).toBe('pinned');
  });
});

test('320 px phone: the card and its controls stay in the window', async () => {
  const small = { ...iPhone, viewport: { width: 320, height: 568 }, screen: { width: 320, height: 568 } };
  await withPhone(
    'webkit',
    async (w, page) => {
      await open(w, page, 'report.html');
      await pen(page).tap();
      await frame(page).locator('#n1').tap();
      await expect(card(page)).toBeVisible();
      for (const control of ['[data-html-comment-step="child"]', '[data-html-comment-save]', '[data-fcomp-minimize]']) {
        const box = (await page.locator(control).boundingBox())!;
        expect(box.x + box.width, control).toBeLessThanOrEqual(320);
        expect(box.y + box.height, control).toBeLessThanOrEqual(568);
      }
    },
    small,
  );
});

test('desktop: the pen starts off as on a phone; turned on, the reply card open, the selection bridge off, the comment in its popover', async () => {
  await withPhone(
    'chromium',
    async (w, page) => {
      await open(w, page, 'report.html');
      await expect(pen(page)).toHaveAttribute('aria-pressed', 'false');
      await pen(page).click();
      await expect(pen(page)).toHaveAttribute('aria-pressed', 'true');
      await expect(composer(page)).toBeVisible();
      expect(await frame(page).locator('body').evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false);
      await forceSelection(page, 'p1', 5, 20);
      await page.waitForTimeout(700);
      // A selection the bridge reported would open the selection toolbar here (no mouseup made this one).
      await expect(page.locator('[data-pn-annotation-toolbar-row]')).toHaveCount(0);
      await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
      await expect(card(page)).toHaveCount(0);
      await frame(page).locator('#p2').click();
      await expect(page.locator('[data-comment-popover]').getByPlaceholder('Comment…')).toBeVisible();
      await expect(card(page)).toHaveCount(0);
    },
    { viewport: { width: 1440, height: 900 } },
  );
});
