/** What the three inbox-file-comment-kept*.spec.ts files share: the computers, the files, and how a comment box is opened. */
import { expect, test, type Browser, type Page } from './inbox-test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, link, stopComputers, type Computer } from './linked-computers';

export const FILES = {
  'SCOPE.md': '# Scope\n\nPayment retries stop after five attempts.\n\nPartial refunds stay out of the first version.\n',
  'checkout.html': '<!doctype html><title>Checkout</title><body style="font:20px system-ui;padding:40px"><h1>Checkout</h1><button id="pay" style="padding:20px">Pay now</button></body>',
  'worker.ts': 'export const tries = 5;\nexport const waits = [1, 2, 4];\nexport const total = tries * waits.length;\n',
  'flow.mmd': 'flowchart LR\n  A[Card fails] --> B[Retry later]\n',
};
export type Name = keyof typeof FILES | 'shot.png';
export const NAMES: Name[] = ['shot.png', 'SCOPE.md', 'checkout.html', 'worker.ts', 'flow.mmd'];

export let laptop: Computer;
export let studio: Computer;
export let claude: SimAgent;
export let project = '';

/** Two linked computers and the files the comments go on, for one spec file. */
export function keptCommentSetup(): void {
  test.setTimeout(240_000);
  test.use({ actionTimeout: 15_000 });

  test.beforeAll(async ({ browser }: { browser: Browser }) => {
    expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
    laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
    studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
    await link(studio, laptop);
    project = scratchProject(join(laptop.root, 'code'), 'harbor');
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(project, name), text);
    const drawn = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await drawn.setContent('<body style="margin:0;background:linear-gradient(135deg,#29415f,#5b8bd0)">');
    await drawn.screenshot({ path: join(project, 'shot.png') });
    await drawn.close();
    claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
  });

  test.afterAll(async () => {
    await claude?.close().catch(() => {});
    await stopComputers();
  });
}

export type Sent = { thread_id: string; message_id: string; attachments: { id: string; name: string }[] };
export type At = { page: Page; url: (name: string) => string };

export async function thread(browser: Browser, on: Computer, extra: { attachments?: string[]; approval?: string }): Promise<At & { sent: Sent }> {
  const sent = (await claude.send({ project_path: project, subject: 'The checkout', body: 'Please look.', ...extra })) as unknown as Sent;
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
  const page = await context.newPage();
  const url = (name: string) => `${on.url.split('#')[0]}#thread=${sent.thread_id}&file=${sent.attachments.find((a) => a.name === name)!.id}&view=side`;
  return { page, url, sent };
}

export const pane = (page: Page) => page.locator('[data-attachment-pane]');
export const popover = (page: Page) => page.locator('[data-comment-popover] textarea');
export const box = (page: Page, name: Name) => (name === 'shot.png' ? pane(page).locator('[data-image-composer] textarea') : name === 'flow.mmd' ? pane(page).locator('[data-diagram-composer] textarea') : popover(page));

export async function open({ page, url }: At, name: Name): Promise<void> {
  if (page.url() === 'about:blank') await page.goto(url(name));
  else await page.evaluate((to) => void (location.hash = new URL(to).hash), url(name));
  await drawn(page, name);
}
export async function drawn(page: Page, name: Name): Promise<void> {
  const shown = {
    'shot.png': pane(page).locator('[data-image-composer] textarea'),
    'SCOPE.md': pane(page).getByText('Payment retries stop'),
    'checkout.html': pane(page).frameLocator('iframe').first().locator('#pay'),
    'worker.ts': pane(page).locator('[data-column-number="2"]').first(),
    'flow.mmd': pane(page).locator('svg').getByText('Retry later').first(),
  }[name];
  await expect(shown).toBeVisible({ timeout: 30_000 });
}

/** Open the comment box on something in the file. `on`: in the page. */
export async function openBox(page: Page, name: Name, on = '#pay'): Promise<void> {
  if (name === 'SCOPE.md') {
    await pane(page).getByText('Payment retries stop').dblclick({ position: { x: 20, y: 10 } });
    await page.locator('.annotation-toolbar button[aria-label="Comment"]').click();
  } else if (name === 'checkout.html') {
    const pen = pane(page).locator('[data-html-annotate-toggle]');
    if ((await pen.getAttribute('aria-pressed')) !== 'true') await pen.click();
    await pane(page).frameLocator('iframe').first().locator(on).click();
  } else if (name === 'worker.ts') await pane(page).locator('[data-column-number="2"]').first().click();
  else if (name === 'flow.mmd') await pane(page).locator('svg').getByText('Retry later').first().click({ force: true });
}
export async function write(page: Page, name: Name, words: string, on?: string): Promise<void> {
  await openBox(page, name, on);
  await box(page, name).fill(words);
}

export const close = async (page: Page, name: Name) => {
  await page.getByRole('button', { name: `Close ${name}`, exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
};

/** How many of the copies this browser keeps have `words`; `boxes`: those of closed boxes only. */
export const copies = (page: Page, words: string, boxes = false) =>
  page.evaluate(([has, only]) => Object.entries(localStorage).filter(([key, value]) => key.startsWith('plannotator-inbox-unsent:') && value.includes(String(has)) && (!only || key.includes('box-drafts'))).length, [words, boxes] as const);
/** The tab hidden (a phone's app switch) or shown, as the page hears it. */
export const tab = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((now) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => now });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
/** A tab on `name` with 'Half a thought about' written, the file open in a second tab too, then the first tab gone: its lock is free only now. */
export const lateWords = async (page: Page, url: string, name: Name, before: (next: Page) => Promise<void>) => {
  const here = await page.context().newPage();
  await here.addInitScript(() => window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), true));
  await here.goto(url);
  await drawn(here, name);
  await write(here, name, 'Half a thought about');
  await tab(here, 'hidden');
  const next = await page.context().newPage();
  await next.goto(url);
  await drawn(next, name);
  // Past its own looks as it loads.
  await next.waitForTimeout(1_500);
  await before(next);
  await here.close();
  return next;
};
