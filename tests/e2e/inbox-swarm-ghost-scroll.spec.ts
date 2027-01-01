/**
 * The ghost thread's scroll (packages/inbox/swarm/GhostPane.tsx, followEnd.ts), on two linked compiled Inboxes: the
 * swarm is on Laptop, and its ghost thread is read in Laptop's window and, as a linked computer's, in Studio's.
 * Scrolled up, by a little or a lot, whatever comes (words, a burst, an edit or older words above, a late picture)
 * leaves what is read where it is, in every frame. At the end, and after a Send, it follows the newest words.
 * And its words: each one said while it is open shows, however close to the one before, with no read after the last.
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_BRIDGE_POLL_PATH, INBOX_TAGS_POLL_FIELD } from '../../packages/shared/inbox/connection';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';
const PI = { host: 'pi', session: '7a1c2d3e-4f50-4a61-8b72-c3d4e5f6a7b8' };
const PICTURE = '/pictures/late.png';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string }
interface Ghost { ghost: { id: string; body: string }[] }

let studio: Machine;
let laptop: Machine;
let thread = '';
let said = 0;
const agents: SimAgent[] = [];
const stops: (() => Promise<void>)[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-ghost-scroll-${name.toLowerCase()}-`);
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

async function post(path: string, body: unknown): Promise<void> {
  const answer = await fetch(`${base(laptop)}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect(answer.status, await answer.text()).toBeLessThan(300);
}
const swarm = (ask: Record<string, unknown>) => post('/api/inbox/swarm', { ...ask, thread, by: PI });
/** An agent's words in the ghost thread; the last words said. */
async function say(): Promise<string> {
  const words = `Note ${++said}: the search page reads its index from the nightly build.`;
  await swarm({ action: 'say', text: `${words}\n\n${'It holds every title and heading, and the words under each. '.repeat(1 + (said % 4))}` });
  return words;
}

const pane = (page: Page) => page.locator('[data-ghost-pane]');
const message = (page: Page, words: string) => pane(page).locator('[data-ghost-message]', { hasText: words });
const fromEnd = (page: Page) => page.locator('[data-ghost-body]').evaluate((body) => body.scrollHeight - body.clientHeight - body.scrollTop);

async function openGhost(page: Page, m: Machine): Promise<void> {
  await page.goto(`${m.url}#thread=${thread}`);
  await page.locator('[data-ghost-button]').click({ timeout: 30_000 });
  await expect(message(page, `Note ${said}:`)).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(1);
}

/** The person's own wheel, over the ghost thread. */
async function wheel(page: Page, dy: number): Promise<void> {
  await page.locator('[data-ghost-body]').hover();
  await page.mouse.wheel(0, dy);
  await page.waitForTimeout(400);
}

/** From now on, in every frame, the top of the message across the middle of the view. Answers how far it ever was from where it started. */
async function watch(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const body = document.querySelector('[data-ghost-body]')!;
    const view = body.getBoundingClientRect();
    const all = [...body.querySelectorAll('[data-ghost-message]')];
    const el = all.find((one) => one.getBoundingClientRect().bottom > view.top + view.height / 2)!;
    const top = () => el.getBoundingClientRect().top - body.getBoundingClientRect().top;
    const from = top();
    const state = { most: 0 };
    (window as unknown as { ghostWatch: typeof state }).ghostWatch = state;
    const frame = () => {
      if ((window as unknown as { ghostWatch: typeof state }).ghostWatch !== state) return;
      state.most = el.isConnected ? Math.max(state.most, Math.abs(top() - from)) : Infinity;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return async () => {
    await page.waitForTimeout(300);
    return page.evaluate(() => (window as unknown as { ghostWatch: { most: number } }).ghostWatch.most);
  };
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  said = 0;
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  const quill = scratchProject(join(laptop.root, 'code'), 'quill-docs');
  const sim = await SimAgent.connect({ binary, env: laptop.env, name: 'Pi', host: 'pi', cwd: laptop.root });
  agents.push(sim);
  await sim.send({ project_path: quill, subject: 'Search index', body: 'The search index rebuilds every night.' });
  live(laptop, PI, quill);
  const page = await browser.newPage();
  await page.goto(laptop.url);
  await page.locator('.ib-side [data-open-compose]').first().click();
  const dialog = page.locator('dialog[data-compose]');
  const to = dialog.locator('.ib-cp-tobtn').first();
  await expect(to).not.toHaveAttribute('data-loading', /.*/, { timeout: 20_000 });
  await to.click();
  await dialog.locator(`[data-compose-session="${PI.session}"]`).click();
  await dialog.getByRole('textbox', { name: 'Message' }).fill('Rewrite the quill-docs search page.');
  await dialog.locator('[data-swarm-badge]').click();
  await dialog.locator('[data-compose-send]').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await page.close();
  await expect
    .poll(async () => {
      const list = await read<{ sections: { threads: { thread_id: string; swarm?: true }[] }[] }>(laptop, '/api/inbox/threads');
      return (thread = list.sections.flatMap((s) => s.threads).find((t) => t.swarm)?.thread_id ?? '');
    }, { timeout: 30_000 })
    .not.toBe('');
  await swarm({ action: 'join' });
  for (let i = 0; i < 40; i++) await say();
});

test.afterAll(async () => {
  try {
    for (const stop of stops.splice(0)) await stop().catch(() => {});
    for (const agent of agents.splice(0)) await agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

for (const [where, width, far] of [['this computer', 1440, false], ['a phone', 390, false], ['a linked computer', 1440, true]] as const) {
  test(`${where}: scrolled up, new words leave what is read where it is; at the end, and after a Send, they are followed`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    await openGhost(page, far ? studio : laptop);

    for (const up of [60, 1500]) {
      await wheel(page, -up);
      const moved = await watch(page);
      await expect(message(page, await say())).toHaveCount(1, { timeout: 15_000 });
      const burst = await Promise.all([say(), say(), say(), say()]);
      for (const words of burst) await expect(message(page, words)).toHaveCount(1, { timeout: 15_000 });
      expect(await moved(), `scrolled up ${up}`).toBeLessThan(1);
      await wheel(page, 100_000);
      expect(await fromEnd(page)).toBeLessThanOrEqual(1);
    }

    for (let i = 0; i < 2; i++) {
      await expect(message(page, await say())).toBeInViewport({ timeout: 15_000 });
      await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(1);
    }

    await wheel(page, -900);
    const mine = `Mine ${where}, after note ${said}.`;
    await pane(page).locator('[data-ghost-input]').fill(mine);
    await pane(page).locator('[data-ghost-send]').click();
    await expect(message(page, mine)).toBeInViewport({ timeout: 15_000 });
    await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(1);
  });
}

test('words that come while the wheel still moves, or to a window in the background, never pull the view down', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 844 });
  await openGhost(page, laptop);
  await page.locator('[data-ghost-body]').hover();
  await page.evaluate(() => {
    const body = document.querySelector('[data-ghost-body]')!;
    const w = window as unknown as { down: number };
    w.down = 0;
    let last = body.scrollTop;
    const frame = () => {
      w.down = Math.max(w.down, body.scrollTop - last);
      last = body.scrollTop;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const posts: Promise<string>[] = [];
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, -25);
    if (i % 10 === 3) posts.push(say());
    await page.waitForTimeout(25);
  }
  for (const words of await Promise.all(posts)) await expect(message(page, words)).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { down: number }).down)).toBeLessThan(1);
  expect(await fromEnd(page)).toBeGreaterThan(900);

  const moved = await watch(page);
  const hide = (hidden: boolean) =>
    page.evaluate((now) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => now });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (now ? 'hidden' : 'visible') });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  const late = await say();
  await page.waitForTimeout(500);
  await hide(false);
  await expect(message(page, late)).toHaveCount(1, { timeout: 15_000 });
  expect(await moved()).toBeLessThan(1);
});

test('what changes above (an edit, a late picture, older words) leaves what is read where it is', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 844 });
  let shown = (read: Ghost): Ghost => ({ ...read, ghost: read.ghost.slice(10) });
  await page.route(/\/swarm(\?|$)/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: shown((await answer.json()) as Ghost) });
  });
  let drawPicture = () => {};
  const held = new Promise<void>((done) => (drawPicture = done));
  await page.route(/\/image\?path=.*late\.png/, async (route) => {
    await held;
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="260"><rect width="300" height="260" fill="teal"/></svg>' });
  });
  await openGhost(page, laptop);
  await wheel(page, -1500);
  const first = pane(page).locator('[data-ghost-message]').first();
  /** Two messages over the first one in view: near enough that its lazy picture loads. */
  const above = await page.locator('[data-ghost-body]').evaluate((body) => {
    const all = [...body.querySelectorAll('[data-ghost-message]')];
    return all[all.findIndex((one) => one.getBoundingClientRect().bottom > body.getBoundingClientRect().top) - 2]!.getAttribute('data-ghost-message');
  });
  const edited = (read: Ghost, more: string) => read.ghost.map((one) => (one.id === above ? { ...one, body: `${one.body}\n\n${more}` } : one));
  const again = (text: string) => swarm({ action: 'doing', text });

  const moved = await watch(page);
  shown = (read) => ({ ...read, ghost: edited(read, `Edited.\n\n- one\n- two\n- three\n\n![Late](${PICTURE})`).slice(10) });
  await again('Editing');
  await expect(pane(page).getByText('Edited.')).toHaveCount(1, { timeout: 15_000 });
  expect(await moved(), 'an edit above').toBeLessThan(1);

  const before = await page.locator('[data-ghost-body]').evaluate((body) => body.scrollHeight);
  drawPicture();
  await expect.poll(() => page.locator('[data-ghost-body]').evaluate((body) => body.scrollHeight)).toBeGreaterThan(before + 100);
  expect(await moved(), 'a late picture above').toBeLessThan(1);

  shown = (read) => ({ ...read, ghost: edited(read, 'Edited.') });
  await again('Older words');
  await expect(first).toContainText('Note 1:', { timeout: 15_000 });
  expect(await moved(), 'older words above').toBeLessThan(1);
});

const SWARM_PATH = /\/swarm(\?|$)/;
/** What the window asks of the ghost thread from now on: `seen` or `read`. */
function asks(page: Page): string[] {
  const made: string[] = [];
  page.on('request', (request) => {
    if (SWARM_PATH.test(request.url())) made.push(request.method() === 'POST' ? 'seen' : 'read');
  });
  return made;
}
/** Nothing more is asked once all is shown. */
async function quiet(page: Page, made: string[]): Promise<void> {
  await page.waitForTimeout(1_000);
  const at = made.length;
  await page.waitForTimeout(1_500);
  expect(made.length, made.join(' ')).toBe(at);
}
const shows = async (page: Page, words: string[]) => {
  for (const one of words) await expect(message(page, one)).toHaveCount(1, { timeout: 2_000 });
};

for (const far of [false, true]) {
  test(`${far ? 'a linked computer' : 'this computer'}: words that come right after others show, in one window and in two`, async ({ page, context }) => {
    test.setTimeout(120_000);
    const m = far ? studio : laptop;
    await openGhost(page, m);
    await quiet(page, []);
    const made = asks(page);
    for (const count of [2, 5, 2, 5]) {
      const words: string[] = [];
      for (let i = 0; i < count; i++) words.push(await say());
      await shows(page, words);
      await quiet(page, made);
    }
    const other = await context.newPage();
    await openGhost(other, m);
    for (let round = 0; round < 6; round++) {
      const words = [await say(), await say()];
      await shows(page, words);
      await shows(other, words);
    }
  });
}

test('words said as the last ones are marked seen show', async ({ page }) => {
  await openGhost(page, laptop);
  await quiet(page, []);
  let second = '';
  await page.route(SWARM_PATH, async (route) => {
    const answer = await route.fetch();
    if (!second && route.request().method() === 'POST') second = await say();
    await route.fulfill({ response: answer });
  });
  const first = await say();
  await shows(page, [first]);
  expect(second).not.toBe('');
  await shows(page, [second]);
});

test("an answer older than what is drawn, a read's or a Send's, takes no words away", async ({ page }) => {
  await openGhost(page, laptop);
  await quiet(page, []);
  let answerLate = () => {};
  const late = new Promise<void>((done) => (answerLate = done));
  const held: Promise<void>[] = [];
  let holdSeen = true;
  await page.route(SWARM_PATH, async (route) => {
    const sent = route.request().postData() ?? '';
    const answer = await route.fetch();
    if ((holdSeen && sent.includes('"seen"')) || sent.includes('"say"')) {
      holdSeen = false;
      held.push(late.then(() => route.fulfill({ response: answer })));
    } else await route.fulfill({ response: answer });
  });
  const first = await say();
  await shows(page, [first]);
  await pane(page).locator('[data-ghost-input]').fill('Mine, answered late.');
  await pane(page).locator('[data-ghost-send]').click();
  await shows(page, ['Mine, answered late.']);
  const last = await say();
  await shows(page, [last]);
  expect(held).toHaveLength(2);
  // In every change of the list: a later read can bring back what an old answer took away.
  await page.evaluate(() => {
    const body = document.querySelector('[data-ghost-body]')!;
    const count = () => body.querySelectorAll('[data-ghost-message]').length;
    const w = window as unknown as { fewest: number; most: number };
    w.most = w.fewest = count();
    new MutationObserver(() => (w.fewest = Math.min(w.fewest, count()))).observe(body, { childList: true });
  });
  answerLate();
  await Promise.all(held);
  await expect(pane(page).locator('[data-ghost-input]')).toHaveValue('');
  await page.waitForTimeout(300);
  await shows(page, [first, 'Mine, answered late.', last]);
  expect(await page.evaluate(() => (window as unknown as { fewest: number; most: number }).most - (window as unknown as { fewest: number }).fewest)).toBe(0);
});

for (const how of ['fails', 'does not clear the count'] as const) {
  test(`marking them seen ${how}: no read after another`, async ({ page }) => {
    const unread = (swarm: object | null | undefined) => swarm && { ...swarm, ghost_unread: 1 };
    await page.route(new RegExp(`/threads/${thread}(\\?|$)`), async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const answer = await route.fetch();
      const read = (await answer.json()) as { thread: { swarm?: object } };
      await route.fulfill({ response: answer, json: { ...read, thread: { ...read.thread, swarm: unread(read.thread.swarm) } } });
    });
    await page.route(SWARM_PATH, async (route) => {
      if (how === 'fails' && route.request().method() === 'POST') return route.fulfill({ status: 500, json: { error: 'No.' } });
      const answer = await route.fetch();
      const read = (await answer.json()) as Ghost & { swarm: object };
      await route.fulfill({ response: answer, json: { ...read, swarm: unread(read.swarm) } });
    });
    const made = asks(page);
    await page.goto(`${laptop.url}#thread=${thread}`);
    await page.locator('[data-ghost-button]').click({ timeout: 30_000 });
    await expect.poll(() => made.length).toBeGreaterThan(0);
    await say();
    await page.waitForTimeout(5_000);
    expect(made.length, made.join(' ')).toBeLessThan(8);
  });
}
