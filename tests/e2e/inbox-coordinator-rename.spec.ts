/**
 * A coordinator's name, given by the person from its chat's "…" menu (the person, 2026-12-14: "I also need the ability
 * to rename coordinators … the placeholder for the box should say Message <whatever the coordinator name is>").
 * RENAME_SHOTS=<dir> also writes pictures.
 */
import { expect, test, devices, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.RENAME_SHOTS ? resolve(process.env.RENAME_SHOTS) : null;

test.afterAll(async () => removeInboxScratch());

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('the person renames a coordinator from its chat: the header, the sidebar and the reply box say its new name at once and after a reload', async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-rename-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-rename.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 200, body: "On it. I'll tell you here when something needs you." } });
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
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: harbor, env: { PATH: '/usr/bin:/bin', HOME: home } });
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor, body: 'harbor is ready.', agent_session: 'ses-harbor-seed', agent_host: 'claude-code' } } }),
  });

  const desk = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(started.stdout.trim());
  await page.locator('[data-coordinator-new]').first().click();
  const compose = page.locator('dialog[data-compose]');
  await compose.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos. Keep me posted here.');
  await compose.getByRole('textbox', { name: 'Thread name' }).fill('Coordinator (Claude Code)');
  await compose.locator('[data-compose-send]').click();
  await expect(compose).toHaveCount(0);
  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  await expect(pane.locator('article[data-author="agent"]').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const head = pane.locator('[data-co-head]');
  const navRow = page.locator('[data-coordinator-nav]').first();
  const box = pane.locator('.ib-rbox').getByRole('textbox');
  /** The reply box's placeholder: the box opened first when it is closed (its Reply button). */
  const placeholder = async () => {
    const reply = pane.locator('[data-reply-button]');
    if (await reply.isVisible()) await reply.click();
    await expect(box).toBeVisible();
    return box.getAttribute('placeholder');
  };
  await expect(head).toContainText('Coordinator (Claude Code)');
  expect(await placeholder()).toBe('Message Coordinator (Claude Code)');
  await page.keyboard.press('Escape');
  await shoot(page, 'desktop-chat');

  // The chat's "…" says it names the coordinator; the name shows in the header, the sidebar and the reply box at once.
  await pane.locator('[data-thread-more]').first().click();
  await shoot(page, 'desktop-menu');
  await page.getByRole('menuitem', { name: 'Rename coordinator…' }).click();
  const field = pane.getByRole('textbox', { name: 'Thread name' });
  await expect(field).toBeFocused();
  await field.fill('Release desk');
  await field.press('Enter');
  await expect(head).toContainText('Release desk');
  await expect(navRow).toContainText('Release desk');
  await expect.poll(placeholder).toBe('Message Release desk');
  await shoot(page, 'desktop-after');

  // Kept: after a reload, the same name.
  await page.reload();
  await expect(head).toContainText('Release desk', { timeout: 30_000 });
  await expect(navRow).toContainText('Release desk');
  await expect.poll(placeholder).toBe('Message Release desk');

  if (shots) {
    const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
    const phoneCtx = await browser.newContext({ ...iphone, colorScheme: 'light' });
    const phone = await phoneCtx.newPage();
    await phone.goto(page.url());
    await expect(phone.locator('section.ib-pane[data-co-chat] [data-co-head]').first()).toContainText('Release desk', { timeout: 30_000 });
    await shoot(phone, 'phone-chat');
    await phoneCtx.close();
  }
  expect(errors).toEqual([]);
  await desk.close();
});
