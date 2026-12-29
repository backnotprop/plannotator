/**
 * Settings → Accounts and the Accounts page with linked machines (approval
 * "accounts-page", read-only), in a real browser against real Inboxes linked
 * through the real CLI pairing on loopback, each its own scratch HOME and
 * PLANNOTATOR_DATA_DIR. PLANNOTATOR_TEST_SANDBOX lets a loopback address stand
 * in for the tailnet and empties the agent PATH, so PLANNOTATOR_TEST_CLAUDE_DIR
 * names each Inbox's own fake `claude`'s folder (tests/helpers/fake-claude-usage.ts),
 * or an empty one. No real Claude Code or login can be reached.
 *
 * Studio's window shows Mini (at 92%), Build VM (no `claude`) and Laptop (which
 * this spec puts to sleep). With PLANNOTATOR_E2E_OLDER_BINARY naming a build
 * from before the door had `accounts`, Older runs it and its door really does
 * refuse. Without one (CI), Older runs this build, the window gets the answer
 * such a door leads to, and a stand-in door covers that answer's first half in
 * packages/server/inbox-accounts.test.ts.
 *
 * What only a browser can show: one block per machine on a real page, the
 * "Most room" hover from real far answers, nothing above a
 * slow machine moving when it answers, and a linked machine's accounts on the
 * Accounts page, inside a phone's window too. The rules are
 * packages/inbox/accountsSection.test.tsx; the refusals are
 * packages/server/inbox-accounts.test.ts.
 *
 * PNGs, light and dark, land in .local/proof/inbox-accounts-step3/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_ACCOUNT_SWITCHING } from '../../packages/core/inbox-types';
import { writeAccountFolders, writeFakeClaude, type FakeClaudeAnswer } from '../helpers/fake-claude-usage';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY;
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-step3');
const CLOSED = 'http://127.0.0.1:9';

const limit = (pct: number) => ({ pct, resetsAt: '2099-11-05T12:00:00+00:00' });
const reading = (fiveHour: number, sevenDay: number, opus?: number): FakeClaudeAnswer => ({ signedIn: { fiveHour: limit(fiveHour), sevenDay: limit(sevenDay), opus: opus === undefined ? null : limit(opus) } });

/** A machine's accounts: Main, the one in use, then the ones Add left there, numbered 2 on. */
interface Accounts {
  main: FakeClaudeAnswer;
  added?: { id: string; name: string; answer: FakeClaudeAnswer }[];
}

const STUDIO: Accounts = { main: reading(41, 67, 33), added: [{ id: 'personal', name: 'personal', answer: reading(12, 58) }] };
const MINI: Accounts = {
  main: reading(92, 58),
  added: [
    { id: 'work', name: 'work', answer: reading(18, 31) },
    { id: 'team', name: 'team', answer: reading(12, 22) },
  ],
};
const LAPTOP: Accounts = { main: reading(30, 50), added: [{ id: 'side', name: 'side', answer: reading(5, 9) }] };
/** Calm, so that when Older runs this build its figures raise nothing. */
const OLDER: Accounts = { main: reading(10, 20) };

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  bin: string;
  env: Record<string, string>;
  binary: string;
  id: string;
  url: string;
}

let studio: Machine;
let mini: Machine;
let buildVm: Machine;
let laptop: Machine;
let oldOne: Machine;

function machine(name: string, accounts: Accounts | null, from = binary): Machine {
  const root = inboxScratch(`plannotator-inbox-accounts-machines-${name.toLowerCase().replaceAll(' ', '-')}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  if (accounts) {
    const added = accounts.added ?? [];
    writeAccountFolders(dataDir, added.map(({ id, name }) => ({ id, name })));
    writeFakeClaude(bin, { main: accounts.main, ...Object.fromEntries(added.map(({ id, answer }) => [id, answer])) });
  }
  markTourDecided(dataDir);
  const env = {
    PATH: bin,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_CLAUDE_DIR: bin,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: CLOSED,
    PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
  };
  const m: Machine = { name, root, dataDir, bin, env, binary: from, id: '', url: '' };
  const started = cli(m, '--background');
  rememberInboxOf(dataDir);
  expect(started.status, started.err).toBe(0);
  m.url = started.out.trim();
  return m;
}

function cli(m: Machine, ...args: string[]) {
  const run = spawnSync(m.binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
}

/** What Claude Code keeps beside a login: whose it is (stand-ins). Main's is in the sandbox's agent home. */
function signedInAs(dir: string, account: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: `acct-${account}`, organizationUuid: 'org', emailAddress: `${account}@fake.test` } }));
}

const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;

const machines = async (m: Machine) => ((await (await fetch(`${base(m)}/api/inbox/machines`)).json()) as { machines: { id: string; name: string; self: boolean; state: string }[] }).machines;

/** Link `from` to `to` as the person does on the command line, and wait for its line. */
async function link(from: Machine, to: Machine) {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
  await expect.poll(async () => (await machines(from)).find((m) => m.name === to.name)?.state).toBe('online');
  to.id = (await machines(from)).find((m) => m.name === to.name)!.id;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  studio = machine('Studio', STUDIO);
  mini = machine('Mini', MINI);
  buildVm = machine('Build VM', null);
  laptop = machine('Laptop', LAPTOP);
  oldOne = machine('Older', OLDER, older ?? binary);
  for (const other of [mini, buildVm, laptop, oldOne]) await link(studio, other);
  // Studio's "personal" is the login Mini's Main is signed in to, and Laptop's Main is another one.
  signedInAs(join(studio.dataDir, 'accounts', 'claude', 'personal'), 'shared');
  signedInAs(join(mini.dataDir, 'agents-home'), 'shared');
  signedInAs(join(laptop.dataDir, 'agents-home'), 'laptop-only');
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const rowOf = (page: Page, name: string) => page.locator(`[data-accounts-machine="${name}"]`);
/** The name of the account a machine's list shows in use. */
const inUseOf = (page: Page, name: string) => rowOf(page, name).locator('[data-in-use] .ib-acct-name');
/** What a machine's block says when it has no list. */
const quietOf = (page: Page, name: string) => rowOf(page, name).locator('[data-machine-state]');
const namesOf = (page: Page, name: string) => rowOf(page, name).locator('.ib-acct-name');
const accountsRow = (page: Page) => page.locator('[data-accounts-nav]');
/** Every machine's own list, in its own order: in use first, then the most room. */
async function expectEveryRow(page: Page) {
  await expect(namesOf(page, 'Studio')).toHaveText(['Main', 'personal']);
  await expect(namesOf(page, 'Mini')).toHaveText(['Main', 'team', 'work']);
  await expect(namesOf(page, 'Laptop')).toHaveCount(2);
}
/** Where each of a machine's rows sits now. */
const rowTops = (page: Page, name: string) => rowOf(page, name).locator('.ib-acct-r').evaluateAll((rows) => rows.map((row) => ({ name: row.querySelector('.ib-acct-name')?.textContent, top: row.getBoundingClientRect().top })));

async function shot(page: Page, name: string) {
  // Off the left edge's 20 px strip, which slides the sidebar in over the page.
  await page.mouse.move(40, 0);
  for (const colors of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: colors, reducedMotion: 'reduce' });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(proofDir, `${name}-${colors}.png`) });
  }
}

const desktop = async (browser: Browser): Promise<{ context: BrowserContext; page: Page; errors: string[] }> => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1040 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return { context, page, errors };
};
const phone = async (browser: Browser) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return { context, page };
};

test('Settings: one block per machine, this one first, each with its own list', async ({ browser }) => {
  test.setTimeout(120_000);
  const { context, page, errors } = await desktop(browser);
  await page.goto(`${studio.url}#settings/accounts`);
  await expect(inUseOf(page, 'Studio')).toHaveText('Main');
  await expect(inUseOf(page, 'Mini')).toHaveText('Main');
  await expectEveryRow(page);
  const blocks = await page.locator('[data-accounts-machine]').evaluateAll((els) => els.map((el) => el.getAttribute('data-accounts-machine')));
  expect(blocks[0]).toBe('Studio');
  expect([...blocks].sort()).toEqual(['Build VM', 'Laptop', 'Mini', 'Older', 'Studio']);
  // Build VM has no Claude Code: its own block says so.
  await expect(rowOf(page, 'Build VM').locator('[data-accounts-missing]')).toContainText('Build VM');
  await expect(rowOf(page, 'Build VM').locator('[data-accounts-missing]')).not.toContainText('claude-swap');
  // Mini at 92% points at the most room on Mini.
  // "Most room" is in the hover only: the row's face (name and notes, which a row without notes leaves out) never says it.
  await expect(rowOf(page, 'Mini').locator('.ib-acct-r').filter({ has: page.locator('.ib-acct-name', { hasText: /^team$/ }) }).locator('.ib-acct-n')).not.toContainText(/most room/i);
  await expect(rowOf(page, 'Mini').locator('.ib-acct-r').filter({ has: page.locator('.ib-acct-name', { hasText: /^team$/ }) })).toHaveAttribute('title', /Most room/);
  await expect(rowOf(page, 'Mini').locator('[data-in-use] [data-l="hot"]')).toHaveCount(1);
  // This machine's other rows are the switch while switching is on; a linked machine's rows are not, in this build.
  await expect(rowOf(page, 'Studio').locator('button[data-account]')).toHaveCount(INBOX_ACCOUNT_SWITCHING ? 1 : 0);
  await expect(rowOf(page, 'Mini').locator('button[data-account]')).toHaveCount(0);

  // The usage lines up down the page, every machine's rows in one column.
  const left = await page.locator('[data-account-use="bars"]').evaluateAll((els) => [...new Set(els.map((el) => Math.round(el.getBoundingClientRect().left)))]);
  expect(left).toHaveLength(1);
  await shot(page, 'desktop-settings');
  expect(errors).toEqual([]);
  await context.close();
});

test('a login in use on a linked machine says so on both machines, and nothing from the login's own file crosses', async ({ browser }) => {
  test.setTimeout(120_000);
  const noteOf = (page: Page, machineName: string, account: RegExp) => rowOf(page, machineName).locator('.ib-acct-r').filter({ has: page.locator('.ib-acct-name', { hasText: account }) }).locator('.ib-acct-on');
  const { context, page } = await desktop(browser);
  await page.goto(`${studio.url}#settings/accounts`);
  await expectEveryRow(page);
  await expect(noteOf(page, 'Studio', /^personal$/)).toHaveText('on Mini');
  await expect(page.locator('.ib-acct-on')).toHaveCount(1);
  await shot(page, 'desktop-shared-login');
  await page.goto('about:blank');
  await page.goto(`${mini.url}#settings/accounts`);
  await expect(noteOf(page, 'Studio', /^personal$/)).toHaveText('on Mini');
  await context.close();
  expect(await (await fetch(`${base(studio)}/api/inbox/accounts/${mini.id}`)).text()).not.toMatch(/acct-|fake\.test/);
});

test('the Accounts page shows Mini\'s accounts beside this machine\'s, Mini at 92% in amber; the sidebar icon shows 92% and its panel lists Mini\'s account', async ({ browser }) => {
  test.setTimeout(120_000);
  const { context, page, errors } = await desktop(browser);
  await page.goto(studio.url);
  await expect(accountsRow(page)).toHaveAttribute('data-usage-pct', '92');
  await expect(accountsRow(page)).toHaveAttribute('data-high', '');
  await accountsRow(page).hover();
  const panel = page.locator('[data-usage-panel]');
  await expect(panel.locator('[data-usage-account]').filter({ hasText: 'on Mini' }).locator('[data-hot]')).toHaveCount(1);
  await page.screenshot({ path: join(proofDir, 'desktop-usage-panel-linked.png') });
  await accountsRow(page).click();
  await expect(page).toHaveURL(/#accounts$/);
  const onMini = page.locator('[data-accounts-page] [data-ov-row]').filter({ hasText: 'Mini' });
  await expect(onMini.first()).toBeVisible();
  await expect(onMini.locator('[data-high]')).toHaveCount(1);
  await shot(page, 'desktop-accounts-page');
  expect(errors).toEqual([]);
  await context.close();
});

test('a slow machine holds up nothing, and moves nothing above it when it answers', async ({ browser }) => {
  test.setTimeout(120_000);
  const { context, page } = await desktop(browser);
  let letGo = () => {};
  const held = new Promise<void>((go) => {
    letGo = go;
  });
  await page.route(`**/api/inbox/accounts/${mini.id}*`, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${studio.url}#settings/accounts`);
  await expect(inUseOf(page, 'Studio')).toHaveText('Main');
  await expect(namesOf(page, 'Laptop')).toHaveCount(2);
  await expect(page.locator('[data-accounts-refresh]')).toBeEnabled();
  await expect(rowOf(page, 'Mini').locator('[data-accounts-wait]')).toHaveText('Reading accounts…');
  const rows = await rowTops(page, 'Studio');
  await shot(page, 'desktop-slow-machine');
  letGo();
  await expect(inUseOf(page, 'Mini')).toHaveText('Main');
  // The blocks above it stay put; its own block grows where it is.
  expect(await rowTops(page, 'Studio')).toEqual(rows);
  await context.close();
});

test('phone 390: the same machines in Settings and on the Accounts page, inside the window', async ({ browser }) => {
  test.setTimeout(120_000);
  const { context, page } = await phone(browser);
  await page.goto(`${studio.url}#settings/accounts`);
  await expect(inUseOf(page, 'Mini')).toHaveText('Main');
  await expectEveryRow(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // A phone row is a tap target, with no hover word.
  for (const height of await page.locator('.ib-acct-r').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))) expect(height).toBeGreaterThanOrEqual(44);
  await shot(page, 'phone-390-settings');

  await page.goto('about:blank');
  await page.goto(`${studio.url}#accounts`);
  await expect(page.locator('[data-accounts-page] [data-ov-row]').filter({ hasText: 'Mini' }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'phone-390-accounts-page');
  await context.close();
});

test('an older Plannotator on the far side stays quiet: its row asks for an update, and everything else reads', async ({ browser }) => {
  test.setTimeout(120_000);
  // Without a real older build the window gets what its door's refusal becomes.
  const answerAsOlder = async (page: Page) => {
    if (!older) await page.route(`**/api/inbox/accounts/${oldOne.id}*`, (route) => route.fulfill({ json: { state: 'needs_update' } }));
  };
  if (older) expect(await (await fetch(`${base(studio)}/api/inbox/accounts/${oldOne.id}`)).json()).toEqual({ state: 'needs_update' });
  // A real older build still links, and its threads still show: only usage waits. Without one, this build is linked, so there is nothing to prove.
  if (older) expect((await machines(studio)).find((m) => m.name === 'Older')?.state).toBe('online');
  const { context, page, errors } = await desktop(browser);
  await answerAsOlder(page);
  await page.goto(`${studio.url}#settings/accounts`);
  await expect(quietOf(page, 'Older')).toHaveText('Update Plannotator');
  await expect(inUseOf(page, 'Mini')).toHaveText('Main');
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  await shot(page, 'desktop-older-far-side');
  expect(errors).toEqual([]);
  await context.close();

  const small = await phone(browser);
  await answerAsOlder(small.page);
  await small.page.goto(`${studio.url}#settings/accounts`);
  await expect(quietOf(small.page, 'Older')).toHaveText('Update Plannotator');
  await shot(small.page, 'phone-390-older-far-side');
  await small.context.close();
});

test('a machine that goes to sleep reads as asleep, at once, with no error, and this machine\'s figures are all there', async ({ browser }) => {
  test.setTimeout(120_000);
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(async () => (await machines(studio)).find((m) => m.name === 'Laptop')?.state, { timeout: 30_000 }).toBe('offline');
  const started = Date.now();
  const far = await (await fetch(`${base(studio)}/api/inbox/accounts/${laptop.id}`)).json();
  expect(far).toEqual({ state: 'offline' });
  expect(Date.now() - started).toBeLessThan(2_000);

  const { context, page, errors } = await desktop(browser);
  await page.goto(`${studio.url}#settings/accounts`);
  await expect(quietOf(page, 'Laptop')).toHaveText('Asleep');
  await expect(inUseOf(page, 'Studio')).toHaveText('Main');
  await expect(namesOf(page, 'Studio')).toHaveText(['Main', 'personal']);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  await shot(page, 'desktop-machine-offline');
  expect(errors).toEqual([]);
  await context.close();

  const small = await phone(browser);
  await small.page.goto(`${studio.url}#settings/accounts`);
  await expect(quietOf(small.page, 'Laptop')).toHaveText('Asleep');
  await shot(small.page, 'phone-390-machine-offline');
  await small.context.close();
});
