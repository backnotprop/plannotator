/**
 * A linked computer's agent in this window: its live action and its steps popover (mark `run-steps`;
 * docs/agent-guides/inbox-launch.md, "A linked computer's launch"), proved in a real browser against two compiled
 * Inboxes on loopback, linked through the real CLI pairing, each running its own launched Pi (tests/helpers/fake-pi/).
 * Both ways: Studio's window shows Laptop's agent, and Laptop's window shows Studio's.
 *
 *  1. Working: the line shows in the other computer's window, and a step taken after it opened arrives with no reload;
 *     pressing the line opens every step.
 *  2. Finished: "Pi worked for … · 6 steps" under the answer opens the same list, in place; after a reload too.
 *  3. A phone-sized window shows the same.
 *
 * Pictures go to PLANNOTATOR_LINKED_STEPS_SHOTS (default .local/proof/linked-live-steps). Temp HOME and
 * PLANNOTATOR_DATA_DIR for each Inbox, NO_BROWSER: the person's Inbox is never touched. Build the binary first (see
 * inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { expectWorkStop } from './work-strip';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { nextPostAnswer } from './page-answer';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_LINKED_STEPS_SHOTS ?? join(repo, '.local/proof/linked-live-steps'));

interface Machine {
  name: string;
  env: Record<string, string>;
  home: string;
  base: string;
  url: string;
  id: string;
  fake: FakePi;
  thread: string;
}

const contexts: BrowserContext[] = [];
let studio: Machine;
let laptop: Machine;

const tool = (id: string, toolName: string, args: Record<string, unknown>, waitMs = 300) => ({ waitMs, event: { type: 'tool_execution_start', toolCallId: id, toolName, args } });
const done = (id: string, extra: Record<string, unknown> = {}, waitMs = 300) => ({ waitMs, event: { type: 'tool_execution_end', toolCallId: id, result: { content: [] }, isError: false, ...extra } });
const think = (delta: string, waitMs = 300) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } } });

/** Six steps: Pi waits inside the fourth (the gate) until the other computer's window is open on its thread. */
const stepsOn = (name: string) => [
  think('Find where the berth times are kept first.'),
  tool('t1', 'read', { path: `src/${name}Berths.ts` }),
  done('t1'),
  tool('t2', 'edit', { path: 'src/BerthMenu.tsx' }),
  done('t2'),
  tool('t3', 'bash', { command: 'bun test berths', description: 'Running the tests' }),
  { gate: 'more' },
  done('t3', { isError: true }),
  tool('t4', 'grep', { pattern: 'berthTimes' }),
  done('t4'),
  think('Two ships can dock at once, so the store has to keep both.'),
];
const ANSWER = 'Both ships keep their berth now';

async function open(browser: Browser, phone = false): Promise<Page> {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' } : { viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  contexts.push(context);
  return context.newPage();
}

async function shoot(p: Page, name: string): Promise<void> {
  mkdirSync(shotsDir, { recursive: true });
  for (const colorScheme of ['dark', 'light'] as const) {
    await p.emulateMedia({ colorScheme });
    await p.waitForTimeout(400);
    await p.screenshot({ path: join(shotsDir, `${name}-${colorScheme}.png`) });
  }
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.home, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

async function start(name: string): Promise<Machine> {
  const root = inboxScratch(`plannotator-linked-steps-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const m: Machine = { name, env, home, fake, base: '', url: '', id: '', thread: '' };
  m.url = cli(m, '--background');
  rememberInboxOf(dataDir);
  m.base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  m.id = ((await (await fetch(`${m.base}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
  await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  const project = join(home, 'harbor');
  mkdirSync(project, { recursive: true });
  const seeded = await fetch(`${m.base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: `The harbor app builds on ${name}.`, project_path: project, agent_session: 'ses-seed', agent_host: 'pi' } } }),
  });
  expect(seeded.status).toBe(200);
  return m;
}

/** The person starts Pi in that computer's own window; it stops inside its fourth step. */
async function startPi(browser: Browser, m: Machine): Promise<void> {
  m.fake.configure({ steps: stepsOn(m.name), hold: true, answer: ANSWER });
  const p = await open(browser);
  await p.goto(m.url);
  await p.locator('.ib-side [data-open-compose]').click();
  const d = p.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill(`Let two ships dock at once on ${m.name}.`);
  const answer = await nextPostAnswer<{ thread_id: string }>(p, '/api/inbox/messages');
  await d.locator('[data-compose-send]').click();
  m.thread = (await answer()).thread_id;
  await p.goto(`${m.url}#thread=${m.thread}`);
  await expect(p.locator('.ib-work-current')).toHaveText('Running the tests', { timeout: 30_000 });
  await p.context().close();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await start('Studio');
  laptop = await start('Laptop');
});

test.afterAll(async () => {
  try {
    for (const m of [studio, laptop]) m?.fake.stopAll();
    for (const context of contexts) await context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test('each linked computer’s window shows the other’s agent: its steps as it takes them, and all of them once it is done', async ({ browser }) => {
  for (const m of [studio, laptop]) await startPi(browser, m);
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', laptop.base, '--back', studio.base);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await expect
      .poll(async () => ((await (await fetch(`${here.base}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }).machines.find((x) => x.id === there.id)?.state, { timeout: 45_000 })
      .toBe('online');
  }

  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    const shots = `${there.name.toLowerCase()}-in-${here.name.toLowerCase()}`;
    const desk = await open(browser);
    const phone = await open(browser, true);
    for (const p of [desk, phone]) {
      await p.goto(`${here.url}#thread=${there.thread}`);
      await expectWorkStop(p.locator('section.ib-pane:has([data-work-strip])'), p === phone);
    }
    // 1. Working: the steps so far, read on the computer that runs the agent.
    for (const p of [desk, phone]) {
      await expect(p.locator('.ib-work-current')).toHaveText('Running the tests', { timeout: 30_000 });
      await expect(p.locator('[data-work-strip] .ib-work-meta')).toHaveText(/^\d+ (s|min)$/);
    }
    // Pi goes on: its next steps arrive as they happen.
    there.fake.configure({ steps: stepsOn(there.name), hold: true, open: ['more'], answer: ANSWER });
    for (const p of [desk, phone]) {
      await expect(p.locator('.ib-work-current')).toHaveText('Thinking', { timeout: 15_000 });
      await expect(p.locator('[data-work-strip] .ib-work-meta')).toHaveText(/^\d+ (s|min)$/);
    }
    await desk.locator('[data-run-steps-reel]').click();
    const list = desk.locator('[data-run-steps-pop] [data-run-steps-list] li');
    await expect(list).toHaveCount(6);
    await expect(list.nth(4)).toContainText(`Read ${there.name}Berths.ts`);
    await expect(list.nth(2)).toContainText('Running the tests');
    await expect(list.nth(2)).toHaveAttribute('data-failed', '');
    await list.nth(2).locator('button.ib-rsl-head').click();
    await expect(list.nth(2).locator('.ib-rsl-detail')).toHaveText('bun test berths');
    await shoot(desk, `${shots}-1-working`);
    await shoot(phone, `${shots}-1-working-phone`);
    await desk.locator('[data-run-steps-reel]').click();
    await expect(desk.locator('[data-run-steps-pop]')).toHaveCount(0);

    // 2. Finished: the sum stays under the answer, and opens the same list; a reload reads it there again.
    there.fake.configure({ steps: stepsOn(there.name), hold: false, answer: ANSWER });
    for (const p of [desk, phone]) await expect(p.locator('[data-run-steps-done] button')).toHaveText(/^Pi worked for .+ · 6 steps$/, { timeout: 30_000 });
    await desk.reload();
    for (const p of [desk, phone]) {
      await p.locator('[data-run-steps-done] button').click();
      await expect(p.locator('[data-run-steps-pop] [data-run-steps-list] li')).toHaveCount(6);
      await expect(p.locator('[data-run-steps-pop]')).toBeInViewport({ ratio: 1 });
    }
    await shoot(desk, `${shots}-2-finished`);
    await shoot(phone, `${shots}-2-finished-phone`);
    for (const p of [desk, phone]) await p.context().close();
  }
});
