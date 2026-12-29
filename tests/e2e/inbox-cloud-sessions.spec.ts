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
  env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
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
  await local(checkout('ferry', 'main'), 'ses-ferry', 'Timetable import is done', 'All 412 sailings are in. Two had no return time, so I left those out.');
  await local(checkout('harbor', 'main'), 'ses-harbor', 'Berth map loads in half the time', 'It drew every berth twice. Now it draws each one once.');
});

test.afterAll(async () => {
  fake?.stopAll();
  await new Promise((done) => (relay ? relay.close(done) : done(undefined)));
  await removeInboxScratch();
});

test('the first Claude cloud session: set up in one sheet, started by the Send, answered, woken by a reply; a failed start tried again', async ({ browser }) => {
  test.setTimeout(300_000);
  const page = await open(browser, { viewport: { width: 1900, height: 1100 }, colorScheme: 'light' });
  const pane = page.locator('section.ib-pane');
  const wake = pane.locator('[data-cloud-wake]').last();

  await openTo(page);
  await shot(page, 'light-1-to');
  // Found by typing, and picked with the keys alone.
  await page.keyboard.type('claude.ai');
  await expect(page.locator('[data-compose-start]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  const sheet = page.locator('[data-dialog="claude-cloud-setup"]');
  await expect(sheet.locator('[data-cloud-copy-block]')).toHaveCount(2);
  await shot(page, 'light-2-setup');
  await sheet.locator('[data-claude-cloud-done]').click();
  await expect(sheet).toHaveCount(0);
  await expect(dialog(page).locator('input[data-compose-start-name]')).toHaveAttribute('placeholder', 'New Claude Code (Cloud) session');
  await expect(dialog(page).locator('[data-compose-repo]')).toContainText('acme/harbor');
  await expect(dialog(page).locator('button[data-compose-starts-in]')).toHaveCount(0);
  // The caret is in the message.
  await page.keyboard.type('The login test fails one time in five. Find out why and fix it.');
  await shot(page, 'light-3-ready');
  writeFileSync(join(root, 'slow'), '');
  await send(page);
  await expect(wake).toHaveAttribute('data-cloud-wake', 'sending', { timeout: 20_000 });
  await shot(page, 'light-4a-thread-starting');
  await expect(wake).toHaveAttribute('data-cloud-wake', 'started', { timeout: 60_000 });
  await expect(wake).toHaveAttribute('data-delivery', 'queued');
  await expect(wake.locator('[data-cloud-run]')).toHaveAttribute('href', 'https://claude.ai/code/session_01Started000001');
  await shot(page, 'light-4b-thread-started');
  expect(runs()).toEqual(['start']);

  const thread = /msg_[0-9A-Z]{26}/.exec(page.url())![0];
  const harbor = join(root, 'data', 'agents-home', 'src', 'harbor');
  call('cse_01Started000001', harbor, 'send_message', { reply_to: thread, body: 'The test waits 200 ms for the token, and CI needs up to 900.\n\n:::question\nHow should the test wait?\n\n- [ ] Poll until the token is there\n- [ ] Raise the wait to 2 seconds\n\nRecommended: Poll until the token is there\n:::', idempotency_key: 'a1' });
  await expect(pane.locator('.question-block')).toBeVisible({ timeout: 40_000 });
  // One session, as for any agent started here, never the pairing beside it.
  await expect(pane.locator('[data-thread-sessions]')).toHaveCount(0);
  await expect(pane).not.toContainText('New session ·');
  await shot(page, 'light-5-thread');
  const box = pane.locator('.ib-pfoot').getByRole('textbox').first();
  if (!(await box.isVisible())) await pane.locator('[data-reply-button]').first().click();
  await box.fill('Poll, with a limit of 5 seconds.');
  await pane.locator('[data-reply-send]').first().click();
  await expect.poll(runs, { timeout: 60_000 }).toHaveLength(2);
  expect(runs()[1]).toMatch(/^send (cse|session)_01Started000001$/);

  await expect(wake.locator('[data-cloud-run]')).toBeVisible({ timeout: 40_000 });
  // One agent, one name in every line.
  await expect(wake).toContainText('Woke Claude Code (Cloud)');
  await expect(pane).toContainText('Delivered to Claude Code (Cloud)');
  await shot(page, 'light-5b-thread-woken');

  // Two sessions begun on claude.ai, in two repositories, one of them with no project here.
  for (const [id, repo, branch, subject, body] of [
    ['cse_01Alpha000001', 'acme/tide-tables', 'main', 'Tide data for March is wrong', 'March uses last year’s offsets. I have a fix ready.'],
    ['cse_01Beta0000002', 'acme/tide-tables', 'main', 'Charts in dark mode', 'The charts now follow the theme.'],
    ['cse_01Gamma000003', 'acme/crew-roster', 'shifts', 'Night shifts overlap', 'Two night shifts overlapped by an hour. I moved the second one.'],
  ] as const) call(id, cloudCheckout(repo, branch), 'send_message', { subject, body, idempotency_key: id });

  writeFileSync(join(root, 'signed-out'), '');
  await openTo(page);
  await cloudRow(page).click();
  await expect(sheet).toHaveCount(0);
  await write(page, 'Move the berth prices to the new table.');
  await send(page);
  await expect(wake.locator('[data-cloud-try-again]')).toBeVisible({ timeout: 60_000 });
  await expect(wake.locator('[data-take-back]')).toBeVisible();
  await shot(page, 'light-6-failed');
  const failed = page.url();

  await page.goto(url);
  await expect(page.locator('[data-thread-id]').first()).toBeVisible();
  await expect(page.locator('[data-cloud-slot]')).toHaveCount(3);
  // The failed start never had a session to end.
  await expect(page.locator('[data-thread-id]').first()).not.toContainText('Session ended');
  await shot(page, 'light-7-list');
  const side = await open(browser, { viewport: { width: 1900, height: 1100 }, colorScheme: 'light' });
  await side.context().addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'true', url: origin() }]);
  await side.goto(url);
  const environment = side.locator('.ib-side [data-cloud-env]');
  await expect(environment.locator('.ib-cloudrepo-cap').filter({ hasText: 'acme/tide-tables' })).toHaveCount(1);
  await expect(environment.locator('.ib-cloudrepo-cap').filter({ hasText: 'acme/crew-roster' })).toHaveCount(1);
  await expect(side.locator('.ib-side')).not.toContainText('New session');
  await environment.scrollIntoViewIfNeeded();
  await shot(side, 'light-8-sidebar');
  await environment.locator('[data-agents-fold]').click();
  await expect(environment.locator('[data-sidebar-agent]')).toHaveCount(0);
  await shot(side, 'light-9-sidebar-folded');
  await side.context().close();

  for (const [name, options] of [
    ['dark', { viewport: { width: 1900, height: 1100 }, colorScheme: 'dark' }],
    ['phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'light', isMobile: true, hasTouch: true }],
  ] as const) {
    const other = await open(browser, options);
    const wide = name === 'dark';
    await openTo(other);
    await shot(other, `${name}-1-to`, wide);
    await cloudRow(other).click();
    await write(other, 'Add a test for the berth prices.');
    await shot(other, `${name}-1b-ready`, wide);
    await other.goto(url);
    await expect(other.locator('[data-thread-id]').first()).toBeVisible();
    await shot(other, `${name}-2-list`, wide);
    await other.goto(`${origin()}${new URL(failed).pathname}${new URL(failed).search}${new URL(failed).hash}`.replace(/msg_[0-9A-Z]{26}/, thread));
    await expect(other.locator('[data-cloud-run]')).toBeVisible();
    await shot(other, `${name}-3-thread`, wide);
    await other.goto(failed);
    await expect(other.locator('[data-cloud-try-again]')).toBeVisible();
    await shot(other, `${name}-4-failed`, wide);
    if (wide) {
      await other.context().addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'true', url: origin() }]);
      await other.goto(url);
      await expect(other.locator('.ib-side [data-cloud-env] [data-sidebar-agent]').first()).toBeVisible();
      await shot(other, 'dark-5-sidebar');
    }
    await other.context().close();
  }

  rmSync(join(root, 'signed-out'));
  writeFileSync(join(root, 'unpushed'), '');
  await page.goto(failed);
  await wake.locator('[data-cloud-try-again]').click();
  await expect(wake).toHaveAttribute('data-cloud-wake', 'started', { timeout: 60_000 });
  expect(runs().filter((run) => run === 'start')).toHaveLength(2);
  await shot(page, 'light-10-unpushed');
  await page.context().close();
});
