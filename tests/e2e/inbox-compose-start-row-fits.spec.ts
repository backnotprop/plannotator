/**
 * New message's To line fits its dialog when a new session starts in a long-named project with Swarm on: the agent's
 * name, Add an agent, the Swarm badge, "in", the folder and the model button all stay inside the dialog, and the
 * folder's name is what gives way.
 *
 * The compiled binary under a temp HOME and PLANNOTATOR_DATA_DIR, with the fake `claude` on its own PATH. Build the
 * binary first (see inbox.spec.ts). COMPOSE_START_ROW_SHOTS: where to write PNGs (none when unset).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.COMPOSE_START_ROW_SHOTS ? resolve(process.env.COMPOSE_START_ROW_SHOTS) : null;
const PROJECT = 'northwind-reconciliation-ledger-service';

let url = '';
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-compose-start-row-e2e-');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [home, bin, dataDir]) mkdirSync(dir, { recursive: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  markTourDecided(dataDir);
  const configFile = join(dataDir, 'config.json');
  const config = existsSync(configFile) ? (JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(configFile, JSON.stringify({ ...config, experimental: { swarm: true }, inboxLaunch: { enabled: true } }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  await fetch(`http://127.0.0.1:${port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });

  const project = join(home, 'src', 'acme-financial-platform', PROJECT);
  mkdirSync(project, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: project, env: { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'The ledger closes again.', project_path: realpathSync(project), agent_session: 'ses-ledger', agent_host: 'claude-code' } } }),
  });
  expect(response.status).toBe(200);
  await response.text();

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  page = await context.newPage();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

for (const width of [1440, 900]) {
  test(`at ${width} px, a new session's To line in a long-named project with Swarm on stays inside the dialog`, async () => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url);
    await page.locator('.ib-side [data-open-compose]').click();
    const dialog = page.locator('dialog[data-compose]');
    await dialog.locator('[data-compose-to]').click();
    await dialog.locator('[data-compose-start="claude-code"]').click();
    await expect(dialog.locator('[data-compose-folder]')).toContainText(PROJECT);
    await expect(dialog.locator('[data-compose-choice]')).toHaveText('Default model');
    await expect(dialog.locator('[data-swarm-badge]')).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Message' }).blur();
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForTimeout(2500);
      await dialog.getByRole('textbox', { name: 'Message' }).click();
      await dialog.getByRole('textbox', { name: 'Message' }).blur();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, `start-row-${width}.png`), clip: await dialog.boundingBox().then((b) => ({ x: b!.x - 16, y: b!.y - 16, width: b!.width + 140, height: 140 })) });
    }
    const fit = await dialog.evaluate((el) => {
      const row = el.querySelector('.ib-cp-to')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const model = el.querySelector('[data-compose-choice]')!.getBoundingClientRect();
      const folder = el.querySelector('[data-compose-folder]')!.getBoundingClientRect();
      return { rowHeight: row.height, modelRight: model.right, folderRight: folder.right, rowRight: row.right, boxRight: box.right };
    });
    expect(fit.modelRight).toBeLessThanOrEqual(fit.rowRight);
    expect(fit.rowRight).toBeLessThanOrEqual(fit.boxRight);
    expect(fit.folderRight).toBeLessThanOrEqual(fit.modelRight);
    expect(fit.rowHeight).toBeLessThan(60);
  });
}
