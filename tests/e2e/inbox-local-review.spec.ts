/**
 * Local work in the review page (packages/inbox/pulls/LocalReview.tsx), from Reviews' "On this computer", on the
 * compiled binary with a scratch repository. What regresses:
 *  - a row opening anything but the review page (rail, reader, comments panel) on that work;
 *  - the person's comments, kept by the Inbox with no thread, missing when the page opens again, or drawn on lines
 *    that changed since (they are kept and marked "Written on older code");
 *  - Send to an agent sending anything: it opens New review on that work with "Your review: N comments", and nothing
 *    goes until Start review;
 *  - the page not fitting a 390 px phone (one bar, nothing past the screen's edge).
 * Sandboxed: a temp data folder and HOME, no browser, no forge, no agent.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'local-review');

let url = '';
let harborId = '';
let harbor = '';

function git(args: string[]) {
  const run = spawnSync('git', args, { cwd: harbor, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Charlie Dunn', GIT_AUTHOR_EMAIL: 'charlie@example.com', GIT_COMMITTER_NAME: 'Charlie Dunn', GIT_COMMITTER_EMAIL: 'charlie@example.com' } });
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout.trim();
}

test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-local-review-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const configFile = join(dataDir, 'config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>;
  writeFileSync(configFile, JSON.stringify({ ...config, inboxCodeReview: true, inboxReveals: { ...E2E_GROUP_TIP_SEEN, code_review: { shownAt: '2026-10-24T00:00:00.000Z' } } }));
  const fakes = join(root, 'fakes');
  mkdirSync(fakes);
  writeFileSync(join(fakes, 'gh'), '#!/bin/sh\necho "You are not logged into any GitHub hosts." >&2\nexit 1\n');
  for (const name of ['glab', 'tailscale']) writeFileSync(join(fakes, name), `#!/bin/sh\necho "local-review: ${name} must not run" >&2\nexit 97\n`);
  for (const name of ['gh', 'glab', 'tailscale']) chmodSync(join(fakes, name), 0o755);
  for (const dir of ['claude', 'codex', 'xdg', 'opencode', 'home']) mkdirSync(join(root, dir), { recursive: true });
  const env: Record<string, string> = {
    PATH: `${fakes}:/usr/bin:/bin`,
    HOME: join(root, 'home'),
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
    OPENCODE_CONFIG_DIR: join(root, 'opencode'),
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();

  // harbor: two files on main, then uncommitted changes to both.
  harbor = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(harbor, 'src'), { recursive: true });
  writeFileSync(join(harbor, 'src/berths.ts'), "import { Ship } from './ships';\nexport function berthsFor(ship: Ship) {\n  return [];\n}\n");
  writeFileSync(join(harbor, 'src/tides.ts'), 'export const tide = 1;\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'harbor']);
  git(['branch', '-M', 'main']);
  writeFileSync(join(harbor, 'src/berths.ts'), "import { Ship } from './ships';\nconst low = lowTideDepth(tides);\nexport function berthsFor(ship: Ship) {\n  return [];\n}\n");
  writeFileSync(join(harbor, 'src/tides.ts'), 'export const tide = 2;\n');

  const registry = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const client = new Client({ name: 'local-review', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${registry.port}/mcp`)));
  const note = (await client.callTool({ name: 'send_message', arguments: { project_path: harbor, subject: 'Berths', body: 'Started on berths.', agent_host: 'claude-code', agent_name: 'Claude Code' } })) as { isError?: boolean; content?: { text: string }[] };
  await client.close().catch(() => {});
  if (note.isError) throw new Error(note.content?.map((c) => c.text).join(' '));
});

test.afterAll(async () => {
  await removeInboxScratch();
});

async function open(browser: Browser, width: number, height: number, phone: boolean): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  if (!harborId) {
    const projects = (await (await page.request.get(`${url}api/inbox/projects`)).json()) as { projects?: { id: string; root: string }[] };
    harborId = projects.projects?.find((p) => p.root === harbor)?.id ?? '';
  }
  expect(harborId).toBeTruthy();
  return { page, close: () => context.close() };
}

/** Keeps comments for the work through the window's own route (same origin), as the page does: on the revision it read. */
async function keep(page: Page, comments: object[]): Promise<void> {
  const ok = await page.evaluate(async ({ project, comments }) => {
    const { rev } = (await (await fetch(`/api/inbox/reviews/local/comments?project=${project}&changes=uncommitted`)).json()) as { rev: number };
    const res = await fetch('/api/inbox/reviews/local/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, changes: 'uncommitted', rev, comments }) });
    return res.ok;
  }, { project: harborId, comments });
  expect(ok).toBe(true);
}

const comment = (id: string, line: number, text: string, extra: object = {}) => ({ id, type: 'comment', scope: 'line', filePath: 'src/berths.ts', lineStart: line, lineEnd: line, side: 'new', text, createdAt: Date.now(), ...extra });

test('a row opens the review page; kept comments come back; one whose code changed is marked; Send to an agent only opens New review', async ({ browser }) => {
  const { page, close } = await open(browser, 1440, 900, false);
  try {
    await page.goto(`${url}#reviews`);
    // One comment written on this very diff (its stamp, as the page stamps a new comment: localReviewComments.ts
    // patchStamp), one written on code that is gone (another patch, code that reads differently now).
    const stamp = await page.evaluate(async (project) => {
      const patch = ((await (await fetch(`/api/inbox/reviews/local/diff?project=${project}`)).json()) as { patch: string }).patch;
      let hash = 0x811c9dc5;
      for (let i = 0; i < patch.length; i++) hash = Math.imul(hash ^ patch.charCodeAt(i), 0x01000193);
      return `${patch.length}:${(hash >>> 0).toString(36)}`;
    }, harborId);
    await keep(page, [comment('c1', 2, 'Half a metre of clearance is a guess.', { anchorSnapshot: stamp }), comment('c2', 2, 'Was this rounded?', { anchorSnapshot: '1:x', anchorText: 'const low = 0.5;' })]);
    // Every write the page sends, except the window's own presence report (POST /api/inbox/window, notify.ts
    // reportWindow): it goes on each event-stream hello and each window focus, so it can land here by timing, and it
    // is not the review's (inbox-tour.spec.ts leaves it out the same way).
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'GET' || request.method() === 'HEAD') return;
      const pathname = new URL(request.url()).pathname;
      if (pathname !== '/api/inbox/window') writes.push(pathname);
    });
    await page.locator('[data-reviews-fold="local"]').click();
    await page.locator(`[data-local-row="${harborId}:"]`).click();
    const review = page.locator('[data-local-page="uncommitted"]');
    await expect(review.locator('[data-guide-file-shell="src/berths.ts"]')).toBeVisible({ timeout: 30_000 });
    await expect(review.locator('.ib-rrail')).toBeVisible();
    await expect(review.locator('.ib-vcomments')).toHaveAccessibleName('Comments, 2');
    await review.locator('.ib-vcomments').click();
    await expect(review.getByText('Written on older code')).toHaveCount(1);
    await page.screenshot({ path: join(proofDir, '01-review-page.png') });
    // Marked on open: the store is told once, nothing else is written.
    expect(writes.filter((pathname) => pathname !== '/api/inbox/reviews/local/comments')).toEqual([]);
    const kept = await page.evaluate(async (project) => (await (await fetch(`/api/inbox/reviews/local/comments?project=${project}&changes=uncommitted`)).json()) as { comments: { id: string; outdated?: boolean }[] }, harborId);
    expect(kept.comments.map((c) => [c.id, !!c.outdated])).toEqual([['c1', false], ['c2', true]]);

    writes.length = 0;
    await review.locator('[data-local-send]').click();
    const box = page.locator('[data-review-box]');
    await expect(box).toBeVisible();
    await expect(box.locator('[data-review-yours]')).toHaveText('Your review: 2 comments');
    await page.screenshot({ path: join(proofDir, '02-send-to-an-agent.png') });
    // Opening the box sends nothing.
    expect(writes).toEqual([]);
    await page.keyboard.press('Escape');
  } finally {
    await close();
  }
});

test('a 390 px phone: one bar, nothing past the screen', async ({ browser }) => {
  const { page, close } = await open(browser, 390, 844, true);
  try {
    await page.goto(`${url}#reviews&local=${encodeURIComponent(harborId)}`);
    const review = page.locator('[data-local-page="uncommitted"]');
    await expect(review.locator('[data-guide-file-shell="src/berths.ts"]')).toBeVisible({ timeout: 30_000 });
    await expect(review.locator('.ib-rrail')).toBeHidden();
    for (const selector of ['[data-local-close]', '[data-local-title]', '.ib-vcomments', '[data-local-send]']) {
      const box = (await review.locator(selector).boundingBox())!;
      expect(box.x, selector).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, selector).toBeLessThanOrEqual(390.5);
    }
    expect((await review.locator('[data-local-title]').boundingBox())!.width).toBeGreaterThan(80);
    await page.screenshot({ path: join(proofDir, '03-phone.png') });
  } finally {
    await close();
  }
});
