/**
 * Selected lines in the Inbox's code review open the comment box at once, with Ask in it, in a real browser against
 * the compiled binary. What regresses if these fail: a comment costs a step before the box, typing right after
 * selecting goes nowhere, selected lines or their comment move to another file with the same line numbers, or Ask loses the lines or the words on the way to the Ask window.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-review-selection-ask.spec.ts`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { scratchProject } from '../../scripts/inbox-sim';
import { startScriptedAskAgent, type ScriptedAskAgent } from '../helpers/inbox-ask-agent';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const LONG = 'src/jobs/long-worker.ts';
const TAIL = 'src/jobs/tail.ts';
const NEXT = 'src/jobs/next-worker.ts';

const lineOf = (word: string, n: number) => `export const ${n % 2 ? word : 'same'}${n} = await step(${n}); // a line of the worker, number ${n}`;
const longFile = (word: string) => Array.from({ length: 70 }, (_, i) => lineOf(word, i + 1));
const tailFile = (word: string) => Array.from({ length: 9 }, (_, i) => lineOf(word, i + 1));

function project(parent: string) {
  const path = scratchProject(parent, 'selection-ask');
  const git = (...args: string[]) => {
    const run = spawnSync('git', args, { cwd: path, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
    if (run.status !== 0) throw new Error(run.stderr);
    return run.stdout;
  };
  const write = (files: Record<string, string[]>) => {
    for (const [file, lines] of Object.entries(files)) {
      mkdirSync(join(path, file, '..'), { recursive: true });
      writeFileSync(join(path, file), `${lines.join('\n')}\n`);
    }
    git('add', '-A');
  };
  write({ [LONG]: longFile('before'), [TAIL]: tailFile('before'), [NEXT]: longFile('before') });
  git('commit', '-q', '-m', 'base');
  write({ [LONG]: longFile('after'), [TAIL]: tailFile('after'), [NEXT]: longFile('after') });
  return { path, patch: git('diff', '--cached') };
}

const guide = {
  title: 'A long worker',
  intent: 'Half of the worker changes.',
  sections: [
    { title: 'The worker', overview: 'All of it.', diffs: [{ file: LONG, summary: 'The worker.' }] },
    { title: 'The tail', overview: 'The end of the review.', diffs: [{ file: TAIL, summary: 'The tail.' }] },
  ],
  review: { gitRef: 'main...HEAD', base: 'main' },
  generator: { engine: 'claude-code', model: 'claude-opus-5' },
};

interface World {
  url: string;
  thread: string;
  client: Client;
  agent: ScriptedAskAgent;
  context: BrowserContext;
  page: Page;
  path: string;
  patch: string;
}

let world: World;

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-selection-ask-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...config, inboxCodeReview: true }));
  // Nothing here may reach the real gh, glab or tailscale.
  const trap = join(root, 'trap');
  mkdirSync(trap);
  for (const name of ['gh', 'glab', 'tailscale']) {
    writeFileSync(join(trap, name), `#!/bin/sh\necho "selection-ask: ${name} must not run" >&2\nexit 97\n`);
    chmodSync(join(trap, name), 0o755);
  }
  for (const dir of ['claude', 'codex', 'xdg', 'opencode', 'home']) mkdirSync(join(root, dir), { recursive: true });
  const env: Record<string, string> = {
    PATH: `${trap}:${process.env.PATH ?? ''}`,
    // A scratch home: the skills route reads folders under it (`~/.agents/skills`).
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
  const url = started.stdout.trim();
  const registry = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const { path, patch } = project(join(root, 'src'));
  const client = new Client({ name: 'selection-ask', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${registry.port}/mcp`)));
  // A connected agent that can take a question: Ask is offered.
  const agent = startScriptedAskAgent({ port: registry.port, token: registry.token, session: 'ses-ask', project: path, reply: async () => 'An answer.' });
  const sent = (await client.callTool({ name: 'submit_guide', arguments: { project_path: path, guide, patch, review: true, subject: 'A long worker', body: 'Ready for review.', agent_session: 'ses-ask', agent_host: 'claude-code', agent_name: 'Claude Code' } })) as { isError?: boolean; content?: { text: string }[]; structuredContent: { thread_id: string } };
  if (sent.isError) throw new Error(sent.content?.map((c) => c.text).join(' '));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  world = { url, thread: sent.structuredContent.thread_id, client, agent, context, page, path, patch };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    world.agent.stop();
    await world.client.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

const box = (page: Page) => page.locator('.review-toolbar');
const line = (page: Page, n: number, file = LONG) => page.locator(`[data-guide-file-shell="${file}"]`).first().locator(`[data-line-type="change-addition"][data-column-number="${n}"]`).first();

async function openReview(page: Page, thread = world.thread): Promise<void> {
  await page.goto(`${world.url}#thread=${thread}`);
  await page.locator('[data-review-card]').last().getByRole('button', { name: /review/ }).click();
  await expect(line(page, 1)).toBeVisible({ timeout: 30_000 });
  await line(page, 9).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
}

test('typing right after selecting lands in the comment, and the comment lands on its line', async () => {
  const { page } = world;
  await openReview(page);
  await line(page, 9).click();
  await expect(box(page)).toBeVisible();
  await page.keyboard.type('Name this step.');
  await expect(box(page).locator('textarea').first()).toHaveValue('Name this step.');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(box(page)).toHaveCount(0);
  await expect(page.locator(`[data-guide-file-shell="${LONG}"]`).getByText('Name this step.')).toBeVisible();
});

test('Ask takes the lines and the words to the Ask window', async () => {
  const { page } = world;
  await openReview(page);
  await line(page, 13).click();
  await expect(box(page)).toBeVisible();
  await page.keyboard.type('Why await here?');
  await box(page).getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(box(page)).toHaveCount(0);
  await expect(page.locator('[data-ask-layer]')).toContainText('long-worker.ts line 13: Why await here?');
});

test('two files with the same line numbers: scrolled to the next file, the lines and the comment stay with the first', async () => {
  const { page } = world;
  const both = { ...guide, sections: [{ title: 'Both files', overview: 'Both.', diffs: [{ file: LONG, summary: 'The worker.' }, { file: NEXT, summary: 'The next one.' }] }] };
  const sent = (await world.client.callTool({ name: 'submit_guide', arguments: { project_path: world.path, guide: both, patch: world.patch, review: true, thread: 'two-files', subject: 'Two files', body: 'Ready for review.', agent_session: 'ses-ask', agent_host: 'claude-code', agent_name: 'Claude Code' } })) as { isError?: boolean; content?: { text: string }[]; structuredContent: { thread_id: string } };
  if (sent.isError) throw new Error(sent.content?.map((c) => c.text).join(' '));
  await openReview(page, sent.structuredContent.thread_id);
  await line(page, 9).click();
  await expect(box(page)).toBeVisible();
  await page.keyboard.type('On the first file.');
  const painted = (file: string) => page.locator(`[data-guide-file-shell="${file}"]`).first().locator('[data-line][data-selected-line]');
  await expect(painted(LONG).first()).toBeAttached();

  await page.mouse.move(1400, 450);
  for (let i = 0; i < 40 && !(await line(page, 9, NEXT).isVisible()); i += 1) {
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(100);
  }
  await line(page, 9, NEXT).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(800);
  await expect(painted(NEXT), 'its numbers painted on the next file').toHaveCount(0);

  await expect(box(page).locator('textarea').first()).toHaveValue('On the first file.');
  await box(page).getByRole('button', { name: 'Add Comment' }).click();
  await expect(box(page)).toHaveCount(0);
  const said = (file: string) => page.locator(`[data-guide-file-shell="${file}"]`).first().getByText('On the first file.');
  await expect(said(NEXT)).toHaveCount(0);
  for (let i = 0; i < 40 && !(await said(LONG).count()); i += 1) {
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(100);
  }
  await expect(said(LONG)).toHaveCount(1);
});

test('a phone: a tap on a line opens the full-screen composer, with Ask in it', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await openReview(page);
    await line(page, 9).tap();
    const composer = page.getByRole('dialog').filter({ has: page.locator('textarea') });
    await expect(composer).toBeVisible();
    await expect(composer.getByRole('button', { name: 'Ask', exact: true })).toBeEnabled();
  } finally {
    await context.close();
  }
});
