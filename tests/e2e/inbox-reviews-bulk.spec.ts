/**
 * Bulk actions on Reviews' picks (the owner's "Bulk actions, merge all, close all, approve all, from a multiselect"), in
 * a real browser against the compiled binary under a temp PLANNOTATOR_DATA_DIR and HOME. The Reviews rows and the PR
 * board are answered by the spec, and so are the forge's actions (`/pulls/merge`, `/pulls/review`, `/pulls/close`,
 * `/pulls/reopen`): the spec plays the forge's answers, one of them a refusal. `gh` and `glab` are fakes first on PATH
 * that answer nothing, so no forge is reached and the real CLIs never run.
 *
 *  1. Select in a row's menu: the bar takes the list header's place in one row, and the box takes the PR icon's slot:
 *     no title moves (01-picked).
 *  2. Merge: the first click only asks, naming the count and that it can't be undone (02-merge-confirm), and a
 *     double-click's second click confirms nothing; a press of its own after a pause merges one PR after another at
 *     the heads shown. The refused PR stays picked with the forge's words on its row;
 *     the merged one leaves; the toast counts both (03-after-merge).
 *  3. Approve: asks the same way, then approves through the review route; the row shows Reviewed.
 *  4. ⋯ → Close 1: closes at once (no confirm); the toast's Undo reopens it.
 *
 * Shots land in PLANNOTATOR_E2E_PROOF_DIR/bulk.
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
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'bulk');

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function pull(number: number, title: string, minutes: number) {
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
    updated_at: ago(minutes * 60_000),
    merged_at: null as string | null,
  };
}
type Pull = ReturnType<typeof pull>;

// #614 and #612 are approved and green, so they can merge (#612's merge the forge refuses); #609 still needs a review.
const RECEIPT = { ...pull(614, 'Send a receipt after checkout', 10), review: 'approved' };
const EXPORT = { ...pull(612, 'Rate-limit the export endpoint', 20), review: 'approved' };
const RETRY = pull(609, 'Retry the webhook once', 30);
const PROJECTS = { 'github.com/harbor/fern-api': ['prj_fern'] };
const REFUSAL = 'GitHub won’t merge it now: the branch is behind its base.';

let pulls: Pull[] = [];
let url = '';
let root = '';
/** What the window asked the forge for, in order: `merge #614`, `approve #609`. */
let asked: string[] = [];

function row(p: Pull) {
  const stack = { id: p.key, platform: 'github', host: 'github.com', repo: p.repo, layers: [p], parents: { [p.key]: null }, base: p.base, open_base: p.base };
  return { id: p.key, reviewed: false, move: 'on_you', reason: 'requested', thread_id: null, review: null, stacks: [stack], pull_keys: [p.key], link: null, pull_reason: 'requested', landed: [], updated_at: p.updated_at };
}

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  root = inboxScratch('plannotator-inbox-bulk-e2e-');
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

const numberOf = (key: unknown) => String(key).split('#')[1];

async function open(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const settings = await page.request.post(`${url}api/inbox/settings`, { data: { code_review: { on: true } } });
  expect(settings.status()).toBe(200);
  const hosts = [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }];
  const live = () => pulls.filter((p) => p.state === 'open');
  await page.route(
    (u) => u.pathname === '/api/inbox/pulls',
    (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { fetched_at: ago(60_000), hosts, pulls: live(), links: {}, projects: PROJECTS, cards: {}, clis: { gh: 'signed_in' }, unsigned: [] } }) : route.continue()),
  );
  await page.route(
    (u) => u.pathname === '/api/inbox/reviews',
    (route) => route.fulfill({ json: { fetched_at: ago(60_000), hosts, rows: live().map(row), projects: PROJECTS } }),
  );
  // The forge's answers: #612 is behind its base; the rest go.
  await page.route(
    (u) => ['/api/inbox/pulls/merge', '/api/inbox/pulls/review', '/api/inbox/pulls/close', '/api/inbox/pulls/reopen'].includes(u.pathname),
    (route) => {
      const body = route.request().postDataJSON() as { key: string; action?: string };
      const verb = route.request().url().split('/pulls/')[1]!.split('?')[0]!;
      asked.push(`${verb === 'review' ? body.action : verb} #${numberOf(body.key)}`);
      const target = pulls.find((p) => p.key === body.key)!;
      // By key: `pulls` holds copies, never EXPORT itself.
      if (verb === 'merge' && target.key === EXPORT.key) return route.fulfill({ status: 409, json: { error: REFUSAL, code: 'pull_not_mergeable' } });
      if (verb === 'merge') target.state = 'merged';
      if (verb === 'close') target.state = 'closed';
      if (verb === 'reopen') target.state = 'open';
      if (verb === 'review') return route.fulfill({ json: { ok: true, prUrl: target.url, submission: { status: 'complete' } } });
      return route.fulfill({ json: { ok: true, key: body.key, method: 'merge', url: target.url } });
    },
  );
  await page.goto(`${url}#reviews`);
  await expect(page.locator(`[data-reviews-row="${RECEIPT.key}"]`)).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(proofDir, name) });
}

const leftOf = (page: Page, p: Pull, part: string) => page.locator(`[data-reviews-row="${p.key}"] ${part}`).evaluate((el) => Math.round(el.getBoundingClientRect().left));

test('pick from the row menu, nothing moves; Merge asks then goes one by one, a refusal stays picked with its words; Approve; Close with Undo', async ({ browser }) => {
  pulls = [{ ...RECEIPT }, { ...EXPORT }, { ...RETRY }];
  asked = [];
  const { context, page } = await open(browser);
  try {
    const rowOf = (p: Pull) => page.locator(`[data-reviews-row="${p.key}"]`);
    const bar = page.locator('[data-reviews-pick-bar]');
    const bulk = (name: string) => bar.locator(`[data-reviews-bulk="${name}"]`);
    const headHeight = await page.locator('.ib-prlist .ib-lhead').first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
    const before = { title: await leftOf(page, RECEIPT, '.ib-rvr-t'), slot: await leftOf(page, RECEIPT, '.ib-rvr-mark') };

    // 1. Select from the row's menu: the bar in the header's place, one row; the box in the icon's slot.
    await rowOf(RECEIPT).click({ button: 'right' });
    await page.locator('[data-reviews-menu] [data-reviews-select]').click();
    await expect(bar).toBeVisible();
    await expect(rowOf(RECEIPT)).toHaveAttribute('aria-pressed', 'true');
    await rowOf(EXPORT).click();
    await expect(bar.locator('[data-reviews-pick-count]')).toHaveAttribute('data-reviews-pick-count', '2');
    expect(await bar.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(headHeight);
    await expect(rowOf(RECEIPT).locator('.ib-rvr-l1 > .ib-rvr-mark > .ib-pick-mark')).toHaveCount(1);
    expect(await leftOf(page, RECEIPT, '.ib-rvr-t')).toBe(before.title);
    expect(await leftOf(page, RECEIPT, '.ib-rvr-mark')).toBe(before.slot);
    await shot(page, '01-picked.png');

    // 2. Merge: asks first (a double-click's second click confirms nothing), then one at a time after a press of its
    //    own; the refusal stays picked with the forge's words.
    //    Arming moves nothing: the second press goes where the first one went, not where Playwright finds Merge again.
    const spot = (await bulk('merge').boundingBox())!;
    const at = { x: spot.x + spot.width / 2, y: spot.y + spot.height / 2 };
    await page.mouse.dblclick(at.x, at.y);
    const note = bar.locator('[data-reviews-confirm="merge"]');
    await expect(note.locator('.ib-rvpick-say')).toHaveText('Click again to merge 2 pull requests. A merge can’t be undone.');
    await expect(bulk('merge')).toHaveText('Confirm');
    expect(asked).toEqual([]);
    await shot(page, '02-merge-confirm.png');
    // The person's pause before the second press (no press within 500 ms of the first confirms).
    await page.waitForTimeout(600);
    expect(Math.round((await bulk('merge').boundingBox())!.x)).toBe(Math.round(spot.x));
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => asked).toEqual(['merge #614', 'merge #612']);
    await expect(rowOf(RECEIPT)).toHaveCount(0);
    await expect(rowOf(EXPORT)).toHaveAttribute('aria-pressed', 'true');
    await expect(rowOf(EXPORT).locator('[data-reviews-fail-words]')).toHaveAttribute('title', REFUSAL);
    await expect(rowOf(EXPORT).locator('[data-reviews-fail-words]')).toContainText(REFUSAL);
    const toast = page.locator('[data-inbox-toast]').last();
    await expect(toast).toContainText('Merged 1 pull request');
    await expect(toast).toContainText('#614 · 1 not merged, still selected');
    await shot(page, '03-after-merge.png');

    // 3. Approve the other: asks, then the review route; the row shows Reviewed.
    await rowOf(EXPORT).click();
    await rowOf(RETRY).click();
    await bulk('approve').click();
    await expect(bar.locator('[data-reviews-confirm="approve"] .ib-rvpick-say')).toHaveText('Click again to approve 1 pull request. An approval can’t be taken back here.');
    await page.waitForTimeout(600);
    await bulk('approve').click();
    await expect.poll(() => asked.slice(2)).toEqual(['approve #609']);
    await expect(rowOf(RETRY)).toHaveAttribute('aria-pressed', 'false');

    // 4. ⋯ → Close 1: at once; Undo reopens.
    await rowOf(RETRY).click();
    await bulk('more').click();
    await page.locator('[data-reviews-bulk-menu] [data-reviews-bulk="close"]').click();
    await expect.poll(() => asked.slice(3)).toEqual(['close #609']);
    const closed = page.locator('[data-inbox-toast]').filter({ hasText: 'Closed #609' });
    await closed.locator('[data-toast-undo]').click();
    await expect.poll(() => asked.slice(4)).toEqual(['reopen #609']);
    await bar.locator('[data-reviews-pick-done]').click();
    await expect(bar).toHaveCount(0);
    // Out of picking, the row shows the approval's Reviewed mark again.
    await expect(rowOf(RETRY)).toHaveAttribute('data-reviewed-look', 'reviewed');
  } finally {
    await context.close();
  }
});
