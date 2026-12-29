/**
 * New message's own start command (config.json `inboxStarts`, issue #4209), proved in a real browser against the
 * compiled binary: New message → Claude Code in harbor → Starts in → boxd → Send runs the entry's start command with
 * the message and a one-thread pairing; the stand-in "machine" (the start script) calls back through the agent door
 * with that pairing, so the run line reaches "Connected on boxd"; Stop runs the stop command and says "Stopped on
 * boxd." with no "Not sent: … was removed." under the message. The started agent is never a To to pick.
 *
 * The only fakes are the start and stop scripts in the sandbox and Claude Code's `claude` (tests/helpers/fake-claude,
 * so New message offers a new agent at all). No relay: the script reaches the Inbox on its loopback door
 * (PLANNOTATOR_PAIRING_DOOR). The real home and the person's Inbox are never touched: PLANNOTATOR_TEST_SANDBOX, a temp
 * HOME and PLANNOTATOR_DATA_DIR, PLANNOTATOR_INBOX_CONNECT=0, NO_BROWSER.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-own-start.spec.ts`.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { nextPostAnswer } from './page-answer';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const WIDE = { width: 1440, height: 900 };
const CLOSED = 'http://127.0.0.1:9';

interface World {
  root: string;
  dataDir: string;
  runs: string;
  url: string;
  port: number;
  claude: FakeClaude;
  harbor: string;
  context: BrowserContext;
  page: Page;
  errors: string[];
}
let world: World;

const dialog = (page: Page) => page.locator('dialog[data-compose]');
const pane = (page: Page) => page.locator('section.ib-pane');

function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/**
 * On a failure: what the stand-in machine left (the message it got, whoami's output and exit code), the run line as
 * the Inbox reads it now, and the tail of the Inbox's log (its stderr), so the failure explains itself.
 */
async function attachDiagnostics(threadId: string | null): Promise<void> {
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '(none)');
  const files = ['message', 'whoami', 'whoami-exit', 'stopped'].map((name) => `== ${name}\n${read(join(world.runs, name))}`).join('\n\n');
  let run = '(no thread)';
  if (threadId) {
    try {
      run = JSON.stringify(((await (await fetch(`http://127.0.0.1:${world.port}/api/inbox/threads/${threadId}`)).json()) as { run?: unknown }).run ?? null, null, 2);
    } catch (error) {
      run = `(the Inbox did not answer: ${error instanceof Error ? error.message : String(error)})`;
    }
  }
  const log = read(join(world.dataDir, 'inbox', 'inbox.log')).slice(-8000);
  await test.info().attach('own-start-diagnostics', { body: `${files}\n\n== run (the Inbox's read now)\n${run}\n\n== inbox.log (tail)\n${log}`, contentType: 'text/plain' });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-own-start-e2e-');
  const dataDir = join(root, 'data');
  const runs = join(root, 'runs');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(runs, { recursive: true });
  const harbor = join(root, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  const agentsHome = join(dataDir, 'agents-home');
  const fakes = join(root, 'fakes');
  const claude = installFakeClaude({ bin: fakes, state: join(root, 'fake-claude') });
  mkdirSync(join(agentsHome, '.claude'), { recursive: true });
  writeFileSync(join(agentsHome, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(agentsHome, '.claude.json'), JSON.stringify({ projects: { [realpathSync(harbor)]: { hasTrustDialogAccepted: true } } }));
  // The stand-in machine: it keeps what it was handed, then its agent calls in once with the pairing (whoami) and exits.
  const agentEnv = [
    `HOME="${root}"`,
    'PATH=/usr/bin:/bin',
    `PLANNOTATOR_DATA_DIR="${join(root, 'agent-data')}"`,
    `PLANNOTATOR_TEST_SANDBOX="${root}"`,
    `PLANNOTATOR_RELAY_URL=${CLOSED}`,
    'PLANNOTATOR_INBOX_CONNECT=0',
    'PLANNOTATOR_UPDATE_CHECK=0',
    'NO_ANON_PING=1',
    'PLANNOTATOR_BROWSER="' + NO_BROWSER + '"',
  ].join(' ');
  const start = script(
    join(root, 'boxd-start'),
    [
      `printf '%s' "$PLANNOTATOR_START_MESSAGE" > "${runs}/message"`,
      `PORT=$(cat "${root}/port")`,
      `/usr/bin/env -i ${agentEnv} PLANNOTATOR_PAIRING="$PLANNOTATOR_PAIRING" PLANNOTATOR_PAIRING_DOOR="http://127.0.0.1:$PORT" "${binary}" inbox call whoami > "${runs}/whoami" 2>&1`,
      `printf '%s' "$?" > "${runs}/whoami-exit"`,
      'exit 0',
    ].join('\n'),
  );
  const stop = script(join(root, 'boxd-stop'), `printf '%s' "$PLANNOTATOR_START_THREAD" > "${runs}/stopped"`);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, inboxStarts: [{ name: 'boxd', start: [start], stop: [stop] }] }));
  markTourDecided(dataDir);
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${fakes}:/usr/bin:/bin`,
    SHELL: claude.shell,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER: '1',
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: CLOSED,
  };
  const git = spawnSync('/usr/bin/git', ['init', '-q', '-b', 'main'], { cwd: harbor, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  expect(git.status).toBe(0);
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const registry = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  writeFileSync(join(root, 'port'), String(registry.port));
  world = { root, dataDir, runs, url: started.stdout.trim(), port: registry.port, claude, harbor: realpathSync(harbor), context: undefined as never, page: undefined as never, errors: [] };
  await fetch(`http://127.0.0.1:${world.port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  // An agent writes from harbor, so it is one of the Inbox's projects.
  const seeded = await fetch(`http://127.0.0.1:${world.port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'The build is green again.', project_path: world.harbor, agent_session: 'ses-seed-harbor', agent_host: 'claude-code' } } }),
  });
  expect(seeded.status).toBe(200);
  await seeded.text();
  const context = await browser.newContext({ viewport: WIDE, deviceScaleFactor: 1, colorScheme: 'light' });
  const page = await context.newPage();
  page.on('pageerror', (error) => world.errors.push(error.message));
  world.context = context;
  world.page = page;
});

test.afterAll(async () => {
  try {
    world?.claude?.stopAll();
    await world?.context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('Starts in boxd: Send runs the start command, its agent connects with the pairing, Stop runs the stop command; the agent is never a To to pick', async () => {
  test.setTimeout(120_000);
  const { page } = world;
  await page.goto(world.url);
  await page.locator('[data-window-strip] [data-open-compose]').click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="claude-code"]').click();
  // Starts in lists the entry after the runtimes, by its name; picking it has nothing to choose inside.
  await d.locator('[data-compose-starts-in]').click();
  await d.locator('[data-compose-starts-in-value="own:boxd"]').click();
  await expect(d.locator('[data-compose-starts-in-place]')).toContainText("Nothing to pick. Send runs boxd's start command.");
  await page.keyboard.press('Escape');
  await expect(d.getByRole('button', { name: 'Starts in boxd, change where it runs' })).toBeVisible();
  await d.getByRole('textbox', { name: 'Message' }).fill('The ledger sync test fails on main. Find out why.');
  const answer = await nextPostAnswer<{ thread_id: string }>(page, '/api/inbox/messages');
  await d.locator('[data-compose-send]').click();
  let threadId: string | null = null;
  try {
    threadId = (await answer()).thread_id;
    await expect(d).toHaveCount(0);

    await page.goto(`${world.url}#thread=${threadId}`);
    const p = pane(page);
    // The thread is read at once, before the agent calls in: the line must move by itself (no record is written).
    await expect(p.locator('[data-run-own]')).toHaveText(/Connected on boxd/, { timeout: 30_000 });
    await expect(p.locator('[data-started-by]')).toContainText('to boxd in harbor');
    expect(readFileSync(join(world.runs, 'message'), 'utf8')).toBe('The ledger sync test fails on main. Find out why.');
    // `inbox call` prints the call's structured result: the started agent's whoami names its one thread.
    expect(JSON.parse(readFileSync(join(world.runs, 'whoami'), 'utf8'))).toMatchObject({ name: 'boxd', thread_id: threadId, project: 'harbor' });

    // New message's To (its sessions read) never offers the started agent, though it is connected.
    const session = ((await page.evaluate(async (id) => (await fetch(`/api/inbox/threads/${id}`)).json(), threadId)) as { thread: { messages: { to?: { session: string } | null }[] } }).thread.messages[0]!.to!.session;
    const sessions = (await page.evaluate(async () => (await fetch('/api/inbox/sessions')).json())) as { projects: { sessions: { session: string }[] }[] };
    expect(sessions.projects.flatMap((group) => group.sessions.map((s) => s.session))).not.toContain(session);

    // Stop: the line says so at once, the stop command runs, and the message it never answered says nothing more.
    await p.locator('[data-run-stop]').click();
    await expect(p.locator('[data-run-own]')).toHaveText(/Stopped on boxd\./);
    await expect.poll(() => existsSync(join(world.runs, 'stopped')), { timeout: 20_000 }).toBe(true);
    expect(readFileSync(join(world.runs, 'stopped'), 'utf8')).toBe(threadId);
    await expect(p).not.toContainText('was removed');
    expect(world.errors).toEqual([]);
  } catch (error) {
    await attachDiagnostics(threadId);
    throw error;
  }
});
