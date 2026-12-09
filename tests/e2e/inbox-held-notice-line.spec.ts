/**
 * The list's "N new" line and the project a session started in a checkouts folder files under, proved
 * against the compiled binary with agents writing through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 * The owner, 2026-11-02: the held line read "1 new in appnotes · Users/sam/work/projects" on two
 * lines beside Show. `~/work/projects/appnotes` is a plain folder of notes whose `worktrees` folder
 * holds the repository's checkouts (`worktrees/main` and linked worktrees); a session started in the folder
 * made a folder project beside the repository's, both "appnotes", and the window's name climbed to the root.
 *
 * - An Inbox from before the fix left a folder project beside the repository's: the first start folds it into
 *   the repository's project (Combine projects' write), so the list and the sidebar read one "appnotes".
 * - A session started in that folder files into the repository's project (no folder project is made).
 * - The line is ONE line at 1440 px (the list wide, and narrow beside a thread), on a 390 px phone and on a
 *   320 px one: it says what came ("New from <agent>: “<thread>”", newsWords.ts); "New from <agent>:" and Show
 *   keep their size, a long thread name is cut with "…", and on a desktop the whole line is the tooltip while it
 *   is cut.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-held-notice-line.spec.ts`.
 */

import { devices, expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const LONG = 'customer-research-and-design-notes-for-the-appnotes-launch';

interface World {
  url: string;
  agent: SimAgent;
  folder: string;
  main: string;
  long: string;
  /** The folder project an earlier Inbox made, and the thread it holds. */
  old: { id: string; thread: string };
  repo: string;
}

let world: World;
let sent = 0;

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' };
function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, env: GIT_ENV, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-heldline-e2e-');
  // Never a real agent's CLI: no connection runs (PLANNOTATOR_INBOX_CONNECT=0), and stubs that refuse come first on PATH.
  const stubs = join(root, 'bin');
  mkdirSync(stubs, { recursive: true });
  for (const name of ['claude', 'codex', 'opencode', 'pi', 'gemini', 'cursor-agent', 'amp']) writeFileSync(join(stubs, name), '#!/bin/sh\necho "this stub never runs" >&2\nexit 1\n', { mode: 0o755 });
  // HOME is this world's temp folder (the owner's `~/src/…` layout sits under it): the sandbox keeps this Inbox out of any real skill folder.
  const scratch = scratchEnv(root, { home: root });
  const dataDir = scratch.PLANNOTATOR_DATA_DIR;
  const env = {
    ...scratch,
    PATH: `${stubs}:${process.env.PATH ?? ''}`,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_TEST_SANDBOX: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
  };

  // The owner's layout: a plain folder of notes, the repository's main checkout and a linked worktree in its `worktrees`.
  const folder = join(root, 'src', 'workspaces', 'projects', 'appnotes');
  mkdirSync(join(folder, 'worktrees'), { recursive: true });
  writeFileSync(join(folder, 'DESIGN.md'), '# Design\n');
  const main = join(folder, 'worktrees', 'main');
  git(root, 'init', '-q', main);
  writeFileSync(join(main, 'README.md'), 'appnotes\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  git(main, 'worktree', 'add', '-q', join(folder, 'worktrees', 'agent-pr-plan-box'), '-b', 'agent-pr-plan-box');
  const long = scratchProject(join(root, 'src'), LONG);
  // What an Inbox from before the fix left: the repository's project, and a folder project for `appnotes` beside it.
  const before = InboxStore.open(dataDir);
  const repoProject = before.ensureProject({ name: 'main', root: realpathSync(main) });
  const oldProject = before.ensureProject({ name: 'appnotes', root: realpathSync(folder) });
  const oldThread = before.sendMessage({ project_id: oldProject.id, author: { kind: 'agent', host: 'claude-code', session: 'ses_old_folder', name: 'Claude Code' }, subject: 'Design notes', body: 'DESIGN.md is updated.' } as never).message.thread_id;

  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  for (const [n, subject] of ['Plan box follow-ups', 'Auth callback hotfix', 'Billing self-serve'].entries()) {
    await agent.send({ project_path: join(folder, 'worktrees', 'agent-pr-plan-box'), subject, body: `${subject}. Nothing to answer.`, agent_session: `ses_seed_${n}` } as Parameters<SimAgent['send']>[0]);
  }
  await agent.send({ project_path: long, subject: 'Interview notes', body: 'Interview notes are in.', agent_session: 'ses_seed_long' } as Parameters<SimAgent['send']>[0]);
  world = { url: started.stdout.trim().replace(/\/$/, ''), agent, folder: realpathSync(folder), main: realpathSync(main), long, old: { id: oldProject.id, thread: oldThread }, repo: repoProject.id };
});

test('the folder project an earlier Inbox made is folded into the repository project on start: one "appnotes"', async ({ browser }: { browser: Browser }) => {
  type Listed = { projects: { id: string; root: string; combined?: { id: string }[] }[] };
  await expect
    .poll(async () => ((await (await fetch(`${world.url}/api/inbox/projects`)).json()) as Listed).projects.find((p) => p.id === world.repo)?.combined?.map((c) => c.id) ?? [])
    .toEqual([world.old.id]);
  const list = (await (await fetch(`${world.url}/api/inbox/projects`)).json()) as Listed;
  expect(list.projects.map((p) => p.root)).not.toContain(world.folder);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(world.url);
    // The old thread is in the list under the one "appnotes"; the sidebar names it once.
    await expect(page.locator(`.ib-listcol [data-thread-id="${world.old.thread}"]`)).toContainText('appnotes');
    await expect(page.locator(`.ib-listcol [data-thread-id="${world.old.thread}"]`)).not.toContainText('appnotes ·');
    await expect(page.locator('.ib-listcol .ib-lbody [data-thread-id]').filter({ hasText: 'appnotes ·' })).toHaveCount(0);
    const sidebar = page.locator('.ib-projs[aria-labelledby]').last();
    await expect(sidebar.getByText('appnotes', { exact: true })).toHaveCount(1);
    await expect(sidebar.getByText(/^appnotes ·/)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test("a session started in the checkouts' folder files into the repository's project", async () => {
  const fromFolder = (await world.agent.send({ project_path: world.folder, subject: 'Notes from the folder', body: 'Written from appnotes.', agent_session: 'ses_folder' } as Parameters<SimAgent['send']>[0])) as {
    project: { root: string; name: string };
  };
  expect(fromFolder.project.root).toBe(world.main);
  const list = (await (await fetch(`${world.url}/api/inbox/projects`)).json()) as { projects: { root: string }[] };
  expect(list.projects.map((p) => p.root)).not.toContain(world.folder);
});

/** A long thread name: the part of the line that is cut. */
const SURVEY = 'Survey of every checkout flow we could find in the customer research notes';

/** An agent starts a long-named thread while the person reads another: the list holds it behind the line. */
async function newsWhileReading(page: Page, phone: boolean): Promise<string> {
  await page.goto(world.url);
  const first = page.locator('.ib-listcol .ib-lbody [data-thread-id]').first();
  await expect(first).toBeVisible();
  await first.click();
  await expect(page.locator('section.ib-pane')).toBeVisible();
  sent += 1;
  const subject = `${SURVEY}, round ${sent}`;
  await world.agent.send({ project_path: world.long, subject, body: 'The survey results are in.', agent_session: `ses_long_${sent}` } as Parameters<SimAgent['send']>[0]);
  // Held while the thread is open (the list under it is drawn, hidden on a phone): Back only after it is held.
  if (phone) await expect(page.locator('[data-inbox-notice]').first()).toBeAttached();
  if (phone) await page.locator('[data-phone-back]').click();
  await expect(page.locator('[data-inbox-notice]')).toContainText(`“${subject}”`);
  await expect(page.locator('[data-inbox-notice]')).toContainText(/^New from .+: “/);
  return subject;
}

/** The line's geometry: one line, Show whole inside it, the lead whole, and whether the thread's name is cut. */
function lineOf(page: Page) {
  return page.locator('[data-inbox-notice]').evaluate((button) => {
    const box = button.getBoundingClientRect();
    const text = button.querySelector<HTMLElement>('.ib-notice-text')!;
    const project = button.querySelector<HTMLElement>('.ib-notice-proj')!;
    const lead = button.querySelector<HTMLElement>('.ib-notice-n')!;
    const show = button.querySelector<HTMLElement>('b')!.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight) || parseFloat(getComputedStyle(text).fontSize) * 1.5;
    return {
      height: box.height,
      oneLine: text.getBoundingClientRect().height <= lineHeight * 1.2 && project.getClientRects().length === 1,
      showInside: show.width > 20 && show.left >= box.left && show.right <= box.right + 0.5,
      cut: project.scrollWidth > project.clientWidth + 0.5,
      leadWhole: lead.scrollWidth <= lead.clientWidth + 0.5,
      projectText: project.textContent,
    };
  });
}

for (const shape of [
  { name: '1440 px, the list beside a thread', width: 1440, height: 900, phone: false, close: false },
  { name: '1440 px, the list alone', width: 1440, height: 900, phone: false, close: true },
  { name: '390 px phone', width: 390, height: 844, phone: true, close: false },
  { name: '320 px phone', width: 320, height: 640, phone: true, close: false },
]) {
  test(`the "1 new" line is one line with Show in it: ${shape.name}`, async ({ browser }: { browser: Browser }) => {
    const context = await browser.newContext(
      shape.phone ? { ...devices['iPhone 15'], viewport: { width: shape.width, height: shape.height }, colorScheme: 'light' } : { viewport: { width: shape.width, height: shape.height }, colorScheme: 'light' },
    );
    try {
      const page = await context.newPage();
      const subject = await newsWhileReading(page, shape.phone);
      if (shape.close) {
        await page.keyboard.press('Escape');
        await expect(page.locator('section.ib-pane')).toHaveCount(0);
      }
      const line = await lineOf(page);
      expect(line.projectText).toBe(`“${subject}”`);
      expect(line.leadWhole, JSON.stringify(line)).toBe(true);
      expect(line.oneLine, JSON.stringify(line)).toBe(true);
      expect(line.showInside, JSON.stringify(line)).toBe(true);
      expect(line.height).toBeLessThanOrEqual(shape.phone ? 46 : 40);
      // Too long for a phone or the list beside a thread: the thread's name is cut with "…", never wrapped.
      if (shape.phone || !shape.close) expect(line.cut).toBe(true);
      if (!shape.phone && line.cut) {
        await page.locator('[data-inbox-notice]').hover();
        await expect(page.locator('[data-pn-tooltip]').filter({ hasText: `“${subject}”` }).first()).toBeVisible();
      }
    } finally {
      await context.close();
    }
  });
}
