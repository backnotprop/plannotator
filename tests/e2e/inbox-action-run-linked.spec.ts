/**
 * An action item's commands on a thread that lives on another of the person's linked computers, pressed in this
 * computer's window (parts/RunBlocks/ActionRunRow.tsx; docs/agent-guides/inbox-run-and-secrets.md, "Who may press"),
 * against two compiled Inboxes on loopback linked through the real CLI pairing. Both ways: Studio's window runs
 * Laptop's commands, and Laptop's window runs Studio's.
 *
 * Each command runs on the computer that owns the message; the line shows it live, the sign-in link and its code, a
 * typed answer and a password (masked; in no file either Inbox keeps, no view, no reply), Stop; a window reload while
 * one runs and the owner's Inbox restarting while one runs bring the line back as it is; Done sends the runs to the
 * agent there.
 *
 * Temp HOME and PLANNOTATOR_DATA_DIR for each Inbox, NO_BROWSER. Made-up projects and people only. Build the binary
 * first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.LINKED_RUN_SHOTS ? resolve(process.env.LINKED_RUN_SHOTS) : null;
const CLOSED = 'http://127.0.0.1:9';
const PASSWORD = 'fern-pw-5521-studio';

const SCRIPTS: Record<string, string> = {
  // Writes where it ran (its HOME is the owning Inbox's), then a sign-in page and code, then a password.
  'sign-in.sh': [
    'echo "$HOME" > ran-here.txt',
    'echo "Open this page in your browser to authorize:"',
    'echo "https://auth.example.com/device?client=$1&state=8f2c1d9e7a6b5c4d"',
    'echo "Then enter the code: WDJB-MJHT"',
    '/bin/sleep 3',
    'printf "Password for charlie@example.com: "',
    'read p',
    'echo',
    'echo "Signed in to $1."',
  ].join('\n'),
  'publish.sh': 'printf "Publish $1 to preview.example.com? [y/N] "\nread a\nif [ "$a" = y ]; then echo "Published $1."; else echo "Not published."; exit 1; fi\n',
  'watch.sh': 'i=0\nwhile [ $i -lt 400 ]; do i=$((i+1)); echo "Watching the $1 build, pass $i"; /bin/sleep 0.5; done\n',
};
const COMMANDS = ['./scripts/sign-in.sh fern-api', './scripts/publish.sh quill-docs', './scripts/watch.sh harbor'];

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  project: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-run-linked-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'scripts'), { recursive: true });
  for (const [file, text] of Object.entries(SCRIPTS)) {
    writeFileSync(join(project, 'scripts', file), `#!/bin/sh\n${text}\n`);
    chmodSync(join(project, 'scripts', file), 0o755);
  }
  return {
    name,
    root,
    dataDir,
    project,
    id: '',
    url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as T;
const stateOf = async (m: Machine, other: Machine) => (await read<{ machines: { id: string; state: string }[] }>(m, '/api/inbox/machines').catch(() => ({ machines: [] }))).machines.find((x) => x.id === other.id)?.state;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim().replace(/\/$/, '');
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

async function mcp<T>(m: Machine, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: T }).result;
}

/** Every file under a folder, as text. */
const everyFile = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const at = join(dir, name);
    const info = statSync(at, { throwIfNoEntry: false });
    return !info ? [] : info.isDirectory() ? everyFile(at) : info.isFile() ? [readFileSync(at, 'latin1')] : [];
  });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) await expect.poll(() => stateOf(here, there), { timeout: 45_000 }).toBe('online');
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const ITEM = [':::action', 'Publish the docs', 'Three steps on the computer that has the docs.', '', ...COMMANDS.flatMap((c) => ['```sh', c, '```', '']), ':::'].join('\n');

async function runAcross(browser: Browser, here: Machine, there: Machine) {
  const session = `ses_run_${there.name.toLowerCase()}`;
  const sent = await mcp<{ structuredContent: { thread_id: string; message_id: string } }>(there, 'send_message', {
    project_path: there.project,
    agent_host: 'claude-code',
    agent_session: session,
    subject: `Docs on ${there.name}`,
    body: `The docs publish from ${there.name}.\n\n${ITEM}`,
  });
  const { thread_id: thread, message_id: message } = sent.structuredContent;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page: Page = await context.newPage();
  await page.goto(`${here.url}/#thread=${thread}`);
  const done = page.locator('[data-action-done]').first();
  await expect(done).toBeVisible({ timeout: 30_000 });
  const press = (i: number) => page.locator('[data-action-why] [data-block-id]').filter({ has: page.locator('code', { hasText: COMMANDS[i]! }) }).locator('[data-action-run-start]').click();
  const line = (i: number) => page.locator('div.ib-acr-run').filter({ hasText: COMMANDS[i]!.split(' ')[0]! });

  // The sign-in: the page and its code, then a password, masked; it ran on the computer that owns the message.
  await press(0);
  await expect(line(0).locator('[data-run-open]')).toContainText('auth.example.com', { timeout: 15_000 });
  await expect(line(0).locator('[data-run-code]')).toContainText('WDJB-MJHT');
  if (shots) await page.screenshot({ path: join(shots, `${there.name}-in-${here.name}-sign-in.png`) });
  const field = line(0).locator('[data-run-answer]');
  await expect(field).toBeVisible({ timeout: 15_000 });
  await expect(field).toHaveAttribute('type', 'password');
  await field.fill(PASSWORD);
  await field.press('Enter');
  await expect(line(0)).toHaveAttribute('data-run-state', 'done', { timeout: 15_000 });
  const ranWith = readFileSync(join(there.project, 'ran-here.txt'), 'utf8').trim();
  // Each Inbox gives a command a HOME in its own folder: this one ran on the computer that owns the message.
  expect(ranWith.startsWith(`${there.root}/`), ranWith).toBe(true);

  // A typed answer.
  await press(1);
  await line(1).locator('[data-run-answer]').fill('y');
  await line(1).locator('[data-run-answer]').press('Enter');
  await expect(line(1)).toHaveAttribute('data-run-state', 'done', { timeout: 15_000 });

  // Live, then a reload of the window: the line comes back running, its last line still moving; Stop ends it.
  await press(2);
  await expect(line(2).locator('[data-run-now]')).toContainText('Watching the harbor build', { timeout: 15_000 });
  await page.reload();
  await expect(line(2)).toHaveAttribute('data-run-state', 'running', { timeout: 20_000 });
  const said = await line(2).locator('[data-run-now]').innerText();
  await expect(line(2).locator('[data-run-now]')).not.toHaveText(said, { timeout: 10_000 });
  await line(2).locator('[data-action-run-stop]').click();
  await expect(line(2)).toHaveAttribute('data-run-state', 'stopped', { timeout: 15_000 });

  // The owner's Inbox restarts while it runs: the line comes back saying the Inbox closed, with no Stop.
  await line(2).locator('[data-action-run-again]').click();
  await expect(line(2)).toHaveAttribute('data-run-state', 'running', { timeout: 15_000 });
  await expect(line(2).locator('[data-run-now]')).toContainText('Watching the harbor build', { timeout: 15_000 });
  await stopScratchInbox(there.dataDir);
  await start(there);
  await expect.poll(() => stateOf(here, there), { timeout: 45_000 }).toBe('online');
  await expect(line(2)).toContainText('Stopped: the Inbox closed after', { timeout: 30_000 });
  await expect(line(2).locator('[data-action-run-stop]')).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, `${there.name}-in-${here.name}-after-restart.png`) });

  // Done, then Send: the agent on the owning computer gets the runs with the reply.
  await done.click();
  await page.locator('.ib-pfoot').getByRole('button', { name: 'Send' }).click();
  await expect
    .poll(async () => JSON.stringify(await mcp(there, 'read_thread', { thread_id: thread })), { timeout: 60_000 })
    .toContain('Its commands, as the person ran them here');
  const told = JSON.stringify(await mcp(there, 'read_thread', { thread_id: thread }));
  expect(told).toContain('Published quill-docs.');
  expect(told).toContain('Signed in to fern-api.');

  // The password: in no view, no reply, and no file either Inbox keeps.
  expect(await page.content()).not.toContain(PASSWORD);
  expect(told).not.toContain(PASSWORD);
  for (const m of [here, there]) expect(JSON.stringify(await read(m, `/api/inbox/messages/${message}/run`))).not.toContain(PASSWORD);
  for (const m of [here, there]) expect(everyFile(m.root).some((text) => text.includes(PASSWORD)), m.name).toBe(false);
  await context.close();
}

test('Studio’s window runs a command of Laptop’s action item on Laptop', async ({ browser }) => {
  test.setTimeout(240_000);
  if (shots) mkdirSync(shots, { recursive: true });
  await runAcross(browser, studio, laptop);
});

test('Laptop’s window runs a command of Studio’s action item on Studio', async ({ browser }) => {
  test.setTimeout(240_000);
  await runAcross(browser, laptop, studio);
});
