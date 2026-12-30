/**
 * Where each of a coordinator's threads runs (docs/agent-guides/inbox-coordinator.md, "Where it runs"), in a real browser
 * against two compiled Inboxes on loopback, linked both ways through the real CLI pairing. The person, 2026-12-14: "are
 * they working locally, on another machine, in the cloud, or in Conductor?" The coordinator and its threads live on
 * Laptop. In its Threads panel:
 *
 *  - Laptop's own window says nothing of a thread that runs there; Studio's names Laptop's computer, quietly;
 *  - an agent in the Conductor app has Conductor's badge, and in Studio's window still its computer's name;
 *  - an agent moved to boat has boat's badge on its icon and no computer's name, in both windows;
 *  - a cloud agent reads "Cloud", never the computer it is paired to;
 *  - the app and what it runs in (Rex, Herdr) are in the row's tooltip and screen reader name, never drawn as words.
 *
 * Move to boat is not offered yet and no cloud agent is paired here, so the window's list read is given one of each
 * (`inTheCloud`); the rest is the real list. PLACE_BEFORE=1 only takes the pictures (a build from before this). Pictures
 * go to PLANNOTATOR_PLACE_SHOTS (default .local/proof/coordinator-place). Made-up projects and people only. Build the
 * binary first (see inbox.spec.ts).
 */

import { expect, test, devices, type APIResponse, type Browser, type BrowserContext, type Page, type Route } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_PLACE_SHOTS ?? join(repo, '.local/proof/coordinator-place'));
const before = process.env.PLACE_BEFORE === '1';
const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-laptop-desk';
/** Laptop's name as the windows show it: as long as real ones are. */
const LAPTOP_NAME = "Maya's Mac mini";

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
const ids = { asks: '', here: '', boat: '', cloud: '', done: '' };
const SESSION = { asks: 'ses-laptop-asks', here: 'ses-laptop-here', boat: 'ses-laptop-boat', cloud: 'ses-laptop-cloud', done: 'ses-laptop-done' };
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-coordinator-place-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name === 'Laptop' ? LAPTOP_NAME : name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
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

/** An agent on Laptop writes (its `send_message`). */
async function say(session: string, args: Record<string, unknown>): Promise<{ thread_id: string; message_id: string }> {
  const res = await fetch(`${base(laptop)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result?: { structuredContent?: { thread_id: string; message_id: string } } };
  if (!json.result?.structuredContent) throw new Error(text.slice(0, 400));
  return json.result.structuredContent;
}

/** The coordinator's own command (its session's `plannotator inbox coordinator …`). */
async function coordinatorSays(body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
}

/** The coordinator brings a thread's open question up: only then does the thread need the person. */
async function bringUp(thread: string): Promise<void> {
  const got = await read<{ thread: { messages: { questions?: { message_id: string; key: string }[] }[] } }>(laptop, `/api/inbox/threads/${thread}`);
  const asked = got.thread.messages.flatMap((m) => m.questions ?? []).at(-1)!;
  await coordinatorSays({ verb: 'pass-up', item: `${asked.message_id}/${asked.key}`, why: 'It changes how every reply ends.' });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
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
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');

  chat = (await say(CHAT_SESSION, { subject: 'Release desk', body: 'I am keeping an eye on five threads.' })).thread_id;
  const steps = (done: number, total: number) => Array.from({ length: total }, (_, i) => ({ step: `Step ${i + 1}`, status: i < done ? 'done' : i === done ? 'doing' : 'todo' }));
  ids.asks = (await say(SESSION.asks, { subject: 'Reply box names who it writes to', body: ':::question\nShould Send keep the reply box open?\n\n- [ ] Keep it open\n- [ ] Close it\n:::', steps: steps(1, 5) })).thread_id;
  ids.here = (await say(SESSION.here, { subject: "Coordinator chat: the threads' reply box, its Threads tab and its phone layout", body: 'Wiring it.', steps: steps(2, 6) })).thread_id;
  ids.boat = (await say(SESSION.boat, { subject: 'Windows build', body: 'Building.', steps: steps(3, 4) })).thread_id;
  ids.cloud = (await say(SESSION.cloud, { subject: 'Nightly link check', body: 'Checking links.', steps: steps(0, 2) })).thread_id;
  ids.done = (await say(SESSION.done, { subject: 'OpenCode file attachments', body: 'Merged and released.' })).thread_id;
  const made = await fetch(`${base(laptop)}/api/inbox/coordinators`, {
    method: 'POST',
    headers: { Origin: base(laptop), 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession: (await read<{ serverSession: string }>(laptop, '/api/inbox/health')).serverSession, thread_id: chat, name: 'Release desk' }),
  });
  expect(made.status, await made.clone().text()).toBe(200);
  for (const thread of Object.values(ids)) await coordinatorSays({ verb: 'adopt', thread });
  await coordinatorSays({ verb: 'status', thread: ids.here, line: 'wiring the phone layout' });
  await coordinatorSays({ verb: 'done', thread: ids.done });
});

test.afterAll(async () => removeInboxScratch());

/** The window's list read answered whole, each agent in its computer's group (`apart=2` names them there only): what a stand-in below changes is what the window draws. */
function wholeList(route: Route): Promise<APIResponse> {
  const url = new URL(route.request().url());
  url.searchParams.delete('since');
  url.searchParams.delete('apart');
  return route.fetch({ url: url.href });
}

/** The window's list read, with one agent moved to boat and one a cloud agent; `apps`: also one in a Rex pane an Oh My Pi one in Herdr and one in Conductor. */
async function inTheCloud(context: BrowserContext, far: boolean, apps = false): Promise<void> {
  await context.route(/\/api\/inbox\/threads(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await wholeList(route);
    const list = (await response.json()) as { agents?: { machine?: string | null; agents: Record<string, unknown>[] }[] };
    if (!Array.isArray(list.agents)) return route.fulfill({ response, json: list });
    const group = list.agents.find((g) => (far ? g.machine === laptop.id : !g.machine || g.machine === laptop.id));
    if (group) {
      const agent = (session: string, over: Record<string, unknown>) => {
        const listed = group.agents.find((a) => a.session === session);
        if (listed) Object.assign(listed, over);
        else group.agents.push({ id: session, session, host: 'claude-code', project: null, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, ...over });
      };
      agent(SESSION.boat, { moved: { to: 'boat', state: 'there', thread_id: ids.boat, home: 'Laptop', branch: 'windows', uncommitted: 0, error: null } });
      agent(SESSION.cloud, { host: 'cloud-claude' });
      if (apps) {
        agent(SESSION.here, { place: { kind: 'rex', line: 'Rex · Release / checks' } });
        agent(SESSION.asks, { host: 'pi', runtime: 'oh-my-pi', runs_in: { in: 'herdr' } });
        agent(SESSION.done, { runs_in: { in: 'conductor' } });
      }
    }
    return route.fulfill({ response, json: list });
  });
}

const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((m) => m.effect?.getTiming().iterations !== Infinity).map((m) => m.finished.catch(() => {}))));
async function shot(page: Page, name: string, of?: string): Promise<void> {
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(250);
    await settled(page);
    const box = of ? await page.locator(of).first().boundingBox() : { x: 0, y: 0, ...page.viewportSize()! };
    const clip = box && { ...box, height: Math.min(box.height, 440) };
    await page.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-${name}-${scheme}.png`), ...(clip ? { clip } : {}) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

type Place = { words: string | null; badge: string | null };
/** Every worker's place as its row draws it. */
const places = (page: Page) =>
  page.evaluate((names) => Object.fromEntries(Object.entries(names).map(([key, id]) => {
    const el = document.querySelector(`[data-co-row="${id}"]`);
    return [key, el && { words: el.querySelector('[data-agent-place]')?.textContent ?? null, badge: el.querySelector('.ib-place [role="img"]')?.getAttribute('aria-label') ?? null }];
  })), ids) as Promise<Record<string, Place | null>>;

const expected = (where: 'Laptop' | 'Studio'): Record<string, Place> => {
  const on = { words: where === 'Studio' ? `on ${LAPTOP_NAME}` : null, badge: null };
  return { asks: on, here: on, done: on, boat: { words: null, badge: 'On boat' }, cloud: { words: 'in the Cloud', badge: null } };
};

/** Nothing on a row runs over another part of it, or out of it. */
async function rowsFit(page: Page): Promise<void> {
  const bad = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-co-row]')].flatMap((row) => {
    const line = row.querySelector('.ib-co-l1')!;
    const edge = row.getBoundingClientRect().right + 0.5;
    const boxes = [...line.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0);
    return boxes.flatMap((a, i) => [
      ...(a.right > edge ? [`${row.textContent}: past the edge`] : []),
      ...boxes.slice(i + 1).filter((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1).map(() => `${row.textContent}: overlaps`),
    ]);
  }));
  expect(bad).toEqual([]);
}

const row = (page: Page, thread: string) => page.locator(`[data-co-row="${thread}"]`);

async function check(page: Page, where: 'Laptop' | 'Studio', tag: string, phone: boolean): Promise<void> {
  await page.goto(`${(where === 'Laptop' ? laptop : studio).url}#thread=${chat}`);
  await expect(page.locator(`section.ib-pane[data-thread-id="${chat}"]`).first()).toBeVisible({ timeout: 30_000 });
  if (phone) await page.locator('[data-co-phone-toggle]').first().click();
  await expect(row(page, ids.here)).toBeVisible({ timeout: 30_000 });
  await page.locator('.ib-co-side [data-co-group-of="done"] .ib-co-fold').click();
  await expect(row(page, ids.done)).toBeVisible();
  if (!before) {
    await expect.poll(() => places(page), { timeout: 15_000 }).toEqual(expected(where));
    await rowsFit(page);
    // The checklist's count too, in both windows (#5140).
    await expect(row(page, ids.here).locator('.ib-co-steps')).toHaveText('2/6', { timeout: 15_000 });
    await expect(row(page, ids.here)).toHaveAttribute('title', where === 'Studio' ? /harbor · Claude Code · Maya's Mac mini/ : /^(?!.*Mac mini)/);
    await expect(row(page, ids.boat)).toHaveAttribute('title', /On boat/);
  }
  await shot(page, `${tag}-panel`, phone ? undefined : '.ib-co-dock');
}

for (const where of ['Laptop', 'Studio'] as const) {
  for (const device of ['desktop', 'phone'] as const) {
    test(`${where}'s window, ${device}: each worker's row says where it runs`, async ({ browser }: { browser: Browser }) => {
      test.setTimeout(180_000);
      const context = await browser.newContext({ ...(device === 'phone' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }), colorScheme: 'light', reducedMotion: 'reduce' });
      try {
        await inTheCloud(context, where === 'Studio');
        const page = await context.newPage();
        page.on('pageerror', (error) => errors.push(error.message));
        await check(page, where, `${where.toLowerCase()}-${device}`, device === 'phone');
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
}

for (const where of ['Laptop', 'Studio'] as const) {
  test(`${where}'s window: a row's tooltip and screen reader name say the app and what it runs in, and the row looks the same`, async ({ browser }: { browser: Browser }) => {
    test.skip(before, 'pictures only');
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      await inTheCloud(context, where === 'Studio', true);
      const page = await context.newPage();
      await page.goto(`${(where === 'Laptop' ? laptop : studio).url}#thread=${chat}`);
      const on = where === 'Studio' ? ` on ${LAPTOP_NAME}` : '';
      const named = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      await expect(row(page, ids.here)).toHaveAccessibleName(named(`wiring the phone layout${on} Claude Code in Rex, Release, checks`), { timeout: 30_000 });
      await expect(row(page, ids.here)).toHaveAttribute('title', /Claude Code in Rex · Release \/ checks/);
      await expect(row(page, ids.asks)).toHaveAccessibleName(named(`${on} Oh My Pi in Herdr`.trim()));
      await expect(row(page, ids.asks).locator('[data-mark="oh-my-pi"]')).toBeVisible();
      await expect(row(page, ids.boat)).toHaveAccessibleName(/Claude Code On boat/);
      await expect(row(page, ids.cloud)).toHaveAccessibleName(/in the Cloud Claude Code routine/);
      await page.locator('.ib-co-side [data-co-group-of="done"] .ib-co-fold').click();
      await expect(row(page, ids.done)).toHaveAccessibleName(named(`${on} Claude Code In Conductor`.trim()));
      expect((await places(page)).done).toEqual({ words: on.trim() || null, badge: 'In Conductor' });
      await expect(row(page, ids.done).locator('.ib-place-img')).toBeVisible();
      // Nothing of it is drawn: no word of the app or terminal takes room on the row.
      expect(await row(page, ids.here).evaluate((el) => [...el.querySelectorAll('.ib-co-agent .ib-sr')].every((s) => s.getBoundingClientRect().width <= 1))).toBe(true);
      await rowsFit(page);
      await shot(page, `${where.toLowerCase()}-desktop-apps`, '.ib-co-dock');
    } finally {
      await context.close();
    }
  });
}

// Real linked coordinator and adoption. Supply running sessions in the list, as above, without starting agent CLIs.
const graphShots = resolve(process.env.PLANNOTATOR_GRAPH_SHOTS ?? join(repo, '.local/proof/machine-graph'));
const extra = new Map<string, string>();
async function runningAgents(context: BrowserContext, count: number, changes?: { worker: string; started: number; offline: boolean }) {
  await context.route(/\/api\/inbox\/threads(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await wholeList(route);
    const list = await response.json();
    const group = list.agents?.find((g: { machine?: string }) => (g.machine ?? laptop.id) === laptop.id);
    if (!group) return route.fulfill({ response, json: list });
    if (changes?.offline) list.machines.find((machine: { id: string }) => machine.id === studio.id).state = 'offline';
    for (const section of list.sections) for (const row of section.threads) {
      const id = row.thread_id;
      if (!Object.values(ids).includes(id) && !extra.has(id) && id !== changes?.worker) continue;
      const session = row.author.session;
      const agent = group.agents.find((a: { session: string }) => a.session === session);
      const moved = count > 1 && (id === ids.boat || id === ids.cloud || id === changes?.worker || extra.get(id) === 'Conductor');
      const live = { id: session, session, host: 'claude-code', project: null, state: id === ids.asks ? 'waiting' : 'idle', waiting: 0, live: true,
        started_at: null, last_seen_at: null, ...(moved ? { moved: { to: extra.has(id) ? 'conductor' : 'boat', state: 'there', thread_id: id } } : {}) };
      if (agent) Object.assign(agent, live);
      else group.agents.push(live);
      row.session_ended = changes ? (id === ids.cloud && changes.started < 1) || (id === changes.worker && changes.started < 2) : false;
      if (count > 2 && (id === ids.here || extra.has(id))) {
        row.addressee = null;
        row.author.machine = id === ids.here ? studio.id : 'ibx_' + session;
        row.author.machine_name = extra.get(id) ?? studio.name;
      }
    }
    await route.fulfill({ response, json: list });
  });
}

async function graphShot(page: Page, name: string, phone: boolean) {
  if (name !== 'button') await page.mouse.move(1, 1);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveClass(colorScheme === 'light' ? /\blight\b/ : /^(?!.*\blight\b)/);
    await settled(page);
    const clip = !phone && (name === 'button' || name === 'filtered') ? { x: 920, y: 0, width: 520, height: 430 } : undefined;
    await page.screenshot({ path: join(graphShots, `${name}-${colorScheme}.png`), clip });
  }
}

for (const mode of ['single', 'two', 'local', 'linked', 'phone', 'eight'] as const) {
  test(`machine graph in Threads: ${mode}`, async ({ browser }) => {
    test.skip(before, 'pictures only');
    const phone = mode === 'phone';
    const far = mode === 'linked' || phone;
    const count = mode === 'single' ? 1 : mode === 'two' ? 2 : mode === 'eight' ? 8 : 3;
    if (mode === 'single') await bringUp(ids.asks);
    if (count === 8) {
      for (const [i, name] of ['Office', 'Build server', 'Workstation', 'Notebook', 'Conductor'].entries()) {
        const { thread_id } = await say('ses-extra-' + i, { subject: ['Check mobile spacing', 'Test Linux packages', 'Review translations', 'Update release notes', 'Run smoke tests'][i], body: 'In progress.' });
        extra.set(thread_id, name);
        await coordinatorSays({ verb: 'adopt', thread: thread_id });
      }
    }
    const context = await browser.newContext({ ...(phone ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }), colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      await runningAgents(context, count);
      const page = await context.newPage();
      await page.goto(`${(far ? studio : laptop).url}#thread=${chat}`);
      if (phone) await page.locator('[data-co-phone-toggle]').first().click();
      await expect(row(page, ids.asks)).toBeVisible();
      const trigger = page.getByRole('button', { name: 'Where agents are running' });
      const graph = page.getByRole('dialog', { name: 'Where agents are running' });
      if (count === 1) {
        await expect(trigger).toHaveCount(0);
        return;
      }
      await expect(trigger).toBeVisible();
      if (mode === 'local') {
        await trigger.hover();
        await expect(page.locator('[data-pn-tooltip]')).toHaveText('Where agents are running');
        await graphShot(page, 'button', false);
      }
      await trigger.click();
      const nodes = graph.getByRole('list').getByRole('button');
      await expect(nodes).toHaveCount(count);
      await expect(nodes.first()).toHaveAccessibleName((count === 2 ? 'This computer, 2 agents' : 'This computer, 1 agent') + (far ? '' : ', 1 needs you'));
      if (count === 3) await expect(nodes.nth(1)).toHaveAccessibleName(far ? LAPTOP_NAME + ', 1 agent, 1 needs you' : 'Studio, 1 agent');
      if (count === 8) {
        await expect(nodes.locator('bdi')).toHaveText(['This computer', 'Build server', 'Notebook', 'Office', 'Studio', 'Workstation', 'boat', 'Conductor']);
      }
      if (mode !== 'linked') await graphShot(page, mode === 'local' ? 'three' : mode, phone);
      await page.keyboard.press('Escape');
      await expect(graph).toBeHidden();
      if (!phone) await expect(trigger).toBeFocused();
      await trigger.click();
      // A press beside the tray, over a thread's row, closes the tray and leaves the row alone.
      const under = (await row(page, ids.asks).boundingBox())!;
      const [x, y] = [under.x + under.width - 12, under.y + 14];
      if (phone) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await expect(graph).toBeHidden();
      await page.waitForTimeout(400);
      await expect(page.locator('[data-co-row][aria-expanded="true"]')).toHaveCount(0);
      await trigger.click();
      if (mode === 'linked') {
        await nodes.first().focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('[data-co-row]')).toHaveCount(1);
        await expect(row(page, ids.here)).toBeVisible();
      } else {
        await graph.getByRole('button', { name: 'boat, 2 agents' }).click();
        await expect(page.locator('[data-co-row]')).toHaveCount(2);
        await expect(row(page, ids.boat)).toBeVisible();
        await expect(row(page, ids.cloud)).toBeVisible();
      }
      await expect(graph).toBeHidden();
      // The lit button is the only sign of the choice: the panel has its rows and their headings, and no other words.
      await expect(trigger).toHaveAttribute('data-on', '');
      await expect(trigger).toHaveAccessibleName(`Where agents are running, showing ${mode === 'linked' ? 'This computer' : 'boat'}`);
      expect(await page.locator('.ib-co-side').evaluate((panel) => {
        const words: string[] = [];
        const walk = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const at = walk.currentNode.parentElement!;
          if (walk.currentNode.textContent!.trim() && at.checkVisibility() && !at.closest('[data-co-row], .ib-co-gh')) words.push(walk.currentNode.textContent!);
        }
        return words;
      })).toEqual([]);
      if (mode === 'local') await graphShot(page, 'filtered', false);
      // All threads again: the coordinator points at one the choice hides, or the person presses the key again, or You.
      if (mode === 'local') await coordinatorSays({ verb: 'point', thread: ids.asks });
      else {
        await trigger.click();
        const key = nodes.and(page.locator('[aria-pressed="true"]'));
        await expect(key).toHaveCount(1);
        await (mode === 'linked' ? key : graph.getByRole('button', { name: 'You, all threads' })).click();
        await expect(graph).toBeHidden();
      }
      await expect(row(page, ids.asks)).toBeVisible();
      await expect(trigger).not.toHaveAttribute('data-on');
    } finally {
      // A list read still in the route above would fail as its context goes.
      await context.unrouteAll({ behavior: 'ignoreErrors' });
      await context.close();
    }
  });
}

test('machine graph in Threads: updates in place, cancels motion and distinguishes offline from zero', async ({ browser }) => {
  test.skip(before, 'pictures only');
  const context = await browser.newContext({ reducedMotion: 'no-preference' });
  try {
    const { thread_id: worker } = await say('ses-release-check', { subject: 'Check the release', body: 'Getting ready.' });
    await coordinatorSays({ verb: 'adopt', thread: worker });
    const changes = { worker, started: 0, offline: false };
    await runningAgents(context, 3, changes);
    const page = await context.newPage();
    await page.goto(laptop.url + '#thread=' + chat);
    await page.getByRole('button', { name: 'Where agents are running' }).click();
    const graph = page.getByRole('dialog', { name: 'Where agents are running' });
    const boat = graph.getByRole('button', { name: /^boat,/ });
    await expect(boat).toHaveAccessibleName('boat, 1 agent');
    await settled(page);

    // Slow the trip down so two real list updates land during it. A burst must keep the original rider.
    await graph.evaluate((el) => {
      new MutationObserver(() => {
        for (const animation of el.getAnimations({ subtree: true })) animation.playbackRate = 0.001;
      }).observe(el, { subtree: true, childList: true, attributes: true });
    });
    const riding = () => graph.evaluate((el) => [...el.querySelectorAll('.ib-co-rider')].flatMap((rider) => rider.getAnimations()).length);
    const visibleDigits = () => boat.locator('.ib-co-count').evaluate((counter) => {
      const { top, bottom } = counter.getBoundingClientRect();
      return [...counter.children].filter((digit) => {
        const rect = digit.getBoundingClientRect();
        return rect.bottom > top && rect.top < bottom && getComputedStyle(digit).opacity !== '0';
      }).map((digit) => digit.textContent);
    });
    changes.started = 1;
    await say(SESSION.cloud, { reply_to: ids.cloud, body: 'Checking the latest links.' });
    await expect.poll(riding).toBe(1);
    const trip = await graph.evaluateHandle((el) => [...el.querySelectorAll('.ib-co-rider')].flatMap((rider) => rider.getAnimations())[0]);
    changes.started = 2;
    await say('ses-release-check', { reply_to: worker, body: 'Building the release.' });
    await expect(boat).toHaveAccessibleName('boat, 3 agents');
    expect(await trip.evaluate((animation) => animation.playState)).toBe('running');
    expect(await riding()).toBe(1);
    expect(await visibleDigits()).toEqual(['1']);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(riding).toBe(0);
    await expect(boat).toHaveAccessibleName('boat, 3 agents');
    expect(await visibleDigits()).toEqual(['3']);
    changes.started = 0;
    changes.offline = true;
    await say(SESSION.cloud, { reply_to: ids.cloud, body: 'Checks complete.' });
    await expect(boat).toHaveAccessibleName('boat, 1 agent');
    await expect(graph.getByRole('button', { name: /Studio, offline/i })).toContainText('—');
    expect(await riding()).toBe(0);
    expect(await visibleDigits()).toEqual(['1']);
  } finally {
    await context.close();
  }
});
