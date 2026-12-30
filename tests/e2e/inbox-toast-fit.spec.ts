/**
 * Toasts with the longest real data (design record "inbox-toasts-break-fixes",
 * approved 2026-10-31): a 59-character project, an agent named with its
 * worktree id (47 characters), a 120-character thread name and a file with a
 * long name. Proved in a real browser against the compiled binary, with the
 * agents writing through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 *  - at 320 and 390 (a touch phone) and 1440: what was done is one line whatever the thread's name, which is the one
 *    part cut; Undo, the chip and (off a phone) the × are on screen; the live region says each toast whole;
 *  - a toast stands clear of the thread's foot (at 1280 its Send too), a phone's full-screen file bar and name chip;
 *  - it stays while the pointer or focus is on it, and its Undo works inside an open dialog;
 *  - a touch tablet gets no key hint and 44 px targets; a narrow desktop window keeps Reply and Undo's Z;
 *  - a problem shows its whole text, however long, in plain words, and stays until it is closed.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-toast-fit.spec.ts`.
 * PNGs land in .local/proof/toast-fit/.
 */

import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'toast-fit');

const PROJECT = 'northwind-industries-holdings-billing-reconciliation-service';
const AGENT = 'Claude Code (worktree agent-a0316994da8440ab5)';
const AGENT_SHORT = 'Claude Code (worktree agent-a0316994da8…';
const SUBJECT = 'Fix flaky tests/e2e/inbox-attachment-stepping-save.spec.ts on WebKit after the Bun 1.4.4 upgrade (retry worker race)';
const FILE = 'Q3 Board Deck — FINAL (revised) v12 [approved by legal].md';

const STOPPED = [
  'The retry worker races the save on WebKit. I attached the deck the board asked about.',
  '',
  ':::question',
  'Retry with the same idempotency key?',
  '',
  'Stopped: the worker cannot ship without this.',
  '',
  '- [ ] Yes',
  '- [ ] No',
  ':::',
].join('\n');

interface World {
  url: string;
  agents: SimAgent[];
  /** The stopped thread (the long name, the file), another with no question (Looks good), and one more. */
  threads: { stopped: string; merged: string; other: string };
  file: string;
  errors: string[];
}

let world: World;

const PHONE = (width: number, height: number): BrowserContextOptions => ({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const VIEWPORTS: { name: string; options: BrowserContextOptions; phone: boolean }[] = [
  { name: '320', options: PHONE(320, 640), phone: true },
  { name: '390', options: PHONE(390, 844), phone: true },
  { name: '1440', options: { viewport: { width: 1440, height: 900 } }, phone: false },
];

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 15_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-toast-fit-e2e-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  rememberInboxOf(dataDir);
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim().split('\n').pop()!;
  const project = scratchProject(join(root, 'src'), PROJECT);
  writeFileSync(join(project, FILE), `# Q3 board deck\n\nThe numbers, revised.\n\n${'A paragraph of the deck. '.repeat(40)}\n`);
  const claude = await SimAgent.connect({ binary, env, name: AGENT, host: 'claude-code' });
  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  const other = await codex.send({ project_path: project, subject: 'Nightly build is green', body: 'The nightly build is green again.' });
  const merged = await claude.send({ project_path: project, subject: 'Merged the payouts table', thread: 'merged', body: 'Merged the payouts table. Nothing is waiting on you.' });
  const stopped = await claude.send({ project_path: project, subject: SUBJECT, thread: 'stopped', body: STOPPED, attachments: [FILE] });
  const res = await fetch(new URL(`/api/inbox/threads/${encodeURIComponent(stopped.thread_id as string)}/attachments`, url));
  const file = ((await res.json()) as { attachments?: { id: string }[] }).attachments?.[0]?.id ?? '';
  expect(file).not.toBe('');
  world = {
    url,
    agents: [claude, codex],
    threads: { stopped: stopped.thread_id as string, merged: merged.thread_id as string, other: other.thread_id as string },
    file,
    errors: [],
  };
});

test.afterAll(async () => {
  try {
    if (world) await Promise.all(world.agents.map((a) => a.close().catch(() => {})));
  } finally {
    await removeInboxScratch();
  }
});

async function open(browser: Browser, options: BrowserContextOptions): Promise<Page> {
  const context = await browser.newContext({ ...options, colorScheme: 'dark', reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (error) => world.errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') world.errors.push(message.text());
  });
  return page;
}

/** The toast's lines of text, by their distinct tops. */
async function lines(toast: Locator): Promise<number> {
  return toast.locator('.ib-tell-say').evaluate((el) => {
    const tops = new Set<number>();
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(words.currentNode);
      for (const r of range.getClientRects()) if (r.width > 2) tops.add(Math.round((r.top + r.bottom) / 2));
    }
    return tops.size;
  });
}

/** `inner` lies within the window. */
async function onScreen(page: Page, inner: Locator): Promise<boolean> {
  const box = await inner.boundingBox();
  const view = page.viewportSize()!;
  return !!box && box.width > 0 && box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 0.5 && box.y + box.height <= view.height + 0.5;
}

/** The toast fits: at most `most` lines, centred, its text whole but for a name; Undo, its chip and the × (when it has them) on screen. */
async function expectFits(page: Page, toast: Locator, what: string, most = 1) {
  await expect(toast).toBeVisible();
  await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
  expect(await lines(toast), `${what}: lines`).toBeLessThanOrEqual(most);
  const { left, right, cut } = await toast.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const whole = [...el.querySelectorAll<HTMLElement>('[data-toast-lead], [data-toast-detail], [data-toast-undo] > span')];
    return { left: box.left, right: innerWidth - box.right, cut: whole.filter((part) => part.scrollWidth > part.clientWidth + 1).map((part) => part.textContent) };
  });
  expect(Math.abs(left - right), `${what}: centred`).toBeLessThanOrEqual(1);
  expect(cut, `${what}: words cut`).toEqual([]);
  for (const part of ['[data-toast-dismiss]', '[data-toast-undo]', '[data-toast-action]']) {
    if ((await toast.locator(part).count()) === 0) continue;
    expect(await onScreen(page, toast.locator(part)), `${what}: ${part} on screen`).toBe(true);
  }
  expect(await onScreen(page, toast), `${what}: the toast on screen`).toBe(true);
}

/** The boxes of `selector` that are drawn and that the toast overlaps (a toast that has gone says so, never a null error). */
async function overlapsToast(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const shown = document.querySelector('[data-inbox-toast]');
    if (!shown) return [`no toast on screen to check against ${selector}: it left (its 7 s ran out, or it was closed)`];
    const toast = shown.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(selector)]
      .filter((el) => !el.closest('[data-inbox-toast]'))
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0 && box.top < toast.bottom - 0.5 && box.bottom > toast.top + 0.5 && box.left < toast.right && box.right > toast.left)
      .map(({ el }) => el.className);
  }, selector);
}

/** The toast's height in CSS pixels, once its entrance has ended. */
async function heightOf(toast: Locator): Promise<number> {
  return toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => Math.round(el.getBoundingClientRect().height * 2) / 2));
}

/** Every word of a problem shows: none clipped, all on screen. */
async function expectWhole(page: Page, toast: Locator, what: string) {
  expect(await onScreen(page, toast), `${what}: on screen`).toBe(true);
  const clipped = await toast.evaluate((el) => [...el.querySelectorAll<HTMLElement>('[data-toast-lead], [data-toast-detail]')].filter((part) => part.scrollWidth > part.clientWidth + 1 || part.scrollHeight > part.clientHeight + 1).map((part) => part.textContent));
  expect(clipped, `${what}: clipped`).toEqual([]);
}

const pane = (page: Page) => page.locator('section.ib-pane');
const toastOf = (page: Page) => page.locator('[data-inbox-toast]');
/** Mark read: the first item of the header's ⋯ menu (a phone's sheet), desktop and phone alike. */
async function pressMarkRead(page: Page, _phone: boolean): Promise<void> {
  await pane(page).locator('[data-thread-more]').click();
  await page.locator('[data-thread-menu] [data-thread-read-item]').click();
}

async function openThread(page: Page, thread: string, heading: RegExp) {
  await page.goto(`${world.url}#thread=${thread}`);
  await expect(pane(page).getByRole('heading', { name: heading })).toBeVisible();
}

for (const vp of VIEWPORTS) {
  test(`${vp.name}: the longest toasts are one line, with Undo, the chip and the × on screen`, async ({ browser }) => {
    const page = await open(browser, vp.options);
    try {
      // Mark read on the stopped thread: the warning names the agent, cut at 40 characters.
      await openThread(page, world.threads.stopped, /Fix flaky tests/);
      await pressMarkRead(page, vp.phone);
      const toast = toastOf(page);
      await expect(toast.locator('[data-toast-detail]')).toHaveText(`${AGENT_SHORT} was stopped`);
      // News, not a name: a phone gives it lines of its own.
      await expectFits(page, toast, 'stopped Mark read', vp.phone ? 3 : 1);
      // Show keys on buttons is off by default: no Z keycap on Undo; Undo still names Z.
      await expect(toast.locator('[data-toast-undo] kbd')).toHaveCount(0);
      // The Inbox stores the name whole: the thread shows it, the toast shortens it, and the live region says the
      // whole sentence with the whole name, whatever the toast's line cuts.
      await expect(page.locator('[data-inbox-live]')).toContainText(`Marked read. ${AGENT} was stopped.`);
      await expect(pane(page)).toContainText(AGENT);
      await page.screenshot({ path: join(proofDir, `${vp.name}-stopped-mark-read.png`) });
      if (vp.phone) {
        // Clear of the thread's foot (Reply).
        expect(await overlapsToast(page, 'section.ib-pane .ib-pfoot')).toEqual([]);
      }
      await toast.getByRole('button', { name: /Undo/ }).click();
      await expect(page.locator('[data-inbox-live]')).toHaveText('Moved back.');

      if (!vp.phone) {
        // A row's Mark read while another thread is open names the row's thread: one line, its 120 characters cut at their end.
        await openThread(page, world.threads.merged, /Merged the payouts table/);
        // The stopped thread was opened above, so its hover action is Mark unread (the owner, 2026-11-25): its row
        // menu's Mark read.
        const row = page.locator(`.ib-lbody [data-row="${world.threads.stopped}"]`);
        await row.locator('[data-thread-id]').click({ button: 'right' });
        await page.locator(`[data-row-menu="${world.threads.stopped}"] [data-row-action="read"]`).click();
        await expect(toast.locator('[data-toast-name]')).toHaveText(SUBJECT);
        await expectFits(page, toast, 'row Mark read');
        expect(await heightOf(toast), 'row Mark read: height').toBe(44);
        // Its words, cut, show whole in the window's component tooltip (never a native title).
        await expect(toast.locator('[title]')).toHaveCount(0);
        await toast.locator('.ib-tell-say').hover();
        await expect(page.locator('[data-pn-tooltip]')).toContainText(SUBJECT);
        await page.screenshot({ path: join(proofDir, `${vp.name}-row-mark-read.png`) });
        await toast.getByRole('button', { name: /Undo/ }).click();
      }

      // Looks good draws no toast (approval "inbox-reaction-tray": the line under the message says it); the live region does.
      await openThread(page, world.threads.merged, /Merged the payouts table/);
      // The 👍 on the newest message, from its ⋯ (a computer's menu, a phone's sheet); the same press takes it back.
      const looksGood = async () => {
        await pane(page).locator('[data-message-more]').last().click();
        await page.locator('[data-menu-reaction="👍"]').first().click();
      };
      await looksGood();
      await expect(pane(page).locator('[data-ack-pill]')).toHaveCount(1);
      await expect(page.locator('[data-inbox-live]')).toContainText(`Goes to ${AGENT} in 10 seconds.`);
      await expect(toast).toHaveCount(0);
      await looksGood();
      await expect(pane(page).locator('[data-ack-pill]')).toHaveCount(0);

      // Draft saved: the Reopen chip on screen beside the words.
      await page.goto(world.url);
      await page.locator('[data-open-compose]:visible').first().click();
      const dialog = page.locator('dialog[data-compose]');
      await dialog.locator('[data-compose-text] textarea').fill(`A draft for ${PROJECT}, kept from ${vp.name} px.`);
      // Closing keeps it as a draft, with no question (a phone's sheet has Cancel; a window, Escape).
      if (vp.phone) await dialog.locator('[data-compose-cancel]').click();
      else await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(toast).toContainText('Draft saved');
      await expectFits(page, toast, 'Draft saved', vp.phone ? 2 : 1);
      await expect(toast.locator('[data-toast-action]')).toHaveText('Reopen');
      if (!vp.phone) expect(await heightOf(toast), 'Draft saved: one line, height').toBe(44);
      await page.screenshot({ path: join(proofDir, `${vp.name}-draft-saved.png`) });
    } finally {
      await page.context().close();
    }
    expect(world.errors).toEqual([]);
  });
}

test('a phone: a toast raised in a thread keeps above the foot of the next thread opened under it (break 01)', async ({ browser }) => {
  const page = await open(browser, PHONE(390, 844));
  try {
    await openThread(page, world.threads.stopped, /Fix flaky tests/);
    await pressMarkRead(page, true);
    const toast = toastOf(page);
    await expect(toast).toBeVisible();
    // Back to the list, then another thread, the toast still up.
    await pane(page).locator('.ib-pback').click();
    await expect(pane(page)).toHaveCount(0);
    await page.locator(`.ib-mrow[data-thread-id="${world.threads.other}"]`).click();
    await expect(pane(page).getByRole('heading', { name: /Nightly build is green/ })).toBeVisible();
    await expect(toast).toBeVisible();
    await expect.poll(() => overlapsToast(page, 'section.ib-pane .ib-pfoot')).toEqual([]);
    const [toastBox, footBox] = await Promise.all([toast.boundingBox(), pane(page).locator('.ib-pfoot').boundingBox()]);
    expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(footBox!.y);
    await page.screenshot({ path: join(proofDir, '390-toast-over-next-thread.png') });
    await toast.getByRole('button', { name: /Undo/ }).click();
  } finally {
    await page.context().close();
  }
  expect(world.errors).toEqual([]);
});

test('a phone: a toast keeps above a full-screen file\'s bar and its name chip (break 02)', async ({ browser }) => {
  const page = await open(browser, PHONE(320, 640));
  try {
    await openThread(page, world.threads.stopped, /Fix flaky tests/);
    await pressMarkRead(page, true);
    const toast = toastOf(page);
    await expect(toast).toBeVisible();
    // The file opens full screen while the toast is up.
    await page.evaluate(({ thread, file }) => {
      location.hash = `thread=${thread}&file=${file}&view=full`;
    }, { thread: world.threads.stopped, file: world.file });
    await expect(page.locator('.ib-fvdock-phone .ib-fvbar')).toBeVisible();
    await expect(toast).toBeVisible();
    await expect.poll(() => overlapsToast(page, '.ib-fvdock-phone .ib-fvbar, .ib-fvdock-phone .ib-fvhandle, .ib-view.ib-phone .ib-fvchip')).toEqual([]);
    await page.screenshot({ path: join(proofDir, '320-toast-over-file.png') });
    await toast.getByRole('button', { name: /Undo/ }).click();
    await expect(toast).toHaveCount(0);
  } finally {
    await page.context().close();
  }
  expect(world.errors).toEqual([]);
});

test('a touch tablet (768, coarse pointer): the desktop toast, no key hint, 44 px targets for Undo and the × (break 14)', async ({ browser }) => {
  const page = await open(browser, { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  try {
    // Show keys on buttons on (off by default), so the tablet's own rule is what hides the hint.
    await page.context().addCookies([{ name: 'plannotator-inbox-key-hints', value: 'on', url: world.url }]);
    await openThread(page, world.threads.stopped, /Fix flaky tests/);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse) and (hover: none)').matches)).toBe(true);
    await pane(page).locator('[data-thread-more]').tap();
    await page.locator('[data-thread-menu] [data-thread-read-item]').tap();
    const toast = toastOf(page);
    await expectFits(page, toast, 'tablet Mark read');
    // Undo's Z hint is not drawn (a tablet's keyboard may be away); Z still undoes.
    expect(await toast.locator('[data-toast-undo] kbd').isVisible()).toBe(false);
    const target = (selector: string) =>
      toast.locator(selector).evaluate((el) => {
        const box = el.getBoundingClientRect();
        const after = getComputedStyle(el, '::after');
        return Math.min(box.height - parseFloat(after.top) - parseFloat(after.bottom), box.width - parseFloat(after.left) - parseFloat(after.right));
      });
    expect(await target('[data-toast-undo]')).toBeGreaterThanOrEqual(44);
    expect(await target('[data-toast-dismiss]')).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: join(proofDir, '768-touch-tablet.png') });
    await toast.getByRole('button', { name: /Undo/ }).click();
  } finally {
    await page.context().close();
  }
  expect(world.errors).toEqual([]);
});

test('a narrow desktop window (the phone layout, a mouse and keys) keeps Reply and Undo\'s Z, and says "Press Z to undo" (break 15)', async ({ browser }) => {
  const page = await open(browser, { viewport: { width: 600, height: 800 } });
  try {
    // Show keys on buttons on (off by default): this checks the Z hint is kept in the phone layout.
    await page.context().addCookies([{ name: 'plannotator-inbox-key-hints', value: 'on', url: world.url }]);
    await openThread(page, world.threads.stopped, /Fix flaky tests/);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse) and (hover: none)').matches)).toBe(false);
    await pressMarkRead(page, true);
    const toast = toastOf(page);
    await expectFits(page, toast, 'narrow window Mark read', 3);
    await expect(toast.locator('[data-toast-reply]')).toBeVisible();
    await expect(toast.locator('[data-toast-undo] kbd')).toBeVisible();
    await expect(toast.locator('[data-toast-undo]')).toHaveAttribute('aria-keyshortcuts', 'Z');
    await expect(page.locator('[data-inbox-live]')).toContainText('Press Z to undo.');
    await page.screenshot({ path: join(proofDir, '600-narrow-window.png') });
    // Z undoes, as the hint says.
    await page.keyboard.press('z');
    await expect(page.locator('[data-inbox-live]')).toHaveText('Moved back.');
    await expect(toast).toHaveCount(0);
  } finally {
    await page.context().close();
  }
  expect(world.errors).toEqual([]);
});

/** A server error of 151 characters: what happened, then what to do (its last sentence). */
const LONG_ERROR = 'Another window changed this thread while you were marking it read, so nothing was written to it and the list now shows its current state. Try it again.';
const READ_ROUTE = '**/api/inbox/threads/*/read';

for (const vp of [VIEWPORTS[0]!, VIEWPORTS[2]!]) {
  test(`${vp.name}: error toasts: plain words when the Inbox did not answer (13), a long error whole (12), no project in a stopped batch (07)`, async ({ browser }) => {
    const page = await open(browser, vp.options);
    try {
      const toast = toastOf(page);
      const settled = () => toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
      // 13: Mark read never reaches the Inbox.
      // The stopped thread: Mark read is offered on it (a refused or unreached write changes nothing).
      await openThread(page, world.threads.stopped, /Fix flaky tests/);
      await page.route(READ_ROUTE, (route) => route.abort('failed'));
      await pressMarkRead(page, vp.phone);
      await expect(toast).toContainText('The Inbox did not answer. Try again in a moment.');
      await expect(toast).not.toContainText(/failed to fetch/i);
      await expect(toast).toHaveAttribute('data-tone', 'warn');
      await settled();
      await expectWhole(page, toast, '13');
      await page.screenshot({ path: join(proofDir, `${vp.name}-error-unreachable.png`) });
      await page.unroute(READ_ROUTE);
      await toast.locator('[data-toast-dismiss]').click();
      await expect(toast).toHaveCount(0);

      // 12: the Inbox answers with a long sentence.
      await page.route(READ_ROUTE, (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: LONG_ERROR, code: 'conflict' }) }));
      await pressMarkRead(page, vp.phone);
      await expect(toast).toContainText(LONG_ERROR.split('. ')[0]!);
      await settled();
      await expectWhole(page, toast, '12');
      await page.screenshot({ path: join(proofDir, `${vp.name}-error-long.png`) });
      await page.unroute(READ_ROUTE);
      await toast.locator('[data-toast-dismiss]').click();
      await expect(toast).toHaveCount(0);

      // 07: the project's Mark all as read stops partway (the server's answer, as it words it): the warning, never the project's name.
      await page.goto(world.url);
      await page.route('**/api/inbox/projects/*/read', async (route) => {
        const answer = (await (await route.fetch()).json()) as Record<string, unknown>;
        await route.fulfill({ json: { ...answer, error: { code: 'batch_incomplete', message: 'Stopped partway; the other threads did not change.' } } });
      });
      const project = page.locator('.ib-projrow', { has: page.locator('.ib-name', { hasText: new RegExp(`^${PROJECT}$`) }) });
      if (vp.phone) {
        await page.locator('[data-sidebar="trigger"]').first().tap();
        await project.locator('.ib-pmore').tap();
        await page.locator('[data-project-action="read"]').tap();
      } else {
        await project.locator('.ib-proj').click({ button: 'right' });
        await page.locator('[data-project-action="read"]').click();
      }
      await expect(toast).toContainText('Stopped partway; the other threads did not change.');
      await expect(toast).not.toContainText(PROJECT);
      // The live region still names it.
      await expect(page.locator('[data-inbox-live]')).toContainText(PROJECT);
      await settled();
      await expectWhole(page, toast, '07');
      expect(await onScreen(page, toast.locator('[data-toast-undo]')), '07: Undo on screen').toBe(true);
      await page.screenshot({ path: join(proofDir, `${vp.name}-error-batch.png`) });
      await page.unroute('**/api/inbox/projects/*/read');
      await toast.getByRole('button', { name: /Undo/ }).click();
      await expect(toast).toHaveCount(0);
    } finally {
      await page.context().close();
    }
    // The browser logs the aborted and refused requests themselves; nothing else may go wrong.
    expect(world.errors.filter((error) => !/Failed to load resource/.test(error))).toEqual([]);
    world.errors = [];
  });
}

test('1280: clear of the reply and Send; it stays under the pointer and under focus, and goes when both have left', async ({ browser }) => {
  const page = await open(browser, { viewport: { width: 1280, height: 800 } });
  try {
    await openThread(page, world.threads.stopped, /Fix flaky tests/);
    await pressMarkRead(page, false);
    const toast = toastOf(page);
    await expectFits(page, toast, '1280 Mark read');
    expect(await overlapsToast(page, 'section.ib-pane .ib-pfoot button')).toEqual([]);
    // With the reply open it goes over the whole of it.
    await toast.locator('[data-toast-lead]').hover();
    await page.keyboard.press('r');
    await expect(pane(page).locator('.ib-pfoot :is(textarea, [contenteditable])').first()).toBeVisible();
    await expect.poll(() => overlapsToast(page, 'section.ib-pane .ib-pfoot')).toEqual([]);
    await page.screenshot({ path: join(proofDir, '1280-over-foot.png') });
    await toast.locator('[data-toast-lead]').hover();
    await page.waitForTimeout(8_500);
    await expect(toast).toBeVisible();
    await toast.locator('[data-toast-undo]').focus();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(3_000);
    await expect(toast).toBeVisible();
    await toast.locator('[data-toast-undo]').blur();
    // What was left of its 7 s.
    await expect(toast).toHaveCount(0, { timeout: 9_000 });
  } finally {
    await page.context().close();
  }
  expect(world.errors).toEqual([]);
});

test('a toast raised before a dialog opens is on the dialog, where its Undo can be pressed', async ({ browser }) => {
  const page = await open(browser, { viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(world.url);
    const row = page.locator(`.ib-lbody [data-row="${world.threads.other}"]`);
    await row.locator('[data-thread-id]').click({ button: 'right' });
    await page.locator(`[data-row-menu="${world.threads.other}"] [data-row-action="archive"]`).click();
    const toast = toastOf(page);
    await expect(toast).toContainText('Archived');
    await page.locator('[data-open-compose]:visible').first().click();
    const dialog = page.locator('dialog[data-compose]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-inbox-toast]')).toBeVisible();
    await expectFits(page, toast, 'over compose');
    await page.screenshot({ path: join(proofDir, '1440-over-dialog.png') });
    await toast.locator('[data-toast-undo]').click();
    await expect(toast).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(row).toBeVisible();
  } finally {
    await page.context().close();
  }
  expect(world.errors).toEqual([]);
});
