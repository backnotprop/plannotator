/**
 * Claude Code cloud sessions, with the real binary on both sides and a stand-in `claude`: no session runs and nothing
 * leaves this computer. What breaks if one fails: a session that calls in is not its own agent, a reply is sent to
 * another session or twice, or a message to the pairing starts more than one session.
 *
 * The relay here only answers 404, so the setup steps are filled in with the text `inboxCloudSetup` makes.
 * Pictures (dark, 1900 wide, sidebar closed) go to .local/proof/cloud-sessions/.
 */
import { expect, test } from './inbox-test';
import type { Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { inboxCloudSetup } from '../../packages/core/inbox-cloud';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'cloud-sessions');
const STARTED = 'session_01Started000001';

let root = '';
let env: Record<string, string> = {};
let url = '';
let pairing = '';
let relay: Server | null = null;

/** What the stand-in `claude` was run with: one line a run, `start` or `send <id>`. */
const runs = () => (existsSync(join(root, 'runs')) ? readFileSync(join(root, 'runs'), 'utf8').trim().split('\n').filter(Boolean) : []);

const checkout = (name: string, branch: string) => {
  const dir = join(root, 'src', name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', branch], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', `https://github.com/acme/${name}.git`], { cwd: dir });
  return dir;
};

const call = (id: string, cwd: string, action: string, args: Record<string, unknown>) => {
  const ran = spawnSync(binary, ['inbox', 'call', action, JSON.stringify(args)], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { PATH: env.PATH!, HOME: join(root, 'cloud'), PLANNOTATOR_DATA_DIR: join(root, 'cloud-data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_PAIRING: pairing, PLANNOTATOR_PAIRING_DOOR: new URL(url).origin, CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_REMOTE_SESSION_ID: id },
  });
  expect(ran.status, ran.stderr).toBe(0);
  return ran.stdout;
};

const shot = async (page: Page, name: string) => {
  await page.mouse.move(1890, 1090);
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  root = inboxScratch('plannotator-cloud-sessions-');
  const dataDir = join(root, 'data');
  const bin = join(root, 'bin');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, 'cloud'), { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14 }));
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
case "$1" in
  -p) [ "$2" = --cloud ] || exit 1; cat > /dev/null; echo "send $3" >> "${root}/runs"; echo '{"ok":true,"session_id":"'"$3"'","url":"https://claude.ai/code/session_01Alpha000001"}' ;;
  --cloud) echo start >> "${root}/runs"; printf 'Created cloud session: Rename session_id\\r\\nView: https://claude.ai/code/${STARTED}?from=cli\\r\\n' ;;
  *) echo '2.1.357 (Claude Code)' ;;
esac
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
  relay = createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"Not found","code":"not_found"}');
  });
  await new Promise<void>((done) => relay!.listen(0, '127.0.0.1', done));
  const address = relay.address();
  const relayUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  env = { PATH: [bin, '/usr/bin', '/bin'].join(':'), HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: relayUrl };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  await fetch(`${new URL(url).origin}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
});

test.afterAll(async () => {
  await new Promise((done) => (relay ? relay.close(done) : done(undefined)));
  await removeInboxScratch();
});

test('pair an environment; its sessions are agents; a reply wakes the one it is for, once; a message to the pairing starts one session', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'dark' });
  await context.addCookies(['plannotator-inbox-sidebar-open=false', 'plannotator-inbox-coordinator-panel-open=0'].map((pair) => ({ name: pair.split('=')[0]!, value: pair.split('=')[1]!, url: new URL(url).origin })));
  const page = await context.newPage();
  await page.route('**/api/inbox/cloud-agents', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const answer = await route.fetch();
    const json = (await answer.json()) as { pairing: string; setup: unknown; agent: { name: string } };
    pairing = json.pairing;
    json.setup = inboxCloudSetup('claude-environment', 'plannotator-pairing-2-example-not-a-real-pairing', 'relay.plannotator.ai', json.agent.name);
    await route.fulfill({ response: answer, json });
  });

  const api = checkout('api', 'fix-login');
  const web = checkout('web', 'dark-mode');
  await page.goto(`${url}#settings/cloud-agents`);
  const section = page.locator('[data-settings-cloud]');
  await section.locator('[data-cloud-pair-start]').click();
  await section.locator('[data-cloud-way="claude-environment"]').click();
  await expect(section.locator('[data-cloud-kind="devin"]')).toBeVisible();
  await section.locator('[data-cloud-pair-form]').scrollIntoViewIfNeeded();
  await shot(page, '01-settings-pair');
  await section.locator('[data-cloud-pair-submit]').click();
  await expect(section.locator('[data-cloud-copy-block]')).toHaveCount(3);
  call('cse_01Alpha000001', api, 'whoami', {});
  await expect(section.locator('[data-cloud-status]')).toHaveAttribute('data-cloud-status', 'connected', { timeout: 40_000 });
  await section.locator('[data-cloud-done]').scrollIntoViewIfNeeded();
  await shot(page, '02-settings-steps');
  await section.locator('[data-cloud-done]').click();
  await section.locator('[data-cloud-launch-open]').click();
  await section.locator('[data-cloud-launch-folder]').fill(api);
  await section.locator('[data-cloud-launch-save]').click();
  await expect(section.locator('[data-cloud-launch]')).toContainText(api);

  call('cse_01Alpha000001', api, 'send_message', { subject: 'Login retries', body: 'The login test fails one time in five. It waits 200 ms for the token, and CI needs up to 900.\n\n:::question\nHow should the test wait?\n\n- [ ] Poll until the token is there\n- [ ] Raise the wait to 2 seconds\n\nRecommended: Poll until the token is there\n:::', idempotency_key: 'a1' });
  call('cse_01Beta0000002', web, 'send_message', { subject: 'Dark mode', body: 'Dark mode is on the branch. The charts still use the light palette.', idempotency_key: 'b1' });
  await expect(section.locator('[data-cloud-agent]')).toContainText('2 sessions have called', { timeout: 40_000 });
  await section.locator('[data-cloud-agent]').scrollIntoViewIfNeeded();
  await shot(page, '03-settings-paired');

  await page.goto(url);
  await expect(page.locator('[data-cloud-slot]')).toHaveCount(2);
  await shot(page, '04-list');

  await page.locator('[data-cloud-slot]').filter({ hasText: 'fix-login' }).click();
  const pane = page.locator('section.ib-pane');
  await expect(pane.locator('.question-block')).toBeVisible();
  await shot(page, '05-thread');
  const box = pane.locator('.ib-pfoot').getByRole('textbox').first();
  if (!(await box.isVisible())) await pane.locator('[data-reply-button]').first().click();
  await box.fill('Poll, with a limit of 5 seconds.');
  await pane.locator('[data-reply-send]').first().click();
  const wake = pane.locator('[data-cloud-wake]');
  await expect(wake).toHaveAttribute('data-cloud-wake', 'started', { timeout: 60_000 });
  await expect(wake).toContainText('Woke acme/api · fix-login');
  await shot(page, '06-thread-answered');
  expect(runs()).toEqual(['send cse_01Alpha000001']);

  await page.goto(url);
  await page.locator('[data-open-compose]:visible').first().click();
  const dialog = page.locator('dialog[data-compose]');
  const to = dialog.locator('.ib-cp-tobtn');
  await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
  await to.click();
  await dialog.locator('[data-compose-session^="cloud."]').filter({ hasText: 'New session' }).click();
  await dialog.getByRole('textbox', { name: 'Message' }).fill('Rename session_id to sessionId in the API.');
  await dialog.locator('[data-compose-send]').click();
  await expect(dialog).toHaveCount(0);
  await page.locator('[data-inbox-toast] [data-toast-action]').click();
  await expect(wake).toContainText('Started a session in Claude Code (Cloud)', { timeout: 60_000 });
  await expect(wake.getByRole('link')).toHaveAttribute('href', `https://claude.ai/code/${STARTED}`);
  await shot(page, '07-thread-started');
  expect(runs()).toEqual(['send cse_01Alpha000001', 'start']);
  await context.close();
});
