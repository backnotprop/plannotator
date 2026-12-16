/**
 * The line above Reply for a Claude Code session the Inbox did not start (docs/agent-guides/inbox-launch.md, "The rolling
 * lines"; server inbox-outside-steps.ts), in a real browser against two compiled Inboxes linked through the real CLI
 * pairing. Each has a session opened by hand, spoken for by its connection's own calls (poll, state, steps). Each
 * computer's window shows its own session's thread and the other computer's.
 *
 *  1. The thread opens in the middle of a turn: the line is there at once with the turn's own time, then its steps as
 *     they come; pressing it opens them. No Stop: the Inbox cannot stop it.
 *     While it waits on the person in its own terminal, the line says so.
 *  2. The turn ends: the line goes. A session nobody looks at is not asked for its steps, nor once the window left.
 *  3. A session whose plugin can end a turn has Stop, where a launched agent's is; pressed, the turn ends.
 *  4. Such a session made a coordinator later: its chat has the same line, on its own computer and on the other.
 *
 * Pictures go to PLANNOTATOR_OUTSIDE_LINE_SHOTS (default .local/proof/outside-line). Temp HOME and
 * PLANNOTATOR_DATA_DIR for each Inbox, NO_BROWSER: the person's Inbox is never touched. Build the binary first (see
 * inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_OUTSIDE_LINE_SHOTS ?? join(repo, '.local/proof/outside-line'));

interface Machine {
  name: string;
  env: Record<string, string>;
  home: string;
  project: string;
  base: string;
  token: string;
  url: string;
  id: string;
  thread: string;
  /** Its session: at work or not, and whether the last poll's answer asked for its steps. */
  busy: boolean;
  blocked: 'permission' | 'question' | null;
  /** Its plugin can end a turn; the Stop the last poll's answer carried. */
  stops: boolean;
  wanted: boolean;
}

const contexts: BrowserContext[] = [];
let studio: Machine;
let laptop: Machine;
let over = false;

/** The desktop window has its sidebar closed: the pictures are of the thread. */
async function open(browser: Browser, phone = false): Promise<Page> {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' } : { viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  contexts.push(context);
  if (!phone) await context.addCookies([studio, laptop].map((m) => ({ url: m.url, name: 'plannotator-inbox-sidebar-open', value: 'false' })));
  const page = await context.newPage();
  // Off the left edge, where the closed sidebar would slide out.
  if (!phone) await page.mouse.move(1200, 500);
  return page;
}

/** A picture of a desktop window, the closed sidebar slid back in if the page's load had it out. */
async function shoot(page: Page, name: string): Promise<void> {
  await page.mouse.move(1201, 501);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shotsDir, name) });
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.home, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

const bridge = async (m: Machine, path: 'poll' | 'event', body: object) =>
  (await (await fetch(`${m.base}/api/inbox/bridge/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${m.token}` }, body: JSON.stringify({ session: `ses-${m.name}`, host: 'claude-code', ...body }) })).json()) as Record<string, unknown>;
const waits = (m: Machine) => (m.blocked ? { blocked: { kind: m.blocked } } : {});
const state = (m: Machine, busy: boolean, blocked: Machine['blocked'] = null) => {
  Object.assign(m, { busy, blocked });
  return bridge(m, 'event', { type: 'state', busy, idle_since: busy ? null : Date.now(), ...waits(m) });
};
const steps = (m: Machine, ...events: object[]) => bridge(m, 'event', { type: 'steps', events });
const tool = (id: string, name: string, input: object) => ({ kind: 'tool', id, name, input });

/** Its connection, as the plugin's: one held poll after another. */
async function connection(m: Machine): Promise<void> {
  while (!over) {
    const answer = await bridge(m, 'poll', { waitMs: 2_000, project_path: m.project, started_at: 1_796_000_000_000, busy: m.busy, idle_since: m.busy ? null : Date.now(), ...(m.stops ? { turn_stop: true } : {}), ...waits(m) }).catch(() => null);
    m.wanted = answer?.steps_wanted === true;
    // As the plugin does: the turn is ended, then it says so.
    if (typeof answer?.turn_stop === 'number') {
      await state(m, false);
      await bridge(m, 'event', { type: 'turn_stop', n: answer.turn_stop, ok: true });
    }
    if (!answer) await new Promise((next) => setTimeout(next, 200));
  }
}

async function start(name: string): Promise<Machine> {
  const root = inboxScratch(`plannotator-outside-line-${name.toLowerCase()}-`);
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_TEST_SANDBOX: '1',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const project = join(home, 'harbor');
  mkdirSync(project, { recursive: true });
  const m: Machine = { name, env, home, project, base: '', token: '', url: '', id: '', thread: '', busy: false, blocked: null, stops: false, wanted: false };
  m.url = cli(m, '--background');
  rememberInboxOf(dataDir);
  const registry = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  m.base = `http://127.0.0.1:${registry.port}`;
  m.token = registry.token;
  m.id = ((await (await fetch(`${m.base}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
  await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  void connection(m);
  const sent = await fetch(`${m.base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { subject: `Berths on ${name}`, body: `I'm looking at how ${name} keeps its berth times, so two ships can dock at once.`, project_path: project, agent_session: `ses-${name}`, agent_host: 'claude-code' } } }),
  });
  m.thread = /"thread_id\\?":\\?"(msg_[0-9A-Z]{26})/.exec(await sent.text())![1]!;
  return m;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shotsDir, { recursive: true });
  studio = await start('Studio');
  laptop = await start('Laptop');
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', laptop.base, '--back', studio.base);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await expect
      .poll(async () => ((await (await fetch(`${here.base}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }).machines.find((x) => x.id === there.id)?.state, { timeout: 45_000 })
      .toBe('online');
  }
});

test.afterAll(async () => {
  over = true;
  try {
    for (const context of contexts) await context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

for (const [from, of] of [['Studio', 'Studio'], ['Laptop', 'Laptop'], ['Studio', 'Laptop'], ['Laptop', 'Studio']] as const) {
  test(`${from}’s window shows what the session opened by hand on ${of} does`, async ({ browser }) => {
    const [here, there] = [from === 'Studio' ? studio : laptop, of === 'Studio' ? studio : laptop];
    const shots = `${of.toLowerCase()}-in-${from.toLowerCase()}`;
    await state(there, true);
    await new Promise((next) => setTimeout(next, 3_000));
    expect(there.wanted).toBe(false);

    // 1. Opened in the middle of the turn.
    const desk = await open(browser);
    const phone = await open(browser, true);
    for (const p of [desk, phone]) await p.goto(`${here.url}#thread=${there.thread}`);
    const strip = (p: Page) => p.locator('section.ib-pane [data-work-strip]');
    for (const p of [desk, phone]) {
      await expect(strip(p).locator('.ib-work-current')).toHaveText('Working', { timeout: 15_000 });
      await expect(strip(p).locator('.ib-work-meta')).toHaveText(/^([3-9]|\d\d+) s$/);
    }
    await expect.poll(() => there.wanted, { timeout: 10_000 }).toBe(true);
    await steps(there, tool('t1', 'Read', { file_path: '/w/src/berths.ts' }));
    for (const p of [desk, phone]) await expect(strip(p).locator('.ib-work-current')).toHaveText('Reading berths.ts');
    await steps(there, { kind: 'tool_end', id: 't1' }, tool('t2', 'Edit', { file_path: '/w/src/BerthMenu.tsx' }), { kind: 'tool_end', id: 't2', detail: '+12 −3' }, tool('t3', 'Bash', { command: 'bun test berths' }));
    for (const p of [desk, phone]) {
      await expect(strip(p).locator('.ib-work-current')).toHaveText('Running the tests');
      await expect(strip(p)).toBeInViewport({ ratio: 1 });
      // Nothing here can stop it, so nothing offers to.
      await expect(p.locator('[data-run-stop]')).toHaveCount(0);
      await expect(strip(p).locator('.ib-rstop')).toHaveCount(0);
    }
    await desk.waitForTimeout(400);
    await desk.screenshot({ path: join(shotsDir, `${shots}-1-working.png`) });
    await phone.screenshot({ path: join(shotsDir, `${shots}-1-working-phone.png`) });
    await desk.locator('[data-run-steps-reel]').click();
    const list = desk.locator('[data-run-steps-pop] [data-run-steps-list] li');
    await expect(list).toHaveCount(3);
    await expect(list.nth(2)).toContainText('Ran bun test berths');
    await desk.waitForTimeout(300);
    await desk.screenshot({ path: join(shotsDir, `${shots}-2-steps.png`) });
    await desk.locator('[data-run-steps-reel]').click();

    // It asks in its own terminal: the line says what for, until it is answered there.
    await state(there, true, 'permission');
    for (const p of [desk, phone]) await expect(strip(p).locator('.ib-work-current')).toHaveText('Waiting for your permission in the agent');
    await desk.waitForTimeout(400);
    await desk.screenshot({ path: join(shotsDir, `${shots}-3-waiting.png`) });
    await phone.screenshot({ path: join(shotsDir, `${shots}-3-waiting-phone.png`) });
    await state(there, true);
    for (const p of [desk, phone]) await expect(strip(p).locator('.ib-work-current')).toHaveText('Running the tests');

    // 2. Over: the line goes, and the next turn brings it back with nothing pressed.
    await steps(there, { kind: 'tool_end', id: 't3' }, { kind: 'turn_end' });
    await state(there, false);
    for (const p of [desk, phone]) await expect(p.locator('.ib-work-current')).toHaveCount(0);
    await steps(there, { kind: 'turn_start' }, tool('t4', 'Grep', { pattern: 'berthTimes' }));
    await state(there, true);
    for (const p of [desk, phone]) await expect(strip(p).locator('.ib-work-current')).toBeVisible();
    await state(there, false);
    for (const p of [desk, phone]) await expect(p.locator('.ib-work-current')).toHaveCount(0);

    for (const p of [desk, phone]) await p.context().close();
    await expect.poll(() => there.wanted, { timeout: 30_000 }).toBe(false);
  });
}

for (const [from, of] of [['Studio', 'Studio'], ['Laptop', 'Studio']] as const) {
  test(`${from}’s window stops what the session opened by hand on ${of} does`, async ({ browser }) => {
    const [here, there] = [from === 'Studio' ? studio : laptop, of === 'Studio' ? studio : laptop];
    there.stops = true;
    await state(there, true);
    for (const phone of [false, true]) {
      const page = await open(browser, phone);
      await page.goto(`${here.url}#thread=${there.thread}`);
      const strip = page.locator('section.ib-pane [data-work-strip]');
      const stop = strip.getByRole('button', { name: 'Stop', exact: true });
      await expect(stop).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => there.wanted, { timeout: 10_000 }).toBe(true);
      await steps(there, { kind: 'turn_start' }, tool(`s-${from}-${phone}`, 'Bash', { command: 'bun test berths' }));
      await expect(strip.locator('.ib-work-current')).toHaveText('Running the tests');
      const shot = `stop-${of.toLowerCase()}-in-${from.toLowerCase()}`;
      if (phone) await page.screenshot({ path: join(shotsDir, `${shot}-phone.png`) });
      else await shoot(page, `${shot}.png`);
      await (phone ? stop.tap() : stop.click());
      await expect(page.locator('.ib-work-current')).toHaveCount(0, { timeout: 10_000 });
      expect(there.busy).toBe(false);
      await page.context().close();
      await state(there, true);
    }
    await state(there, false);
    there.stops = false;
  });
}

test('a session opened by hand that was made a coordinator has the line in its chat, on both computers', async ({ browser }) => {
  const { serverSession } = (await (await fetch(`${laptop.base}/api/inbox/health`)).json()) as { serverSession: string };
  const made = await fetch(`${laptop.base}/api/inbox/coordinators`, { method: 'POST', headers: { Origin: laptop.base, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, thread_id: laptop.thread, name: 'Harbor desk' }) });
  expect(made.status, await made.clone().text()).toBe(200);
  await state(laptop, true);
  for (const here of [laptop, studio]) {
    const desk = await open(browser);
    await desk.goto(`${here.url}#thread=${laptop.thread}`);
    const chat = desk.locator(`[data-co-chat][data-thread-id="${laptop.thread}"]`);
    await expect(chat).toBeVisible({ timeout: 20_000 });
    await expect(chat.locator('[data-work-strip] .ib-work-current')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => laptop.wanted, { timeout: 10_000 }).toBe(true);
    await steps(laptop, tool(`c-${here.name}`, 'Bash', { command: 'bun test berths' }));
    await expect(chat.locator('[data-work-strip] .ib-work-current')).toHaveText('Running the tests');
    await expect(desk.locator('[data-run-stop]')).toHaveCount(0);
    await shoot(desk, `coordinator-in-${here.name.toLowerCase()}.png`);
    laptop.stops = true;
    const stop = chat.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeVisible({ timeout: 30_000 });
    await shoot(desk, `coordinator-stop-in-${here.name.toLowerCase()}.png`);
    await stop.click();
    await expect(chat.locator('.ib-work-current')).toHaveCount(0, { timeout: 10_000 });
    laptop.stops = false;
    await state(laptop, true);
    await desk.context().close();
  }
  await state(laptop, false);
});
