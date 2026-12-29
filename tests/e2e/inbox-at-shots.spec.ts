/**
 * Remote launch in the window (approval "remote-launch", the picker's A): two compiled Inboxes, "MacBook" and
 * "Mac mini", each in its own scratch HOME and data dir under the test sandbox (Phones, Connect, notes and the update
 * check off, no browser), linked both ways through the real CLI pairing over loopback. Launch is on in both, and each
 * finds only its own fake `claude` (tests/helpers/fake-claude, through PLANNOTATOR_TEST_LAUNCH_PATH). A `tailscale`
 * stand-in fails any call.
 *
 * Driven through MacBook's real window:
 *  1. New message → New Claude Code session → the folder menu groups the projects by machine, billing-svc under both;
 *     picking Mac mini's infra makes To read "in infra · Mac mini"; Send starts the agent on Mac mini (its fake gets
 *     `--bg` in its own folder) and MacBook's fake starts nothing.
 *  2. "Another folder on MacBook…" (approval addendum "existing folders"): this computer's own folder route, and the
 *     agent starts here.
 *  3. "Another folder on Mac mini…": a folder in Mac mini's home that is no project yet, typed and picked through
 *     Mac mini's own folder route; Start puts "billing-api · Mac mini" in To and Send starts Claude Code there on Mac
 *     mini (MacBook's fake starts nothing); a name Mac mini doesn't have offers Create, with the folders that are
 *     there under its line.
 *  4. An untrusted folder picked that way (Mac mini's fake checks Claude's folder trust): the Send still goes, the
 *     start stops on trust, and the thread's run line Trust folder (through the forward) starts it there.
 *  5. Mac mini stopped: its last read still lists its projects ("Mac mini · asleep"); Send reads "Start when Mac mini
 *     is back" with the note; the Send is held, the toast says Claude Code starts on Mac mini when it's back, and
 *     Cancel takes it back (the outbox entry `cancelled`, nothing started). Its group offers no "Another folder on
 *     Mac mini…" (nothing is read); MacBook's still does.
 *  6. Mac mini still asleep: the "+" on its project names it once; a page that never read it offers no "+" there;
 *     the Board's New card lists MacBook's projects only, and makes the card.
 *
 * `RL_PICKER_SHOTS` saves the picker's pictures (default /tmp/remote-launch-picker/build), 1440×900 and a 390 phone,
 * light; `RL_PICKER_DARK_SHOTS` their dark ones at 1440 (default /tmp/remote-launch-picker/build-dark);
 * `RL_FOLDER_SHOTS` the folder browser's, `folder-<state>-<1440|390>-<light|dark>.png` (default
 * /tmp/remote-launch-picker/other-folder).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.RL_PICKER_SHOTS ?? '/tmp/remote-launch-picker/build');
const darkShots = resolve(process.env.RL_PICKER_DARK_SHOTS ?? '/tmp/remote-launch-picker/build-dark');
const folderShots = resolve(process.env.RL_FOLDER_SHOTS ?? '/tmp/remote-launch-picker/other-folder');
const proof = resolve(repo, '.local/proof/at-list');
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  fake: FakeClaude;
  calls: string;
  id: string;
  url: string;
  projects: Record<string, string>;
}

function machine(name: string): Machine {
  const root = inboxScratch(`rl-pick-${name.replace(/\W/g, '').toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const calls = join(root, 'tailscale-calls.txt');
  writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\necho "tailscale $*" >> '${calls}'\nexit 1\n`);
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const fake = installFakeClaude({ bin: join(root, 'fakes'), state: join(root, 'fake-claude'), config: { workMs: 60_000, hold: true } });
  // Launch on, and Plannotator's Claude Code plugin on in the sandbox's own agent home (launch needs its mod).
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  markTourDecided(dataDir);
  mkdirSync(join(dataDir, 'agents-home', '.claude'), { recursive: true });
  writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${join(root, 'fakes')}:/usr/bin:/bin`,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER: '1',
    NO_ANON_PING: '1',
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: CLOSED,
    PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
    PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
    PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
    PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
  };
  return { name, root, dataDir, env, fake, calls, id: '', url: '', projects: {} };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const getJson = async (m: Machine, path: string) => (await (await fetch(`${base(m)}${path}`)).json()) as Record<string, any>;
const stateOf = async (m: Machine, other: Machine) => ((await getJson(m, '/api/inbox/machines')).machines as { id: string; state: string }[]).find((x) => x.id === other.id)?.state ?? null;

async function waitFor(what: string, check: () => Promise<boolean> | boolean, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

/** An agent writes from `folder` (a git repository), so the folder is one of this machine's projects; trusted there. */
async function projectOn(m: Machine, name: string, body: string): Promise<string> {
  const folder = join(m.root, 'code', name);
  mkdirSync(folder, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { PATH: '/usr/bin:/bin', HOME: m.root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const root = realpathSync(folder);
  const response = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body, project_path: root, agent_session: `ses-${m.name.replace(/\W/g, '')}-${name}`, agent_host: 'claude-code' } } }),
  });
  expect(response.status).toBe(200);
  await response.text();
  m.projects[name] = root;
  trustProjects(m);
  return root;
}

/** Claude trusts every folder in `m.projects` (the sandbox's agents' home `.claude.json`). */
function trustProjects(m: Machine): void {
  const trusted = Object.fromEntries(Object.values(m.projects).map((p) => [p, { hasTrustDialogAccepted: true }]));
  writeFileSync(join(m.dataDir, 'agents-home', '.claude.json'), JSON.stringify({ projects: trusted }));
}

async function shot(page: Page, name: string, options: { scheme?: 'light' | 'dark'; dir?: string } = {}): Promise<void> {
  const dark = options.scheme === 'dark';
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  await page.waitForFunction((d) => document.documentElement.classList.contains('light') !== d, dark, { timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(options.dir ?? shots, `${name}.png`) });
  if (dark) await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** The picker's picture again in dark (1440), beside the light ones. */
const darkShot = (page: Page, name: string) => shot(page, `${name}-dark`, { scheme: 'dark', dir: darkShots });

/** A folder browser picture, light and dark: `folder-<state>-<1440|390>-<light|dark>.png`. */
async function folderShot(page: Page, state: string): Promise<void> {
  const width = page.viewportSize()?.width === 390 ? '390' : '1440';
  await shot(page, `folder-${state}-${width}-light`, { dir: folderShots });
  await shot(page, `folder-${state}-${width}-dark`, { scheme: 'dark', dir: folderShots });
}

/** The folder reads a window makes (`…/launch/folders?path=`), by route: `self` or the machine id. */
function watchFolderReads(page: Page): { machine: string; path: string }[] {
  const seen: { machine: string; path: string }[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    const m = /^\/api\/inbox\/(?:m\/(ibx_[0-9A-Z]{26})\/)?launch\/folders$/.exec(url.pathname);
    if (m) seen.push({ machine: m[1] ?? 'self', path: url.searchParams.get('path') ?? '' });
  });
  return seen;
}

let macbook: Machine;
let mini: Machine;
const contexts: BrowserContext[] = [];
const errors: string[] = [];

// A step that cannot happen fails where it is, not at the test's end.
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proof, { recursive: true });
  macbook = machine('MacBook');
  mini = machine('Mac mini');
  for (const m of [macbook, mini]) {
    const run = cli(m, '--background');
    rememberInboxOf(m.dataDir);
    expect(run.status, run.err).toBe(0);
    m.url = run.out.trim();
    m.id = (await getJson(m, '/api/inbox/health')).inbox_id;
    await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  }
  await projectOn(macbook, 'web-app', 'Swapped the hard-coded greys for tokens. Nothing for you to do.');
  await projectOn(macbook, 'billing-svc', 'The refund webhook tests pass again.');
  await projectOn(mini, 'billing-svc', 'Retry the 409 with the same key, or alert?');
  await projectOn(mini, 'infra', 'Rotated the staging certs. They are good for 90 days.');
  link(macbook, mini);
  await waitFor('MacBook sees Mac mini online', async () => (await stateOf(macbook, mini)) === 'online');
  await waitFor("MacBook's list holds Mac mini's rows", async () => JSON.stringify(await getJson(macbook, '/api/inbox/threads?machines=1')).includes('Rotated the staging certs'));
});

test.afterAll(async () => {
  try {
    for (const context of contexts) await context.close().catch(() => {});
    for (const m of [macbook, mini]) {
      m?.fake.stopAll();
      // Nothing here may change the system's Tailscale.
      if (m) expect(existsSync(m.calls)).toBe(false);
    }
  } finally {
    await removeInboxScratch();
  }
});


const started = async (thread: string) => ((await getJson(macbook, `/api/inbox/threads/${thread}`)).thread.messages as any[]).filter((m) => m.started_with);

async function openThread(browser: Browser, words: string): Promise<{ page: Page; thread: string }> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'light', reducedMotion: 'reduce' });
  contexts.push(context);
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: macbook.url }]);
  await context.addInitScript(() => { try { localStorage.setItem('plannotator-inbox-sidebar-open', 'false'); } catch {} });
  const page = await context.newPage();
  page.on('response', async (r) => { if (r.request().method() === 'POST' && /take-back|delete/.test(r.url())) console.log(r.url(), r.status(), (await r.text().catch(() => '')).slice(0, 300)); });
  await page.addLocatorHandler(page.locator('[data-dialog="agent-note"]'), async (note) => { await note.getByRole('button', { name: 'Not now' }).click(); });
  await page.goto(macbook.url);
  const thread = (await page.locator('.ib-lbody [data-thread-id]').filter({ hasText: words }).first().getAttribute('data-thread-id'))!;
  await page.goto(`${macbook.url}#thread=${thread}`);
  await page.reload();
  await expect(page.locator('section.ib-pane')).toContainText(words);
  return { page, thread };
}

async function replyWith(page: Page, count: number): Promise<void> {
  const pane = page.locator('section.ib-pane');
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  const reply = pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ });
  for (let i = 0; i < 10 && !(await box.isVisible()); i++) await reply.click({ timeout: 1_000 }).catch(() => {});
  const first = page.locator('[data-tag-option][data-tag-start]').first();
  const tasks = ['check the dark theme. ', 'write the notes.'];
  await expect(async () => {
    await box.fill('');
    await box.pressSequentially('Thanks. @new claude');
    await expect(first).toContainText('New Claude Code', { timeout: 2_000 });
  }).toPass();
  await first.click();
  await box.pressSequentially(tasks[0]!);
  if (count === 2) {
    await box.pressSequentially('@new claude');
    await expect(first).toBeVisible();
    await first.click();
    await box.pressSequentially(tasks[1]!);
  }
  await box.press('ControlOrMeta+Enter');
  await expect(pane.locator('[data-started-line]')).toHaveCount(count);
}
const picture = async (page: Page, name: string) => { await page.mouse.move(5, 5); await page.waitForTimeout(600); await page.screenshot({ path: join(proof, `${name}.png`) }); };

test('pictures: Take back with an agent that will not stop', async ({ browser }) => {
  test.setTimeout(240_000);
  macbook.fake.configure({ startDelayMs: 600_000 } as any);
  const fail = join(macbook.root, 'stop-fails');
  const claude = join(macbook.root, 'fakes', 'claude');
  writeFileSync(claude, readFileSync(claude, 'utf8').replace('#!/bin/sh\n', `#!/bin/sh\nif [ "$1" = stop ] && [ -f '${fail}.slow' ]; then sleep 4; fi\nif [ "$1" = stop ] && [ -f '${fail}' ] && [ "$(cat '${fail}')" = "$2" ]; then echo "could not stop" >&2; exit 1; fi\n`));
  chmodSync(claude, 0o755);
  const { page, thread } = await openThread(browser, 'Swapped the hard-coded greys');
  await replyWith(page, 2);
  await waitFor('both have a session', async () => (await started(thread)).filter((m) => m.launch?.session_ref).length === 2, 60_000);
  writeFileSync(fail, (await started(thread))[1]!.launch.session_ref);
  writeFileSync(`${fail}.slow`, '');
  await page.waitForTimeout(1_500);
  await picture(page, '0-before');
  await page.locator('section.ib-pane').getByRole('button', { name: /^Take back/ }).first().click();
  await expect(page.locator('section.ib-pane')).toContainText('Stopping Claude Code');
  await picture(page, '1a-stopping');
  await expect(page.locator('section.ib-pane')).toContainText('could not be stopped', { timeout: 30_000 });
  await expect(page.locator('[data-started-line] [data-run-stop]')).toHaveCount(1);
  await picture(page, '1-could-not-be-stopped');
  await page.waitForTimeout(65_000);
  await page.reload();
  await expect(page.locator('[data-started-line="failed"] [data-run-stop]')).toHaveCount(1);
  await expect(page.locator('[data-started-line]')).toHaveCount(2);
  await expect(page.locator('[data-started-line="failed"]').last()).toContainText('Claude Code 2');
  await picture(page, '1c-never-connected');
  writeFileSync(fail, '');
  await page.locator('[data-started-line] [data-run-stop]').click();
  await expect(page.locator('[data-started-line="stopped"]')).toHaveCount(1);
  await picture(page, '1b-then-stop');
  console.log(await page.locator('section.ib-pane').innerText());
});

