/**
 * Plan review, annotate and code review: a comment added while the server is away is not lost. The server is killed
 * under the open page, a comment is added, the server starts again on the same address: the page saves the comment
 * with no further edit, so a reload offers it back. A reload while nothing answers keeps it too. A draft
 * dismissed meanwhile does not come back.
 *
 * Against the compiled binary (see inbox.spec.ts for the build), in a scratch HOME and data dir, headless.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const KINDS = ['plan review', 'annotate', 'code review'] as const;
type Kind = (typeof KINDS)[number];

test.setTimeout(120_000);

const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

interface Session {
  url: string;
  start: () => Promise<void>;
  kill: () => Promise<void>;
  end: () => Promise<void>;
}

async function session(kind: Kind): Promise<Session> {
  const root = inboxScratch('plannotator-draft-server-away-e2e-');
  const cwd = join(root, 'repo');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'sample.md'), '# Sample\n\nThe first example, more in [the notes](notes.md).\n');
  writeFileSync(join(cwd, 'notes.md'), '# Notes\n\nNothing yet.\n');
  const git = (...args: string[]) => expect(spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd }).status).toBe(0);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  if (kind === 'code review') writeFileSync(join(cwd, 'sample.md'), '# Sample\n\nThe second example.\n');
  const port = await freePort();
  const ready = join(root, 'ready.jsonl');
  const env = {
    PATH: process.env.PATH ?? '', HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_READY_FILE: ready, PLANNOTATOR_PORT: String(port),
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0', PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_AI: 'disabled', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_GIT_REMOTE_CHECK: '0',
  };
  let child: ChildProcess | null = null;
  const made: Session = {
    url: '',
    async start() {
      rmSync(ready, { force: true });
      const args = kind === 'annotate' ? ['annotate', 'sample.md'] : kind === 'code review' ? ['review'] : [];
      child = spawn(binary, args, { cwd, env, stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin!.end(kind === 'plan review' ? JSON.stringify({
        session_id: 'e2e', transcript_path: join(root, 'transcript.jsonl'), cwd, permission_mode: 'plan',
        hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan: '# Retry plan\n\nStop after five tries.\n' },
      }) : '');
      await expect.poll(() => (existsSync(ready) ? readFileSync(ready, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
      const url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url as string;
      if (made.url) expect(new URL(url).origin).toBe(new URL(made.url).origin);
      made.url = url;
    },
    async kill() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise<void>((done) => child!.once('exit', () => done()));
      // inbox-guard: own child (only the CLI this test spawned).
      child.kill('SIGKILL');
      await exited;
    },
    async end() {
      await made.kill();
      await removeInboxScratch(root);
    },
  };
  await made.start();
  return made;
}

async function open(browser: Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addCookies([
    ['plannotator-plan-look-choice-resolved', 'true'], ['plannotator-edit-mode-announcement-seen', '3'],
    ['plannotator-announce-tui-herdr-seen', '1'], ['plannotator-announce-inbox-seen', '1'],
    ['plannotator-announce-ask-session-seen', '1'], ['plannotator-announce-agent-tool-seen', '1'],
    ['plannotator-look-feel-announcement-seen', '2'], ['plannotator-vim-mode-announcement-seen', '2'],
    ['plannotator-plan-ai-announcement-seen', '1'], ['plannotator-permission-mode-configured', 'true'],
    ['plannotator-guide-intro-seen', '2'], ['plannotator-guide-hint-acked', 'true'],
    ['plannotator-review-dest-spotlight-seen', '1'], ['plannotator-auto-viewed-notice-seen', '1'],
  ].map(([name, value]) => ({ name: name!, value: value!, url })));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('dialog', (dialog) => void dialog.accept().catch(() => {}));
  await page.goto(url);
  return page;
}

/** Code review keeps its comments in a panel; the other two have the button on the document. */
async function commentButton(page: Page) {
  const button = page.getByTitle('Add global comment', { exact: true }).first();
  const panel = page.locator('button[data-review-panel-toggle]').first();
  await expect(button.or(panel).first()).toBeVisible();
  if (!(await button.isVisible())) await panel.click();
  await expect(button).toBeVisible();
  return button;
}

async function comment(page: Page, words: string): Promise<void> {
  await (await commentButton(page)).click();
  if (await page.locator('[data-add-general-comment]').count()) {
    await page.getByPlaceholder('Add a global comment...').fill(words);
    await page.locator('[data-general-comment-add]').click();
  } else {
    const box = page.locator('[data-comment-popover] textarea');
    await box.fill(words);
    await box.press('ControlOrMeta+Enter');
    await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
  }
  await expect(page.getByText(words).first()).toBeVisible();
}

const draft = async (page: Page) => (await page.request.get(new URL('/api/draft', page.url()).href)).text();

async function restored(page: Page, words: string[]): Promise<void> {
  await expect(page.getByText('Draft Recovered')).toBeVisible();
  await page.getByRole('button', { name: 'Restore' }).click();
  await commentButton(page);
  for (const each of words) await expect(page.getByText(each).first()).toBeVisible();
}

for (const kind of KINDS) {
  test(`${kind}: a comment added while the server is away is saved once it is back`, async ({ browser }) => {
    const at = await session(kind);
    try {
      const page = await open(browser, at.url);
      await comment(page, 'Said before it went away');
      await expect.poll(() => draft(page)).toContain('Said before it went away');
      await at.kill();
      await comment(page, 'Said while it was away');
      await page.waitForTimeout(3_000);
      await at.start();
      await expect.poll(() => draft(page), { timeout: 20_000 }).toContain('Said while it was away');
      await page.reload();
      await restored(page, ['Said before it went away', 'Said while it was away']);
      await page.context().close();
    } finally {
      await at.end();
    }
  });

  test(`${kind}: a comment added while the server is away outlives a reload with nothing answering`, async ({ browser }) => {
    const at = await session(kind);
    try {
      const page = await open(browser, at.url);
      await comment(page, 'Said before it went away');
      await expect.poll(() => draft(page)).toContain('Said before it went away');
      await at.kill();
      await comment(page, 'Said while it was away');
      await page.waitForTimeout(3_000);
      await page.reload().catch(() => {});
      await at.start();
      await page.goto(at.url);
      await restored(page, ['Said before it went away', 'Said while it was away']);
      await page.context().close();
    } finally {
      await at.end();
    }
  });

  test(`${kind}: a comment removed while the server is away does not come back`, async ({ browser }) => {
    const at = await session(kind);
    try {
      const page = await open(browser, at.url);
      await comment(page, 'Thrown away later');
      await expect.poll(() => draft(page)).toContain('Thrown away later');
      await page.reload();
      await expect(page.getByText('Draft Recovered')).toBeVisible();
      await at.kill();
      await page.getByRole('button', { name: 'Dismiss' }).first().click();
      await at.start();
      await page.goto(at.url);
      await page.waitForTimeout(2_000);
      await expect(page.getByText('Draft Recovered')).toHaveCount(0);
      await page.context().close();
    } finally {
      await at.end();
    }
  });
}

for (const reload of [false, true]) {
  test(`annotate: a comment on a linked document, added while the server is away, ${reload ? 'outlives a reload with nothing answering' : 'is saved once it is back'}`, async ({ browser }) => {
    const at = await session('annotate');
    try {
      const page = await open(browser, at.url);
      const notes = async () => {
        await page.getByText('the notes').first().click();
        await expect(page.getByText('Nothing yet.').first()).toBeVisible();
      };
      let path = '';
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname === '/api/draft/document') path = url.searchParams.get('path') ?? path;
      });
      const copy = async () => (await page.request.get(new URL(`/api/draft/document?path=${encodeURIComponent(path)}`, at.url).href)).text();
      await notes();
      await comment(page, 'On the notes before');
      await expect.poll(copy).toContain('On the notes before');
      await at.kill();
      await comment(page, 'On the notes while away');
      await page.waitForTimeout(3_000);
      if (reload) await page.reload().catch(() => {});
      await at.start();
      if (reload) {
        await page.goto(at.url);
        const offer = page.getByRole('button', { name: 'Restore' });
        await page.waitForTimeout(2_000);
        if (await offer.isVisible()) await offer.click();
        await notes();
        for (const words of ['On the notes before', 'On the notes while away']) await expect(page.getByText(words).first()).toBeVisible();
      }
      await expect.poll(copy, { timeout: 20_000 }).toContain('On the notes while away');
      await page.context().close();
    } finally {
      await at.end();
    }
  });
}

test('annotate: comments on a linked document that were sent do not come back from the browser', async ({ browser }) => {
  const at = await session('annotate');
  try {
    const page = await open(browser, at.url);
    await page.getByText('the notes').first().click();
    await expect(page.getByText('Nothing yet.').first()).toBeVisible();
    // The save lands, and the page is gone before it hears so.
    await page.route('**/api/draft/document*', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch();
      await route.abort();
    });
    const saved = page.waitForEvent('requestfailed', (request) => request.url().includes('/api/draft/document'));
    await comment(page, 'Sent with the notes');
    await saved;
    const kept = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('plannotator-draft-unsaved:document:')).length);
    expect(await kept()).toBe(1);
    await page.unroute('**/api/draft/document*');
    await page.goto(at.url);
    const offer = page.getByRole('button', { name: 'Restore' });
    await page.waitForTimeout(2_000);
    if (await offer.isVisible()) await offer.click();
    await page.getByText('the notes').first().click();
    await expect(page.getByText('Sent with the notes').first()).toBeVisible();
    await page.locator('[data-decision-primary]').click();
    await expect.poll(kept).toBe(0);
    await page.context().close();
  } finally {
    await at.end();
  }
});
