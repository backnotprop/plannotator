/**
 * Antigravity from New message, on the compiled binary, against the fake `agy` (tests/helpers/fake-agy-launch.ts),
 * never the real one:
 *
 *  1. No `agy` on the PATH: no "New Antigravity session" row. Installed: the row, with its name.
 *  2. A Send runs `agy acp` and makes the session with the Inbox MCP server named for the Inbox's own id; the root is
 *     its first prompt; the fake's command asks first, and that question is the thread's card (Allow once, Deny).
 *  3. Allow once answers agy's allow option; ⋯ Stop sends `session/cancel` and the line says it stopped.
 *  4. A reply starts a new `agy acp` that loads the same session, and the reply is its prompt.
 *  5. Signed out: the start fails with the one plain line.
 *
 * Build the binary first (review, hook, compile; see docs/agent-guides/project-and-development.md).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { expectWorking } from './working-thread';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { installFakeAgyLaunch } from '../helpers/fake-agy-launch';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { nextPostAnswer } from './page-answer';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let root = '';
let home = '';
let url = '';
let port = 0;
let fake: FakeClaude;
let context: BrowserContext;
let page: Page;

const dialog = (p: Page) => p.locator('dialog[data-compose]');
const pane = (p: Page) => p.locator('section.ib-pane');
const card = (p: Page) => pane(p).locator('section.pc-card[data-permission]').last();

async function waitFor<T>(what: string, check: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function agentWrites(project: string): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'The release notes build again.', project_path: project, agent_session: 'ses-harbor', agent_host: 'claude-code' } } }),
  });
  expect(response.status).toBe(200);
}

async function startRow(): Promise<ReturnType<Page['locator']>> {
  await page.goto(url);
  await page.locator('[data-window-strip] [data-open-compose]').click();
  const d = dialog(page);
  await d.locator('[data-compose-to]').click();
  return d.locator('[data-compose-start="antigravity"]').first();
}

async function send(words: string): Promise<string> {
  const row = await startRow();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  const d = dialog(page);
  await d.getByRole('textbox', { name: 'Message' }).fill(words);
  const answer = await nextPostAnswer<{ thread_id: string; launch?: { id: string } }>(page, '/api/inbox/messages');
  await d.locator('[data-compose-send]').click();
  const body = await answer();
  expect(body.launch?.id).toMatch(/^lch_/);
  await page.goto(`${url}#thread=${body.thread_id}`);
  await page.reload();
  await expect(pane(page).locator('[data-launched]')).toBeAttached();
  return body.thread_id;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  root = inboxScratch('plannotator-inbox-launch-agy-e2e-');
  home = join(root, 'home');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [home, bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Plannotator's Claude Code plugin is on in the sandbox's own agent home (a sandboxed Inbox's launch HOME is
  // <data>/agents-home, never HOME), so the fake Claude Code is offered: its start row shows New message's agents have
  // loaded before the spec says Antigravity's row is absent (without the plugin nothing is offered).
  mkdirSync(join(dataDir, 'agents-home', '.claude'), { recursive: true });
  writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  // The fake Claude Code and login shell (no real agent on this PATH).
  fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const env: Record<string, string> = {
    PATH: `${bin}:${join(root, 'agy', 'bin')}:/usr/bin:/bin`,
    HOME: home,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    // A waiting reply goes in by itself after this long instead of 5 minutes.
    PLANNOTATOR_INBOX_AUTO_SEND_MS: '25000',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_TEST_SANDBOX: root,
    // A sandboxed Inbox finds agents only on this PATH (packages/server/inbox.ts, launchOwnEnv), never on PATH above:
    // the fake claude, and the fake agy once installed.
    PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:${join(root, 'agy', 'bin')}:/usr/bin:/bin`,
    // No PLANNOTATOR_ANTIGRAVITY_LAUNCH: New message offers Antigravity by default once agy is on that PATH.
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  port = new URL(url).port ? Number(new URL(url).port) : 0;
  const project = join(home, 'harbor');
  mkdirSync(project, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: project, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  await agentWrites(realpathSync(project));
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
});

test.afterAll(async () => {
  try {
    fake?.stopAll();
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('Antigravity: offered only with agy there; a Send starts agy acp with the Inbox MCP server; its approval is the card; Stop cancels; a reply loads the session again', async () => {
  // No agy yet: Claude Code's start row shows, Antigravity's does not.
  const none = await startRow();
  await expect(dialog(page).locator('[data-compose-start="claude-code"]').first()).toBeVisible({ timeout: 20_000 });
  await expect(none).toHaveCount(0);

  const agy = installFakeAgyLaunch(join(root, 'agy'));
  try {
    const row = await startRow();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toHaveAttribute('aria-label', /^New Antigravity session in harbor/);

    const threadId = await send('Please APPROVE the touch.');
    const made = await waitFor('session/new', () => agy.rpc('session/new')[0]);
    expect(agy.starts()[0]!.argv).toEqual(['acp']);
    const server = made.params.mcpServers[0] as { name: string; args: string[]; env: { name: string; value: string }[] };
    expect(server.name).toBe('plannotator-inbox');
    expect(server.args.slice(-2)).toEqual(['inbox', 'mcp']);
    expect(server.env.find((e) => e.name === 'PLANNOTATOR_ANTIGRAVITY_SESSION')?.value).toMatch(/^[0-9a-f-]{36}$/);

    await expect(card(page)).toBeVisible({ timeout: 20_000 });
    await expect(card(page).locator('.pc-agent-words')).toContainText('Create the approval marker');
    await expect(card(page).locator('[data-perm-detail]')).toHaveCount(0);
    await card(page).locator('[data-perm-command]').click();
    await expect(card(page).locator('[data-perm-detail]')).toHaveText('touch approved.txt');
    expect(agy.answers().some((c) => c.method === 'session/request_permission')).toBe(false);
    await expect(card(page).locator('[data-perm="session"]')).toHaveCount(0);
    await expect(card(page)).toHaveAttribute('data-perm-armed', '', { timeout: 30_000 });
    await card(page).locator('[data-perm="once"]').click();
    const answered = await waitFor('the approval answer', () => agy.answers().find((c) => c.method === 'session/request_permission'));
    expect(answered.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });

    const p = pane(page);
    await p.locator('[data-thread-more]').click();
    await page.locator('[data-launch-item="stop"]').click();
    // The Inbox says the person stopped it. Read from the thread, not the window's line: here the thread's last message
    // is the card's answer, and the window shows a "stopped" line only under a reply to the launched session
    // (Thread.tsx, runSpeaks), for every agent alike; that rule is not this host's to change.
    await expect
      .poll(async () => ((await page.evaluate(async (id) => (await fetch(`/api/inbox/threads/${id}`)).json(), threadId)) as { run?: { state: string; agent: string; stopped_by_person: boolean } | null }).run ?? null, { timeout: 20_000 })
      .toMatchObject({ state: 'stopped', agent: 'antigravity', stopped_by_person: true });
    await waitFor('the process ended', () => agy.starts().every((s) => !agy.alive(s.pid)));

    await p.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
    await p.getByRole('textbox', { name: /^Reply to Antigravity/ }).fill('Now the changelog.');
    await p.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
    const loaded = await waitFor('session/load', () => agy.rpc('session/load')[0], 30_000);
    expect(loaded.params.sessionId).toBe(agy.rpc('session/prompt')[0]!.params.sessionId);
    await waitFor('the reply as a prompt', () => agy.promptTexts().some((text) => text.includes('Now the changelog.')), 30_000);

    // Signed out: the start fails with one plain line.
    agy.set({ signedOut: true });
    await send('Hello again.');
    await expect(pane(page).locator('[data-run="failed"]')).toContainText("Antigravity isn't signed in. Run agy in Terminal, then try again.", { timeout: 30_000 });
  } finally {
    for (const start of agy.starts()) if (agy.alive(start.pid)) process.kill(start.pid, 'SIGKILL'); // inbox-guard: own child (the fake agy)
  }
});

test('Send now and Send all reach an Antigravity that is working, and a reply left waiting goes in by itself', async () => {
  const agy = installFakeAgyLaunch(join(root, 'agy'));
  const proof = join(process.cwd(), 'test-results', 'send-now-antigravity');
  mkdirSync(proof, { recursive: true });
  const reply = async (words: string) => {
    const p = pane(page);
    await p.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
    await p.getByRole('textbox', { name: /^Reply to Antigravity/ }).fill(words);
    await page.keyboard.press('ControlOrMeta+Enter');
    // The server has it, and the box is closed: the next reply opens a new one.
    await expect(p.locator('article.ib-message[data-author="person"]:not([data-sending])').last()).toContainText(words);
    await expect(p.getByRole('textbox', { name: /^Reply to Antigravity/ })).toHaveCount(0);
  };
  const went = (words: string) => agy.promptTexts().some((text) => text.includes(words));
  // The test above used this fake too: only what this one adds counts.
  const before = { started: agy.rpc('session/new').length, cancelled: agy.rpc('session/cancel').length };
  // Read from the thread: while the agent works, the line under the last message says that, not "Delivered".
  let threadId = '';
  const deliveryOf = async (words: string) =>
    ((await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${threadId}`)).json()) as { thread: { messages: { body: string; delivery?: Record<string, unknown> | null }[] } }).thread.messages.find((m) => m.body.includes(words))?.delivery ?? null;
  try {
    threadId = await send('A SLOW job: go through every page.');
    await waitFor('the first prompt', () => went('go through every page'));
    const band = pane(page).locator('.ib-delivered[data-undelivered]');

    await reply('Skip the changelog.');
    // The strip already shows the work in progress.
    await expect(band).toContainText('Undelivered · goes in by itself');
    await expect(band.getByRole('button', { name: 'Send now' })).toBeVisible();
    expect(went('Skip the changelog.')).toBe(false);
    await page.screenshot({ path: join(proof, '1-send-now.png') });
    await band.getByRole('button', { name: 'Send now' }).click();
    await waitFor('it went in', () => went('Skip the changelog.'));
    await expect.poll(() => deliveryOf('Skip the changelog.')).toMatchObject({ state: 'delivered', host: 'antigravity' });
    await expect(band).toHaveCount(0);
    await expectWorking(page);
    await page.screenshot({ path: join(proof, '2-went-in.png') });

    // Still the same work: the next two wait, and go in together.
    await reply('Check the links.');
    await reply('And the images.');
    await expect(band).toContainText('2 undelivered');
    await page.screenshot({ path: join(proof, '3-send-all.png') });
    await band.getByRole('button', { name: 'Send all' }).click();
    await waitFor('both went in as one', () => agy.promptTexts().some((text) => text.includes('Check the links.') && text.includes('And the images.')));
    for (const words of ['Check the links.', 'And the images.']) await expect.poll(() => deliveryOf(words)).toMatchObject({ state: 'delivered', together: 2 });

    await reply('No hurry on this one.');
    await expect(band).toContainText('goes in by itself');
    await waitFor('it went in by itself', () => went('No hurry on this one.'), 60_000);
    await expect.poll(() => deliveryOf('No hurry on this one.')).toMatchObject({ state: 'delivered', into_turn: true });
    // One session, its work never stopped.
    expect(agy.rpc('session/new')).toHaveLength(before.started + 1);
    expect(agy.rpc('session/cancel')).toHaveLength(before.cancelled);
  } finally {
    for (const start of agy.starts()) if (agy.alive(start.pid)) process.kill(start.pid, 'SIGKILL'); // inbox-guard: own child (the fake agy)
  }
});
