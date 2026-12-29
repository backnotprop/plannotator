/**
 * The `[[` thread picker across linked machines (issue #4102; AGENTS.md: every Inbox feature works the same on a
 * linked machine's threads, proved with two linked Inboxes both ways), in a real browser against two compiled Inboxes
 * on loopback, linked through the real CLI pairing.
 *
 *  1. From Studio's window, a reply in Studio's thread: `[[` lists MacBook's open thread, named with MacBook, and a
 *     pick is the thread mention of that thread.
 *  2. The other way: from MacBook's window, a reply in MacBook's thread lists Studio's thread, named with Studio.
 *  3. An archived thread on MacBook is offered from Studio after the open ones, "MacBook · Archived", and picks grey.
 *
 * PNGs land in .local/proof/inbox-thread-picker-machines/ (or PLANNOTATOR_E2E_PROOF_DIR). Build the binary first (see
 * inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-thread-picker-machines');
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let macbook: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-thread-picker-machines-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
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
const read = async <T>(m: Machine, at: string): Promise<T> => (await (await fetch(`${base(m)}${at}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

async function asked(m: Machine, subject: string): Promise<{ thread: string; message: string; agent: SimAgent }> {
  const agent = await SimAgent.connect({ binary, env: m.env, name: 'Claude Code', host: 'claude-code', cwd: m.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: scratchProject(join(m.root, 'code'), 'billing-svc'), subject, body: `${subject} Anything to add?` });
  return { thread: sent.thread_id as string, message: sent.message_id as string, agent };
}

const row = (p: Page, id: string) => p.locator(`.ib-lbody [data-thread-id="${id}"]`);
const pane = (p: Page) => p.locator('section.ib-pane');
const box = (p: Page) => pane(p).locator('.ib-rbox textarea').first();
const list = (p: Page) => p.locator('[data-thread-picker]');
const titles = (p: Page) => list(p).locator('[data-thread-pick-part="title"]');

async function shot(p: Page, name: string): Promise<void> {
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(proofDir, `${name}.png`) });
}

/**
 * `threadId` open in `m`'s window, its reply box open and focused. `draft`: the thread holds an earlier test's unsent
 * words, so the box opens by itself once the draft is read (the Reply button shows until then).
 */
async function openReply(m: Machine, threadId: string, draft = false): Promise<void> {
  await page.goto(m.url);
  await row(page, threadId).click();
  if (!draft) await pane(page).locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(box(page)).toBeVisible();
  await box(page).click();
}

let studioThread = '';
let macbookThread = '';
let macbookArchived = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  studio = machine('Studio');
  macbook = machine('MacBook');
  await start(studio);
  await start(macbook);
  link(studio, macbook);
  studioThread = (await asked(studio, 'Cache warmup plan on the Studio.')).thread;
  macbookThread = (await asked(macbook, 'Refund webhook on the MacBook.')).thread;
  const old = await asked(macbook, 'Retry budget from last week.');
  macbookArchived = old.thread;
  await fetch(`${base(macbook)}/api/inbox/messages/${old.message}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolved: true }) });
  // Each window has read the other machine's list.
  for (const [viewer, other] of [[studio, macbook], [macbook, studio]] as const) {
    await expect.poll(async () => (await read<{ machines: { id: string; list_cursor?: number | null }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.list_cursor ?? null, { timeout: 30_000 }).not.toBeNull();
  }
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("1. From Studio's window: MacBook's open thread is offered, named with MacBook, and picks as its mention", async () => {
  await openReply(studio, studioThread);
  await page.keyboard.type('Same as [[refund');
  await expect(titles(page)).toHaveText(['Refund webhook on the MacBook.']);
  await expect(list(page).locator('[data-thread-pick-part="where"]')).toHaveText(['billing-svc · MacBook']);
  await shot(page, '01-studio-lists-macbook');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(pane(page).locator(`[data-skill-ref-token="ib-mention:${macbookThread}"]`)).toHaveCount(1);
  await expect(box(page)).toHaveValue('Same as Refund webhook on the MacBook. ');
});

test("2. The other way: from MacBook's window, Studio's thread is offered, named with Studio", async () => {
  await openReply(macbook, macbookThread);
  await page.keyboard.type('Compare [[cache');
  await expect(titles(page)).toHaveText(['Cache warmup plan on the Studio.']);
  await expect(list(page).locator('[data-thread-pick-part="where"]')).toHaveText(['billing-svc · Studio']);
  await shot(page, '02-macbook-lists-studio');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(pane(page).locator(`[data-skill-ref-token="ib-mention:${studioThread}"]`)).toHaveCount(1);
});

test("3. MacBook's archived thread is offered from Studio, named with MacBook and Archived, and picks grey", async () => {
  await openReply(studio, studioThread, true);
  await box(page).fill('');
  await page.keyboard.type('Unlike [[retry');
  await expect(titles(page)).toHaveText(['Retry budget from last week.']);
  await expect(list(page).locator('[data-thread-pick-part="where"]')).toHaveText(['billing-svc · MacBook · Archived']);
  await shot(page, '03-studio-lists-macbook-archived');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(pane(page).locator(`[data-skill-ref-token="ib-mention-archived:${macbookArchived}"]`)).toHaveCount(1);
  expect(errors.filter((e) => !/net::ERR_|Failed to fetch/.test(e))).toEqual([]);
});
