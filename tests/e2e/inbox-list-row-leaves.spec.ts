/**
 * A row the person takes out of the list, away from its top: the rows above stay where they are and the next row comes
 * to its place, so a second click in the same spot takes the next thread, never one already passed. Against the
 * compiled binary, in Chromium and WebKit: the hover's Archive clicked three times without moving the mouse, the row's
 * menu, Shift+E, Snooze, several picked, a tag's list and a whole group, with news coming straight in too and an
 * answer that takes two seconds; Undo puts the row back there.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContext, type Page } from './inbox-test';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealDataDir } from '../helpers/real-data-dir';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const QUESTION = ':::question\nShip this step now?\n- Yes\n- Next week\n:::';

let context: BrowserContext;
let page: Page;
let url = '';
let agent: SimAgent;
let project = '';
test.describe.configure({ mode: 'default' });
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const root = inboxScratch('plannotator-inbox-list-row-leaves-e2e-');
  const scratch = scratchEnv(root, { home: root });
  const dataDir = scratch.PLANNOTATOR_DATA_DIR;
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-list-row-leaves.spec.ts');
  let clock = Date.parse('2026-11-20T09:00:00Z');
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
  const home = store.ensureProject({ name: 'harbor', root: '/src/harbor' });
  for (let n = 0; n < 300; n++) store.sendMessage({ project_id: home.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${n >> 2}`, name: null }, subject: `Waiting ${String(n).padStart(3, '0')}: pick a berth`, body: `Ready.\n\n${QUESTION}`, reply_to: null, thread: null });
  // Each in Priority, for the tests that stand in it.
  for (const { thread_id } of store.listRows()) store.setPriority(thread_id, true);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), inboxStraightIn: true }));
  const env = { ...scratch, PATH: process.env.PATH ?? '', PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: root };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim().replace(/\/+$/, '');
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  project = scratchProject(join(root, 'src'), 'news');
  context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
  page = await context.newPage();
});
test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await context?.close().catch(() => {});
  await removeInboxScratch();
});

const body = () => page.locator('.ib-listcol .ib-lbody').filter({ visible: true }).first();
interface Seen { id: string; top: number }
/** The rows whole in view, from the top. */
const seen = (): Promise<Seen[]> => body().evaluate((el) => {
  const view = el.getBoundingClientRect();
  return [...el.querySelectorAll('.ib-group [data-item]')].map((row) => ({ id: row.getAttribute('data-item')!, box: row.getBoundingClientRect() })).filter(({ box }) => box.top >= view.top && box.bottom <= view.bottom).map(({ id, box }) => ({ id, top: box.top }));
});
const top = () => body().evaluate((el) => el.getBoundingClientRect().top);
const load = async (hash = '') => {
  await page.goto('about:blank');
  await page.goto(url + hash);
  await expect(body().locator('.ib-group [data-item]').first()).toBeVisible({ timeout: 30_000 });
};
/** Once the scroll's event came, which a busy machine can hold back for seconds, the view is full within two frames. */
const scrollTo = async (to: number) => {
  const blank = await body().evaluate(async (el, to) => {
    const heard = new Promise((done) => el.addEventListener('scroll', done, { once: true }));
    el.scrollTop = to;
    await heard;
    for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
    const view = el.getBoundingClientRect();
    let blank = 0;
    for (let y = view.top + 5; y < view.bottom - 5; y += 10) {
      const hit = document.elementFromPoint(view.left + 80, y);
      if (hit === el || hit?.closest('.ib-gap')) blank++;
    }
    return blank;
  }, to);
  expect(blank, 'blank after the scroll was heard').toBe(0);
  await page.waitForTimeout(300);
};
const middle = () => scrollTo(4_300);
const archived = (ids: string[]) => page.evaluate(async (ids) => {
  const { threads } = await (await fetch('/api/inbox/threads/archived?limit=100')).json();
  return (threads as { thread_id: string }[]).map((t) => t.thread_id).filter((id) => ids.includes(id));
}, ids);
/** Which of these the person moved to Done. */
const moved = (ids: string[]) => page.evaluate(async (ids) => {
  const { sections } = await (await fetch('/api/inbox/threads?archived=exclude')).json();
  return (sections as { threads: { thread_id: string; done?: { marked_at?: string } }[] }[]).flatMap((s) => s.threads).filter((t) => t.done?.marked_at && ids.includes(t.thread_id)).map((t) => t.thread_id);
}, ids);
const inPriority = async () => {
  await load();
  await page.locator('.ib-listcol [data-view-switch-to="priority"]').click();
  await expect(body().locator('[data-priority-list]')).toBeVisible();
  await middle();
};
/** The rows above `gone` are where they were, and the next one that stays is where the first of them was. */
const closedUp = async (before: Seen[], gone: string[], at: string, listTop?: number) => {
  await expect.poll(async () => (await seen()).filter((row) => gone.includes(row.id)).length, { message: at, timeout: 15_000 }).toBe(0);
  await page.waitForTimeout(400);
  const first = before.findIndex((row) => gone.includes(row.id));
  const next = before.slice(first).find((row) => !gone.includes(row.id))!;
  // The pick bar closed: the list itself starts lower.
  const lower = listTop === undefined ? 0 : (await top()) - listTop;
  const now = new Map((await seen()).map((row) => [row.id, row.top - lower]));
  for (const row of before.slice(0, first)) expect(Math.abs((now.get(row.id) ?? NaN) - row.top), `${at}: a row above moved`).toBeLessThanOrEqual(1);
  expect(Math.abs((now.get(next.id) ?? NaN) - before[first]!.top), `${at}: the next row`).toBeLessThanOrEqual(1);
};

// Slow: each write lands after the next click, so the list read after one comes while the next row's write is on its way.
for (const slow of [0, 400]) test(`Done clicked again and again in one spot of Priority${slow ? ', each write slow,' : ''} takes the next thread each time, and Undo puts the last one back there`, async () => {
  await inPriority();
  const before = await seen();
  const row = body().locator(`.ib-group [data-row="${before[5]!.id}"]`);
  await row.hover();
  const spot = (await row.locator('[data-row-done]').boundingBox())!;
  const [x, y] = [spot.x + spot.width / 2, spot.y + spot.height / 2];
  const taken = before.slice(5, 8).map((r) => r.id);
  if (slow) await page.route('**/done', async (route) => (await new Promise((done) => setTimeout(done, slow)), await route.continue()));
  await page.mouse.move(x, y);
  // No move between the presses, as from a hand at rest.
  for (let n = 0; n < 3; n++) {
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(250);
  }
  await expect.poll(async () => (await moved(before.map((r) => r.id))).sort(), { timeout: 15_000 }).toEqual([...taken].sort());
  await page.unroute('**/done');
  await closedUp(before, taken, 'three clicks');
  await page.locator('[data-toast-undo]').click();
  await expect(body().locator(`.ib-group [data-row="${taken[2]}"]`)).toHaveCount(1);
  await page.waitForTimeout(600);
  const now = await seen();
  expect(now.slice(0, 6).map((r) => r.id)).toEqual([...before.slice(0, 5).map((r) => r.id), taken[2]]);
  expect(Math.abs(now[5]!.top - before[5]!.top)).toBeLessThanOrEqual(1);
});

test('a press on Done whose button shows only as the press goes down, as WebKit can under a pointer at rest, still takes the thread', async () => {
  await inPriority();
  const { id } = (await seen())[5]!;
  const row = body().locator(`.ib-group [data-row="${id}"]`);
  await row.hover();
  const done = row.locator('[data-row-done]');
  const spot = (await done.boundingBox())!;
  await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await page.evaluate(() => {
    const late = document.head.appendChild(document.createElement('style'));
    late.textContent = '.ib-racts { display: none !important; }';
    document.addEventListener('pointerdown', () => setTimeout(() => late.remove()), { capture: true, once: true });
  });
  await expect(done).toBeHidden();
  await page.mouse.down();
  await expect(done).toBeVisible();
  await page.mouse.up();
  await expect(row).toHaveCount(0);
  expect(await moved([id])).toEqual([id]);
});

const rowOf = (id: string) => body().locator(`.ib-group [data-row="${id}"] [data-thread-id]`);
const menu = async (id: string, action: string) => {
  await rowOf(id).click({ button: 'right' });
  await page.locator(`[data-row-action="${action}"]`).click();
};
const pick = async (ids: string[]) => {
  for (const id of ids) await rowOf(id).click({ modifiers: ['ControlOrMeta'] });
};
const archivePicked = async () => {
  await page.locator('[data-pick-bar] [data-pick-menu="more"]').click();
  await page.locator('[data-pick-popup="more"] [data-bulk-action="archive"]').click();
};
const post = (path: string, rest: object) => page.evaluate(async ({ path, rest }) => {
  const { serverSession } = await (await fetch('/api/inbox/threads')).json();
  const res = await fetch(`/api/inbox${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, idempotency_key: crypto.randomUUID(), ...rest }) });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json();
}, { path, rest });
/** A list of tagged threads only, 80 of them. */
const tagged = async () => {
  await load();
  const ids = await page.evaluate(async () => ((await (await fetch('/api/inbox/threads')).json()).sections as { id: string; threads: { thread_id: string }[] }[]).find((s) => s.id === 'waiting')!.threads.slice(100, 180).map((t) => t.thread_id));
  let tag = '';
  for (const id of ids) tag = (await post(`/threads/${id}/tags`, { name: 'Release', on: true })).tags[0];
  await load(`/#tag=${tag}`);
  await scrollTo(1_200);
};
const news = () => Promise.all([1, 2, 3].map((n) => agent.send({ project_path: project, subject: `News ${n}`, body: `Ready.\n\n${QUESTION}` })));
interface Way { at: string; places: number[]; act: (ids: string[]) => Promise<unknown>; picking?: true; from?: () => Promise<void> }
const plain = async () => (await load(), await middle());
const ways: Way[] = [
  { at: 'the menu’s Archive', places: [5], act: ([id]) => menu(id!, 'archive') },
  { at: 'Shift+E in Priority', places: [5], from: inPriority, act: async ([id]) => (await rowOf(id!).focus(), await page.keyboard.press('Shift+E')) },
  { at: 'Snooze', places: [5], act: async ([id]) => (await menu(id!, 'snooze'), await page.locator('[data-snooze-choice="tomorrow"]').click()) },
  { at: 'Done on the row', places: [5], act: async ([id]) => (await rowOf(id!).hover(), await body().locator(`.ib-group [data-row="${id}"] [data-row-done]`).click()) },
  { at: 'several picked, Done', places: [4, 7, 8], act: async (ids) => (await pick(ids), await page.locator('[data-pick-bar] [aria-label="Done"]').click()) },
  { at: 'the first row in view', places: [0], act: ([id]) => menu(id!, 'archive') },
  { at: 'its tag taken off in the tag’s list', places: [5], from: tagged, act: async ([id]) => (await rowOf(id!).click({ button: 'right' }), await page.locator('[data-tag-remove]').click()) },
  { at: 'Archive as news comes straight in', places: [5], act: async ([id]) => {
    const sent = news();
    await menu(id!, 'archive');
    await sent;
    await page.waitForTimeout(1_500);
  } },
  { at: 'Snooze answered two seconds later, news in between', places: [5], act: async ([id]) => {
    await page.route('**/snooze', async (route) => {
      await news();
      await new Promise((done) => setTimeout(done, 2_000));
      await route.continue();
    }, { times: 1 });
    await menu(id!, 'snooze');
    await page.locator('[data-snooze-choice="tomorrow"]').click();
  } },
];
ways.push(
  { at: 'archived in another window', places: [3], act: ([id]) => post(`/messages/${id}/resolve`, { resolved: true }) },
  { at: 'archived by an agent\'s command', places: [3], act: ([id]) => post(`/messages/${id}/resolve`, { resolved: true, by: { host: 't3-code' } }) },
  ...[false, true].map((edge): Way => ({ at: `picked from far above the view to its first row${edge ? ', on its edge' : ''}`, places: [0], picking: true, from: async () => {
    await plain();
    await pick([(await seen())[0]!.id]);
    await body().evaluate((el) => void (el.scrollTop += 2_500));
    await page.waitForTimeout(600);
    if (!edge) return;
    const over = (await seen())[0]!.top - (await top());
    await body().evaluate((el, over) => void (el.scrollTop += over), over);
    await page.waitForTimeout(400);
  }, act: async ([id]) => {
    await rowOf(id!).click({ modifiers: ['Shift'] });
    await archivePicked();
    await expect.poll(() => page.evaluate(async () => (await (await fetch('/api/inbox/threads/archived?limit=100')).json()).threads.length), { timeout: 15_000 }).toBeGreaterThan(50);
  } })),
  { at: 'archived elsewhere, the first in view', places: [0], act: ([id]) => post(`/messages/${id}/resolve`, { resolved: true }) },
);
for (const { at, places, act, picking, from = plain } of ways)
  test(`${at}: the rows above stay and the next one comes up`, async () => {
    await from();
    const before = await seen();
    const gone = places.map((i) => before[i]!.id);
    const listTop = picking && (await top());
    await act(gone);
    await closedUp(before, gone, at, listTop);
  });

test('Shift+E in a thread open from Priority: the list comes back with the next thread in its place', async () => {
  for (const place of [3, 9, 12]) {
    await inPriority();
    const before = await seen();
    const { id } = before[place]!;
    await rowOf(id).click();
    await expect(page.locator('section.ib-pane[data-thread-id]')).toHaveCount(1);
    await page.waitForTimeout(600);
    const was = (await seen()).find((row) => row.id === id)!.top;
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Shift+E');
    await expect.poll(() => archived([id]), { timeout: 15_000 }).toEqual([id]);
    await expect(body().locator(`.ib-group [data-row="${id}"]`)).toHaveCount(0);
    await page.waitForTimeout(600);
    const next = (await seen()).find((row) => row.id === before[place + 1]!.id);
    expect(Math.abs((next?.top ?? NaN) - was), `from row ${place}`).toBeLessThanOrEqual(1);
  }
});

test('the Agents view: an agent’s whole group archived, its heading with it: the rows above stay and the next group comes up', async () => {
  await context.addCookies([{ name: 'plannotator-inbox-list-view', value: 'agents', url }]);
  await load();
  await expect(body().locator('.ib-ag').first()).toBeVisible();
  await middle();
  const before = await seen();
  const agentOf = (id: string) => rowOf(id).evaluate((el) => Number(/Waiting (\d+)/.exec(el.textContent!)![1]) >> 2);
  const agents = await Promise.all(before.map((row) => agentOf(row.id)));
  // The tests before took threads out of some groups: one still whole, with rows of others in view above and below.
  const whole = [...new Set(agents)].slice(1, -1).find((one) => agents.filter((agent) => agent === one).length === 4);
  const gone = before.filter((_, i) => agents[i] === whole).map((row) => row.id);
  expect(gone).toHaveLength(4);
  await pick(gone);
  await archivePicked();
  await closedUp(before, gone, 'a whole group');
  await context.addCookies([{ name: 'plannotator-inbox-list-view', value: 'list', url }]);
});

test('a thread in view that gets news and jumps to the top: the rows above stay and the next one comes up; new ones above move nothing', async () => {
  for (const place of [3, 0]) {
    await plain();
    const before = await seen();
    const { id } = before[place]!;
    await news();
    await expect.poll(async () => (await seen()).map((row) => [row.id, Math.round(row.top)]), { timeout: 10_000 }).toEqual(before.map((row) => [row.id, Math.round(row.top)]));
    // Another question: the same one again is a repeat, which posts nothing.
    const sent = await agent.send({ project_path: project, reply_to: id, body: `More on it.\n\n:::question\nAnd berth ${place + 1}?\n- Yes\n- No\n:::` });
    expect(sent.posted).not.toBe(false);
    await expect.poll(async () => (await seen()).some((row) => row.id === id), { timeout: 15_000 }).toBe(false);
    await page.waitForTimeout(400);
    await closedUp(before, [id], `lifted from row ${place}`);
  }
});

const resolved = (id: string, on: boolean) => post(`/messages/${id}/resolve`, { resolved: on });
/** Where a row is from the view's top; NaN when it is not drawn. */
const topOf = (id: string) => body().evaluate((el, id) => (el.querySelector(`.ib-group [data-item="${id}"]`)?.getBoundingClientRect().top ?? NaN) - el.getBoundingClientRect().top, id);
const inList = (id: string, count: number) => expect(body().locator(`.ib-group [data-item="${id}"]`)).toHaveCount(count, { timeout: 15_000 });
/** The row's top `hidden` pixels above the view's, to the pixel. */
const cutBy = async (id: string, hidden: number) => {
  const by = Math.ceil((await topOf(id)) + hidden);
  if (by) await body().evaluate((el, by) => void (el.scrollTop += by), by);
  await page.waitForTimeout(400);
  expect(Math.abs((await topOf(id)) + hidden), 'the start').toBeLessThanOrEqual(1);
};
const grow = async (id: string, to: number) => {
  await page.addStyleTag({ content: `.ib-lbody .ib-group [data-item="${id}"] { min-height: ${to}px; }` });
  await expect.poll(() => rowHeight(id)).toBeGreaterThanOrEqual(to - 0.5);
  await page.waitForTimeout(400);
};
const rowHeight = (id: string) => body().locator(`.ib-group [data-item="${id}"]`).evaluate((el) => el.getBoundingClientRect().height);
const stays = async (id: string, at: number, what: string) => {
  await page.waitForTimeout(600);
  expect(Math.abs((await topOf(id)) - at), what).toBeLessThanOrEqual(1);
};
/** The first in view goes, the row above grows, one that left before comes back above the view: nothing moves. Undo shows the first again. */
const undoAfterAnArrival = async (archive: (id: string) => Promise<unknown>, undo: (id: string) => Promise<unknown>) => {
  const [above, first, under, next] = (await seen()).map((row) => row.id) as [string, string, string, string];
  await cutBy(first, 0);
  await resolved(under, true);
  await inList(under, 0);
  await stays(first, 0, 'the row under the first left');
  await archive(first);
  await inList(first, 0);
  await stays(next, 0, 'the first left');
  await grow(above, Math.ceil(await rowHeight(above)) + 30);
  await stays(next, 0, 'the row above grew');
  await resolved(under, false);
  await inList(under, 1);
  await stays(next, 0, 'a row arrived above the view');
  await undo(first);
  await inList(first, 1);
  await stays(first, 0, 'the first is back in view');
};

test('Undo shows the row it brings back, though another came back above the view first', async () => {
  await plain();
  await undoAfterAnArrival((id) => menu(id, 'archive'), () => page.locator('[data-toast-undo]').click());
});

test('the Agents view: Undo shows the first two threads of a group archived together, the first cut by the edge', async () => {
  await context.addCookies([{ name: 'plannotator-inbox-list-view', value: 'agents', url }]);
  try {
    await load();
    await expect(body().locator('.ib-ag').first()).toBeVisible();
    await middle();
    const rows = await seen();
    // The first of its group: its agent's heading leaves a wider gap over it than between two threads.
    const gap = rows.slice(1).map((row, i) => row.top - rows[i]!.top);
    const at = gap.indexOf(Math.max(...gap)) + 1;
    const [first, second, next] = rows.slice(at).map((row) => row.id) as [string, string, string];
    expect(Math.max(...gap)).toBeGreaterThan(Math.min(...gap) + 20);
    await pick([first, second]);
    await cutBy(first, 20);
    const place = await topOf(second);
    await archivePicked();
    await inList(first, 0);
    await stays(next, place, 'the next row at the second one’s place');
    await page.locator('[data-toast-undo]').click();
    await inList(second, 1);
    await page.waitForTimeout(600);
    expect(await topOf(first), 'the first is back in view').toBeGreaterThanOrEqual(-1);
    expect(await topOf(second)).toBeLessThan(400);
  } finally {
    await context.addCookies([{ name: 'plannotator-inbox-list-view', value: 'list', url }]);
  }
});

test('on a phone: a short row under a tall one cut by the edge, a row that grows and one that arrives above the view, and Undo', async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, reducedMotion: 'reduce' });
  const desk = page;
  try {
    page = await phone.newPage();
    await plain();
    const [tall, short] = (await seen()).slice(1).map((row) => row.id) as [string, string];
    await grow(tall, 260);
    await cutBy(tall, 200);
    expect(await rowHeight(short)).toBeLessThan(180);
    const at = await topOf(short);
    await resolved(tall, true);
    await inList(tall, 0);
    await stays(short, at, 'the short row');
    await plain();
    await undoAfterAnArrival((id) => resolved(id, true), (id) => resolved(id, false));
  } finally {
    page = desk;
    await phone.close();
  }
});
