/**
 * A coordinator over several projects (docs/agent-guides/inbox-coordinator.md), pressed through in a real browser
 * against the compiled binary with the fake `claude` (tests/helpers/fake-claude/). Temp HOME, CLAUDE_CONFIG_DIR and
 * PLANNOTATOR_DATA_DIR; the real Claude Code and the person's Inbox are never touched.
 *
 * Guards the whole way through: projects ticked and a folder added in New coordinator reach Claude Code's own settings
 * file as folders it may open, the coordinator looks after exactly those, and a tick on its setup page is saved and
 * reaches the next start. And with a second computer linked: its projects are ticked in the same menu, in New
 * coordinator and on the setup page, from either computer's window.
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
    if (!(await box.isVisible())) await chat.locator('[data-reply-button]').click();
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

/** One of two computers: its own HOME, data, fake `claude` and projects, its Inbox running. */
async function computer(name: string, projects: string[]) {
  const root = inboxScratch(`plannotator-coordinator-projects-${name.toLowerCase()}-`);
  const [bin, dataDir, home] = [join(root, 'bin'), join(root, 'data'), join(root, 'home')];
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-projects.spec');
  for (const dir of [bin, dataDir, home, configDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300 } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: realpathSync(home), SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const cli = (...args: string[]) => {
    const run = spawnSync(binary, ['inbox', ...args], { env, encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    return run.stdout.trim();
  };
  const url = cli('--background');
  rememberInboxOf(dataDir);
  const base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  for (const project of projects) {
    const at = join(env.HOME, 'code', project);
    mkdirSync(at, { recursive: true });
    spawnSync('/usr/bin/git', ['init', '-q'], { cwd: at, env: { PATH: '/usr/bin:/bin', HOME: home } });
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: `${project} is ready.`, project_path: at, agent_session: `ses-${project}`, agent_host: 'claude-code', subject: `${project} is ready` } } }),
    });
    expect(response.ok, await response.text()).toBe(true);
  }
  return { fake, cli, url, base, dataDir };
}

test("a linked computer's projects are ticked in the same menu, from either computer's window", async ({ browser }) => {
  test.setTimeout(150_000);
  mkdirSync(shots, { recursive: true });
  const macbook = await computer('MacBook', ['harbor', 'website']);
  const studio = await computer('Studio', ['ledger', 'quill-docs']);
  const context = await browser.newContext({ viewport: { width: 1180, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const errors: string[] = [];
  context.on('weberror', (error) => errors.push(error.error().message));
  try {
    studio.cli('link', macbook.cli('link', '--offer'), '--address', macbook.base, '--back', studio.base);
    const page = await context.newPage();
    await page.goto(macbook.url);
    await page.locator('[data-coordinator-new]').first().click();
    const d = page.locator('dialog[data-compose]');
    await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos.');
    await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
    await d.locator('[data-compose-folder]').click();
    const there = d.locator('[data-compose-folder-option]').filter({ hasText: 'ledger' });
    await expect(there).toHaveAttribute('aria-selected', 'false', { timeout: 30_000 });
    await d.locator('[data-compose-folder-all]').click();
    await there.click();
    await expect(there).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: join(shots, '7-linked-new-coordinator.png') });
    await page.keyboard.press('Escape');
    await d.locator('[data-compose-send]').click();
    await expect(d).toHaveCount(0);

    type Saved = { settings?: { looks_after: 'all' | string[]; linked?: { name: string; computer: string }[] } };
    const saved = () => {
      const file = join(macbook.dataDir, 'inbox', 'coordinators.json');
      const settings = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { coordinators: Saved[] }).coordinators[0]?.settings : undefined;
      return settings && [settings.looks_after === 'all' ? 'all' : settings.looks_after.length, (settings.linked ?? []).map((one) => `${one.name} on ${one.computer}`)];
    };
    await expect.poll(saved, { timeout: 30_000 }).toEqual([1, ['ledger on Studio']]);

    // Its setup page here, then the same page in Studio's window: the coordinator's own computer first in both.
    const setup = async (on: typeof page) => {
      await on.locator('section.ib-pane [data-thread-more]').first().click();
      await on.locator('[data-coordinator-item="page"]').click();
      await on.locator('[data-co-projects]').click();
      const ticks = on.locator('.ib-co-ticks');
      await expect(ticks.locator('[data-compose-folder-option]')).toHaveCount(4, { timeout: 30_000 });
      // The coordinator's own computer's two come first, whichever window this is.
      expect((await ticks.locator('[data-compose-folder-option]').allTextContents()).map((text) => /harbor|website/.test(text))).toEqual([true, true, false, false]);
      return (name: string) => ticks.locator('[data-compose-folder-option]').filter({ hasText: name });
    };
    const here = await setup(page);
    await expect(here('ledger')).toHaveAttribute('aria-selected', 'true');
    await here('quill-docs').click();
    await expect.poll(saved).toEqual([1, ['ledger on Studio', 'quill-docs on Studio']]);
    await expect(here('quill-docs')).toHaveAttribute('aria-selected', 'true');
    // The computers' names line up.
    const names = await page.locator('.ib-co-ticks [data-compose-folder-group] b').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().left));
    expect(names).toEqual([names[0], names[0]]);
    await page.mouse.move(1, 1);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, `8-linked-setup-${scheme}.png`) });
    }

    const far = await context.newPage();
    await far.goto(studio.url);
    await far.locator('[data-coordinator-nav]').first().click({ timeout: 30_000 });
    const fromStudio = await setup(far);
    await fromStudio('ledger').click();
    await expect.poll(saved).toEqual([1, ['quill-docs on Studio']]);
    await far.screenshot({ path: join(shots, '9-linked-setup-from-studio.png') });
    expect(errors).toEqual([]);
  } finally {
    macbook.fake.stopAll();
    studio.fake.stopAll();
    await context.close();
  }
});
