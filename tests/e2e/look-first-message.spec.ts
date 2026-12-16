/** Pictures of how a coordinator starts (LOOK=today or new). Not a check; never merged. */
import { expect, test, devices, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { installFakePi } from '../helpers/fake-pi';
import { installFakeCodexLaunch } from '../helpers/fake-codex-launch';
import { installFakeOpenCodeLaunch } from '../helpers/fake-opencode-launch';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const look = process.env.LOOK ?? 'new';
const shots = join(repo, 'shots', look);
const GOAL = 'Get the Harbor release out this week: the changelog, the new download page and the signing fix.';
const RULES = 'Never let CI be the bottleneck.\nWe make startup-grade decisions around here, not enterprise system-grade decisions.';
test.afterAll(async () => removeInboxScratch());

async function world(browser: Browser, name: string, phone = false) {
  const root = inboxScratch(`plannotator-look-${name}-`);
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'look-first-message.spec');
  for (const dir of [join(root, 'home'), dataDir, configDir, join(root, 'bin')]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const trusted = JSON.stringify({ projects: { [join(home, 'code', 'harbor')]: { hasTrustDialogAccepted: true } } });
  for (const dir of [configDir, home]) writeFileSync(join(dir, '.claude.json'), trusted);
  const fake = installFakeClaude({ bin: join(root, 'bin'), state: join(root, 'fake-claude'), config: { workMs: 300 } });
  installFakePi({ bin: join(root, 'bin'), state: join(root, 'fake-pi'), home });
  const codex = installFakeCodexLaunch(join(root, 'codex'));
  const opencode = installFakeOpenCodeLaunch(join(root, 'opencode'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true, ...(name.includes('cloud') ? { cloudAgents: true } : {}) }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${join(root, 'bin')}:${codex.bin}:${opencode.bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_MACHINE_NAME: 'MacBook Pro',
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: harbor, env: { PATH: '/usr/bin:/bin', HOME: home } });
  const mcp = async (args: Record<string, unknown>) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor, agent_host: 'claude-code', ...args } } }),
    });
    await res.text();
  };
  await mcp({ agent_session: 'ses-a', subject: 'Search keeps its place', body: 'Search now keeps your place when you go back. Both pictures are in the thread.' });
  await mcp({ agent_session: 'ses-b', agent_host: 'codex', subject: 'Faster first load', body: 'The first load is down from 2.1 s to 0.9 s on the old laptop.' });
  await fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  const context = await browser.newContext({ ...(phone ? devices['iPhone 15'] : { viewport: { width: 1900, height: 1080 }, deviceScaleFactor: 1 }), colorScheme: 'dark', timezoneId: 'America/New_York' });
  await context.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'kanagawa-wave']].map(([n, value]) => ({ name: n!, value: value!, url: base.replace('127.0.0.1', 'localhost') })));
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', name, e.message));
  if (name.includes('cloud-linked')) await page.route('**/api/inbox/cloud-accounts/linked*', (r) => r.fulfill({ json: { linked: [{ provider: 'boat', account: null }, { provider: 'conductor', account: null }] } }));
  // Codex is ready in these pictures: the fake has no Inbox tool of its own.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const res = await real(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/coordinators/projects')) return res;
      const json = await res.json();
      for (const c of json.computers ?? []) for (const one of c.workers ?? []) if (one.agent === 'codex') delete one.code;
      return new Response(JSON.stringify(json), { status: res.status, headers: res.headers });
    };
  });
  await page.goto(started.stdout.trim());
  await page.locator('[data-thread-id]').first().waitFor({ timeout: 30_000 });
  mkdirSync(shots, { recursive: true });
  let n = 0;
  const shot = async (label: string, move = true) => {
    if (move) await page.mouse.move(1250, 800).catch(() => {});
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(shots, `${name}-${++n}-${label}.png`) });
  };
  return { page, fake, mcp, shot, base, harbor };
}

const pane = (page: Page) => page.locator('section.ib-pane[data-co-chat]').first();

if (look === 'today') {
  test('today', async ({ browser }) => {
    test.setTimeout(240_000);
    const w = await world(browser, 'goal');
    const d = await openAny(w);
    await w.shot('new-message');
    await d.getByRole('textbox', { name: 'Message' }).fill(GOAL);
    await w.shot('goal-typed');
    w.fake.configure({ workMs: 300, body: 'On it. I’ll start with the signing fix, because the other two wait on it.' });
    await d.locator('[data-compose-send]').click();
    await pane(w.page).waitFor({ timeout: 30_000 });
    await w.shot('after-send');
    await pane(w.page).locator('article[data-author="agent"]').first().waitFor({ timeout: 40_000 });
    await w.shot('answered');
  });
} else {
  for (const phone of [false, true]) {
    const p = phone ? 'phone-' : '';
    test(`${p}nogoal`, async ({ browser }) => {
      test.setTimeout(240_000);
      const w = await world(browser, `${p}nogoal`, phone);
      const d = await openAny(w);
      await w.shot('new-message');
      w.fake.configure({ silent: true, workMs: 300 });
      await d.locator('[data-compose-send]').click();
      await pane(w.page).waitFor({ timeout: 30_000 });
      await w.shot('after-send');
      await w.page.waitForTimeout(6000);
      await w.shot('first-message');
      const card = pane(w.page).locator('[data-co-welcome]');
      await card.getByText('Choose').click({ timeout: 15_000 });
      await w.shot('choose');
      await w.page.locator('.ib-wc-done').click();
      await card.locator('textarea').fill(RULES);
      await w.shot('written');
      w.fake.configure({ workMs: 300, silent: false, body: 'Got it: CI never holds us up, and we decide fast.\n\nWhat should we get done first?' });
      await pane(w.page).locator('[data-reply-send]').click();
      await pane(w.page).getByText('Got it: CI never').waitFor({ timeout: 40_000 });
      await w.page.waitForTimeout(1200);
      await w.shot('answered');
    });
    test(`${p}goal`, async ({ browser }) => {
      test.setTimeout(240_000);
      const w = await world(browser, `${p}goal`, phone);
      const d = await openAny(w);
      await d.getByRole('textbox', { name: 'Message' }).fill(GOAL);
      await w.shot('goal-typed');
      w.fake.configure({ workMs: 300, body: 'On it. I’ll start with the signing fix, because the other two wait on it.' });
      await d.locator('[data-compose-send]').click();
      await pane(w.page).waitFor({ timeout: 30_000 });
      await w.shot('after-send');
      await pane(w.page).getByText('I’ll start with the signing fix').waitFor({ timeout: 40_000 });
      await w.page.waitForTimeout(1200);
      await w.shot('first-message');
      const card = pane(w.page).locator('[data-co-welcome]');
      await card.locator('textarea').fill(RULES);
      await w.shot('written');
      w.fake.configure({ workMs: 300, body: 'Understood. From now on I merge small fixes as soon as they work and let CI catch up behind us.' });
      await pane(w.page).locator('[data-reply-send]').click();
      await pane(w.page).getByText('Understood. From now on').waitFor({ timeout: 40_000 });
      await w.page.waitForTimeout(1200);
      await w.shot('answered');
    });
  }
  for (const cloud of ['cloud', 'cloud-linked']) {
    test(cloud, async ({ browser }) => {
      test.setTimeout(240_000);
      const w = await world(browser, cloud);
        const d = await openAny(w);
      w.fake.configure({ silent: true, workMs: 300 });
      await d.locator('[data-compose-send]').click();
      await pane(w.page).waitFor({ timeout: 30_000 });
      await w.page.waitForTimeout(6000);
      await w.shot('first-message');
    });
  }
}

/** New coordinator from the sidebar, which then closes behind the window: pictures are taken with it closed. */
async function openAny(w: Awaited<ReturnType<typeof world>>) {
  const toggle = () => w.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-sidebar="trigger"]')].find((el) => el.getClientRects().length > 0)?.click());
  const entry = w.page.locator('[data-coordinator-new]:visible').first();
  if (!(await entry.count())) {
    await toggle();
    await w.page.waitForTimeout(700);
  }
  await entry.click();
  await w.page.locator('dialog[data-compose]').waitFor({ timeout: 15_000 });
  if ((w.page.viewportSize()?.width ?? 0) > 800) await toggle();
  await w.page.waitForTimeout(4000);
  return w.page.locator('dialog[data-compose]');
}
