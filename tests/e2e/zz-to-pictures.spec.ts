/**
 * Claude cloud from New thread to its thread, with the real binary on both sides and a stand-in `claude`: no session
 * runs and nothing leaves this computer. What breaks if one fails: the first use has no way in but Settings, a Send
 * starts no session or two, a session that never called in reads as delivered, a reply wakes another session or none,
 * a failed start can't be tried again.
 *
 * The relay here only answers 404, so the setup steps are filled in with the text `inboxCloudSetup` makes.
 * Pictures (light then dark at 1900 wide, sidebar closed, then a phone) go to .local/proof/cloud-sessions/.
 */
import { expect, test } from './inbox-test';
import type { Browser, BrowserContextOptions, Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { inboxCloudSetup } from '../../packages/core/inbox-cloud';
import { NO_BROWSER } from '../helpers/no-browser';
import { installFakeOpenCodeLaunch } from '../helpers/fake-opencode-launch';
import { INBOX_BRIDGE_POLL_PATH, INBOX_TAGS_POLL_FIELD } from '../../packages/shared/inbox/connection';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'cloud-sessions');

let root = '';
let env: Record<string, string> = {};
let url = '';
let pairing = '';
let relay: Server | null = null;
let fake: FakeClaude | null = null;

/** What the stand-in `claude` was run with: one line a run, `start` or `send <id>`. */
const runs = () => (existsSync(join(root, 'runs')) ? readFileSync(join(root, 'runs'), 'utf8').trim().split('\n').filter(Boolean) : []);
const origin = () => new URL(url).origin;

const checkout = (name: string, branch: string) => {
  const dir = join(root, 'data', 'agents-home', 'src', name);
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => expect(spawnSync('git', args, { cwd: dir, env: { PATH: process.env.PATH!, HOME: root } }).status).toBe(0);
  git('init', '-q', '-b', branch);
  git('remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
  return dir;
};

/** A repository only the cloud session has. */
const cloudCheckout = (repo: string, branch: string) => {
  const dir = join(root, 'cloud', repo);
  mkdirSync(dir, { recursive: true });
  for (const args of [['init', '-q', '-b', branch], ['remote', 'add', 'origin', `https://github.com/${repo}.git`]]) spawnSync('git', args, { cwd: dir, env: { PATH: process.env.PATH!, HOME: root } });
  return dir;
};

/** A call from inside cloud session `id`, as the installed CLI there makes it. */
const call = (id: string, cwd: string, action: string, args: Record<string, unknown>) => {
  const ran = spawnSync(binary, ['inbox', 'call', action, JSON.stringify(args)], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { PATH: env.PATH!, HOME: join(root, 'cloud'), PLANNOTATOR_DATA_DIR: join(root, 'cloud-data'), PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_PAIRING: pairing, PLANNOTATOR_PAIRING_DOOR: origin(), CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_REMOTE_SESSION_ID: id },
  });
  expect(ran.status, `${ran.stderr}${ran.stdout}`).toBe(0);
};

/** An agent on this computer writes, which makes its folder a project. */
const local = async (folder: string, session: string, subject: string, body: string) => {
  const response = await fetch(`${origin()}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { subject, body, project_path: folder, agent_session: session, agent_host: 'claude-code' } } }),
  });
  expect(response.status).toBe(200);
  await response.text();
};

const shot = async (page: Page, name: string, away = true) => {
  if (away) await page.mouse.move(1890, 1090);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
};

const open = async (browser: Browser, options: BrowserContextOptions) => {
  const context = await browser.newContext(options);
  await context.addCookies(['plannotator-inbox-sidebar-open=false', 'plannotator-inbox-coordinator-panel-open=0'].map((pair) => ({ name: pair.split('=')[0]!, value: pair.split('=')[1]!, url: origin() })));
  const page = await context.newPage();
  await page.route('**/api/inbox/cloud-agents', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const answer = await route.fetch();
    const json = (await answer.json()) as { pairing: string; setup: unknown; agent: { name: string } };
    pairing = json.pairing;
    json.setup = inboxCloudSetup('claude-environment', 'plannotator-pairing-2-example-not-a-real-pairing', 'relay.plannotator.ai', json.agent.name);
    await route.fulfill({ response: answer, json });
  });
  return page;
};

const dialog = (page: Page) => page.locator('dialog[data-compose]');
const cloudRow = (page: Page) => page.locator('[data-compose-start="claude-cloud"]');

async function openTo(page: Page) {
  await page.goto(url);
  await page.locator('[data-open-compose]:visible').first().click();
  const to = dialog(page).locator('button[data-compose-to]');
  await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
  await to.click();
  await expect(cloudRow(page)).toContainText('Claude Code (Cloud)');
}

const write = (page: Page, text: string) => dialog(page).getByRole('textbox', { name: 'Message' }).fill(text);

async function send(page: Page) {
  await dialog(page).locator('[data-compose-send]').click();
  await expect(dialog(page)).toHaveCount(0);
  await page.locator('[data-inbox-toast] [data-toast-action]').click();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  root = inboxScratch('plannotator-start-e2e-');
  const dataDir = join(root, 'data');
  const bin = join(root, 'fakes');
  for (const dir of [join(dataDir, 'agents-home', '.claude'), join(root, 'cloud')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, inboxReveals: E2E_GROUP_TIP_SEEN }));
  writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  markTourDecided(dataDir);
  fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  renameSync(join(bin, 'claude'), join(bin, 'claude-here'));
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
PATH="$PATH:/usr/bin:/bin"
case "$1 $2" in
  "-p --cloud") cat > /dev/null; echo "send $3" >> "${root}/runs"; echo '{"ok":true,"session_id":"'"$3"'","url":"https://claude.ai/code/'"$3"'"}' ;;
  "auth status") echo '{"loggedIn":true}' ;;
  "--cloud "*)
    if [ -e "${root}/signed-out" ]; then echo 'Not logged in. Run /login'; exit 1; fi
    if [ -e "${root}/slow" ]; then sleep 6; fi
    if [ -e "${root}/unpushed" ]; then printf 'Branch berth-prices is not pushed to origin; remote agents will run against the repository default branch.\\r\\n'; fi
    echo start >> "${root}/runs"; n=$(wc -l < "${root}/runs" | tr -d ' ')
    printf 'Created cloud session: Fix the login test\\r\\nView: https://claude.ai/code/session_01Started00000%s?from=cli\\r\\n' "$n" ;;
  *) exec "${bin}/claude-here" "$@" ;;
esac
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  relay = createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"Not found","code":"not_found"}');
  });
  await new Promise<void>((done) => relay!.listen(0, '127.0.0.1', done));
  const address = relay.address();
  mkdirSync(join(dataDir, 'agents-home', '.config', 'opencode'), { recursive: true });
  writeFileSync(join(dataDir, 'agents-home', '.config', 'opencode', 'opencode.json'), JSON.stringify({ plugins: ['@plannotator/opencode'] }));
  const oc = installFakeOpenCodeLaunch(join(root, 'opencode'), { models: [{ providerID: 'anthropic', id: 'claude-opus-5-6', variants: ['low', 'high'] }], defaultModel: { providerID: 'anthropic', id: 'claude-opus-5-6' } });
  env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:${oc.bin}:/usr/bin:/bin`,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_TEST_CLAUDE_DIR: bin,
    NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_MACHINE_NAME: 'MacBook',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`,
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  rememberInboxOf(dataDir);
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  await fetch(`${origin()}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await local(checkout('harbor', 'main'), 'ses-harbor', 'Berth map loads in half the time', 'It drew every berth twice. Now it draws each one once.');
});

test.afterAll(async () => {
  fake?.stopAll();
  await new Promise((done) => (relay ? relay.close(done) : done(undefined)));
  await removeInboxScratch();
});


let polling = true;
const poll = async (session: string, host: string, project: string, label: string, ago: number, busy = false) => {
  const at = Date.now() - ago * 60_000;
  while (polling) {
    const { port, token } = JSON.parse(readFileSync(join(root, 'data', 'inbox', 'inbox.json'), 'utf8'));
    const answer = await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host, waitMs: 1000, [INBOX_TAGS_POLL_FIELD]: true, project_path: join(root, 'data', 'agents-home', 'src', project), label, started_at: at, busy, idle_since: at }) }).catch(() => null);
    await answer?.text().catch(() => '');
  }
};
const git = (cwd: string, ...args: string[]) => expect(spawnSync('git', ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.invalid', ...args], { cwd, env: { PATH: process.env.PATH!, HOME: root } }).status).toBe(0);
const made = (name: string, branch: string, remote: string | null, unpushed = 0) => {
  const dir = checkout(name, branch);
  if (remote) git(dir, 'remote', 'set-url', 'origin', `https://github.com/${remote}.git`); else git(dir, 'remote', 'remove', 'origin');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'start');
  if (remote) git(dir, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
  for (let i = 0; i < unpushed; i++) git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
  return dir;
};
const say = (dir: string) => local(dir, 'ses-' + dir.split('/').pop(), 'Notes on ' + dir.split('/').pop(), 'Done.');
test('pictures', async ({ browser }) => {
  test.setTimeout(400_000);
  const src = join(root, 'data', 'agents-home', 'src');
  const harbor = join(src, 'harbor');
  git(harbor, 'commit', '-q', '--allow-empty', '-m', 'start');
  git(harbor, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  void poll('ses-tides', 'codex', 'harbor', 'Tide window tests', 15);
  await new Promise((done) => setTimeout(done, 3000));
  const page = await open(browser, { viewport: { width: 1900, height: 1100 }, colorScheme: 'light' });
  await openTo(page);
  await cloudRow(page).click();
  const sheet = page.locator('[data-dialog="claude-cloud-setup"]');
  await sheet.locator('[data-claude-cloud-done]').click();
  await expect(sheet).toHaveCount(0);
  const repoButton = (p: Page) => dialog(p).locator('[data-compose-repo]');
  const branchButton = (p: Page) => dialog(p).locator('[data-compose-branch]');
  const option = (p: Page, text: string) => p.locator('[data-review-where-option]').filter({ hasText: text }).first();
  await repoButton(page).click();
  await shot(page, '09-one-repository');
  await page.keyboard.press('Escape');
  for (const name of ['tide', 'buoy', 'lighthouse', 'pilot', 'manifest', 'dock-crane-ui', 'ledger']) await say(made(name, 'main', 'acme/' + name));
  await say(made('scheduler', 'release/2027-q1-berth-allocation-and-tidal-window-rework', 'northern-harbour-authority/vessel-traffic-and-berth-scheduling-service'));
  await say(made('crane', 'fix/hoist-limits', 'acme/crane', 3));
  await say(made('ferry', 'main', null));
  await say(made('dotfiles', 'main', 'sam/dotfiles'));
  for (const branch of ['fix/login-test', 'feat/berth-prices', 'feat/tide-table', 'docs/api', 'fix/time-zones', 'spike/map-tiles', 'chore/upgrade-bun', 'feat/quay-search']) git(harbor, 'worktree', 'add', '-q', '-b', branch, join(root, 'trees', branch.replace('/', '-')));
  await say(harbor);
  await page.waitForTimeout(10_500);
  await openTo(page);
  await expect(cloudRow(page)).toContainText('acme/harbor · main');
  await shot(page, '01-to-menu-open');
  await cloudRow(page).click();
  await write(page, 'The login test fails one time in five. Find out why and fix it.');
  await shot(page, '02-picked');
  await repoButton(page).click();
  await shot(page, '03-repositories');
  await page.keyboard.press('Escape');
  await branchButton(page).click();
  await shot(page, '04-branches');
  await option(page, 'feat/tide-table').click();
  await expect(branchButton(page)).toHaveText('feat/tide-table');
  const go = async (p: Page, name: string) => { await repoButton(p).click(); await option(p, name).click(); };
  await go(page, 'ferry');
  await expect(dialog(page).locator('[data-compose-cloud-note]')).toContainText('Not on GitHub');
  await shot(page, '05-not-on-github');
  await go(page, 'acme/crane');
  await expect(dialog(page).locator('[data-compose-cloud-note]')).toContainText('3 commits');
  await shot(page, '06-not-pushed');
  await go(page, 'vessel-traffic');
  await shot(page, '07-long-names');
  const phone = await open(browser, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'light', isMobile: true, hasTouch: true });
  await openTo(phone);
  await expect(cloudRow(phone)).toContainText('acme/harbor · main');
  await shot(phone, '10-phone-to', false);
  await cloudRow(phone).click();
  await write(phone, 'The login test fails one time in five.');
  await shot(phone, '11-phone-picked', false);
  await repoButton(phone).click();
  await shot(phone, '12-phone-repositories', false);
  await option(phone, 'ferry').click();
  await shot(phone, '13-phone-not-on-github', false);
  await go(phone, 'vessel-traffic');
  await shot(phone, '14-phone-long-names', false);
  polling = false;
});
