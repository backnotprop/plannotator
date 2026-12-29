/**
 * The window's corner buttons (the sidebar's, Back, Forward; Plannotator Desktop's lights too) and the bars that start at
 * the window's left edge with the sidebar closed: a coordinator's panel in full screen and in a narrow window. Nothing drawn
 * sits under the buttons there, nor on the other things that fill the window (a file, a card, Decide, Work and decisions). With the sidebar open, and on a phone, the panel's bar starts where it always did.
 *
 * CORNER_BEFORE=1 only takes the pictures and logs what is covered (a build from before the fix).
 * Pictures land in .local/proof/corner-buttons. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { removeInboxScratch } from './inbox-scratch';
import { openRoute, seedControlsWorld, type ControlsWorld } from './inbox-window-controls-world';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const before = process.env.CORNER_BEFORE === '1';
const proof = join(repo, '.local/proof/corner-buttons');
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 PlannotatorDesktop/0.1.0';
const LONG = 'The checkout redesign with a very long name that no tab could ever show whole, step by step until Monday';
const SESSION = 'ses-release-desk';

let world: ControlsWorld;
let chat = '';
let worker = '';
let long = '';
let card = '';

const post = async (path: string, body: unknown, headers: Record<string, string> = {}): Promise<string> => {
  const base = new URL(world.url).origin;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  expect(res.ok, `${path}: ${text}`).toBe(true);
  return text;
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  mkdirSync(proof, { recursive: true });
  world = await seedControlsWorld(binary, 'plannotator-inbox-corner-', { PLANNOTATOR_EXPERIMENTAL: 'coordinator,thread-pane' });
  const origin = new URL(world.url).origin;
  const { serverSession } = (await (await fetch(`${origin}/api/inbox/health`)).json()) as { serverSession: string };
  const project_path = world.project;
  const [claude] = world.agents;
  worker = (await claude!.send({ project_path, subject: 'Checkout redesign', thread: 'checkout', body: 'The checkout has one page now.', attachments: ['shot.png'] })).thread_id as string;
  long = (await claude!.send({ project_path, subject: LONG, thread: LONG, body: 'Still going.' })).thread_id as string;
  await post('/api/inbox/settings', { serverSession, board: { on: true } }, { Origin: origin });
  await post('/api/inbox/board/intro', { serverSession }, { Origin: origin });
  card = ((await claude!.card({ op: 'create', project_path, title: 'Checkout card', column: 'in_progress', thread_id: world.picture })).card as { id: string }).id;
  const sent = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path, agent_host: 'claude-code', agent_session: SESSION, subject: 'Release desk', body: 'I am looking after the checkout.' } } }, { Accept: 'application/json, text/event-stream' });
  chat = (JSON.parse(sent.startsWith('{') ? sent : sent.split('\n').find((line) => line.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  await post('/api/inbox/coordinators', { serverSession, thread_id: chat, name: 'Release desk' }, { Origin: origin });
  for (const adopted of [worker, long]) await post('/api/inbox/coordinator', { by: { host: 'claude-code', session: SESSION }, verb: 'adopt', thread: adopted });
});

test.afterAll(async () => {
  for (const agent of world?.agents ?? []) await agent.close().catch(() => {});
  await removeInboxScratch();
});

/** What is drawn under the corner's buttons while they show: words and controls that share their room. */
const under = (page: Page) =>
  page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>('[data-window-strip]');
    if (!strip || getComputedStyle(strip).visibility === 'hidden') return [];
    const buttons = [...strip.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
    const [left, right] = [0, Math.max(...buttons.map((box) => box.right))];
    const [top, bottom] = [buttons[0]!.top, buttons[0]!.bottom];
    // A window over them (a dialog, a full file) is no overlap: the buttons are not on top.
    const hit = document.elementFromPoint(buttons[0]!.left + 14, buttons[0]!.top + 14);
    if (!hit || !strip.contains(hit)) return [];
    const crosses = (box: DOMRect) => box.width > 1 && box.height > 1 && box.left < right && box.right > left && box.top < bottom && box.bottom > top;
    const found = new Set<string>();
    for (const el of document.querySelectorAll<HTMLElement>('.pn-inbox *')) {
      if (strip.contains(el) || el.closest('.ib-sb, .ib-peek, [inert], [hidden]') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const control = el.matches('button, a[href], input, [role="tab"]') && crosses(el.getBoundingClientRect());
      const words = el.offsetWidth > 1 && [...el.childNodes].some((node) => {
        if (node.nodeType !== 3 || !node.textContent!.trim()) return false;
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].some(crosses);
      });
      if (control || words) found.add((el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40));
    }
    return [...found];
  });

const clear = async (page: Page, where: string) => {
  await page.waitForTimeout(500);
  const covered = await under(page);
  console.log(`${where}: ${covered.length ? covered.join(' | ') : 'clear'}`);
  if (!before) expect(covered, where).toEqual([]);
};
const shot = (page: Page, name: string) => page.screenshot({ path: join(proof, `${before ? 'before' : 'after'}-${name}.png`) });
const strip = (page: Page) => page.locator('.ib-co-dock .ib-co-tabs');
/** Where the panel's bar starts its first control, from the panel's own edge. */
const lead = (page: Page) => strip(page).evaluate((bar) => Math.round([...bar.querySelectorAll('button')].find((b) => b.getBoundingClientRect().width > 1)!.getBoundingClientRect().left - bar.getBoundingClientRect().left));
/** Every tab, and the bar's own buttons, are inside the bar and none lies over the next. */
const fits = (page: Page) => strip(page).evaluate((bar) => {
  const box = bar.getBoundingClientRect();
  const all = [...bar.querySelectorAll<HTMLElement>('.pn-space-tab, .ib-co-wide, [data-thread-more]')].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 1).sort((a, b) => a.left - b.left);
  return all.every((r, i) => r.right <= box.right + 0.5 && (i === 0 || r.left >= all[i - 1]!.right - 0.5));
});

const dark = async (browser: Browser, options: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> => {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'dark', reducedMotion: 'reduce', ...options });
  await context.addCookies(['plannotator-theme=dark', 'plannotator-color-theme=plannotator'].map((pair) => ({ name: pair.split('=')[0]!, value: pair.split('=')[1]!, url: world.url })));
  return context;
};

async function openWorker(page: Page, thread: string): Promise<void> {
  if (!(await page.locator('.ib-co-dock').isVisible())) await page.locator('[data-co-phone-toggle]').first().click();
  await strip(page).getByRole('tab', { name: 'Threads' }).click();
  const open = page.locator(`[data-co-peek="${thread}"] .ib-co-open-thread`);
  if (!(await open.isVisible())) await page.locator(`[data-co-row="${thread}"]`).click();
  await open.click();
  await expect(page.locator(`section.ib-pane[data-thread-id="${thread}"]`)).toBeVisible();
}

test('a coordinator in full screen: its bar starts after the corner buttons; the sidebar open, nothing moves', async ({ browser }) => {
  const context = await dark(browser);
  const page = await context.newPage();
  await openRoute(page, world, `#thread=${chat}`, 'collapsed');
  await openWorker(page, worker);
  await clear(page, 'beside the chat');
  expect(await lead(page)).toBe(8);
  await page.locator('[data-co-wide-toggle]').click();
  await clear(page, 'full screen, a thread');
  await shot(page, '1-full-screen');
  if (!before) expect(await lead(page)).toBe(108);
  await strip(page).getByRole('tab', { name: 'Context' }).click();
  await clear(page, 'full screen, Context');
  await page.keyboard.press('ControlOrMeta+b');
  await page.waitForTimeout(600);
  expect(await lead(page)).toBe(8);
  await shot(page, '2-sidebar-open');
  await context.close();
});

test('a long tab name, a narrow window, and a file in the panel', async ({ browser }) => {
  const context = await dark(browser);
  const page = await context.newPage();
  await openRoute(page, world, `#thread=${chat}`, 'collapsed');
  await openWorker(page, worker);
  await openWorker(page, long);
  await page.locator('[data-co-wide-toggle]').click();
  for (const width of [1900, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await clear(page, `a long name, full screen at ${width}`);
    expect(await fits(page), `at ${width}`).toBe(true);
  }
  // Under 840 px the panel takes the chat's place by itself.
  await page.setViewportSize({ width: 800, height: 900 });
  await clear(page, 'a long name in a narrow window');
  await expect(strip(page).locator('[aria-selected="true"]')).toContainText('checkout redesign with a very long');
  expect(await fits(page), 'at 800').toBe(true);
  await shot(page, '3-narrow-long-name');
  await page.setViewportSize({ width: 1900, height: 1100 });
  await openWorker(page, worker);
  await page.locator(`section.ib-pane[data-thread-id="${worker}"] .ib-att-t`).first().click();
  await clear(page, 'a file of a worker’s thread');
  await context.close();
});

test('Plannotator Desktop on a Mac: after its lights and the buttons', async ({ browser }) => {
  const context = await dark(browser, { userAgent: DESKTOP_UA });
  await context.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  const page = await context.newPage();
  await openRoute(page, world, `#thread=${chat}`, 'collapsed');
  await openWorker(page, worker);
  await page.locator('[data-co-wide-toggle]').click();
  await clear(page, 'Desktop, full screen');
  await shot(page, '4-desktop');
  if (!before) expect(await lead(page)).toBe(84 + 96);
  await page.keyboard.press('ControlOrMeta+b');
  await page.waitForTimeout(600);
  expect(await lead(page)).toBe(8);
  await context.close();
});

test('a phone: the panel’s bar is as it was', async ({ browser }) => {
  const context = await dark(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  const page = await context.newPage();
  await openRoute(page, world, `#thread=${chat}`);
  await openWorker(page, worker);
  await page.waitForTimeout(400);
  expect(await lead(page)).toBe(4);
  await shot(page, '5-phone');
  await context.close();
});

test('the other things that fill the window: a file, a card, Decide, Work and decisions', async ({ browser }) => {
  const context = await dark(browser);
  const page = await context.newPage();
  // At 770 Work and decisions covers its thread.
  for (const width of [1900, 770]) {
    await page.setViewportSize({ width, height: 900 });
    await openRoute(page, world, `#thread=${world.picture}`, 'collapsed');
    await clear(page, `a thread at ${width}`);
    await page.locator('section.ib-pane .ib-att-t').first().click();
    await clear(page, `a file at ${width}`);
    await openRoute(page, world, `#board&card=${card}`, 'collapsed');
    await expect(page.locator(`[data-card-panel="${card}"]`)).toBeVisible();
    await clear(page, `a card at ${width}`);
    await shot(page, `6-card-${width}`);
    await openRoute(page, world, `#thread=${world.questions}`, 'collapsed');
    const pane = page.locator('[data-thread-pane-button]').first();
    await expect(pane).toBeVisible();
    await pane.click();
    await expect(page.locator(width === 770 ? '[data-thread-pane-covers]' : '[data-thread-pane]')).toBeVisible();
    await clear(page, `Work and decisions at ${width}`);
    await shot(page, `7-work-and-decisions-${width}`);
    await page.keyboard.press('Escape');
    await page.locator('section.ib-pane [data-open-questions]').click();
    await page.locator('[data-thread-decide]').click();
    await page.locator('[data-decision-mode]').waitFor();
    await clear(page, `Decide at ${width}`);
    await shot(page, `8-decide-${width}`);
    await page.keyboard.press('Escape');
  }
  await context.close();
});
