/**
 * A message's table on a wide window, proved in a real Chromium against the compiled binary (layout and painting
 * order cannot be checked in a DOM test).
 *
 *  - A column of file paths in inline code beside wider columns keeps its words whole: at 1440 px the path took
 *    one to three characters a line (24 lines for one path), the table giving the column its narrowest width
 *    while inline code could break anywhere. Now it breaks after "/" and "-" only, a sha stays on one line, and
 *    the table scrolls in its own scroller with the fade on its right edge.
 *  - The opened table (TablePopout) is drawn above the docked sidebar: it is centred in the window, and the
 *    sidebar (z 10 in the shell) covered its left 200 px, the filter box and the first column, while the
 *    thread's scroll area that holds the dialog rose only to z 7. The same in the file pane (Side by side): the
 *    pane is a stacking context of its own at z 1, so its area's z 11 counted only inside it and the thread beside
 *    the file covered the dialog's left part.
 *
 * Nothing is mocked: `plannotator inbox --background` runs under a temp PLANNOTATOR_DATA_DIR and HOME. Build the
 * binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const BODY = [
  'The upload change, file by file.',
  '',
  '| File | Change | Commit | Link |',
  '| --- | --- | --- | --- |',
  '| `packages/server/inbox-routes/thread-attachments-upload-handler.ts` | **Adds** the 50 MB cap | `9f2c1e7a4b3d5e6f7081a2b3c4d5e6f708192a3b` | [PR 812](https://example.com/harbor/pull/812) |',
  '| `apps/hook/server/config/defaults.ts` | Reads `HARBOR_UPLOAD_PART_BYTES` | `1a2b3c4` | https://example.com/harbor/actions/runs/1234567890/job/9876543210 |',
  '| `README.md` | Documents the cap | `77e0d1f` | [docs](https://example.com/harbor/docs/uploads) |',
].join('\n');

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
});

/** A markdown file with a table, attached to the message: it opens Side by side, beside the thread. */
const CHECKS = [
  '# harbor 0.9: the checks',
  '',
  '| Check | Computer | Owner | Result | Notes |',
  '| --- | --- | --- | --- | --- |',
  '| lint | Studio | Bob Tully | pass | No new warnings. |',
  '| unit | Studio | Bob Tully | pass | 412 tests, 38 seconds. |',
  '| upload | Laptop | Charlie Dunn | pass | 8 MB parts, a 2 GB file in 41 seconds. |',
].join('\n');

/** The parts of the opened table that something else on the page covers (the sidebar, the thread beside a file). */
const coveredParts = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector('[data-popout]')!;
    const box = dialog.getBoundingClientRect();
    const filter = dialog.querySelector('input')!.getBoundingClientRect();
    const firstCell = dialog.querySelector('tbody td')!.getBoundingClientRect();
    const points: Array<[string, number, number]> = [
      ['left edge', box.left + 8, box.top + box.height / 2],
      ['filter box', filter.left + 6, filter.top + filter.height / 2],
      ['first column', firstCell.left + 6, firstCell.top + firstCell.height / 2],
    ];
    return { left: box.left, missed: points.filter(([, x, y]) => !dialog.contains(document.elementFromPoint(x, y))).map(([name]) => name) };
  });

/** How many lines each inline code in the table's cells takes, by its first characters. */
const codeLines = (page: Page) =>
  page.locator('.ib-body table').first().evaluate((table) =>
    Object.fromEntries([...table.querySelectorAll('td code')].map((code) => {
      const lh = parseFloat(getComputedStyle(code).lineHeight) || 20;
      return [code.textContent!.slice(0, 12), Math.round(code.getBoundingClientRect().height / lh)];
    })),
  );

test('Inbox at 1440 px: a path column keeps its words whole, and the opened table is never under the sidebar', async ({ browser }: { browser: Browser }) => {
  const root = inboxScratch('plannotator-table-desktop-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'harbor');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    writeFileSync(join(project, 'checks.md'), CHECKS);
    const sent = await agent.send({ project_path: project, subject: 'The upload change', body: BODY, attachments: ['checks.md'] });
    const page = await context.newPage();
    // Away from the sidebar peek's edge strip.
    await page.mouse.move(700, 450);
    await page.goto(`${url}#thread=${sent.thread_id}`);
    const table = page.locator('.ib-body table').first();
    await expect(table).toBeVisible();

    const lines = await codeLines(page);
    expect(lines['packages/ser'], 'the long path breaks only after "/" and "-"').toBeLessThanOrEqual(4);
    expect(lines['9f2c1e7a4b3d'], 'a sha stays on one line').toBe(1);
    expect(lines['HARBOR_UPLOA'], 'a name in backticks stays on one line').toBe(1);
    // Wider than its column now, the grid scrolls in its own scroller, with the fade on the side that has more.
    const frame = page.locator('.ib-body [data-block-id]:has(> div > table)').first();
    const scroll = await frame.evaluate((el) => {
      const scroller = el.firstElementChild as HTMLElement;
      return { overflows: scroller.scrollWidth > scroller.clientWidth, fade: getComputedStyle(el, '::after').opacity };
    });
    expect(scroll).toEqual({ overflows: true, fade: '1' });

    // The opened table, with the sidebar docked.
    await expect(page.locator('aside.ib-side')).toBeVisible();
    await table.locator('tr').first().hover();
    await page.getByTitle('Expand table').first().click();
    const popout = page.locator('[data-popout]');
    await expect(popout).toBeVisible();
    const sideRight = await page.locator('aside.ib-side').evaluate((el) => el.getBoundingClientRect().right);
    const hits = await coveredParts(page);
    // The dialog is centred in the window, so it reaches over the sidebar's column: there it must be on top.
    expect(hits.left).toBeLessThan(sideRight);
    expect(hits.missed, 'parts of the opened table covered by the sidebar').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(popout).toHaveCount(0);

    // Side by side: the attached file beside the thread, its table opened. The file pane is a layer of its own
    // (z 1 in the shell), so the dialog in it was drawn under the thread and the sidebar beside it.
    await page.getByRole('button', { name: 'Open checks.md' }).first().click();
    const fileTable = page.locator('.ib-docarea table').first();
    await expect(fileTable).toBeVisible();
    await fileTable.locator('tr').first().hover();
    // The thread's table toolbar has gone: the one left is the file's.
    await expect(page.getByTitle('Expand table')).toHaveCount(1);
    await page.getByTitle('Expand table').click();
    await expect(popout).toBeVisible();
    await expect(popout).toContainText('412 tests');
    const inFile = await coveredParts(page);
    expect(inFile.left, 'the dialog reaches over the thread beside the file').toBeLessThan(400);
    expect(inFile.missed, 'parts of the file\'s opened table covered by the thread or the sidebar').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(popout).toHaveCount(0);
  } finally {
    await context.close();
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});
