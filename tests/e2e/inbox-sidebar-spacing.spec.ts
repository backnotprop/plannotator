/**
 * One spacing rule for the sidebar's Pinned, Agents, Tags and Projects, proved in a
 * real Chromium against the compiled binary under a temp HOME and data dir: a
 * header sits 2 px under a closed section with no row left and 12 px (8 on a
 * phone) under rows, a closed section's kept row included, and rows sit directly
 * under their header. Agents is a section like the others (no panel), its rows right under its header too.
 * The row around the Projects header is exactly that header,
 * so the gap above it is no hover.
 *
 * A real pin. Machines come from the list's answer, the one field stood in for:
 * linking real Inboxes is inbox-machines.spec.ts's job, and only the layout is
 * read here. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED_COOKIE = 'plannotator-inbox-sidebar-closed';
const SELF = 'ibx_01KSELF000000000000000000';
const OTHER = 'ibx_01KOTHERMACHINE0000000000';

interface World {
  url: string;
  thread: string;
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
}
let world: World;

/**
 * A route handler whose request outlives its page: `open()` navigates the one page away while the list's last read
 * may still be in `route.fetch()`, and the navigation disposes that response. Only that ends quietly; any other
 * failure (a server error, a bad answer) still fails the test.
 */
async function unlessGone(handle: () => Promise<void>): Promise<void> {
  try {
    await handle();
  } catch (error) {
    if (/has been disposed|has been closed|Target closed/.test(error instanceof Error ? error.message : String(error))) return;
    throw error;
  }
}

/** The sections top to bottom, as one line: `Pin -2- Ag -0- rows -12- Proj`. Agents' rows are its groups, or its empty line. */
const layout = (page: Page, scope: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector)!;
    const short: Record<string, string> = { pinned: 'Pin', tags: 'Tag', agents: 'Ag', projects: 'Proj' };
    let line = '';
    let bottom: number | null = null;
    // The Super threads group (on by default) is a nav row in Routines' place, not one of the sections measured here.
    for (const el of root.querySelectorAll('[data-sidebar-section]:not([data-sidebar-section="super"]), .ib-sidescroll .ib-pins, .ib-sidescroll .ib-tags, .ib-sidescroll .ib-agents-body, .ib-sidescroll .ib-projs')) {
      const section = el.getAttribute('data-sidebar-section');
      const rows = section ? [el] : [...el.children];
      if (rows.length === 0) continue;
      if (bottom !== null) line += ` -${Math.round(rows[0]!.getBoundingClientRect().top - bottom)}- `;
      line += section ? short[section] : 'rows';
      bottom = rows[rows.length - 1]!.getBoundingClientRect().bottom;
    }
    return line;
  }, scope);

async function open(closed: string[], phone = false, hash = ''): Promise<string> {
  const { context, page, url } = world;
  await context.clearCookies({ name: CLOSED_COOKIE });
  if (closed.length > 0) await context.addCookies([{ name: CLOSED_COOKIE, value: encodeURIComponent(closed.join(',')), url }]);
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 800 });
  await page.goto('about:blank');
  await page.goto(`${url}${hash}`);
  const scope = phone ? '[role="dialog"]' : '[aria-label="Inbox navigation"]';
  if (phone) await page.locator('.ib-lhead').getByRole('button', { name: 'Toggle Sidebar' }).click();
  await expect(page.locator(`${scope} [data-sidebar-section="pinned"]`)).toBeVisible();
  await expect(page.locator(`${scope} [data-sidebar-section="agents"]`)).toBeVisible();
  return scope;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  const root = inboxScratch('plannotator-inbox-spacing-e2e-');
  const dataDir = join(root, 'data');
  const home = join(root, 'home');
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    NO_ANON_PING: '1',
  };
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const agent = await SimAgent.connect({ binary: builtBinary, env, name: 'Claude Code', host: 'claude-code' });
  let thread = '';
  for (const name of ['plannotator', 'acme-web']) {
    const sent = await agent.send({ project_path: scratchProject(join(root, 'src'), name), subject: `Status of ${name}`, body: 'The build passed.' });
    thread = sent.thread_id as string;
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(url);
  const status = await page.evaluate(async (id) => {
    const list = (await (await fetch('/api/inbox/threads?archived=exclude')).json()) as { serverSession: string };
    return (await fetch(`/api/inbox/threads/${id}/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession: list.serverSession, pinned: true }) })).status;
  }, thread);
  expect(status).toBeLessThan(300);
  await page.route(/\/api\/inbox\/threads(\?|$)/, (route) =>
    unlessGone(async () => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const json = (await response.json()) as Record<string, unknown>;
      const machine = { state: 'online', since: '2026-11-05T10:00:00.000Z', reason: null, version: '0.0.0', address: null, both_ways: true, waiting: 0 };
      json.self = SELF;
      json.machines = [{ ...machine, id: SELF, name: 'Studio', self: true }, { ...machine, id: OTHER, name: 'MacBook', self: false }];
      await route.fulfill({ response, json });
    }),
  );
  // The stream's own snapshot would say nothing is linked and take the section away again.
  await page.route(/\/api\/inbox\/events\?/, (route) =>
    unlessGone(async () => {
      const stream = new URL(route.request().url());
      stream.searchParams.delete('agents');
      await route.continue({ url: stream.toString() });
    }),
  );
  world = { url, thread, agent, context, page };
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
    await world?.page.unrouteAll({ behavior: 'ignoreErrors' });
    await world?.context.close();
  } finally {
    await removeInboxScratch();
  }
});

// Agents is a section like the others, straight on the sidebar's ground (the owner, 2026-11-09: no panel behind it):
// its header keeps the sections' gaps, and its rows sit right under it, as Projects' do. No agent runs here, so its one row is its
// empty line (a machine with no agent shows nothing).
// A phone's sheet (approval "inbox-phone-sidebar-sheet"): every heading sits 8 px under what is above it, closed or open
// (a 44 px heading every 52 px), since each heading is a sticky row of its own there.
for (const [device, phone, set, shut] of [['desktop', false, 12, 2], ['phone', true, 8, 8]] as const) {
  test(`${device}: closed headers sit evenly, and rows stay with their header and set off the next`, async () => {
    const { page } = world;
    expect(await layout(page, await open(['pinned', 'agents'], phone))).toBe(`Pin -${shut}- Ag -${shut}- Proj -0- rows`);
    expect(await layout(page, await open(['pinned', 'agents', 'projects'], phone))).toBe(`Pin -${shut}- Ag -${shut}- Proj`);
    expect(await layout(page, await open([], phone))).toBe(`Pin -0- rows -${set}- Ag -0- rows -${set}- Proj -0- rows`);
    expect(await layout(page, await open(['pinned'], phone))).toBe(`Pin -${shut}- Ag -0- rows -${set}- Proj -0- rows`);
    expect(await layout(page, await open(['agents'], phone))).toBe(`Pin -0- rows -${set}- Ag -${shut}- Proj -0- rows`);
  });
}

test("a closed section's kept row sets off the next header, like any rows", async () => {
  const { page, thread } = world;
  const scope = await open(['pinned', 'agents'], false, `#thread=${thread}`);
  await expect(page.locator(`${scope} .ib-pins > *`)).toHaveCount(1);
  expect(await layout(page, scope)).toBe('Pin -0- rows -12- Ag -2- Proj -0- rows');
});

test('the gap above Projects is no hover: the row around its header is exactly the header', async () => {
  const { page } = world;
  const scope = await open(['pinned', 'agents']);
  const header = (await page.locator(`${scope} [data-sidebar-section="projects"]`).boundingBox())!;
  const row = (await page.locator(`${scope} .ib-secrow`, { has: page.locator('[data-sidebar-section="projects"]') }).boundingBox())!;
  expect([row.y, row.height]).toEqual([header.y, header.height]);
});

// Last: a tag adds a Tags header, which the layouts above do not list. Agents' Add agent and Tags' New tag (under it) sit in
// one column, and each heading shows its buttons exactly when it shows its chevron, open or closed: on its hover or
// keyboard focus.
test("Agents' Add agent and Tags' New tag share one column, and the headings' buttons show with their chevron, open or closed", async () => {
  const { page, thread } = world;
  const status = await page.evaluate(async (id) => {
    const list = (await (await fetch('/api/inbox/threads?archived=exclude')).json()) as { serverSession: string };
    const post = (path: string, body: Record<string, unknown>) =>
      fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession: list.serverSession, ...body }) });
    const made = (await (await post('/api/inbox/initiatives', { name: 'Code Review' })).json()) as { initiative: { id: string } };
    return (await post(`/api/inbox/threads/${id}/tags`, { tag: made.initiative.id, on: true })).status;
  }, thread);
  expect(status).toBeLessThan(300);
  const scope = await open([]);
  const newTag = page.locator(`${scope} [data-tags-add]`);
  const addAgent = page.locator(`${scope} [data-agents-add="agent"]`);
  const addMachine = page.locator(`${scope} [data-agents-add="machine"]`);
  const tagsHeader = page.locator(`${scope} [data-tags-head] [data-sidebar-section="tags"]`);
  const agentsHeader = page.locator(`${scope} [data-agents-head] [data-sidebar-section="agents"]`);
  const look = (el: Element) => (el.matches('svg') ? getComputedStyle(el).visibility : getComputedStyle(el).opacity);
  const shown = async () => ({
    tags: [await tagsHeader.locator('.ib-side-sec-chev').evaluate(look), await newTag.evaluate(look)],
    agents: [await agentsHeader.locator('.ib-side-sec-chev').evaluate(look), await addMachine.evaluate(look), await addAgent.evaluate(look)],
  });
  const none = { tags: ['hidden', '0'], agents: ['hidden', '0', '0'] };
  const tagsOn = { tags: ['visible', '1'], agents: ['hidden', '0', '0'] };
  const agentsOn = { tags: ['hidden', '0'], agents: ['visible', '1', '1'] };
  const settled = (want: typeof none) => expect.poll(shown).toEqual(want);

  await page.mouse.move(900, 600);
  await settled(none);
  const tagBox = (await newTag.boundingBox())!;
  const agentBox = (await addAgent.boundingBox())!;
  expect([tagBox.x, tagBox.width]).toEqual([agentBox.x, agentBox.width]);
  await tagsHeader.hover({ position: { x: 40, y: 10 } });
  await settled(tagsOn);
  await agentsHeader.hover({ position: { x: 40, y: 10 } });
  await settled(agentsOn);
  // A keyboard user tabs from the heading onto its button, the pointer away: the button and the chevron show.
  await page.mouse.move(900, 600);
  await tagsHeader.focus();
  await page.keyboard.press('Tab');
  await expect(newTag).toBeFocused();
  await settled(tagsOn);
  await newTag.blur();

  await open(['tags', 'agents']);
  await page.mouse.move(900, 600);
  await settled(none);
  await tagsHeader.hover({ position: { x: 40, y: 10 } });
  await settled(tagsOn);
  await agentsHeader.hover({ position: { x: 40, y: 10 } });
  await settled(agentsOn);
  await page.mouse.move(900, 600);
});

/** Each header's icon centre and name start, and Inbox's above them: one icon column, one name column. */
const columns = (page: Page, scope: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector)!;
    const centre = (icon: Element) => {
      const box = icon.getBoundingClientRect();
      return Math.round(box.left + box.width / 2);
    };
    const inbox = root.querySelector('[data-inbox-nav]')!;
    const words = document.createRange();
    words.selectNodeContents([...inbox.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())!);
    const want = [centre(inbox.querySelector('.ib-ic-inbox')!), Math.round(words.getBoundingClientRect().left)];
    const headers = [...root.querySelectorAll('[data-sidebar-section]')].map((h) => [centre(h.querySelector('svg')!), Math.round(h.querySelector('.ib-side-sec-l')!.getBoundingClientRect().left)]);
    return { want, headers };
  }, scope);

// Last, with the tag the test above made (a thread tagged with it, so open Tags holds one row): Tags folds like the
// other sections, under Agents (the owner, 2026-12-01: Agents above Tags). Its heading and its rows sit one level deeper
// (.ib-tagsec), which the rule once missed: a closed Tags left 12 px over the next heading.
for (const [device, phone, set, shut] of [['desktop', false, 12, 2], ['phone', true, 8, 8]] as const) {
  test(`${device}: Tags sits like the other sections, closed or open, and every header shares Inbox's columns`, async () => {
    const { page } = world;
    expect(await layout(page, await open(['pinned', 'agents', 'tags', 'projects'], phone))).toBe(`Pin -${shut}- Ag -${shut}- Tag -${shut}- Proj`);
    expect(await layout(page, await open(['tags'], phone))).toBe(`Pin -0- rows -${set}- Ag -0- rows -${set}- Tag -${shut}- Proj -0- rows`);
    expect(await layout(page, await open(['agents'], phone))).toBe(`Pin -0- rows -${set}- Ag -${shut}- Tag -0- rows -${set}- Proj -0- rows`);
    expect(await layout(page, await open(['pinned'], phone))).toBe(`Pin -${shut}- Ag -0- rows -${set}- Tag -0- rows -${set}- Proj -0- rows`);
    const scope = await open([], phone);
    expect(await layout(page, scope)).toBe(`Pin -0- rows -${set}- Ag -0- rows -${set}- Tag -0- rows -${set}- Proj -0- rows`);
    const { want, headers } = await columns(page, scope);
    expect(headers).toEqual(headers.map(() => want));
  });
}
