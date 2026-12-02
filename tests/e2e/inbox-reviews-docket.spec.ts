/**
 * The docket in Reviews (the owner's "Select a group of PRs to add to current docket. Focus on reviewing those."), in a
 * real browser against the compiled binary under a temp PLANNOTATOR_DATA_DIR and HOME. The Reviews rows and the PR
 * board are answered by the spec (the docket and the marks in them are the running Inbox's own, read through), and the
 * docket is written to the running Inbox for real (`POST /api/inbox/pulls/docket`), so a reload proves it was kept.
 * `gh` and `glab` are fakes first on PATH that answer nothing, so no forge is reached and the real CLIs never run.
 *
 *  1. The row's menu leads with Add to docket; a press shows the docket mark at the row's front at once, and the
 *     titles of the rows in and out of the docket stay in one column (01-added).
 *  2. A reload: still in the docket (kept by the Inbox).
 *  3. Filter → Docket (first in the menu): only the docket's rows; the line reads "Docket · 0 of 1 reviewed"; the
 *     board beside the list shows only the docket's PR and its head starts with "Docket"; the address keeps it
 *     (02-docket-view).
 *  4. Mark reviewed: "1 of 1 reviewed".
 *  5. The PR page's Docket toggle: pressed; pressing takes it out, and the Docket view says "Nothing in your docket"
 *     (03-empty).
 *
 * Shots land in PLANNOTATOR_E2E_PROOF_DIR/docket.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'docket');

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function pull(number: number, title: string, fields: Record<string, unknown> = {}) {
  const fullRepo = 'harbor/fern-api';
  return {
    key: `github.com/${fullRepo}#${number}`,
    platform: 'github',
    host: 'github.com',
    repo: fullRepo,
    number,
    url: `https://github.com/${fullRepo}/pull/${number}`,
    title,
    author: 'bob-tully',
    mine: false,
    requested: true,
    state: 'open',
    base: 'main',
    head: `branch-${number}`,
    head_repo: fullRepo,
    head_sha: String(number).padStart(40, 'a'),
    additions: 12,
    deletions: 3,
    files: 2,
    review: 'review_required',
    approved_by: null,
    reviewers: ['charlie-dunn'],
    checks: 'success',
    conflicts: false,
    updated_at: ago(19 * 60_000),
    merged_at: null,
    ...fields,
  };
}
type Pull = ReturnType<typeof pull>;

const RECEIPT = pull(614, 'Send a receipt after checkout');
const EXPORT = pull(612, 'Rate-limit the export endpoint');
const PROJECTS = { 'github.com/harbor/fern-api': ['prj_fern'] };

function stackOf(p: Pull) {
  return { id: p.key, platform: 'github', host: 'github.com', repo: p.repo, layers: [p], parents: { [p.key]: null }, base: p.base, open_base: p.base };
}

/** A listed PR's row (no review thread), On you. */
function row(p: Pull) {
  return { id: p.key, reviewed: false, move: 'on_you', reason: 'requested', thread_id: null, review: null, stacks: [stackOf(p)], pull_keys: [p.key], link: null, pull_reason: 'requested', landed: [], updated_at: p.updated_at };
}

const pulls: Pull[] = [RECEIPT, EXPORT];
let url = '';
let root = '';
let writes: { keys: unknown; on: unknown }[] = [];

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  root = inboxScratch('plannotator-inbox-docket-e2e-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const cli of ['gh', 'glab']) {
    writeFileSync(join(bin, cli), '#!/bin/sh\necho "not signed in" >&2\nexit 1\n');
    chmodSync(join(bin, cli), 0o755);
  }
  for (const dir of ['claude', 'codex', 'xdg']) mkdirSync(join(root, dir), { recursive: true });
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

/** The Inbox's own docket and marks, as its list answer carries them. `page.request` is never answered by the page's routes. */
async function real(page: Page): Promise<{ docket?: Record<string, unknown>; marked_reviewed?: Record<string, unknown> }> {
  const answer = await page.request.get(`${url}api/inbox/pulls`);
  const json = (await answer.json()) as { docket?: Record<string, unknown>; marked_reviewed?: Record<string, unknown> };
  return { docket: json.docket ?? {}, marked_reviewed: json.marked_reviewed ?? {} };
}

async function open(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const settings = await page.request.post(`${url}api/inbox/settings`, { data: { code_review: { on: true } } });
  expect(settings.status()).toBe(200);
  const board = () => ({ fetched_at: ago(60_000), hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }], pulls, links: {}, projects: PROJECTS, cards: {}, clis: { gh: 'signed_in' }, unsigned: [] });
  await page.route(
    (u) => u.pathname === '/api/inbox/pulls',
    async (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { ...board(), ...(await real(page)) } }) : route.continue()),
  );
  await page.route(
    (u) => u.pathname === '/api/inbox/reviews',
    async (route) => route.fulfill({ json: { fetched_at: ago(60_000), hosts: board().hosts, rows: pulls.map(row), projects: PROJECTS, ...(await real(page)) } }),
  );
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/inbox/pulls/docket') {
      const body = request.postDataJSON() as { keys: unknown; on: unknown };
      writes.push({ keys: body.keys, on: body.on });
    }
  });
  await page.goto(`${url}#reviews`);
  await expect(page.locator(`[data-reviews-row="${RECEIPT.key}"]`)).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(proofDir, name) });
}

const titleX = (page: Page, p: Pull) => page.locator(`[data-reviews-row="${p.key}"] .ib-rvr-t`).evaluate((el) => Math.round(el.getBoundingClientRect().left));

test('Add to docket, kept over a reload, the Docket view with the board beside it, its progress, and the PR page toggle', async ({ browser }) => {
  writes = [];
  const { context, page } = await open(browser);
  try {
    const receipt = page.locator(`[data-reviews-row="${RECEIPT.key}"]`);
    const exported = page.locator(`[data-reviews-row="${EXPORT.key}"]`);
    const menu = page.locator('[data-reviews-menu]');

    // 1. The menu leads with Add to docket; a press puts the row in at once, its mark at the front.
    await receipt.click({ button: 'right' });
    await expect(menu.locator('[role="menuitem"]').first()).toHaveText('Add to docket');
    await menu.locator('[data-reviews-docket="on"]').click();
    await expect(receipt.locator('.ib-rvr-l1 > :first-child')).toHaveAttribute('data-docket-mark', '');
    await expect(exported.locator('[data-docket-mark]')).toHaveCount(0);
    await expect.poll(() => writes).toEqual([{ keys: [RECEIPT.key], on: true }]);
    await expect.poll(async () => Object.keys((await real(page)).docket ?? {})).toEqual([RECEIPT.key]);
    // The mark sits in front of the PR's own mark; the titles stay in one column.
    const mark = (await receipt.locator('[data-docket-mark]').boundingBox())!;
    const prMark = (await receipt.locator('.ib-rvr-mark').boundingBox())!;
    expect(mark.x + mark.width).toBeLessThanOrEqual(prMark.x);
    expect(await titleX(page, RECEIPT)).toBe(await titleX(page, EXPORT));
    await shot(page, '01-added.png');

    // 2. Kept by the Inbox.
    await page.reload();
    await expect(receipt.locator('[data-docket-mark]')).toHaveCount(1, { timeout: 30_000 });

    // 3. Filter → Docket, first in the menu: the list, its line, the board and the address follow.
    await page.locator('[data-pulls-filter-trigger]').click();
    const filterMenu = page.locator('[data-pulls-filter-menu]');
    await expect(filterMenu.locator('[data-pulls-filter]').first()).toHaveAttribute('data-pulls-filter', 'docket');
    await filterMenu.locator('[data-pulls-filter="docket"]').click();
    await expect(exported).toHaveCount(0);
    await expect(receipt).toBeVisible();
    await expect(page.locator('[data-pulls-scope]')).toHaveText(/Docket\s*·\s*0 of 1 reviewed/);
    expect(await page.evaluate(() => location.hash)).toContain('view=docket');
    await expect(page.locator(`[data-pr-tile="${RECEIPT.key}"]`)).toBeVisible();
    await expect(page.locator(`[data-pr-tile="${EXPORT.key}"]`)).toHaveCount(0);
    await expect(page.locator('[data-pr-summary-docket]')).toHaveText('Docket');
    await shot(page, '02-docket-view.png');

    // 4. Mark reviewed: the line counts it.
    await receipt.click({ button: 'right' });
    await menu.locator('[data-reviews-mark="on"]').click();
    await expect(page.locator('[data-pulls-scope]')).toHaveText(/1 of 1 reviewed/);

    // 5. The PR's page: the Docket toggle is pressed; pressing takes it out, and the view is empty.
    await receipt.click();
    const toggle = page.locator('[data-launchpad] [data-pulls-docket]');
    await expect(toggle).toHaveText('Docket');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => Object.keys((await real(page)).docket ?? {})).toEqual([]);
    await page.goto(`${url}#reviews&view=docket`);
    await expect(page.locator('[data-pulls-empty="view-docket"]')).toHaveText('Nothing in your docket', { timeout: 30_000 });
    await shot(page, '03-empty.png');
  } finally {
    await context.close();
  }
});
