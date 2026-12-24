/**
 * A row the person takes out of the list, away from its top: the rows above stay where they are and the next row comes
 * to its place, so a second click in the same spot takes the next thread, never one already passed. Against the
 * compiled binary, in Chromium and WebKit: the hover's Archive clicked three times without moving the mouse, the row's
 * menu, Shift+E, Snooze, Priority and several picked, with news coming straight in too; Undo puts the row back there.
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
test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const root = inboxScratch('plannotator-inbox-list-row-leaves-e2e-');
  const scratch = scratchEnv(root, { home: root });
  const dataDir = scratch.PLANNOTATOR_DATA_DIR;
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-list-row-leaves.spec.ts');
  let clock = Date.parse('2026-11-20T09:00:00Z');
  const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
  const home = store.ensureProject({ name: 'harbor', root: '/src/harbor' });
  for (let n = 0; n < 300; n++) store.sendMessage({ project_id: home.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${n}`, name: null }, subject: `Waiting ${String(n).padStart(3, '0')}: pick a berth`, body: `Ready.\n\n${QUESTION}`, reply_to: null, thread: null });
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

const body = () => page.locator('.ib-listcol .ib-lbody');
interface Seen { id: string; top: number }
/** The rows whole in view, from the top. */
const seen = (): Promise<Seen[]> => body().evaluate((el) => {
  const view = el.getBoundingClientRect();
  return [...el.querySelectorAll('.ib-group [data-row]')].map((row) => ({ id: row.getAttribute('data-row')!, box: row.getBoundingClientRect() })).filter(({ box }) => box.top >= view.top && box.bottom <= view.bottom).map(({ id, box }) => ({ id, top: box.top }));
});
const middle = async () => {
  await page.goto('about:blank');
  await page.goto(url);
  await expect(body().locator('[data-row]').first()).toBeVisible({ timeout: 30_000 });
  await body().evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
  await page.waitForTimeout(600);
};
const archived = (ids: string[]) => page.evaluate(async (ids) => {
  const { threads } = await (await fetch('/api/inbox/threads/archived?limit=100')).json();
  return (threads as { thread_id: string }[]).map((t) => t.thread_id).filter((id) => ids.includes(id));
}, ids);
/** The rows above `gone` are where they were, and the next one that stays is where the first of them was. */
const closedUp = async (before: Seen[], gone: string[], at: string) => {
  await expect.poll(async () => (await seen()).filter((row) => gone.includes(row.id)).length, { message: at, timeout: 15_000 }).toBe(0);
  await page.waitForTimeout(400);
  const first = before.findIndex((row) => gone.includes(row.id));
  const next = before.slice(first).find((row) => !gone.includes(row.id))!;
  const now = new Map((await seen()).map((row) => [row.id, row.top]));
  for (const row of before.slice(0, first)) expect(Math.abs((now.get(row.id) ?? NaN) - row.top), `${at}: a row above moved`).toBeLessThanOrEqual(1);
  expect(Math.abs((now.get(next.id) ?? NaN) - before[first]!.top), `${at}: the next row`).toBeLessThanOrEqual(1);
};

test('Archive clicked again and again in one spot takes the next thread each time, and Undo puts the last one back there', async () => {
  await middle();
  const before = await seen();
  const row = body().locator(`.ib-group [data-row="${before[5]!.id}"]`);
  await row.hover();
  const spot = (await row.locator('[data-row-archive]').boundingBox())!;
  const [x, y] = [spot.x + spot.width / 2, spot.y + spot.height / 2];
  for (let n = 0; n < 3; n++) {
    await page.mouse.click(x, y);
    await page.waitForTimeout(250);
  }
  const taken = before.slice(5, 8).map((r) => r.id);
  await expect.poll(async () => (await archived(before.map((r) => r.id))).sort(), { timeout: 15_000 }).toEqual([...taken].sort());
  await closedUp(before, taken, 'three clicks');
  await page.locator('[data-toast-undo]').click();
  await expect(body().locator(`.ib-group [data-row="${taken[2]}"]`)).toHaveCount(1);
  await page.waitForTimeout(600);
  const now = await seen();
  expect(now.slice(0, 6).map((r) => r.id)).toEqual([...before.slice(0, 5).map((r) => r.id), taken[2]]);
  expect(Math.abs(now[5]!.top - before[5]!.top)).toBeLessThanOrEqual(1);
});

const rowOf = (id: string) => body().locator(`.ib-group [data-row="${id}"] [data-thread-id]`);
const menu = async (id: string, action: string) => {
  await rowOf(id).click({ button: 'right' });
  await page.locator(`[data-row-action="${action}"]`).click();
};
const pick = async (ids: string[]) => {
  for (const id of ids) await rowOf(id).click({ modifiers: ['ControlOrMeta'] });
};
const ways: [string, number[], (ids: string[]) => Promise<void>][] = [
  ['the menu’s Archive', [5], ([id]) => menu(id!, 'archive')],
  ['Shift+E', [5], async ([id]) => {
    await rowOf(id!).focus();
    await page.keyboard.press('Shift+E');
  }],
  ['Snooze', [5], async ([id]) => {
    await menu(id!, 'snooze');
    await page.locator('[data-snooze-choice="tomorrow"]').click();
  }],
  ['Add to Priority', [5], ([id]) => menu(id!, 'priority-add')],
  ['several picked', [4, 7, 8], async (ids) => {
    await pick(ids);
    await page.locator('[data-pick-bar] [aria-label="Archive"]').click();
  }],
  ['the first row in view', [0], ([id]) => menu(id!, 'archive')],
  ['Archive as news comes straight in', [5], async ([id]) => {
    const news = Promise.all([1, 2, 3].map((n) => agent.send({ project_path: project, subject: `News ${n}`, body: `Ready.\n\n${QUESTION}` })));
    await menu(id!, 'archive');
    await news;
    await page.waitForTimeout(1_500);
  }],
];
test('whichever way rows leave by the person’s hand, the rows above stay and the next one comes up', async () => {
  test.setTimeout(180_000);
  for (const [at, places, act] of ways) {
    await middle();
    const before = await seen();
    const gone = places.map((i) => before[i]!.id);
    await act(gone);
    await closedUp(before, gone, at);
  }
});
