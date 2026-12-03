/**
 * The Reviewed mark in Reviews (the owner's "reviewed on/off for all PRs"), in a real browser against the compiled
 * binary under a temp PLANNOTATOR_DATA_DIR and HOME. The Reviews rows and the PR board are answered by the spec (the
 * marks in them are the running Inbox's own, read through), and the marks are written to the running Inbox for real
 * (`POST /api/inbox/pulls/reviewed`), so a reload proves they were kept. `gh` and `glab` are fakes first on PATH that
 * answer nothing, so no forge is reached and the real CLIs never run.
 *
 *  1. The row's menu leads with Mark reviewed; a press shows the Reviewed check in the PR icon's place at once (nothing
 *     at the row's end), and the row keeps its group, its place and its title's place (01-marked).
 *  2. A reload: still Reviewed (kept by the Inbox).
 *  3. New commits on the PR (the list's head moved): the row says "New commits"; the menu offers both items (02-menu).
 *  4. The PR's page: the Reviewed toggle unpressed (new commits); pressing marks it again, and the row says Reviewed
 *     (03-pr-page).
 *  5. Mark not reviewed: the mark goes and the PR icon is back.
 *
 * Shots land in PLANNOTATOR_E2E_PROOF_DIR/reviewed.
 */
import { expect, request, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'reviewed');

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

let pulls: Pull[] = [RECEIPT, EXPORT];
let url = '';
let root = '';
let marks: { keys: unknown; on: unknown }[] = [];
/** The spec's own reads of the Inbox: not the page's `page.request`, which dies with the page's context (see `realMarks`). */
let api: APIRequestContext;

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  root = inboxScratch('plannotator-inbox-reviewed-e2e-');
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
  api = await request.newContext();
});

test.afterAll(async () => {
  await api?.dispose();
  await removeInboxScratch();
});

/**
 * The Inbox's own marks, as its list answer carries them (the rows are the spec's; with no project nothing is asked of
 * the fake forge). The page's routes call this too, so it reads through the spec's own `api`, never the page's routes,
 * and not `page.request`, whose answers are disposed with the page's context while a route handler may still read one.
 */
async function realMarks(): Promise<Record<string, unknown>> {
  const answer = await api.get(`${url}api/inbox/pulls`);
  const json = (await answer.json()) as { marked_reviewed?: Record<string, unknown> };
  return json.marked_reviewed ?? {};
}

async function open(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const settings = await page.request.post(`${url}api/inbox/settings`, { data: { code_review: { on: true } } });
  expect(settings.status()).toBe(200);
  const board = () => ({ fetched_at: ago(60_000), hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }], pulls, links: {}, projects: PROJECTS, cards: {}, clis: { gh: 'signed_in' }, unsigned: [] });
  await page.route(
    (u) => u.pathname === '/api/inbox/pulls',
    async (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { ...board(), marked_reviewed: await realMarks() } }) : route.continue()),
  );
  await page.route(
    (u) => u.pathname === '/api/inbox/reviews',
    async (route) => route.fulfill({ json: { fetched_at: ago(60_000), hosts: board().hosts, rows: pulls.map(row), projects: PROJECTS, marked_reviewed: await realMarks() } }),
  );
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/inbox/pulls/reviewed') {
      const body = request.postDataJSON() as { keys: unknown; on: unknown };
      marks.push({ keys: body.keys, on: body.on });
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

test('Mark reviewed, kept over a reload, New commits, the PR page toggle, and Mark not reviewed', async ({ browser }) => {
  marks = [];
  pulls = [RECEIPT, EXPORT];
  const { context, page } = await open(browser);
  try {
    const receipt = page.locator(`[data-reviews-row="${RECEIPT.key}"]`);
    const group = async () => receipt.evaluate((el) => el.closest('[data-pulls-group]')?.getAttribute('data-pulls-group') ?? '');
    const groupBefore = await group();
    const before = (await receipt.boundingBox())!;
    const titleLeft = async () => (await receipt.locator('.ib-rvr-t').boundingBox())!.x;
    const titleBefore = await titleLeft();
    // The mark in the PR icon's place, named by its word; nothing at the row's end.
    const front = receipt.locator('.ib-rvr-mark [role="img"]');

    // 1. The menu offers Mark reviewed after Add to docket; a press marks it at once.
    await receipt.click({ button: 'right' });
    const menu = page.locator('[data-reviews-menu]');
    await expect(menu.locator('[role="menuitem"]').nth(1)).toHaveText('Mark reviewed');
    await expect(menu.locator('[data-reviews-mark="off"]')).toHaveCount(0);
    await menu.locator('[data-reviews-mark="on"]').click();
    await expect(receipt).toHaveAttribute('data-reviewed-look', 'reviewed');
    await expect(front).toHaveAttribute('aria-label', 'Reviewed');
    await expect(receipt.locator('.ib-rvr-mark [data-card-mark-kind="pr"]')).toHaveCount(0);
    await expect(receipt.locator('.ib-rvr-end .ib-rvr-rv')).toHaveCount(0);
    expect(await titleLeft()).toBe(titleBefore);
    await expect.poll(() => marks).toEqual([{ keys: [RECEIPT.key], on: true }]);
    await expect.poll(async () => Object.keys(await realMarks())).toEqual([RECEIPT.key]);
    expect(await group()).toBe(groupBefore);
    const after = (await receipt.boundingBox())!;
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    await shot(page, '01-marked.png');

    // 2. Kept by the Inbox: a reload still says Reviewed.
    await page.reload();
    await expect(receipt).toHaveAttribute('data-reviewed-look', 'reviewed', { timeout: 30_000 });

    // 3. New commits: the list's head moved past the mark.
    pulls = [{ ...RECEIPT, head_sha: 'f'.repeat(40) }, EXPORT];
    await page.reload();
    await expect(receipt).toHaveAttribute('data-reviewed-look', 'new_commits', { timeout: 30_000 });
    await expect(front).toHaveAttribute('aria-label', 'New commits');
    await receipt.click({ button: 'right' });
    // No Ship here: it is offered only with an agent to ship with, and this Inbox has none (inbox-ship.spec.ts has one).
    await expect(menu.locator('[role="menuitem"]')).toHaveText(['Add to docket', 'Mark reviewed', 'Mark not reviewed', 'Select', 'Hide pull request']);
    await shot(page, '02-menu.png');
    await page.keyboard.press('Escape');

    // 4. The PR's page: unpressed with new commits; a press marks it again.
    await receipt.click();
    const toggle = page.locator('[data-launchpad] [data-pulls-reviewed]');
    await expect(toggle).toHaveText('Reviewed');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(receipt).toHaveAttribute('data-reviewed-look', 'reviewed');
    await shot(page, '03-pr-page.png');

    // 5. Mark not reviewed: gone from the row and from the Inbox.
    await receipt.click({ button: 'right' });
    await menu.locator('[data-reviews-mark="off"]').click();
    await expect(receipt).not.toHaveAttribute('data-reviewed-look', /.+/);
    await expect(front).toHaveCount(0);
    await expect(receipt.locator('.ib-rvr-mark [data-card-mark-kind="pr"]')).toHaveCount(1);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => Object.keys(await realMarks())).toEqual([]);
  } finally {
    pulls = [RECEIPT, EXPORT];
    // Routes off first, waiting for a handler still running, so none reads or answers after the context is gone.
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});
