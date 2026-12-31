/**
 * The list's new default and Smart groups (packages/inbox/components/ListDefaultIntro.tsx, smartGroups.ts), against a
 * compiled binary with a release version: the shared e2e binary is 0.0.0-dev, which never shows a one-time dialog.
 *  - Every user gets the dialog once: also a browser that kept the old Smart groups, which starts on today's list.
 *    Pointing at a tab shows it in the picture; Use Smart groups holds after a reload; no second dialog anywhere.
 *  - Smart groups: every group under its header on All, Quiet folded; one list on the other tabs; the same in one
 *    project's list and on a phone; Show opens a closed group its news lands in.
 *  - Two linked computers: each draws the other's threads in its groups.
 * With PLANNOTATOR_E2E_PROOF_DIR set, the pictures go to its `list-default` folder.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { SimAgent } from '../../scripts/inbox-sim';

const repo = resolve(__dirname, '../..');
const VERSION = '0.30.0';
const past = '2026-10-01T10:00:00.000Z';
const shots: string | null = process.env.PLANNOTATOR_E2E_PROOF_DIR ? resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR, 'list-default') : null;
const DIALOG = '[data-dialog="list-default"]';
const GROUPS = ['stopped', 'holding', 'waiting', 'new', 'sent', 'quiet'];

let scratch = '';
let binary = '';
let worlds = 0;

function envOf(root: string, name: string) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  for (const dir of ['claude', 'codex', 'xdg-config', 'xdg-data', 'data']) mkdirSync(join(root, dir), { recursive: true });
  return {
    PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_SPACES_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), NO_ANON_PING: '1',
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_MACHINE_NAME: name,
    CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), XDG_CONFIG_HOME: join(root, 'xdg-config'), XDG_DATA_HOME: join(root, 'xdg-data'),
  };
}

/** Every other one-time dialog behind the person. */
const SETTLED = ['star', 'agent_rules', 'thread_pane', 'personal_agents', 'grill_me_tip'];
const config = (shown: boolean) => ({
  ...E2E_LAUNCH_OFF,
  inboxTour: { version: 2, seen_at: past, skipped_at: past },
  inboxNotifications: { dismissed: true },
  inboxAgentNotes: { offered: true, asked: ['claude-code', 'codex', 'opencode', 'pi', 'gemini', 'qwen', 'cursor'] },
  inboxSound: { dialogShownFor: VERSION },
  inboxListIntro: { shownAt: past, version: 2 },
  inboxVoiceIntro: { shownAt: past },
  inboxSnoozeIntro: { shownAt: past },
  inboxReveals: { ...E2E_LAUNCH_OFF.inboxReveals, list_default: shown ? { shownAt: past } : undefined, ...Object.fromEntries(SETTLED.map((id) => [id, { shownAt: past }])) },
});

interface World {
  url: string;
  root: string;
  env: Record<string, string>;
  ids: Record<string, string>;
}
function world(mode: 'main' | 'other', { shown, name = 'Studio' }: { shown: boolean; name?: string }): World {
  const root = join(scratch, `w${++worlds}`);
  const env = envOf(root, name);
  const seeded = spawnSync('bun', [join(repo, 'tests/e2e/inbox-list-default-seed.ts'), join(root, 'data'), join(root, 'src'), mode], { cwd: repo, encoding: 'utf8', env, timeout: 60_000 });
  expect(seeded.status, seeded.stderr + seeded.stdout).toBe(0);
  writeFileSync(join(root, 'data', 'update-state.json'), JSON.stringify({ inboxVersion: VERSION }));
  writeFileSync(join(root, 'data', 'config.json'), JSON.stringify(config(shown)));
  mkdirSync(join(root, 'data', 'inbox'), { recursive: true });
  writeFileSync(join(root, 'data', 'inbox', 'turned-on'), '{"on":true,"by":"command"}\n');
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(join(root, 'data'));
  const url = started.stdout.trim();
  expect(new URL(url).port).not.toBe('59812');
  return { url, root, env, ids: JSON.parse(seeded.stdout.trim().split('\n').at(-1)!) as Record<string, string> };
}

async function open(browser: Browser, url: string, { phone = false, view, dark = false }: { phone?: boolean; view?: string; dark?: boolean } = {}): Promise<Page> {
  const local = Math.min(14, 16 - new Date().getUTCHours());
  const context = await browser.newContext({
    ...(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : { viewport: { width: 1900, height: 1000 }, deviceScaleFactor: shots ? 2 : 1 }),
    colorScheme: dark ? 'dark' : 'light',
    timezoneId: local >= 0 ? `Etc/GMT-${local}` : `Etc/GMT+${-local}`,
  });
  const cookies = [{ name: 'plannotator-inbox-sidebar-open', value: 'false' }, ...(view ? [{ name: 'plannotator-inbox-list-view', value: view }] : [])];
  await context.addCookies(cookies.map((cookie) => ({ ...cookie, url: new URL(url).origin })));
  await context.clock.install();
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 30_000 });
  return page;
}

async function dialogOpens(page: Page) {
  await page.clock.fastForward(16_000);
  await expect
    .poll(async () => {
      await page.clock.fastForward(1_000);
      return page.locator(DIALOG).count();
    }, { timeout: 40_000 })
    .toBe(1);
}

const flat = (page: Page) => page.locator('.ib-lbody [data-flat-list]');
const groups = (page: Page) => page.locator('.ib-lbody .ib-group[role="group"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-section-id')));
const group = (page: Page, id: string) => page.locator(`.ib-lbody .ib-group[data-section-id="${id}"]`);
async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-stale-page]')) el.style.display = 'none';
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

test.describe.configure({ mode: 'serial', timeout: 240_000 });

test.beforeAll(() => {
  test.setTimeout(300_000);
  expect(existsSync(join(repo, 'apps/hook/dist/inbox.html')), 'build the apps first (bun run --cwd apps/review build && bun run build:hook)').toBe(true);
  if (shots) mkdirSync(shots, { recursive: true });
  scratch = inboxScratch('plannotator-list-default-');
  binary = join(scratch, 'bin', 'plannotator');
  const built = spawnSync('bun', ['build', 'apps/hook/server/index.ts', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', '--no-compile-autoload-tsconfig', '--no-compile-autoload-package-json', '--define', `__CLI_VERSION__="${VERSION}"`, '--outfile', binary], { cwd: repo, encoding: 'utf8', timeout: 180_000 });
  expect(built.status, built.stderr).toBe(0);
});
test.afterAll(async () => {
  await removeInboxScratch();
});

test('everyone gets the dialog once, on the new default; a tab shows in the picture; Use Smart groups holds', async ({ browser }) => {
  const w = world('main', { shown: false });
  // This browser picked Smart groups before they were taken away.
  const page = await open(browser, w.url, { view: 'grouped' });
  await expect(flat(page)).toBeVisible();
  await dialogOpens(page);
  await page.mouse.move(1500, 60);
  // The picture goes through the tabs once, then rests on All.
  await page.clock.runFor(12_000);
  await expect(page.locator(`${DIALOG} [data-list-default-picture="all"] [data-thread-id]`).first()).toBeVisible();
  await shot(page, 'dialog');
  for (const key of ['priority', 'recent', 'notSeen', 'done']) {
    await page.locator(`${DIALOG} [data-list-default-tab="${key}"]`).hover();
    await expect(page.locator(`${DIALOG} [data-list-default-picture="${key}"]`)).toBeVisible();
    await shot(page, `dialog-${key}`);
  }
  await expect(page.locator(`${DIALOG} [data-list-default="main"]`)).toHaveText('Keep Simple list');
  await page.locator(`${DIALOG} [data-list-default-pick="smart"]`).click();
  await expect(page.locator(`${DIALOG} [data-list-default="main"]`)).toHaveText('Use Smart groups');
  await shot(page, 'dialog-smart-picked');
  await page.locator(`${DIALOG} [data-list-default="main"]`).click();
  await expect(page.locator(DIALOG)).toHaveCount(0);
  await expect(flat(page)).toHaveCount(0);
  expect((await groups(page)).slice(0, 6)).toEqual(GROUPS);
  await page.reload();
  await expect(group(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await page.context().close();
  // Another browser of the same Inbox: today's list, and no second dialog.
  const other = await open(browser, w.url);
  await expect(flat(other)).toBeVisible();
  for (let i = 0; i < 12; i++) {
    await other.clock.fastForward(5_000);
    await other.waitForTimeout(150);
  }
  await expect(other.locator(DIALOG)).toHaveCount(0);
  await other.context().close();
});

test('the dialog in dark, and on a phone, where Keep Simple list keeps it', async ({ browser }) => {
  const dark = await open(browser, world('main', { shown: false }).url, { dark: true });
  await dialogOpens(dark);
  await dark.mouse.move(1500, 60);
  await dark.clock.runFor(12_000);
  await shot(dark, 'dialog-dark');
  await dark.keyboard.press('Escape');
  await expect(dark.locator(DIALOG)).toHaveCount(0);
  await expect(flat(dark)).toBeVisible();
  await dark.context().close();

  const phone = await open(browser, world('main', { shown: false }).url, { phone: true });
  await dialogOpens(phone);
  await phone.clock.runFor(12_000);
  await shot(phone, 'dialog-phone');
  const box = (await phone.locator(DIALOG).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y).toBeGreaterThanOrEqual(0);
  await phone.locator(`${DIALOG} [data-list-default-tab="notSeen"]`).tap();
  await expect(phone.locator(`${DIALOG} [data-list-default-picture="notSeen"]`)).toBeVisible();
  await phone.locator(`${DIALOG} [data-list-default="main"]`).tap();
  await expect(phone.locator(DIALOG)).toHaveCount(0);
  await expect(flat(phone)).toBeVisible();
  await phone.context().close();
});

test('Smart groups: from the menu, on All only, in one project, beside a thread, on a phone; Show opens a closed group', async ({ browser }) => {
  const w = world('main', { shown: true });
  const page = await open(browser, w.url);
  await page.mouse.move(1500, 990);
  await shot(page, 'simple-list');
  await page.locator('.ib-listcol [data-tidy-menu]').click();
  await page.locator('[data-list-view="smart"]').click();
  await expect(page.locator('[data-list-view="smart"]')).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'smart-groups-menu');
  await page.keyboard.press('Escape');
  await page.mouse.move(1500, 990);
  await expect(flat(page)).toHaveCount(0);
  expect((await groups(page)).slice(0, 6)).toEqual(GROUPS);
  await expect(group(page, 'stopped').locator('[data-thread-id]')).toHaveCount(2);
  await expect(group(page, 'quiet').locator('.ib-band')).toHaveAttribute('aria-expanded', 'false');
  await expect(group(page, 'quiet').locator('[data-thread-id]')).toHaveCount(0);
  await shot(page, 'smart-groups');

  await page.locator('[data-view-switch-to="notSeen"]').click();
  await expect(flat(page)).toBeVisible();
  await page.locator('[data-view-switch-new]').click();
  await expect(flat(page)).toHaveCount(0);

  // New closes; the next message in it waits behind the line, and Show opens the group again.
  await group(page, 'new').locator('.ib-band').click();
  await expect(group(page, 'new').locator('[data-thread-id]')).toHaveCount(0);
  const agent = await SimAgent.connect({ binary, env: w.env, name: 'Codex', host: 'codex' });
  await agent.send({ project_path: join(w.root, 'src', 'storefront'), subject: 'Size guide in centimetres', body: 'Every size has centimetres now.' });
  await agent.close();
  const show = page.locator('[data-inbox-notice]');
  await expect(show).toBeVisible({ timeout: 20_000 });
  await show.focus();
  await page.keyboard.press('Enter');
  await expect(group(page, 'new').locator('.ib-band')).toHaveAttribute('aria-expanded', 'true');
  await expect(group(page, 'new').getByText('Size guide in centimetres').first()).toBeVisible();
  await expect(page.locator('.ib-lbody :focus')).toContainText('Size guide in centimetres');

  await page.locator(`.ib-lbody [data-thread-id="${w.ids['Loyalty points at checkout']}"]`).first().click();
  await expect(page.locator('.ib-pbody')).toBeVisible();
  await page.mouse.move(1500, 990);
  await shot(page, 'smart-groups-thread-open');
  await page.context().close();

  const listed = (await (await fetch(`${new URL(w.url).origin}/api/inbox/threads`)).json()) as { sections: { threads: { project: { id: string; name: string } }[] }[] };
  const help = listed.sections.flatMap((section) => section.threads).find((row) => row.project.name === 'help-center')!.project.id;
  const one = await open(browser, `${w.url.replace(/\/$/, '')}/#project=${help}`, { view: 'smart' });
  await expect(group(one, 'quiet')).toBeVisible();
  await expect(flat(one)).toHaveCount(0);
  await one.mouse.move(1500, 990);
  await shot(one, 'smart-groups-project');
  await one.context().close();

  const phone = await open(browser, w.url, { view: 'smart', phone: true });
  expect((await groups(phone)).slice(0, 6)).toEqual(GROUPS);
  await shot(phone, 'smart-groups-phone');
  await phone.context().close();
});

test("two linked computers: each draws the other's threads in its groups", async ({ browser }) => {
  const studio = world('main', { shown: true });
  const mac = world('other', { shown: true, name: 'MacBook' });
  const cli = (w: World, ...args: string[]) => spawnSync(binary, ['inbox', ...args], { env: w.env, encoding: 'utf8', timeout: 60_000 });
  const base = (w: World) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(w.root, 'data', 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const offered = cli(studio, 'link', '--offer');
  expect(offered.status, offered.stderr).toBe(0);
  const linked = cli(mac, 'link', offered.stdout.trim(), '--address', base(studio), '--back', base(mac));
  expect(linked.status, linked.stderr).toBe(0);
  for (const [here, own, far] of [
    [mac, 'Warehouse map: which floor first', 'Photos for the winter page'],
    [studio, 'Photos for the winter page', 'Warehouse map: which floor first'],
  ] as const) {
    const page = await open(browser, here.url, { view: 'smart' });
    for (const subject of [own, far]) await expect(group(page, 'waiting').getByText(subject).first()).toBeVisible({ timeout: 60_000 });
    await expect(flat(page)).toHaveCount(0);
    if (here === mac) await shot(page, 'smart-groups-linked');
    await page.context().close();
  }
});
