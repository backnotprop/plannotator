/**
 * Show pressed at the top of the list: what it brings in is whole under the header, never cut by it, and the list is at
 * its very top (listWindow.tsx `showsNew`). Two linked computers, 1900 x 1000, light, the sidebar closed, in Chromium
 * and WebKit. Pictures in .local/proof/list-top. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, link, press, read, stopComputers, type Computer } from './linked-computers';

const shots = resolve(__dirname, '../../.local/proof/list-top');
const LONG = 'The export route now answers 429 after 60 calls a minute.\n\nThe old clients retry, so nothing is lost. The new ones wait for the time the answer names, then go on where they were.\n\n:::question\nKeep the limit at 60?\n- Yes\n- Raise it\n:::';
let studio: Computer;
let macbook: Computer;
let here: SimAgent;
let there: SimAgent;
let sent = 0;

/** A new thread, or news in `thread`. */
const news = async (subject: string, { from = here, thread, body = 'Finished. Nothing to answer.', project = 'harbor' }: { from?: SimAgent; thread?: string; body?: string; project?: string } = {}) => {
  const root = from === here ? studio.root : macbook.root;
  const made = await from.send({ project_path: scratchProject(join(root, 'code'), project), body, ...(thread ? { thread } : { subject: `${subject} ${++sent}`, agent_session: `ses_top_${sent}` }) } as Parameters<SimAgent['send']>[0]);
  return String(made.thread_id);
};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  const make = (name: string, rows: number) =>
    computer(name, { project: 'harbor', subject: `${name} is ready`, body: 'Ready.' }, ({ dataDir }) => {
      let clock = Date.parse('2026-11-20T09:00:00Z');
      const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
      const project = store.ensureProject({ name: 'tide', root: '/src/tide' });
      for (let i = 0; i < rows; i++) store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${name}_${i}`, name: null }, subject: `${name} tide table ${i}`, body: i % 3 ? 'The tables are settled.' : LONG, reply_to: null, thread: null });
    });
  studio = await make('Studio', 60);
  macbook = await make('MacBook', 5);
  await link(studio, macbook);
  await press(studio, '/api/inbox/settings', { theme: { mode: 'light' } });
  here = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code' });
  there = await SimAgent.connect({ binary, env: macbook.env, name: 'Claude Code', host: 'claude-code' });
  for (let i = 0; i < 12; i++) await news('Berth plan');
});
test.afterAll(async () => {
  await here?.close().catch(() => {});
  await there?.close().catch(() => {});
  await stopComputers();
});

const body = (page: Page) => page.locator('.ib-listcol .ib-lbody');
const bar = (page: Page) => page.locator('[data-inbox-notice]');
const row = (page: Page, id: string) => body(page).locator(`.ib-group [data-item="${id}"]`);

async function open(browser: Browser, { hash = '', beside = false, view = 'list' }: { hash?: string; beside?: boolean; view?: 'list' | 'agents' } = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' });
  await context.addInitScript((view) => {
    for (const [k, v] of [['plannotator-inbox-sidebar-open', 'false'], ['plannotator-inbox-list-view', view], ['plannotator-theme', 'light']] as const) {
      if (document.cookie.includes(`${k}=`)) continue;
      document.cookie = `${k}=${v}; path=/`;
    }
  }, view);
  const page = await context.newPage();
  await page.goto(`${base(studio)}/${hash}`);
  await expect(body(page).locator('[data-thread-id]').first()).toBeVisible();
  if (beside) await openThird(page);
  await page.waitForTimeout(600);
  return page;
}
async function openThird(page: Page) {
  await body(page).locator('[data-thread-id]').nth(2).click();
  await expect(page.locator('section.ib-pane')).toBeVisible();
}

async function show(page: Page, by: 'mouse' | 'keyboard') {
  if (by === 'keyboard') {
    await bar(page).focus();
    await page.keyboard.press('Enter');
  } else {
    // The mouse itself: Playwright's click first scrolls its target into view.
    const box = (await bar(page).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  await expect(bar(page)).toHaveCount(0);
}

/** The list settled at its very top, its first row whole under the header. */
async function wholeAtTop(page: Page, what: string, first?: string) {
  if (first) await expect(row(page, first), what).toHaveCount(1);
  await page.waitForTimeout(900);
  const at = await body(page).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const item = el.querySelector('.ib-group [data-item]')!;
    const box = item.getBoundingClientRect();
    return { scrollTop: el.scrollTop, cut: Math.max(0, Math.round(top - box.top)), id: item.getAttribute('data-item'), hit: item.contains(document.elementFromPoint(box.left + 60, box.top + 4)) };
  });
  console.log(`TOP ${what}: ${JSON.stringify(at)}`);
  expect.soft({ scrollTop: at.scrollTop, cut: at.cut, hit: at.hit }, what).toEqual({ scrollTop: 0, cut: 0, hit: true });
  if (first) expect.soft(at.id, what).toBe(first);
}

for (const beside of [true, false]) {
  test(`Show at the top, ${beside ? 'a thread open beside' : 'the list alone'}: by mouse and by key, whatever came`, async ({ browser }, info) => {
    const page = await open(browser, { beside });
    const old = await news('An older thread');
    for (let i = 0; i < 4; i++) await news('After it');
    await show(page, 'mouse');
    const comes: [string, () => Promise<string>][] = [
      ['a new thread', () => news('Pilot times')],
      ['one with several lines', () => news('Rate limits on the export route', { body: LONG })],
      ['two new threads', async () => (await news('Crane rota'), news('Fuel dock hours'))],
      ['a reply in an older thread', () => news('', { thread: old, body: 'I have this one now. What I know so far: the north berth is free until noon, and the crane is booked after that.' })],
      ["the linked computer's thread", () => news('MacBook berth', { from: there, body: LONG })],
    ];
    for (const by of ['mouse', 'keyboard'] as const) {
      for (const [what, come] of comes) {
        // Something above the older thread each time, so its reply moves it.
        const first = await come();
        await expect(bar(page), what).toHaveCount(1, { timeout: 20_000 });
        // Every thread of the change is held before the press.
        await page.waitForTimeout(700);
        await body(page).evaluate((el) => void (el.scrollTop = 0));
        await show(page, by);
        const name = `${what}, by ${by}, ${beside ? 'beside a thread' : 'alone'}`;
        await wholeAtTop(page, name, first);
        if (by === 'mouse' && info.project.name === 'chromium' && what === 'one with several lines') {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: join(shots, `${beside ? 'beside-a-thread' : 'list-alone'}.png`) });
        }
      }
    }
    await page.context().close();
  });
}

test('Show at the top in the other views: Agents, Not seen, Recent activity', async ({ browser }) => {
  const agents = await open(browser, { beside: true, view: 'agents' });
  await news('For the agents view', { body: LONG });
  await expect(bar(agents)).toHaveCount(1);
  await show(agents, 'mouse');
  await wholeAtTop(agents, 'Agents');
  await agents.context().close();

  // Recent activity holds the threads the person wrote in.
  const mine: string[] = [];
  for (let i = 0; i < 25; i++) {
    mine.push(await news('Answered', { body: LONG }));
    await press(studio, `/api/inbox/messages/${mine[i]}/reply`, { idempotency_key: `top-${i}`, words: 'Go on.' });
  }
  for (const view of ['notSeen', 'recent'] as const) {
    const page = await open(browser, {});
    await page.locator(`[data-view-switch-to="${view}"]`).click();
    await expect(page.locator(`[data-view-switch-to="${view}"]`)).toHaveAttribute('aria-pressed', 'true');
    await openThird(page);
    await page.waitForTimeout(600);
    for (const thread of [undefined, mine[3]]) {
      await news('Unseen', { body: LONG, thread });
      const held = await bar(page).waitFor({ timeout: 5_000 }).then(() => true, () => false);
      if (view === 'notSeen') expect(held, `${view} holds news`).toBe(true);
      if (held) await show(page, 'mouse');
      await wholeAtTop(page, `${view}, ${thread ? 'a reply' : 'a new thread'}, ${held ? 'Show' : 'no line'}`);
    }
    await page.context().close();
  }
});

test("one project's list: two lines in the bar, Show, then Show all", async ({ browser }) => {
  const { projects } = await read<{ projects: { id: string; name: string }[] }>(studio, '/api/inbox/projects');
  const page = await open(browser, { hash: `#project=${projects.find((p) => p.name === 'harbor')!.id}`, beside: true });
  const elsewhere = page.locator('[data-inbox-notice-elsewhere]');
  const first = await news('In this project', { body: LONG });
  await news('In another', { body: LONG, project: 'quay' });
  await expect(bar(page)).toHaveCount(1);
  await expect(elsewhere).toHaveCount(1);
  await show(page, 'mouse');
  await wholeAtTop(page, 'a project, two lines, Show', first);
  await elsewhere.click();
  await expect(elsewhere).toHaveCount(0);
  await wholeAtTop(page, 'a project, Show all');
  await page.context().close();
});

test('a few pixels off the top counts as the top, before the news comes or after; further down no row moves', async ({ browser }) => {
  const page = await open(browser, { beside: true });
  const scroll = async (to: number) => {
    await body(page).evaluate((el, to) => void (el.scrollTop = to), to);
    await page.waitForTimeout(400);
  };
  for (const when of ['before', 'after'] as const) {
    if (when === 'before') await scroll(5);
    const first = await news('Nearly at the top', { body: LONG });
    await expect(bar(page)).toHaveCount(1);
    if (when === 'after') await scroll(5);
    await show(page, 'mouse');
    await wholeAtTop(page, `5 px off, ${when} the news`, first);
  }
  await scroll(700);
  await news('Far above', { body: LONG });
  await expect(bar(page)).toHaveCount(1);
  await page.waitForTimeout(400);
  const tops = () =>
    body(page).evaluate((el) => {
      const view = el.getBoundingClientRect();
      return [...el.querySelectorAll('.ib-group [data-item]')].map((r) => [r.getAttribute('data-item'), Math.round(r.getBoundingClientRect().top - view.top)] as const).filter(([, top]) => top > 60 && top < view.height);
    });
  const had = await tops();
  expect(had.length).toBeGreaterThan(4);
  await show(page, 'mouse');
  await page.waitForTimeout(900);
  const now = new Map(await tops());
  for (const [id, top] of had) expect(Math.abs(now.get(id)! - top), `row ${id}`).toBeLessThanOrEqual(1);
  await page.context().close();
});

test('straight into the list, at the top: the new row is whole, from the linked computer too', async ({ browser }) => {
  await press(studio, '/api/inbox/settings', { straight_in: { on: true } });
  try {
    for (const beside of [true, false]) {
      const page = await open(browser, { beside });
      for (const from of [here, there]) {
        const first = await news('Straight in', { from, body: LONG });
        await expect(row(page, first)).toHaveCount(1, { timeout: 20_000 });
        await wholeAtTop(page, `straight in from ${from === here ? 'here' : 'the linked computer'}, ${beside ? 'beside' : 'alone'}`, first);
      }
      await page.context().close();
    }
  } finally {
    await press(studio, '/api/inbox/settings', { straight_in: { on: false } });
  }
});
