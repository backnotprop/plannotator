/**
 * The sidebar's Swarms section (docs/agent-guides/inbox-swarm.md "Sidebar") on two compiled Inboxes linked through the
 * real CLI pairing, Swarm on. Studio's window: no section while no thread has a swarm; Laptop's person starts one in
 * Laptop's window, and Studio's sidebar shows it between Coordinators and Agents and opens its thread; hidden in
 * Customize sidebar, the section goes. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_BRIDGE_POLL_PATH, INBOX_TAGS_POLL_FIELD } from '../../packages/shared/inbox/connection';
import { INBOX_SIDEBAR_DEFAULT } from '../../packages/core/inbox-sidebar';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';
const PI = { host: 'pi', session: '7a1c2d3e-4f50-4a61-8b72-c3d4e5f6a7b8' };
const WORDS = 'Rewrite the quill-docs search page for Bob Tully.';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string }

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
let thread = '';
const errors: string[] = [];
const agents: SimAgent[] = [];
const stops: (() => Promise<void>)[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-sidebar-swarms-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'tmp'), { recursive: true });
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, TMPDIR: join(root, 'tmp'), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_EXPERIMENTAL: 'swarm', PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const registry = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${registry(m).port}`;
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;
const marksOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; marks?: string[] }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.marks ?? [];

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** A live agent on `m`: it long-polls its Inbox's bridge, as the mod does. */
function live(m: Machine, agent: { host: string; session: string }, project: string): void {
  let stopped = false;
  const since = Date.now();
  const { port, token } = registry(m);
  const loop = (async () => {
    while (!stopped) {
      const answer = await fetch(`http://127.0.0.1:${port}${INBOX_BRIDGE_POLL_PATH}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...agent, waitMs: 2_000, [INBOX_TAGS_POLL_FIELD]: true, project_path: project, started_at: since, busy: false, idle_since: since }),
      }).catch(() => null);
      if (!answer?.ok) await new Promise((done) => setTimeout(done, 300));
    }
  })();
  stops.push(async () => { stopped = true; await loop; });
}

const section = () => page.locator('.ib-side [data-swarms-section]');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  await expect.poll(() => marksOf(studio, laptop), { timeout: 30_000 }).toContain('tag-across');
  const quill = scratchProject(join(laptop.root, 'code'), 'quill-docs');
  const sim = await SimAgent.connect({ binary, env: laptop.env, name: 'Pi', host: 'pi', cwd: laptop.root });
  agents.push(sim);
  await sim.send({ project_path: quill, subject: 'Search index', body: 'The search index rebuilds every night.' });
  live(laptop, PI, quill);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    for (const stop of stops) await stop().catch(() => {});
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('no swarm: no Swarms section, the rest of the sidebar as before', async () => {
  await page.goto(studio.url);
  await expect(page.locator('.ib-side [data-sidebar-section="agents"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.ib-side [data-sidebar-section="projects"]')).toBeVisible();
  await expect(section()).toHaveCount(0);
});

test("a swarm started on Laptop shows in Studio's sidebar above Agents, and its row opens its thread", async () => {
  test.setTimeout(180_000);
  const far = await context.newPage();
  await far.goto(laptop.url);
  await far.locator('[data-window-strip] [data-open-compose]').first().click();
  const dialog = far.locator('dialog[data-compose]');
  const to = dialog.locator('.ib-cp-tobtn').first();
  await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
  await to.click();
  await dialog.locator(`[data-compose-session="${PI.session}"]`).click();
  await dialog.getByRole('textbox', { name: 'Message' }).fill(WORDS);
  await dialog.locator('[data-swarm-badge]').click();
  await expect(dialog.locator('[data-swarm-badge]')).toHaveAttribute('aria-pressed', 'true');
  await dialog.locator('[data-compose-send]').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await far.close();
  await expect
    .poll(async () => {
      const list = await read<{ sections: { threads: { thread_id: string; subject: string | null; swarm?: true }[] }[] }>(laptop, '/api/inbox/threads');
      thread = list.sections.flatMap((s) => s.threads).find((t) => t.swarm && (t.subject ?? '').startsWith(WORDS.slice(0, 24)))?.thread_id ?? '';
      return thread;
    }, { timeout: 30_000 })
    .not.toBe('');

  await page.goto(studio.url);
  const row = section().locator(`[data-swarm-nav="${thread}"]`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText(/quill-docs search page/i);
  const order = await page.locator('.ib-side [data-sidebar-section]').evaluateAll((all) => all.map((el) => el.getAttribute('data-sidebar-section')));
  expect(order.indexOf('swarms'), order.join(',')).toBe(order.indexOf('agents') - 1);
  await row.click();
  await expect(page).toHaveURL(new RegExp(`thread=${thread}`));
  await expect(row).toHaveAttribute('aria-current', 'page');
  await expect(page.locator(`[data-thread-id="${thread}"]`).first()).toBeVisible({ timeout: 20_000 });
});

test('hidden in Customize sidebar, the section goes; shown again, it comes back', async () => {
  const save = (hidden: string[]) =>
    fetch(`${base(studio)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sidebar: { top: INBOX_SIDEBAR_DEFAULT.top, bottom: INBOX_SIDEBAR_DEFAULT.bottom, hidden } }) });
  await expect(section()).toBeVisible();
  expect((await save(['swarms'])).ok).toBe(true);
  await expect(section()).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.ib-side [data-sidebar-section="agents"]')).toBeVisible();
  expect((await save([])).ok).toBe(true);
  await expect(section()).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
});
