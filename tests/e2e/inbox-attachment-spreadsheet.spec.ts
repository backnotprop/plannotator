/**
 * An attached spreadsheet, proved in a real browser against the compiled binary. Nothing is mocked:
 * `plannotator inbox --background` runs under a temp PLANNOTATOR_DATA_DIR and HOME with a tailscale trap first on
 * PATH; an agent attaches a real `.xlsx` (written by Bun with the spreadsheet library's own writer, the unit tests'
 * revenue workbook, packages/ui/test-setup/sheetWorkbook.ts; the library is ESM only) through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts); Chromium drives the window.
 *
 * Proves: the workbook is stored as a plain `file` and opens beside the thread as its sheets (the reader runs in the
 * built window's worker), with the formula bar and the sheet tabs; a drag over two cells selects the range and opens
 * the shared comment box (the same `[data-comment-popover]` as every other file), which saves the comment with a
 * numbered badge on its cells; Send carries it, and the agent reads the sheet, the cells, their values and the column
 * label, the sheet name as inline code. No page error and no Content Security Policy message on the way.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-attachment-spreadsheet.spec.ts`.
 * PNGs land in <PLANNOTATOR_E2E_PROOF_DIR or .local/proof>/attachment-spreadsheet/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'attachment-spreadsheet');

interface World {
  url: string;
  project: string;
  claude: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  csp: string[];
  threadId: string;
  fileId: string;
}

let world: World;

async function shot(name: string): Promise<void> {
  await world.page.screenshot({ path: join(proofDir, `${name}.png`) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(builtBinary), `build the binary first: ${builtBinary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-sheet-');
  const home = join(root, 'home');
  const trap = join(root, 'trap');
  mkdirSync(home);
  mkdirSync(trap);
  // Nothing here may reach the real tailscale CLI.
  writeFileSync(join(trap, 'tailscale'), '#!/bin/sh\necho "inbox-attachment-spreadsheet: tailscale must not run" >&2\nexit 97\n');
  chmodSync(join(trap, 'tailscale'), 0o755);
  const env = { PATH: `${trap}:${process.env.PATH ?? ''}`, HOME: home, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9' };
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);

  const project = scratchProject(join(root, 'src'), 'finance-reports');
  mkdirSync(join(project, 'finance'));
  const written = spawnSync(
    'bun',
    ['-e', "import { revenueWorkbook } from './packages/ui/test-setup/sheetWorkbook'; await Bun.write(process.argv.at(-1), await revenueWorkbook());", join(project, 'finance', 'revenue.xlsx')],
    { cwd: repo, encoding: 'utf8', timeout: 60_000 },
  );
  expect(written.status, written.stderr).toBe(0);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  const csp: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (/Content Security Policy|unsafe-eval|worker-src/i.test(message.text())) csp.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  world = {
    url: started.stdout.trim(),
    project,
    claude: await SimAgent.connect({ binary: builtBinary, env, name: 'Claude Code', host: 'claude-code' }),
    context,
    page,
    errors,
    csp,
    threadId: '',
    fileId: '',
  };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.claude.close().catch(() => {});
    await world.context.close();
  } finally {
    // Every Inbox this spec started, then its folders (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

test('an agent attaches an .xlsx: it is stored as a plain file and opens beside the thread as its sheets', async () => {
  const sent = await world.claude.send({
    project_path: world.project,
    subject: 'Q3 revenue by region',
    body: 'The Q3 workbook is attached. Is the EMEA total right?',
    attachments: ['finance/revenue.xlsx'],
  });
  world.threadId = sent.thread_id;
  const file = (sent.attachments as { name: string; kind: string; id: string }[])[0]!;
  expect([file.name, file.kind]).toEqual(['revenue.xlsx', 'file']);
  world.fileId = file.id;

  const page = world.page;
  await page.goto(`${world.url}#thread=${world.threadId}`);
  await page.locator(`button[data-attachment-id="${world.fileId}"]`).click();
  const pane = page.locator(`[data-attachment-pane="${world.fileId}"]`);
  const viewer = pane.locator('[data-sheet-viewer]');
  await expect(viewer).toBeVisible({ timeout: 30_000 });
  await expect(pane.locator('[data-download-card]')).toHaveCount(0);
  await expect(viewer.locator('[data-sheet-cell="A7"]')).toHaveText('EMEA');
  // C7 holds a formula; its cached value, wider than Excel's default column in this font, may draw as ####, as Excel does.
  await expect(viewer.locator('[data-sheet-cell="C7"]')).toHaveAttribute('title', '=SUM(C2:C6)');
  await expect(viewer.locator('[data-sheet-tab="Revenue"]')).toHaveAttribute('aria-selected', 'true');
  await expect(viewer.locator('[data-sheet-tab="Scratch"]')).toHaveText('Scratch (hidden)');
  // A click on a formula cell shows its formula in the bar.
  await viewer.locator('[data-sheet-cell="C7"]').click();
  await expect(viewer.locator('[data-sheet-formula-bar]')).toHaveText('=SUM(C2:C6)');
  await page.keyboard.press('Escape');
  await shot('1-workbook-beside-the-thread');
});

test('a drag over two cells opens the shared comment box; the comment is saved with a badge on its cells', async () => {
  const page = world.page;
  const pane = page.locator(`[data-attachment-pane="${world.fileId}"]`);
  const viewer = pane.locator('[data-sheet-viewer]');
  const from = (await viewer.locator('[data-sheet-cell="C2"]').boundingBox())!;
  const to = (await viewer.locator('[data-sheet-cell="C3"]').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(viewer.locator('[data-sheet-selection]')).toBeVisible();
  const box = page.locator('[data-comment-popover]');
  await expect(box).toBeVisible();
  await expect(box).toContainText('Revenue!C2:C3 = 1000000, 350000');
  await box.locator('textarea[data-pn-mobile-editable="true"]').last().fill('These two rows double-count the Acme renewal.');
  await page.waitForTimeout(1000);
  await shot('2-comment-box-on-a-range');
  await box.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(box).toHaveCount(0);
  await expect(viewer.locator('[data-sheet-badge="1"]')).toBeVisible();
  await expect(pane.locator('.ib-apanel')).toContainText('double-count the Acme renewal');
  await shot('3-comment-saved-with-badge');
});

test('Send carries the comment: the agent reads the sheet, the cells, their values and the column label', async () => {
  const page = world.page;
  await page.locator('[data-attachment-pane]').getByRole('button', { name: /^Close / }).click();
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Edit draft' }).click();
  await expect(page.locator('[data-annotations-chip]')).toHaveText('1 comment');
  await page.getByRole('textbox', { name: 'Reply to Claude Code' }).fill('One note on the workbook.');
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Send' }).click();
  const reply = await world.claude.nextReply(world.threadId, 40);
  const body = reply.body as string;
  expect(body).toContain('## finance/revenue.xlsx');
  expect(body).toContain('Feedback on: `Revenue!C2:C3 = 1000000, 350000`\nSheet `Revenue`, cells C2:C3 (column `Q3`)\n> These two rows double-count the Acme renewal.');
  expect(world.errors.filter((e) => !/HTTP 404 \/favicon/.test(e))).toEqual([]);
  expect(world.csp).toEqual([]);
});
