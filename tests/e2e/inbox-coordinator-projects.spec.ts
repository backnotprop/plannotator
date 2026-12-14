/**
 * A coordinator over several projects (docs/agent-guides/inbox-coordinator.md), pressed through in a real browser
 * against the compiled binary with the fake `claude` (tests/helpers/fake-claude/). Temp HOME, CLAUDE_CONFIG_DIR and
 * PLANNOTATOR_DATA_DIR; the real Claude Code and the person's Inbox are never touched.
 *
 * Guards the whole way through: projects ticked and a folder added in New coordinator reach Claude Code's own settings
 * file as folders it may open, the coordinator looks after exactly those, and a tick on its setup page is saved and
 * reaches the next start.
 *
 * Pictures: COORDINATOR_PROJECTS_SHOTS_DIR (default .local/proof/coordinator-projects). Build the binary first.
 */
import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.COORDINATOR_PROJECTS_SHOTS_DIR ?? join(repo, '.local/proof/coordinator-projects'));

test.afterAll(async () => removeInboxScratch());

test('ticked projects and an added folder reach the agent, and the setup page changes them', async ({ browser }) => {
  test.setTimeout(120_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-inbox-coordinator-projects-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-projects.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300 } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const at = (name: string) => join(home, 'code', name);
  for (const name of ['quill-docs', 'website', 'ledger', 'harbor', 'notes']) {
    mkdirSync(at(name), { recursive: true });
    spawnSync('/usr/bin/git', ['init', '-q'], { cwd: at(name), env: { PATH: '/usr/bin:/bin', HOME: home } });
    if (name === 'notes') continue; // a repo the Inbox has not seen
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: `${name} is ready.`, project_path: at(name), agent_session: `ses-${name}`, agent_host: 'claude-code' } } }),
    });
    await response.text();
  }
  mkdirSync(join(at('mono'), 'packages', 'api'), { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: at('mono'), env: { PATH: '/usr/bin:/bin', HOME: home } });
  const context = await browser.newContext({ viewport: { width: 1180, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(started.stdout.trim());
    await page.locator('[data-coordinator-new]').first().click();
    const d = page.locator('dialog[data-compose]');
    await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos.');
    await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
    await d.locator('[data-compose-folder]').click();
    const row = (name: string) => d.locator('[data-compose-folders] [role="option"]').filter({ hasText: name }).first();
    await expect(row('harbor')).toContainText('Sits here');

    // A folder to be made, then a scratch folder instead, then back: the folder never made is not left behind to open.
    const button = d.locator('[data-compose-folder]');
    await d.locator('[data-compose-folder-other]').click();
    await d.locator('[data-home-folders] input').fill('~/code/new-app');
    await d.locator('[data-home-folders] [role="option"]').filter({ hasText: 'Create new-app' }).click();
    await expect(button).toContainText('new-app, harbor');
    await button.click();
    await d.locator('[data-compose-folder-option]').filter({ hasText: 'New scratch folder' }).click();
    await expect(button).not.toContainText('new-app');
    await button.click();
    await d.locator('[data-compose-folder-option]').filter({ hasText: 'New scratch folder' }).click();
    await expect(button).toHaveText('harbor');
    await expect(row('harbor')).toContainText('Sits here');

    await row('ledger').click();
    await row('website').click();
    await expect(d.locator('[data-compose-folder]')).toContainText('harbor, ledger +1');
    await page.screenshot({ path: join(shots, '1-ticked.png') });

    await d.locator('[data-compose-folder-other]').click();
    await d.locator('[data-home-folders] input').fill('~/code/notes');
    const adds = d.locator('[data-home-folders] [role="option"]').filter({ hasText: 'Add notes' });
    await expect(adds).toBeVisible();
    await page.screenshot({ path: join(shots, '2-add-a-folder.png') });
    await adds.click();
    await expect(row('notes')).toHaveAttribute('aria-selected', 'true');
    await d.locator('[data-compose-folder-all]').click();
    await page.screenshot({ path: join(shots, '3-added.png') });
    await page.keyboard.press('Escape');
    await d.locator('[data-compose-send]').click();
    await expect(d).toHaveCount(0);

    const settingsFiles = () => readdirSync(join(dataDir, 'inbox', 'launch')).map((id) => join(dataDir, 'inbox', 'launch', id, 'settings.json')).filter(existsSync);
    const opened = () => settingsFiles().map((file) => (JSON.parse(readFileSync(file, 'utf8')) as { permissions: { additionalDirectories?: string[] } }).permissions.additionalDirectories);
    await expect.poll(() => fake.starts().length, { timeout: 30_000 }).toBe(1);
    expect(fake.starts()[0]!.cwd).toBe(at('harbor'));
    expect(opened()).toEqual([[at('ledger'), at('website'), at('notes')]]);

    const record = () => (JSON.parse(readFileSync(join(dataDir, 'inbox', 'coordinators.json'), 'utf8')) as { coordinators: { thread_id: string; settings: { looks_after: 'all' | string[]; opens: string[] } }[] }).coordinators[0];
    await expect.poll(() => record()?.settings?.looks_after?.length).toBe(4);

    // Its setup page: the same menu, saved at once.
    await page.screenshot({ path: join(shots, '4-chat.png') });
    await page.locator('section.ib-pane [data-thread-more]').first().click();
    await page.locator('[data-coordinator-item="page"]').click();
    const looks = page.locator('[data-co-projects]');
    await expect(looks).toContainText('harbor, ledger +2');
    await looks.click();
    const option = (name: string) => page.locator('.ib-co-ticks [role="option"]').filter({ hasText: name }).first();
    await expect(option('notes')).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: join(shots, '5-setup.png') });
    await option('website').click();
    await expect.poll(() => record()?.settings.looks_after.length).toBe(3);

    // A folder inside a repository the Inbox has not seen: that folder opens, never the whole repository.
    await page.locator('.ib-co-ticks [data-compose-folder-other]').click();
    await page.locator('.ib-co-ticks [data-home-folders] input').fill('~/code/mono/packages/api');
    await page.locator('.ib-co-ticks [data-home-folders] [role="option"]').filter({ hasText: 'Add api' }).click();
    await expect.poll(() => record()?.settings.looks_after.length).toBe(4);

    // Stopped and started again by a reply: the same session, with what is ticked now.
    await page.keyboard.press('Escape');
    await page.locator('[data-co-back]').click();
    const run = JSON.parse(readFileSync(join(dataDir, 'inbox', 'coordinators.json'), 'utf8')).coordinators[0].thread_id as string;
    await page.locator(`section.ib-pane[data-thread-id="${run}"] [data-thread-more]`).click();
    await page.locator('[data-launch-item="stop"]').click();
    const chat = page.locator(`section.ib-pane[data-thread-id="${run}"]`);
    await expect(chat.locator('[data-run="stopped"]')).toBeVisible();
    const box = chat.getByRole('textbox', { name: /^(Reply|Message)/ });
    if (!(await box.isVisible())) await chat.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
    await box.fill('Please go on.');
    await chat.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => fake.calls().filter((call) => call.argv[0] === 'respawn').length, { timeout: 30_000 }).toBe(1);
    await expect.poll(opened, { timeout: 30_000 }).toEqual([[at('ledger'), at('notes'), at('mono/packages/api')]]);
    await page.screenshot({ path: join(shots, '6-restarted.png') });

    await page.locator('section.ib-pane [data-thread-more]').first().click();
    await page.locator('[data-coordinator-item="page"]').click();
    await looks.click();
    await option('All projects').click();
    await expect(looks).toContainText('All projects');
    await expect.poll(() => record()?.settings).toMatchObject({ looks_after: 'all' });
    expect(record()!.settings.opens).toHaveLength(4);
    expect(errors).toEqual([]);
  } finally {
    fake.stopAll();
    await context.close();
  }
});
