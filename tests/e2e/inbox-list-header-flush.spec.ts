/**
 * The list header's right-hand icons sit on the rows' text (the owner's "Icons on the row text", 2026-11-29): the ⋮
 * dots' drawn ink ends on the same x as the dates' right edge in the rows below, at a wide and a narrow list, with
 * the sidebar open and closed; and at the left end the sidebar toggle's ink starts on the first band label's text.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const QUESTION = ['The ledger export is drafted.', '', ':::question', 'Keep the old export too?', '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');

let world: { url: string; agents: SimAgent[]; context: BrowserContext; page: Page };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-list-header-flush-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const src = join(root, 'src');
  const ledger = scratchProject(src, 'ledger');
  const harbor = scratchProject(src, 'harbor');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  await claude.send({ project_path: ledger, subject: 'Ledger export columns', body: QUESTION });
  await claude.send({ project_path: harbor, subject: 'Harbor client retry', body: 'Moved the retry into the harbor client.' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  world = { url: started.stdout.trim(), agents: [claude], context, page: await context.newPage() };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    for (const agent of world.agents) await agent.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

/** The header's last icon's drawn ink (its shapes plus half their stroke) against the rows' right-most text. */
async function edges(page: Page) {
  return page.evaluate(() => {
    const col = document.querySelector<HTMLElement>('.ib-listcol')!;
    const head = col.querySelector<HTMLElement>('.ib-lhead:not([hidden])')!;
    const icons = [...head.querySelectorAll<HTMLElement>('button')].filter((b) => b.getBoundingClientRect().width > 0 && b.querySelector('svg'));
    const last = icons[icons.length - 1]!;
    let ink = -Infinity;
    for (const shape of last.querySelectorAll<SVGGraphicsElement>('svg path, svg circle, svg rect, svg line')) {
      const m = shape.getScreenCTM()!;
      const style = getComputedStyle(shape);
      const half = style.stroke === 'none' ? 0 : ((parseFloat(style.strokeWidth) || 0) / 2) * Math.hypot(m.a, m.b);
      ink = Math.max(ink, shape.getBoundingClientRect().right + half);
    }
    let date = -Infinity;
    for (const row of col.querySelectorAll<HTMLElement>('[data-thread-id]')) {
      const edge = row.getBoundingClientRect().right;
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (!node.textContent!.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width > 0 && rect.right <= edge + 0.5) date = Math.max(date, rect.right);
      }
    }
    const title = head.querySelector('h1')!.getBoundingClientRect().left;
    const box = last.getBoundingClientRect().right;
    // The left end: the sidebar toggle's ink against the first band label's text.
    const toggle = head.querySelector<HTMLElement>('[data-sidebar="trigger"]')!;
    let leftInk = Infinity;
    for (const shape of toggle.querySelectorAll<SVGGraphicsElement>('svg path, svg circle, svg rect, svg line')) {
      const m = shape.getScreenCTM()!;
      const style = getComputedStyle(shape);
      const half = style.stroke === 'none' ? 0 : ((parseFloat(style.strokeWidth) || 0) / 2) * Math.hypot(m.a, m.b);
      leftInk = Math.min(leftInk, shape.getBoundingClientRect().left - half);
    }
    let band = NaN;
    const walk = document.createTreeWalker(col, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (!node.textContent!.includes('Waiting on you')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      band = range.getClientRects()[0]!.left;
      break;
    }
    const toggleBox = toggle.getBoundingClientRect().left;
    return { ink, date, title, box, colRight: col.getBoundingClientRect().right, label: last.getAttribute('aria-label'), leftInk, band, toggleBox, colLeft: col.getBoundingClientRect().left };
  });
}

test('the ⋮ ink ends above the dates: a wide list, the sidebar closed, and a narrow list beside a thread', async () => {
  const { page } = world;
  await page.goto(world.url);
  await expect(page.locator('.ib-listcol [data-thread-id]')).toHaveCount(2);
  await expect(page.locator('.ib-lhead [data-tidy-menu]')).toBeVisible();

  const wide = await edges(page);
  expect(wide.label).toBe('More');
  expect(Math.abs(wide.ink - wide.date)).toBeLessThanOrEqual(0.5);
  expect(wide.box).toBeLessThan(wide.colRight);
  expect(Math.abs(wide.leftInk - wide.band)).toBeLessThanOrEqual(0.5);
  expect(wide.toggleBox).toBeGreaterThan(wide.colLeft);

  // Sidebar closed: Search and New message join the header; the last icon is still the ⋮ and still lines up.
  await page.locator('.ib-lhead [data-sidebar="trigger"]').click();
  await expect(page.locator('.ib-lhead [data-open-compose]')).toBeVisible();
  const closed = await edges(page);
  expect(closed.label).toBe('More');
  expect(Math.abs(closed.ink - closed.date)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(closed.leftInk - closed.band)).toBeLessThanOrEqual(0.5);
  await page.locator('.ib-lhead [data-sidebar="trigger"]').click();
  await expect(page.locator('.ib-lhead [data-open-compose]')).toBeHidden();

  // A thread open: the list is the narrow column beside it.
  await page.locator('.ib-listcol [data-thread-id]').first().click();
  await expect(page.locator('.ib-listcol.ib-narrow')).toBeVisible();
  const narrow = await edges(page);
  expect(Math.abs(narrow.ink - narrow.date)).toBeLessThanOrEqual(0.5);
  expect(narrow.box).toBeLessThan(narrow.colRight);
  expect(Math.abs(narrow.leftInk - narrow.band)).toBeLessThanOrEqual(0.5);
  // The title keeps its place after the toggle at every width.
  expect(narrow.title - narrow.colLeft).toBe(wide.title - wide.colLeft);
});
