/**
 * Every list opens on New (the owner, 2026-12-25: "New. That should always be the first list shown to users."), against
 * the compiled binary: a filter cookie an older version left on Priority or Not seen, a reload, a second tab, a project's
 * list and the way back, on a desktop and a phone, with the person's other picks kept. A recorder in the page notes every
 * view drawn lit as it loads, so a moment of another list fails too. Build the binary first (see inbox.spec.ts).
 */
import { devices, expect, test, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const COOKIE = 'plannotator-inbox-list-filter';

let url: string;
let agent: SimAgent;
const projects: Record<'docs' | 'web', string> = { docs: '', web: '' };
const threads: Record<'docs' | 'web', string> = { docs: '', web: '' };

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-new-first-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/$/, '');
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  for (const name of ['docs', 'web'] as const) {
    const sent = await agent.send({ project_path: scratchProject(join(root, 'src'), name), subject: `Notes for ${name}`, body: 'Nothing to answer.' } as Parameters<SimAgent['send']>[0]);
    threads[name] = String(sent.thread_id);
    const { serverSession } = (await (await fetch(`${url}/api/inbox/health`)).json()) as { serverSession: string };
    // Priority's button is there only while something is in it.
    expect((await fetch(`${url}/api/inbox/threads/${threads[name]}/priority`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, priority: true }) })).status).toBe(200);
    projects[name] = ((await (await fetch(`${url}/api/inbox/threads/${threads[name]}`)).json()) as { row: { project: { id: string } } }).row.project.id;
  }
});

test.afterAll(async () => {
  try {
    await agent?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const chip = (page: Page, key: string) => page.locator(`.ib-listcol [data-view-switch-to="${key}"]`);
const row = (page: Page, id: string) => page.locator(`.ib-listcol .ib-lbody [data-thread-id="${id}"]`).first();
/** The views drawn lit since the page loaded. */
const lit = (page: Page) => page.evaluate(() => [...(window as unknown as { __lit: Set<string> }).__lit]);
const go = (page: Page, hash: string) => page.evaluate((to) => void (location.hash = to), hash);

async function onNew(page: Page, ...shown: string[]) {
  for (const id of shown) await expect(row(page, id)).toBeVisible();
  await expect(page.locator('.ib-listcol [data-view-switch-new]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ib-listcol [data-view-switch-to][aria-pressed="true"]')).toHaveCount(0);
}
async function loadedOnNew(page: Page) {
  await onNew(page, threads.docs, threads.web);
  expect(await lit(page)).toEqual([]);
}

async function contextWith(make: () => Promise<BrowserContext>, filter: object): Promise<BrowserContext> {
  const context = await make();
  await context.addCookies([{ name: COOKIE, value: encodeURIComponent(JSON.stringify(filter)), url }]);
  await context.addInitScript(() => {
    const seen = new Set<string>();
    (window as unknown as { __lit: Set<string> }).__lit = seen;
    const look = () => {
      for (const el of document.querySelectorAll('[data-view-switch-to][aria-pressed="true"]')) seen.add(el.getAttribute('data-view-switch-to')!);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return context;
}

const { defaultBrowserType: _ignored, ...phone } = devices['iPhone 15'];
for (const [where, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', phone]] as const)
  for (const key of ['priority', 'notSeen'] as const)
    test(`${where}: an old cookie on ${key}, a reload, a second tab and another project's list all open on New; a thread opened and closed keeps the view`, async ({ browser }) => {
      const picks = { projects: [], updated: '7d', agents: ['Claude Code'], pulls: [], tags: [], routines: [] };
      const context = await contextWith(() => browser.newContext(options), { ...picks, notSeen: key === 'notSeen', ...(key === 'priority' ? { priority: true } : {}) });
      const page = await context.newPage();
      await page.goto(url);
      await loadedOnNew(page);
      await expect(page.locator('[data-list-filter-count]').first()).toHaveText('2');

      await chip(page, key).click();
      await expect(chip(page, key)).toHaveAttribute('aria-pressed', 'true');
      const tab = await context.newPage();
      await tab.goto(url);
      await loadedOnNew(tab);
      await tab.close();

      await go(page, `thread=${threads.docs}`);
      await expect(page.locator('section.ib-pane')).toBeVisible();
      await go(page, '');
      await expect(page.locator('section.ib-pane [aria-label="Close the thread"]')).toHaveCount(0);
      await expect(chip(page, key)).toHaveAttribute('aria-pressed', 'true');

      await page.reload();
      await loadedOnNew(page);

      await chip(page, key).click();
      await expect(chip(page, key)).toHaveAttribute('aria-pressed', 'true');
      await go(page, `project=${projects.web}`);
      await expect(row(page, threads.docs)).toHaveCount(0);
      await onNew(page, threads.web);
      await chip(page, key).click();
      await expect(chip(page, key)).toHaveAttribute('aria-pressed', 'true');
      await go(page, '');
      await onNew(page, threads.docs, threads.web);
      await expect(page.locator('[data-list-filter-count]').first()).toHaveText('2');
      await context.close();
    });
