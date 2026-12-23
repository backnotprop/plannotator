/**
 * The context meter in a thread's bar (thread/ThreadContextMeter.tsx), proved with two compiled Inboxes on loopback,
 * Studio (the window's) and MacBook, linked through the real CLI pairing (inbox-machines.md: every feature works the
 * same on a linked machine's thread).
 *
 *  1. Studio's own thread: its agent's poll says 63, the bar shows 63% (muted); the next poll's 92 shows red. Nothing
 *     in the bar moves as the first figure comes or as it changes (5 to 100).
 *  2. MacBook's thread, opened in Studio's window: MacBook's agent's figure (77, amber), never Studio's agent with the
 *     same session id (12). A poll with no figure (an older engine) takes the meter away.
 *  3. The same from MacBook's own window, the other way round: Studio's thread shows Studio's agent's figure.
 *  5. A coordinator's worker tab with a pull request, a question and a file: the tab's close stays in reach on phones
 *     and in a narrow dock.
 *
 * Screenshots (light and dark at 1440×900, phone at 390) land in PLANNOTATOR_E2E_PROOF_DIR/context-meter, else
 * .local/proof/context-meter/. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { INBOX_BRIDGE_POLL_PATH } from '../../packages/shared/inbox/connection';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'context-meter');
const CLOSED = 'http://127.0.0.1:9';
const SESSION = 'ses_e2e_context_meter';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let macbook: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-context-meter-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator',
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
  };
  return { name, root, dataDir, env, id: '', url: '' };
}

function cli(m: Machine, ...args: string[]): { status: number; out: string; err: string } {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
}

const registry = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${registry(m).port}`;

/** One Claude Code poll, as the mod sends it: `context` only when given (an older engine sends none). */
async function poll(m: Machine, project: string, context?: number): Promise<void> {
  const now = new Date().toISOString();
  const res = await fetch(`${base(m)}${INBOX_BRIDGE_POLL_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${registry(m).token}` },
    body: JSON.stringify({ session: SESSION, host: 'claude-code', waitMs: 0, project_path: project, started_at: now, busy: false, idle_since: now, ...(context === undefined ? {} : { context }) }),
  });
  expect(res.ok, await res.clone().text()).toBe(true);
}

let rpc = 1;
async function send(m: Machine, project: string, subject: string, more: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name: 'send_message', arguments: { agent_host: 'claude-code', agent_name: 'Claude Code', agent_session: SESSION, project_path: project, subject, body: 'Retried the 409 with the same key.', ...more }, _meta: { 'ai.plannotator/inbox-wakes': true } } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const json = JSON.parse(line ? line.slice(5) : text);
  if (json.error || json.result?.isError) throw new Error(text);
  return json.result.structuredContent.thread_id as string;
}

async function shot(name: string): Promise<void> {
  const band = page.getByRole('region', { name: 'Desktop notifications' }).getByRole('button', { name: 'Hide' });
  if (await band.isVisible().catch(() => false)) await band.click();
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(250);
    await page.locator('section.ib-pane .ib-phead').screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const meter = (p: Page = page) => p.locator('section.ib-pane .ib-phead [data-thread-context]');
const open = async (m: Machine, threadId: string, p: Page = page) => {
  await p.goto(`${m.url}#thread=${threadId}`);
  await expect(p.locator('section.ib-pane')).toBeVisible();
};

let studioProject = '';
let macProject = '';
let studioThread = '';
let macThread = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  macbook = machine('MacBook');
  for (const m of [studio, macbook]) {
    const run = cli(m, '--background');
    rememberInboxOf(m.dataDir);
    expect(run.status, run.err).toBe(0);
    m.url = run.out.trim();
    m.id = ((await (await fetch(`${base(m)}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
  }
  const offered = cli(macbook, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(macbook), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  expect(linked.out).toContain('both ways');

  studioProject = scratchProject(join(studio.root, 'code'), 'billing-svc');
  macProject = scratchProject(join(macbook.root, 'code'), 'ledger');
  studioThread = await send(studio, studioProject, 'Refund webhook retries');
  macThread = await send(macbook, macProject, 'Ledger export on the MacBook');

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
  expect(errors).toEqual([]);
});

/** Every part of the bar but the meter's own, with its place and width. */
const places = (p: Page) =>
  p.locator('section.ib-pane .ib-phead').evaluate((head) => [...head.children].map((el) => { const r = el.getBoundingClientRect(); return [el.tagName, Math.round(r.left * 10), Math.round(r.width * 10)]; }));

test('0. the first figure, and every next one, moves nothing in the bar', async () => {
  await poll(studio, studioProject);
  await open(studio, studioThread);
  await expect(page.locator('section.ib-pane .ib-phead .ib-ctxm')).toHaveCount(1, { timeout: 20_000 });
  await expect(meter()).toHaveCount(0);
  const before = await places(page);
  for (const figure of [5, 63, 100]) {
    await poll(studio, studioProject, figure);
    await expect(meter()).toHaveAttribute('data-thread-context', String(figure), { timeout: 20_000 });
    expect(await places(page)).toEqual(before);
    expect(await meter().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test("1. Studio's own thread: the agent's figure, muted at 63, red at 92 on the next poll", async () => {
  await poll(studio, studioProject, 63);
  await open(studio, studioThread);
  await expect(meter()).toHaveAttribute('data-thread-context', '63');
  await expect(meter()).toHaveAttribute('data-level', 'low');
  await expect(meter()).toHaveAttribute('aria-label', 'Context 63% used');
  await expect(meter()).toContainText('63%');
  await shot('01-own-63');

  await poll(studio, studioProject, 92);
  await expect(meter()).toHaveAttribute('data-thread-context', '92', { timeout: 20_000 });
  await expect(meter()).toHaveAttribute('data-level', 'full');
  await shot('02-own-92');
});

test("2. MacBook's thread in Studio's window: MacBook's agent's figure, never Studio's same session id; no figure, no meter", async () => {
  await poll(studio, studioProject, 12);
  await poll(macbook, macProject, 77);
  await open(studio, macThread);
  await expect(page.locator('[data-thread-machine]').first()).toBeVisible();
  await expect(meter()).toHaveAttribute('data-thread-context', '77', { timeout: 30_000 });
  await expect(meter()).toHaveAttribute('data-level', 'high');
  await shot('03-macbook-77');

  // A poll with no figure (an engine before `$.session.usage()`, or before its first answer) clears it.
  await poll(macbook, macProject);
  await expect(meter()).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('section.ib-pane .ib-phead h2.ib-phsubj')).toBeVisible();
});

test("3. the other way round: Studio's thread in MacBook's window shows Studio's agent's figure", async () => {
  await poll(studio, studioProject, 45);
  await poll(macbook, macProject, 88);
  const other = await context.newPage();
  other.on('pageerror', (error) => errors.push(error.message));
  await open(macbook, studioThread, other);
  await expect(meter(other)).toHaveAttribute('data-thread-context', '45', { timeout: 30_000 });
  await other.close();
});

test('4. a phone: the meter fits beside the title, or leaves before the title does', async () => {
  await poll(studio, studioProject, 74);
  const phone = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
  try {
    const p = await phone.newPage();
    await p.goto(`${studio.url}#thread=${studioThread}`);
    await expect(p.locator('section.ib-pane .ib-phead')).toBeVisible();
    await p.waitForTimeout(1_000);
    const head = p.locator('section.ib-pane .ib-phead');
    // The title is always drawn; the meter is either whole and visible, or gone.
    await expect(head.locator('h2.ib-phsubj')).toBeVisible();
    const fit = (await head.getAttribute('data-fit')) ?? '';
    if (fit.split(' ').includes('context')) await expect(meter(p)).toBeHidden();
    else await expect(meter(p)).toBeVisible();
    await p.screenshot({ path: join(shots, '04-phone.png') });
    // The meter comes and goes, and no button or way back moves for it.
    const controls = () => head.locator(':scope > :not(.ib-ctxm):not(h2)').evaluateAll((els) => els.map((el) => [Math.round(el.getBoundingClientRect().left), Math.round(el.getBoundingClientRect().width)]));
    const withMeter = await controls();
    await poll(studio, studioProject);
    await expect(p.locator('[data-thread-context]')).toHaveCount(0, { timeout: 30_000 });
    expect(await controls()).toEqual(withMeter);
  } finally {
    await phone.close();
  }
});

/** The widths a worker's strip is checked at, and whether the meter has its room there. */
const WORKER_WIDTHS = {
  phone: [[404, false], [412, false], [430, false], [600, true]],
  dock: [[360, false], [480, true]],
} as const;

/** What is wrong in a coordinator dock's tab strip: tabs that scroll, or a button cut, covered or out of reach (inbox-worker-header.spec.ts's hit test). */
const stripProblems = (p: Page) =>
  p.locator('.ib-co-dock:visible .ib-co-tabs').evaluate((nav) => {
    const list = nav.querySelector('[role=tablist]')!;
    const issues: string[] = [];
    if (list.scrollWidth > list.clientWidth + 1) issues.push(`scroll ${list.scrollWidth - list.clientWidth}`);
    for (const el of nav.querySelectorAll('button')) {
      const b = el.getBoundingClientRect();
      if (!b.height) continue;
      const box = (list.contains(el) ? list : nav).getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      if (b.left < box.left - 1 || b.right > box.right + 1 || !el.contains(hit)) issues.push(`${el.getAttribute('aria-label') ?? el.className} at ${Math.round(b.left)}, ${Math.round(b.width)} wide`);
    }
    return issues;
  });

test("5. a coordinator's worker tab: the meter never pushes the tab's close out of reach, on a phone or in a narrow dock", async () => {
  const lead = 'ses_e2e_context_lead';
  const chat = await send(studio, studioProject, 'Release desk', { agent_session: lead });
  writeFileSync(join(studioProject, 'retries.md'), '# Retries\n');
  // The fullest strip: a pull request, an open question and a file.
  const worker = await send(studio, studioProject, 'Refund worker', { attachments: ['retries.md'], body: ':::question\nShip the refunds?\n\n- [ ] Yes\n- [ ] No\n:::' });
  const post = (path: string, body: Record<string, unknown>) => fetch(`${base(studio)}${path}`, { method: 'POST', headers: { Origin: base(studio), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const { serverSession } = (await (await fetch(`${base(studio)}/api/inbox/health`)).json()) as { serverSession: string };
  const made = await post('/api/inbox/coordinators', { serverSession, thread_id: chat, name: 'Release desk' });
  expect(made.status, await made.clone().text()).toBe(200);
  const adopted = await post('/api/inbox/coordinator', { by: { host: 'claude-code', session: lead }, verb: 'adopt', thread: worker });
  expect(adopted.status, await adopted.clone().text()).toBe(200);

  for (const [phone, figure] of [[true, undefined], [true, 74], [false, undefined], [false, 74]] as const) {
    // Before the first figure too: the strip keeps the meter's room for it.
    await poll(studio, studioProject, figure);
    const view = await context.browser()!.newContext({ viewport: phone ? { width: 404, height: 844 } : { width: 1600, height: 900 }, ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}), colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      const p = await view.newPage();
      p.on('pageerror', (error) => errors.push(error.message));
      const pull = 'github.com/acme/widgets#412';
      const now = new Date().toISOString();
      await p.route((u) => u.pathname.endsWith('/pulls') && u.pathname.includes(worker), (route) =>
        route.fulfill({ json: { pulls: [{ id: `${worker}:${pull}`, thread_id: worker, pull, url: 'https://github.com/acme/widgets/pull/412', state: 'open', title: 'Retry refunds', read_at: now, added_at: now, platform: 'github', host: 'github.com', repo: 'acme/widgets', number: 412, label: '#412', ref: 'acme/widgets#412', added_by: { kind: 'agent', host: 'claude-code', name: 'Claude Code' }, checks: 'passing', review: null }], groups: [{ kind: 'related', pulls: [pull] }], removed: [] } }));
      await open(studio, chat, p);
      if (phone) await p.locator('[data-co-phone-toggle]').first().click();
      const dock = p.locator('.ib-co-dock:visible');
      await dock.locator(`[data-co-row="${worker}"]`).click();
      await dock.locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
      const strip = dock.locator('[data-worker-tools]');
      const inStrip = strip.locator('.ib-ctxm');
      await expect(strip.locator('[data-pr-button="open"]')).toBeVisible({ timeout: 20_000 });
      await expect(strip.locator('[data-questions-only-switch]')).toBeVisible();
      await expect(inStrip).toHaveCount(1, { timeout: 20_000 });
      for (const [width, drawn] of WORKER_WIDTHS[phone ? 'phone' : 'dock']) {
        if (phone) await p.setViewportSize({ width, height: 844 });
        else await dock.evaluate((el, w) => (el as HTMLElement).style.setProperty('--co-dock-user-w', `${w}px`), width);
        await p.waitForTimeout(300);
        await p.mouse.move(1, 400);
        const at = `${phone ? 'phone' : 'dock'} ${width}, ${figure ?? 'no figure yet'}`;
        expect.soft(await inStrip.evaluate((el) => el.getBoundingClientRect().width > 0), `${at}: the meter's room`).toBe(drawn);
        const problems = await stripProblems(p);
        // At 404 px this strip is a few px short without the meter too: there the meter may only make it no worse.
        await inStrip.evaluate((el) => (el as HTMLElement).style.setProperty('display', 'none', 'important'));
        const without = await stripProblems(p);
        await inStrip.evaluate((el) => (el as HTMLElement).style.removeProperty('display'));
        expect.soft(problems, at).toEqual(width === 404 ? without : []);
        await p.screenshot({ path: join(shots, `05-worker-${phone ? 'phone' : 'dock'}-${width}.png`) });
      }
    } finally {
      await view.close();
    }
  }
});
