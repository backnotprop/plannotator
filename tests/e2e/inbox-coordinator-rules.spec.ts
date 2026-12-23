/**
 * "What it has learned from you" on a coordinator's page (packages/inbox/coordinator/CoordinatorRules.tsx), in a real
 * browser against two compiled Inboxes linked both ways. Studio is the window's computer, with a coordinator of its own;
 * Laptop is the linked one, with another. Every rule is saved through the agents' own `add_rule` on the computer its agent
 * runs on, and every press is in Studio's window.
 *
 *  1. Nothing while it has saved none; a rule it saves while the page is open comes by itself; only its own are listed.
 *  2. Edit and Delete there change the one rules list, on both computers.
 *  3. Laptop's coordinator, from Studio's window: the same, and Laptop's own list follows.
 *  4. On a phone's window: nothing past an edge, and Edit and Delete take a 44 px touch.
 *  5. The Context tab's row opens this page, for either computer's coordinator from either window; Back to chat is
 *     Context again, focus on the row.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_RULES_SHOTS or .local/test-results/coordinator-rules/. Made-up projects and people
 * only. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_RULES_SHOTS ?? join(repo, '.local/test-results/coordinator-rules'));
const CLOSED = 'http://127.0.0.1:9';
const SESSION = { studio: 'ses-studio-release', laptop: 'ses-laptop-site' } as const;

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
/** Each machine's coordinator chat. */
const chats: Record<'studio' | 'laptop', string> = { studio: '', laptop: '' };

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-coordinator-rules-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Never a real tailscale: one that only fails.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  return {
    name,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator',
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** An agent's call of an Inbox tool on its own computer. */
async function tool<T>(m: Machine, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { agent_host: 'claude-code', ...args } } }),
  });
  const text = await res.text();
  const { result } = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { isError?: boolean; structuredContent: T } };
  expect(result.isError ?? false, text).toBe(false);
  return result.structuredContent;
}
const learn = (m: Machine, session: string, rule: string) => tool(m, 'add_rule', { agent_session: session, rule, for: 'everyone' });

/** A press on the owning machine (its Origin and page session). */
async function pressOn(path: string, body: Record<string, unknown>, machine: Machine): Promise<Record<string, any>> {
  const { serverSession } = await read<{ serverSession: string }>(machine, '/api/inbox/health');
  const res = await fetch(`${base(machine)}${path}`, { method: 'POST', headers: { Origin: base(machine), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Record<string, any>;
}

/** Wait for the setup pane to slide in. Offscreen avatars can stay paused indefinitely. */
const settled = (on: Page) => on.locator('[data-coordinator-page]').evaluate(async (pane) => {
  await Promise.all(pane.getAnimations()
    .filter((motion) => motion.effect?.getTiming().iterations !== Infinity)
    .map((motion) => motion.finished.catch(() => {})));
});
/** A whole-window shot, light and dark. */
async function shot(name: string): Promise<void> {
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await settled(page);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const section = (on: Page = page) => on.locator('[data-co-learned]');
const rules = (on: Page = page) => section(on).locator('.ib-co-rulet');
const sharedOn = async (m: Machine) => (await read<{ prompts: { rules: { shared: string | null } } }>(m, '/api/inbox/settings?store=0')).prompts.rules.shared;

async function openSetup(on: Page, thread: string): Promise<void> {
  await on.goto('about:blank');
  await on.goto(`${studio.url}#thread=${thread}`);
  await on.locator(`section.ib-pane[data-thread-id="${thread}"]:not(.ib-co-page)`).locator('[data-thread-more]').click({ timeout: 30_000 });
  await on.getByRole('menuitem', { name: 'Instructions and setup' }).click();
  await expect(on.locator(`[data-coordinator-page="${thread}"]`)).toBeVisible();
}

const KEEP = 'Keep long test runs off this Mac; start them in the cloud.';
const ASK = 'Ask before anything goes out to customers.';
const LONG = 'When a change touches how a page looks, send before and after pictures, light and dark, before it merges.';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  for (const [key, m, project, name] of [['studio', studio, 'harbor', 'Release week'], ['laptop', laptop, 'fern-site', 'Website']] as const) {
    const folder = scratchProject(join(m.root, 'src'), project);
    chats[key] = (await tool<{ thread_id: string }>(m, 'send_message', { project_path: folder, agent_session: SESSION[key], subject: name, body: 'Two threads are moving. Alice Moreno reviews the changelog.' })).thread_id;
    await pressOn('/api/inbox/coordinators', { thread_id: chats[key], name }, m);
  }
  await expect
    .poll(async () => ((await (await fetch(`${base(studio)}/api/inbox/coordinators?machines=1`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as { coordinators: { thread_id: string }[] }).coordinators.length, { timeout: 20_000 })
    .toBe(2);
  // A linked boat account, as the file beside the key says it (no key, no request): the section sits under its row.
  writeFileSync(join(studio.dataDir, 'inbox', 'cloud-accounts.json'), JSON.stringify({ boat: { last4: '1234', store: 'file', account: 'dana-reyes' } }));
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('1. Nothing while it has saved none; a rule it saves comes by itself, and only its own are listed', async () => {
  await learn(studio, 'ses-studio-docs', 'Another agent saved this one.');
  await openSetup(page, chats.studio);
  await expect(page.locator('#ib-co-runs-h')).toBeVisible();
  await expect(section()).toHaveCount(0);
  for (const rule of [LONG, ASK, KEEP]) await learn(studio, SESSION.studio, rule);
  await expect(rules()).toHaveText([KEEP, ASK, LONG], { timeout: 15_000 });
  await shot('01-desktop');
});

test('2. Edit and Delete change the one rules list, on both computers', async () => {
  await page.getByRole('button', { name: `Edit the rule: ${ASK}` }).click();
  const field = section().getByRole('textbox', { name: 'Rule' });
  await expect(field).toBeFocused();
  await field.fill('Ask before anything goes out to customers or the press.');
  await shot('02-desktop-editing');
  await section().getByRole('button', { name: 'Save' }).click();
  await expect(rules()).toHaveText([KEEP, 'Ask before anything goes out to customers or the press.', LONG]);
  await expect(page.getByRole('button', { name: 'Edit the rule: Ask before anything goes out to customers or the press.' })).toBeFocused();
  await page.getByRole('button', { name: `Delete the rule: ${KEEP}` }).click();
  await expect(rules()).toHaveText(['Ask before anything goes out to customers or the press.', LONG]);
  for (const m of [studio, laptop]) {
    await expect.poll(async () => ((await sharedOn(m)) ?? '').split('\n').sort(), { timeout: 20_000 }).toEqual(['Another agent saved this one.', 'Ask before anything goes out to customers or the press.', LONG].sort());
  }
});

test("3. A linked computer's coordinator: its own rules, and an Edit and a Delete in Studio's window reach its list", async () => {
  await learn(laptop, SESSION.laptop, 'Show me copy changes before they ship.');
  await learn(laptop, SESSION.laptop, 'Small fixes to the website can merge once they are green.');
  await openSetup(page, chats.laptop);
  await expect(rules()).toHaveText(['Small fixes to the website can merge once they are green.', 'Show me copy changes before they ship.'], { timeout: 20_000 });
  await shot('03-linked-computer');
  await page.getByRole('button', { name: 'Edit the rule: Show me copy changes before they ship.' }).click();
  await section().getByRole('textbox', { name: 'Rule' }).fill('Show me headline changes before they ship.');
  await section().getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Delete the rule: Small fixes to the website can merge once they are green.' }).click();
  await expect(rules()).toHaveText(['Show me headline changes before they ship.']);
  await expect.poll(async () => ((await sharedOn(laptop)) ?? '').split('\n').filter((rule) => /copy|headline|Small fixes/.test(rule)), { timeout: 20_000 }).toEqual(['Show me headline changes before they ship.']);
});

test('4. On a phone: nothing past an edge, 44 px touches, and Edit and Delete work', async () => {
  await learn(studio, SESSION.studio, KEEP);
  const small = await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light' });
  try {
    const phone = await small.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await openSetup(phone, chats.studio);
    await expect(rules(phone)).toHaveCount(3, { timeout: 15_000 });
    // The page slides in: measured once it stands still.
    await settled(phone);
    for (const width of [320, 390]) {
      await phone.setViewportSize({ width, height: 844 });
      const faults = await phone.locator('.ib-co-pagemain').evaluate((root) => [...root.querySelectorAll<HTMLElement>('*')].flatMap((el) => {
        const r = el.getBoundingClientRect();
        const name = `${el.className} "${(el.textContent ?? '').slice(0, 20)}" ${Math.round(r.left)}..${Math.round(r.right)} ${Math.round(r.width)}x${Math.round(r.height)}`;
        return r.left < 0 || r.right > document.documentElement.clientWidth || (el.matches('[data-co-rule] button') && (r.width < 44 || r.height < 44)) ? [name] : [];
      }));
      expect(faults).toEqual([]);
    }
    for (const scheme of ['light', 'dark'] as const) {
      await phone.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await section(phone).scrollIntoViewIfNeeded();
      await settled(phone);
      await phone.screenshot({ path: join(shots, `04-phone-${scheme}.png`) });
    }
    await phone.emulateMedia({ colorScheme: 'light' });
    await phone.getByRole('button', { name: `Edit the rule: ${KEEP}` }).tap();
    await section(phone).getByRole('textbox', { name: 'Rule' }).fill('Long test runs go to the cloud.');
    await phone.screenshot({ path: join(shots, '05-phone-editing.png') });
    await section(phone).getByRole('button', { name: 'Save' }).tap();
    await expect(rules(phone).first()).toHaveText('Long test runs go to the cloud.');
    await phone.getByRole('button', { name: 'Delete the rule: Long test runs go to the cloud.' }).tap();
    await expect(rules(phone)).toHaveCount(2);
    // The open desktop window's read follows a change made elsewhere.
    await openSetup(page, chats.studio);
    await expect(rules()).toHaveCount(2);
  } finally {
    await small.close();
  }
  expect(errors).toEqual([]);
});

test("5. The Context tab's row opens this page, either computer's coordinator from either window; Back to chat is Context again", async () => {
  for (const [window, chat] of [[studio, chats.studio], [studio, chats.laptop], [laptop, chats.studio]] as const) {
    await page.goto('about:blank');
    await page.goto(`${window.url}#thread=${chat}`);
    await page.getByRole('tab', { name: 'Context' }).click({ timeout: 30_000 });
    const row = page.locator(`[data-cx-setup="${chat}"]`);
    if (window === studio && chat === chats.studio) await page.screenshot({ path: join(shots, '06-context-row.png') });
    await row.click();
    await expect(page.locator(`[data-coordinator-page="${chat}"]`)).toBeVisible();
    await expect(page.locator('#ib-co-runs-h')).toBeVisible();
    await page.locator('[data-co-back]').click();
    await expect(row).toBeFocused();
    await expect(page.getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
  }
  expect(errors).toEqual([]);
});
