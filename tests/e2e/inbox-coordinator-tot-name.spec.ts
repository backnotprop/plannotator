/**
 * A coordinator's Tot and name, picked by the person from its chat's "…" menu (the person, 2026-12-14: "Yes, add it" to
 * a Tot picker; "I also need the ability to rename coordinators … the placeholder for the box should say Message
 * <whatever the coordinator name is>"). TOT_SHOTS=<dir> also writes pictures.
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
const shots = process.env.TOT_SHOTS ? resolve(process.env.TOT_SHOTS) : null;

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

test('the person renames a coordinator and picks its Tot from its chat, and both show everywhere at once and after a reload', async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-tot-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-tot-name.spec');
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
  await expect(head).toContainText('Coordinator (Claude Code)');
  await expect(pane.locator('[data-reply-button]')).toContainText('Message Coordinator (Claude Code)');
  const headTot = () => head.locator('img.ib-co-totman').getAttribute('src');
  const navTot = () => navRow.locator('img.ib-co-totman').first().getAttribute('src');
  const ownTot = await headTot();
  expect(ownTot).toBeTruthy();
  await shoot(page, 'desktop-chat');

  // Rename: the chat's "…" says it names the coordinator; the name shows in the header, the sidebar and the reply box at once.
  await pane.locator('[data-thread-more]').first().click();
  await expect(page.getByRole('menuitem', { name: 'Change Tot…' })).toBeVisible();
  await shoot(page, 'desktop-menu');
  await page.getByRole('menuitem', { name: 'Rename coordinator…' }).click();
  const field = pane.getByRole('textbox', { name: 'Thread name' });
  await expect(field).toBeFocused();
  await field.fill('Release desk');
  await field.press('Enter');
  await expect(head).toContainText('Release desk');
  await expect(navRow).toContainText('Release desk');
  await expect(pane.locator('[data-reply-button]')).toContainText('Message Release desk');
  // The agent behind it still shows on its messages as itself.
  await expect(pane.locator('article[data-author="agent"]').first()).toBeVisible();

  // The Tot picker: every Tot of the crew, each moving, the one it wears now checked.
  await pane.locator('[data-thread-more]').first().click();
  await page.getByRole('menuitem', { name: 'Change Tot…' }).click();
  const picker = page.locator('dialog[data-dialog="coordinator-tot-picker"]');
  await expect(picker).toBeVisible();
  const choices = picker.getByRole('radio');
  await expect(choices).toHaveCount(12);
  await expect(picker.locator('[data-tot-choice] .am[data-co-moving]')).toHaveCount(12);
  await expect(picker.locator('[data-tot-choice] .am-plain > img.ib-co-totman')).toHaveCount(12);
  await expect(picker.getByRole('radio', { checked: true })).toHaveCount(1);
  expect(await picker.getByRole('radio', { checked: true }).locator('img.ib-co-totman').getAttribute('src')).toBe(ownTot);
  await shoot(page, 'desktop-picker');
  const next = (await picker.getByRole('radio', { checked: false }).first().getAttribute('data-tot-choice'))!;
  // The pictures are inlined (data: addresses): the Tot shown is told by its picture, not a file name.
  const nextSrc = (await picker.locator(`[data-tot-choice="${next}"] img.ib-co-totman`).getAttribute('src'))!;
  expect(nextSrc).not.toBe(ownTot);
  await picker.locator(`[data-tot-choice="${next}"]`).click();
  await expect(picker).toHaveCount(0);
  await expect.poll(headTot).toBe(nextSrc);
  await expect.poll(navTot).toBe(nextSrc);
  await shoot(page, 'desktop-after');

  // Kept on the coordinator: after a reload, the same name and Tot.
  await page.reload();
  await expect(head).toContainText('Release desk', { timeout: 30_000 });
  await expect.poll(headTot).toBe(nextSrc);
  await expect.poll(navTot).toBe(nextSrc);
  const saved = JSON.parse(readFileSync(join(dataDir, 'inbox', 'coordinators.json'), 'utf8')) as { coordinators: { totman?: string }[] };
  expect(saved.coordinators[0]!.totman).toBe(next);

  if (shots) {
    const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
    const phoneCtx = await browser.newContext({ ...iphone, colorScheme: 'light' });
    const phone = await phoneCtx.newPage();
    await phone.goto(page.url());
    await expect(phone.locator('section.ib-pane[data-co-chat] [data-co-head]').first()).toContainText('Release desk', { timeout: 30_000 });
    await shoot(phone, 'phone-chat');
    await phone.locator('section.ib-pane[data-co-chat] [data-thread-more]').first().click();
    await phone.getByRole('menuitem', { name: 'Change Tot…' }).click();
    await expect(phone.locator('dialog[data-dialog="coordinator-tot-picker"]')).toBeVisible();
    await shoot(phone, 'phone-picker');
    await phoneCtx.close();
  }
  expect(errors).toEqual([]);
  await desk.close();
});
