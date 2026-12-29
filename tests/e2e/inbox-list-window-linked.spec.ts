/**
 * The computer's list of two linked Inboxes, 700 threads each, their rows mixed by time (listWindow.tsx). From either
 * computer: the list opens at the top once the other's rows are in, a row of each far down opens and Back returns to
 * it, archiving the other's row takes it out where the person is reading, and news from the other is in view at the
 * top and moves nothing further down. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, link, read, stopComputers, type Computer } from './linked-computers';

const EACH = 700;
const QUESTION = ':::question\nShip this step now?\n- Yes\n- Next week\n:::';
let studio: Computer;
let macbook: Computer;

const make = (name: string, offset: number) =>
  computer(name, { project: `${name.toLowerCase()}-app`, subject: `${name} is ready`, body: `Ready.\n\n${QUESTION}` }, ({ dataDir }) => {
    let clock = Date.parse('2026-11-20T09:00:00Z') + offset;
    const store = InboxStore.open(dataDir, { now: () => new Date((clock += 7_000)) });
    const project = store.ensureProject({ name: `${name.toLowerCase()}-code`, root: `/src/${name}` });
    for (let i = 0; i < EACH; i++) store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${name}_${i}`, name: null }, subject: `${name} ${String(i).padStart(3, '0')}: tide tables`, body: `Step ${i}.\n\n${QUESTION}`, reply_to: null, thread: null });
  });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  studio = await make('Studio', 0);
  macbook = await make('MacBook', 3_500);
  await link(studio, macbook);
});
test.afterAll(async () => {
  await stopComputers();
});

const body = (page: Page) => page.locator('.ib-listcol .ib-lbody');
const top = (page: Page) => body(page).evaluate((el) => el.scrollTop);
const total = (page: Page) => page.evaluate(() => Number(document.querySelector('.ib-lbody [role="listitem"]')?.getAttribute('aria-setsize') ?? 0));
const inView = (page: Page) =>
  body(page).evaluate((el) => {
    const view = el.getBoundingClientRect();
    const rows = [...el.querySelectorAll('[data-row]')].map((row) => ({ id: row.getAttribute('data-row')!, words: row.textContent!, box: row.getBoundingClientRect() }));
    return rows.filter(({ box }) => box.top > view.top + 60 && box.bottom < view.bottom).map(({ id, words, box }) => ({ id, words, top: Math.round(box.top) }));
  });

for (const from of ['Studio', 'MacBook'] as const) test(`from ${from}, both computers' rows are one list`, async ({ browser }) => {
  test.setTimeout(180_000);
  const [here, other, otherName] = from === 'Studio' ? [studio, macbook, 'MacBook'] : [macbook, studio, 'Studio'];
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const agent = await SimAgent.connect({ binary, env: other.env, name: 'Claude Code', host: 'claude-code' });
  const send = (subject: string) => agent.send({ project_path: scratchProject(join(other.root, 'code'), 'live'), subject, body: `Ready.\n\n${QUESTION}` });
  const bar = page.locator('[data-inbox-notice]');
  const refresh = async () => {
    await expect(bar).toHaveCount(1, { timeout: 20_000 });
    await page.locator('.ib-side [data-inbox-nav]').click();
    await expect(bar).toHaveCount(0, { timeout: 20_000 });
  };
  try {
    await page.goto(here.url);
    await expect.poll(() => total(page), { timeout: 30_000 }).toBeGreaterThan(2 * EACH - 10);
    expect(await top(page)).toBe(0);
    await expect(body(page).getByText(`${otherName} 699`, { exact: false }).first()).toBeInViewport();

    await body(page).evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
    await page.waitForTimeout(400);
    let rows = await inView(page);
    expect(rows.length).toBeGreaterThan(10);
    for (const name of ['Studio', 'MacBook']) expect(rows.some(({ words }) => words.includes(`${name} `)), name).toBe(true);

    for (const name of ['Studio', 'MacBook']) {
      const row = rows.slice(4).find(({ words }) => words.includes(`${name} `))!;
      await body(page).locator(`[data-thread-id="${row.id}"]`).click();
      await expect(page.locator(`section.ib-pane[data-thread-id="${row.id}"]`)).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(page.locator('section.ib-pane[data-thread-id]')).toHaveCount(0);
      await expect(body(page).locator(`[data-row="${row.id}"]`)).toBeInViewport();
    }

    // The other computer's row, archived from here.
    rows = await inView(page);
    const gone = rows.slice(4).find(({ words }) => words.includes(`${otherName} `))!;
    const before = await total(page);
    await body(page).locator(`[data-row="${gone.id}"] [data-thread-id]`).click({ button: 'right' });
    await page.locator('[data-row-menu] [data-row-action="archive"]').click();
    await expect(body(page).locator(`[data-row="${gone.id}"]`)).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => total(page)).toBe(before - 1);
    await expect.poll(async () => (await read<{ sections: { threads: { thread_id: string }[] }[] }>(other, '/api/inbox/threads?archived=exclude')).sections.some((s) => s.threads.some((t) => t.thread_id === gone.id))).toBe(false);

    // A row high in the view, archived over there: the rows above it stay and the next one comes up.
    await page.mouse.move(90, 14);
    await page.waitForTimeout(400);
    rows = await inView(page);
    const at = rows.findIndex(({ words }, i) => i >= 2 && words.includes(`${otherName} `));
    await fetch(`${base(other)}/api/inbox/messages/${rows[at]!.id}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolved: true }) });
    await expect(body(page).locator(`[data-row="${rows[at]!.id}"]`)).toHaveCount(0, { timeout: 20_000 });
    await page.waitForTimeout(400);
    const kept = await inView(page);
    expect(kept.slice(0, at).map(({ id, top }) => [id, top])).toEqual(rows.slice(0, at).map(({ id, top }) => [id, top]));
    expect([kept[at]!.id, kept[at]!.top]).toEqual([rows[at + 1]!.id, rows[at]!.top]);

    // News from the other computer while reading here, then at the top.
    await page.mouse.move(90, 14);
    await page.waitForTimeout(400);
    rows = await inView(page);
    await send(`${otherName} has a berth further up`);
    await refresh();
    await page.waitForTimeout(400);
    expect((await inView(page)).map(({ id, top }) => [id, top])).toEqual(rows.map(({ id, top }) => [id, top]));
    await body(page).evaluate((el) => void (el.scrollTop = 0));
    await page.waitForTimeout(400);
    await send(`${otherName} has a berth at the top`);
    await refresh();
    await expect(body(page).getByText(`${otherName} has a berth at the top`, { exact: true })).toBeInViewport();
    expect(await top(page)).toBe(0);
  } finally {
    await agent.close().catch(() => {});
    await context.close();
  }
});
