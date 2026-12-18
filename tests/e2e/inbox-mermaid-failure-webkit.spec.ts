/**
 * A Mermaid diagram that fails in an Inbox message stays inside its message,
 * proved in WebKit (Safari, every iPad browser) on the compiled binary with
 * the real Mermaid. What regresses:
 *
 *  - Mermaid's own "Syntax error in text" graphic is left on `document.body`
 *    after a failed render: it shows at the bottom of the window, under the
 *    app, and one more piles up on every re-render (a theme change);
 *  - a diagram type whose chunk does not arrive (a dropped request, or a tab
 *    older than the Inbox's build, whose chunk names are gone) shows as a red
 *    "Diagram error" that blames the source, where it should show the source
 *    under the quiet Reload line; and leaves the same graphic on the body.
 *
 * The other diagram and the fences around it still render. Made-up diagrams.
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-mermaid-failure-webkit.spec.ts`.
 * PNGs land in <PLANNOTATOR_E2E_PROOF_DIR or .local/proof>/mermaid-failure/.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'mermaid-failure');

const fence = (lang: string, lines: string[]) => ['```' + lang, ...lines, '```'].join('\n');

/** The first diagram does not parse (the hexagon is never closed); the second is fine. */
const BROKEN = fence('mermaid', ['flowchart LR', '  A["Start<br/>here"] --> B{{"Check<br/>it"}', '  B --> C[("Store<br/>rows, cols")]']);
const SEQUENCE = fence('mermaid', ['sequenceDiagram', '  participant P as Person', '  participant Q as Queue', '  P->>Q: put (one, two)<br/>(NEW: three)', '  Note over Q: kept']);
const BODY = ['The intake as drawn today:', BROKEN, 'And the queue:', SEQUENCE, fence('diff', ['- old step', '+ new step']), 'Nothing needs you yet.'].join('\n\n');
const SEQUENCE_ONLY = ['Only the queue:', SEQUENCE, 'That is all.'].join('\n\n');

let root = '';
let url = '';
let claude: SimAgent;
let project = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  root = inboxScratch('plannotator-mermaid-failure-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  project = scratchProject(join(root, 'src'), 'intake');
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

let dbg: string[] = [];
test.afterEach(async ({}, info) => {
  if (dbg.length && (info.status !== info.expectedStatus || dbg.some((l) => l.includes("HUNG")) || process.env.DBG_ALL)) console.log(`DBG ---- ${info.status} ${info.title.slice(0, 40)} repeat ${info.repeatEachIndex}\n${dbg.join('\n')}`);
  dbg = [];
});

/** What sits on the body besides the app's own root, and whether the window scrolls past the app. */
const outside = (page: Page) =>
  page.evaluate(() => ({
    stray: Array.from(document.body.children)
      .filter((el) => /^[di]diagram-/.test(el.id) || /Syntax error in text/.test(el.textContent ?? ''))
      .map((el) => `${el.tagName.toLowerCase()}#${el.id}`),
    overflows: document.documentElement.scrollHeight > window.innerHeight + 1,
  }));

/**
 * Pele's core chunk answers 404, as from a tab older than the Inbox's build.
 * Pele draws a sequence diagram itself, so without this the Mermaid chunk the
 * next tests break is never asked for; with it the fence falls back to
 * Mermaid, as a fence Pele cannot draw does. Pele's core is the one chunk
 * that names its error class.
 */
const pending = new Map<string, string>();
const withoutPele = (page: Page) =>
  page.route(/\/assets\/[^/]+\.js$/, async (route) => {
    const name = route.request().url().replace(/^.*\/assets\//, '');
    const key = `${name}#${Math.random().toString(36).slice(2, 6)}`;
    pending.set(key, 'fetch');
    const response = await route.fetch();
    pending.set(key, 'text');
    const body = await response.text();
    const answer = body.includes('PeleError') ? { status: 404, contentType: 'text/plain', body: 'Not found' } : { response, body };
    pending.set(key, 'fulfill');
    // The window fetches its parts ahead while idle: one asked for as the page closes has nobody left to answer.
    await route.fulfill(answer).catch((e) => dbg.push(`DBG fulfill threw ${name}: ${String(e).slice(0, 120)}`));
    pending.delete(key);
  });

const openOnIpad = async (browser: import('@playwright/test').Browser) => {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  return { context, page: await context.newPage() };
};

/**
 * The page can still be asking for chunks after the last check passes.
 * `withoutPele` reads each one with
 * `route.fetch()`; closing the context while one is read disposes the response
 * under it and fails a test whose checks all passed. Let those reads finish
 * first: they are local assets, so the wait is short.
 */
const closeIpad = async ({ context, page }: { context: import('@playwright/test').BrowserContext; page: Page }) => {
  await page.unrouteAll({ behavior: 'wait' });
  await context.close();
};

test('a diagram that does not parse shows its source in the message, and nothing lands outside it, through re-renders', async ({ browser }) => {
  const sent = await claude.send({ project_path: project, subject: 'Intake', thread: 'intake', body: BODY });
  const { context, page } = await openOnIpad(browser);
  try {
    await page.goto(`${url}#thread=${sent.thread_id}`);
    const message = page.locator(`[data-message-id="${sent.message_id}"]`);
    const blocks = message.locator('[data-diagram-block="mermaid"]');
    await expect(blocks).toHaveCount(2);
    await expect(blocks.nth(1).locator('[data-diagram-svg] svg')).toBeVisible();
    await expect(blocks.nth(0)).toContainText('Diagram error');
    await expect(blocks.nth(0)).toContainText('B{{"Check<br/>it"}');
    expect(await outside(page)).toEqual({ stray: [], overflows: false });

    // A theme change re-renders every diagram: still nothing outside the message.
    const toggle = page.locator('[data-theme-toggle]').first();
    for (let i = 0; i < 2; i++) {
      await toggle.click();
      await page.waitForTimeout(1_000);
    }
    await expect(blocks.nth(1).locator('[data-diagram-svg] svg')).toBeVisible();
    expect(await outside(page)).toEqual({ stray: [], overflows: false });
    await blocks.nth(0).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(proofDir, '01-ipad-parse-error.png') });
  } finally {
    await context.close();
  }
});

/**
 * A flaky link (plane WiFi) breaks one download off. With a modulepreload link
 * in front of the import, WebKit kept that failure for the tab: the re-attempt,
 * Retry and even a reload of the tab failed with no request, and only a new tab
 * drew the diagram. What regresses: the Inbox build preloads its lazy chunks
 * again (`modulePreload` in apps/inbox/vite.config.ts).
 */
test('a diagram chunk whose download breaks off once draws on the automatic re-attempt, with no reload', async ({ browser }, info) => {
  test.setTimeout(60_000);
  const t0 = Date.now();
  const log: string[] = (dbg = []);
  const note = (m: string) => log.push(`DBG +${Date.now() - t0}ms ${m}`);
  const step = <T,>(name: string, body: () => Promise<T>) => test.step(name, async () => { note(`> ${name}`); const v = await body(); note(`< ${name}`); return v; });
  const sent = await step('send', () => claude.send({ project_path: project, subject: 'Flaky', thread: 'flaky', body: SEQUENCE_ONLY }));
  const { context, page } = await step('open', () => openOnIpad(browser));
  page.on('console', (m) => note(`console.${m.type()} ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => note(`pageerror ${String(e).slice(0, 300)}`));
  page.on('requestfailed', (r) => note(`requestfailed ${r.url().replace(url, '')} ${r.failure()?.errorText}`));
  page.on('request', (r) => note(`request ${r.method()} ${r.url().replace(url, '')}`));
  page.on('requestfinished', (r) => note(`finished ${r.url().replace(url, '')}`));
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) note(`navigated ${f.url().replace(url, '')}`); });
  page.on('load', () => note('load'));
  try {
    let tries = 0;
    await step('route withoutPele', () => withoutPele(page));
    await page.route(/\/assets\/sequenceDiagram-[^/]+\.js$/, async (route) => {
      const n = ++tries;
      note(`route sequenceDiagram try ${n}`);
      if (n === 1) await route.abort('connectionreset');
      else await route.continue();
      note(`route sequenceDiagram try ${n} answered`);
    });
    await step('goto', () => page.goto(`${url}#thread=${sent.thread_id}`));
    const block = page.locator(`[data-message-id="${sent.message_id}"] [data-diagram-block="mermaid"]`);
    await step('diagram drawn', () => expect(block.locator('[data-diagram-svg] svg')).toBeVisible());
    await step('two asks', async () => expect(tries).toBe(2));
    await step('nothing outside', async () => expect(await outside(page)).toEqual({ stray: [], overflows: false }));
  } catch (error) {
    note(`FAILED ${String(error).slice(0, 400)}`);
    const shown = await page.locator('[data-diagram-block]').first().innerText({ timeout: 2_000 }).catch((e) => `(no block: ${String(e).slice(0, 80)})`);
    note(`block text: ${shown.slice(0, 200).replace(/\n/g, ' | ')}`);
    throw error;
  } finally {
    const close = closeIpad({ context, page });
    const done = await Promise.race([close.then(() => 'closed'), new Promise((r) => setTimeout(() => r('close HUNG 20s'), 20_000))]);
    note(`closeIpad: ${done}; handlers still running: ${[...pending].map(([k, v]) => `${k}@${v}`).join(', ') || 'none'}`);
    pending.clear();
  }
});

test('a diagram type whose chunk does not arrive shows the source under Reload, and nothing lands outside the message', async ({ browser }) => {
  const sent = await claude.send({ project_path: project, subject: 'Queue', thread: 'queue', body: SEQUENCE_ONLY });
  const { context, page } = await openOnIpad(browser);
  try {
    // As a tab older than the Inbox's build asks for a chunk name that is gone.
    await withoutPele(page);
    await page.route(/\/assets\/sequenceDiagram-[^/]+\.js$/, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' }));
    await page.goto(`${url}#thread=${sent.thread_id}`);
    const block = page.locator(`[data-message-id="${sent.message_id}"] [data-diagram-block="mermaid"]`);
    await expect(block.locator('[data-lazy-load-failed]')).toBeVisible();
    await expect(block.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(block).toContainText('participant P as Person');
    await expect(block).not.toContainText('Diagram error');
    expect(await outside(page)).toEqual({ stray: [], overflows: false });
    await page.screenshot({ path: join(proofDir, '02-ipad-chunk-missing.png') });
  } finally {
    await closeIpad({ context, page });
  }
});
