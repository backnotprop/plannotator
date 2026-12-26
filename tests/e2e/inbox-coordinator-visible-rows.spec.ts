/**
 * The coordinator's Threads panel at 1,000 threads and 100 asks (packages/inbox/coordinator/VisibleRows.tsx), in a real
 * browser against two compiled Inboxes linked both ways: the coordinator lives on Laptop, and Laptop's own window and
 * Studio's must do the same. The store is filled by scripts/dev/coordinator-scale-fixture.ts before Laptop starts.
 *
 * It fails when:
 *  - the panel draws every row again, or a scroll anywhere leaves a blank in the view or rows out of order;
 *  - the scrolled height moves by more than a row as rows come and go;
 *  - Tab or Shift+Tab stops, skips a row or loses its place, also after the focused row was scrolled far away;
 *  - an open drop-down closes or reads its steps again when it is scrolled away and back;
 *  - the coordinator points at a thread far down and its row is not brought into view;
 *  - a thread leaving the list above the view moves what the person is reading, in the list or just past its end
 *    (Chrome, and Safari's engine).
 *
 * Chrome's engine runs the first five tests, Safari's (the `webkit` project, playwright.config.ts) the last.
 *
 * The measurements are printed and written to measure-<before|after>.json, never a pass or fail (machines differ).
 * VISIBLE_ROWS_BEFORE=1 takes only those, for a build from before the change. Files go to PLANNOTATOR_VISIBLE_ROWS_SHOTS
 * (default .local/proof/coordinator-visible-rows). Build the binary first (see inbox.spec.ts).
 */

import { expect, test, devices, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_VISIBLE_ROWS_SHOTS ?? join(repo, '.local/proof/coordinator-visible-rows'));
const before = process.env.VISIBLE_ROWS_BEFORE === '1';
const CLOSED = 'http://127.0.0.1:9';
const NAME = 'Scale fixture';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let chat = '';
const errors: string[] = [];
const measures: Record<string, Record<string, number>> = {};

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-visible-rows-${name.toLowerCase()}-`);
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
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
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

/** The coordinator's own command (its session's `plannotator inbox coordinator …`). */
async function coordinatorSays(body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: 'ses_fixture_coordinator' }, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  const filled = spawnSync('bun', [join(repo, 'scripts/dev/coordinator-scale-fixture.ts'), '--json'], {
    env: { PATH: process.env.PATH ?? '', HOME: laptop.root, TMPDIR: process.env.TMPDIR ?? '', PLANNOTATOR_DATA_DIR: laptop.dataDir, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9' }, encoding: 'utf8', timeout: 120_000,
  });
  expect(filled.status, filled.stderr).toBe(0);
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
  const store = JSON.parse(filled.stdout) as { threads: number; asks: number };
  expect(store).toMatchObject({ threads: 1000, asks: 100 });
});

test.afterAll(async () => {
  if (Object.keys(measures).length) writeFileSync(join(shots, `measure-${before ? 'before' : 'after'}.json`), JSON.stringify(measures, null, 2));
  await removeInboxScratch();
});

const SCROLLER = '.ib-co-scroll';
const rowsOf = (page: Page) => page.locator('[data-co-row]');
const frames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** Opens the chat from its sidebar entry, as the person does (on Studio, Laptop's coordinator), to its first rows. */
async function openPanel(context: BrowserContext, m: Machine, phone = false): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  // A crashed panel is caught and leaves an empty place: only the console says why.
  page.on('console', (m) => void (m.type() === 'error' && m.text().includes('A part of the page could not load') && errors.push(m.text())));
  if (phone) {
    chat ||= (await coordinatorOf()).thread_id;
    await page.goto(`${m.url}#thread=${chat}`);
    await page.locator('[data-co-phone-toggle]').first().click({ timeout: 60_000 });
  } else {
    await page.goto(m.url);
    await page.locator('[data-coordinator-nav]').getByText(NAME).first().click({ timeout: 60_000 });
  }
  await expect(rowsOf(page).first()).toBeVisible({ timeout: 60_000 });
  await frames(page);
  return page;
}

interface Coordinator { thread_id: string; name: string; managed: { thread_id: string; done_at?: string | null }[] }
async function coordinatorOf(): Promise<Coordinator> {
  // The record is the window's own read.
  const res = await fetch(`${base(laptop)}/api/inbox/coordinators`, { headers: { 'sec-fetch-site': 'same-origin' } });
  expect(res.status, await res.clone().text()).toBe(200);
  const got = (await res.json()) as { coordinators: Coordinator[] };
  return got.coordinators.find((c) => c.name === NAME)!;
}

/** What the view shows: every 8 px down its middle, a blank or a row; the rows' places in their list; the height. */
const look = (page: Page) => page.evaluate((sel) => {
  const scroller = document.querySelector<HTMLElement>(sel)!;
  const box = scroller.getBoundingClientRect();
  let blanks = 0;
  const places: { list: string; at: number }[] = [];
  for (let y = box.top + 6; y < box.bottom - 6; y += 8) {
    const hit = document.elementFromPoint(box.left + box.width / 2, y);
    if (hit?.closest('.ib-co-gap')) blanks++;
    const li = hit?.closest<HTMLElement>('li[aria-posinset]');
    const list = li?.closest('section')?.getAttribute('aria-label') ?? '';
    const at = Number(li?.getAttribute('aria-posinset'));
    if (li && !places.some((p) => p.list === list && p.at === at)) places.push({ list, at });
  }
  const skips = places.filter((p, i) => i > 0 && places[i - 1]!.list === p.list && places[i - 1]!.at + 1 !== p.at).length;
  return { blanks, skips, seen: places.length, rows: document.querySelectorAll('.ib-co-side :is([data-co-row], [data-co-ask])').length, height: scroller.scrollHeight, top: scroller.scrollTop };
}, SCROLLER);
const scrollTo = async (page: Page, top: number) => {
  await page.evaluate(([sel, y]) => void (document.querySelector(sel as string)!.scrollTop = y as number), [SCROLLER, top] as const);
  await frames(page);
};

async function scrollsWhole(page: Page): Promise<void> {
  await scrollTo(page, 0);
  const { height } = await look(page);
  expect(height).toBeGreaterThan(15_000);
  // Down in uneven jumps, to the end, and back up.
  for (const part of [0, 0.02, 0.05, 0.31, 0.33, 0.6, 0.85, 1, 0.99, 0.5, 0.49, 0.1, 0]) {
    await scrollTo(page, Math.round(height * part));
    const now = await look(page);
    expect(now, `at ${part}`).toMatchObject({ blanks: 0, skips: 0 });
    expect(now.seen, `at ${part}`).toBeGreaterThan(5);
    expect(Math.abs(now.height - height), `height at ${part}`).toBeLessThanOrEqual(40);
    expect(now.rows).toBeLessThan(320);
  }
}

/** The longest open group whose rows leave it when the coordinator marks them done. */
const longest = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-co-group-of]:not([data-co-fold]):not([data-co-group-of="needs_you"])')]
  .map((g) => ({ group: g.dataset.coGroupOf!, count: Number(g.querySelector('.ib-co-n')!.textContent) }))
  .sort((a, b) => b.count - a.count)[0]!);

/** Scrolls a group's middle to the view. */
async function toMiddleOf(page: Page, group: string): Promise<void> {
  await page.evaluate(([sel, g]) => {
    const scroller = document.querySelector(sel!)!;
    const box = document.querySelector(`[data-co-group-of="${g}"]`)!.getBoundingClientRect();
    scroller.scrollTop += box.top + box.height / 2 - scroller.getBoundingClientRect().top;
  }, [SCROLLER, group]);
  await frames(page);
}

/** The first whole row in view, and where it is. */
const topRow = (page: Page) => page.evaluate((sel) => {
  const top = document.querySelector(sel)!.getBoundingClientRect().top;
  const row = [...document.querySelectorAll<HTMLElement>('[data-co-row]')].map((el) => ({ id: el.dataset.coRow!, y: el.getBoundingClientRect().top - top })).filter((r) => r.y >= 0).sort((a, b) => a.y - b.y)[0]!;
  return row;
}, SCROLLER);

async function keepsReadingPlace(page: Page): Promise<void> {
  const { group, count } = await longest(page);
  await toMiddleOf(page, group);
  await page.waitForTimeout(400);
  const was = await topRow(page);
  const gone = (await page.locator(`[data-co-group-of="${group}"] [data-co-row]`).first().getAttribute('data-co-row'))!;
  expect(gone).not.toBe(was.id);
  await coordinatorSays({ verb: 'done', thread: gone });
  await expect(page.locator(`[data-co-group-of="${group}"] .ib-co-gh .ib-co-n`)).toHaveText(String(count - 1), { timeout: 30_000 });
  await page.waitForTimeout(700);
  const y = await page.evaluate(([sel, id]) => document.querySelector(`[data-co-row="${id}"]`)!.getBoundingClientRect().top - document.querySelector(sel!)!.getBoundingClientRect().top, [SCROLLER, was.id]);
  expect(Math.abs(y - was.y)).toBeLessThanOrEqual(2);
  expect(await look(page)).toMatchObject({ blanks: 0, skips: 0 });
}

/** Read just past a long list's end, its next heading at the view's top: a row leaving that list moves nothing. */
async function keepsPlacePastTheList(page: Page): Promise<void> {
  const group = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-co-group-of]')].find((g) => g.dataset.coGroupOf !== 'needs_you' && g.querySelector('li[aria-posinset]') && g.nextElementSibling?.querySelector('li[aria-posinset]'))!.dataset.coGroupOf!);
  await page.evaluate(([sel, g]) => {
    const scroller = document.querySelector(sel!)!;
    scroller.scrollTop += document.querySelector(`[data-co-group-of="${g}"] ul`)!.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + 6;
  }, [SCROLLER, group]);
  await page.waitForTimeout(300);
  const was = await topRow(page);
  const count = page.locator(`[data-co-group-of="${group}"] .ib-co-gh .ib-co-n`);
  const before = Number(await count.textContent());
  const gone = (await page.locator(`[data-co-group-of="${group}"] [data-co-row]`).first().getAttribute('data-co-row'))!;
  await coordinatorSays({ verb: 'done', thread: gone });
  await expect(count).toHaveText(String(before - 1), { timeout: 30_000 });
  await frames(page);
  const y = await page.evaluate(([sel, id]) => document.querySelector(`[data-co-row="${id}"]`)!.getBoundingClientRect().top - document.querySelector(sel!)!.getBoundingClientRect().top, [SCROLLER, was.id]);
  expect(Math.abs(y - was.y), 'just past the list').toBeLessThanOrEqual(2);
}

const focusAt = (page: Page) => page.evaluate((sel) => {
  const el = document.activeElement as HTMLElement | null;
  const li = el?.closest('li[aria-posinset]');
  const box = el!.getBoundingClientRect();
  const view = document.querySelector(sel)!.getBoundingClientRect();
  return { at: Number(li?.getAttribute('aria-posinset') ?? 0), list: li?.closest('section')?.getAttribute('aria-label') ?? '', inView: box.top >= view.top - 1 && box.bottom <= view.bottom + 1 };
}, SCROLLER);

async function tabsThrough(page: Page): Promise<void> {
  const { group } = await longest(page);
  await toMiddleOf(page, group);
  const from = await topRow(page);
  await page.locator(`[data-co-row="${from.id}"]`).focus();
  const start = await focusAt(page);
  for (let i = 1; i <= 80; i++) {
    // A row, then its Open thread arrow and its Hide, then the next row.
    for (const stop of ['the arrow', 'Hide']) {
      await page.keyboard.press('Tab');
      expect((await focusAt(page)).at, `Tab ${i}, ${stop}`).toBe(start.at + i - 1);
    }
    await page.keyboard.press('Tab');
    expect(await focusAt(page), `Tab ${i}`).toEqual({ at: start.at + i, list: start.list, inView: true });
  }
  // Scrolled far from the focused row, the next key still goes on from it.
  await scrollTo(page, 0);
  expect((await focusAt(page)).at).toBe(start.at + 80);
  await page.keyboard.press('Shift+Tab');
  await frames(page);
  expect(await focusAt(page)).toEqual({ at: start.at + 79, list: start.list, inView: true });
}

async function dropDownStays(page: Page): Promise<void> {
  const { group } = await longest(page);
  await toMiddleOf(page, group);
  const { id } = await topRow(page);
  let reads = 0;
  page.on('request', (r) => void (r.url().includes(id) && r.url().includes('/steps') && reads++));
  await page.locator(`[data-co-row="${id}"]`).click();
  const open = page.locator(`[data-co-peek="${id}"] .ib-co-open-thread`);
  await expect(open).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  const read = reads;
  expect(read).toBeGreaterThan(0);
  const { top, height } = await look(page);
  await scrollTo(page, 0);
  await scrollTo(page, height);
  await expect(open).toBeAttached();
  await scrollTo(page, top);
  await expect(open).toBeInViewport();
  expect(reads).toBe(read);
  await page.locator(`[data-co-row="${id}"]`).click();
  await expect(page.locator('[data-co-peek]')).toHaveCount(0);
}

async function pointsFarDown(page: Page): Promise<void> {
  await scrollTo(page, 0);
  const drawn = new Set(await rowsOf(page).evaluateAll((all) => all.map((el) => el.getAttribute('data-co-row'))));
  const far = (await coordinatorOf()).managed.filter((t) => !t.done_at && !drawn.has(t.thread_id)).at(-40)!.thread_id;
  await coordinatorSays({ verb: 'point', thread: far });
  // Whole, give or take the part of a pixel a browser rounds a scroll by.
  await expect(page.locator(`[data-co-row="${far}"]`)).toBeInViewport({ ratio: 0.95, timeout: 15_000 });
  await page.waitForTimeout(700);
  await expect(page.locator(`[data-co-row="${far}"]`)).toBeInViewport({ ratio: 0.95 });
  expect(await look(page)).toMatchObject({ blanks: 0, skips: 0 });
}

/** The worker writes its checklist, as its agent does over MCP. */
async function stepsOf(thread: string, done: number): Promise<void> {
  const worker = /Worker (\d+), step 1/.exec(JSON.stringify(await read(laptop, `/api/inbox/threads/${thread}`)))![1];
  const res = await fetch(`${base(laptop)}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'steps', arguments: {
      thread_id: thread, agent_session: `ses_fixture_w${worker}`, agent_host: 'claude-code', steps: Array.from({ length: 7 }, (_, i) => ({ step: `Part ${i + 1}`, status: i < done ? 'done' : i === done ? 'doing' : 'todo' })),
    } } }),
  });
  expect(await res.text()).toContain('"changed":true');
}

/** A worker's count follows its checklist within a second, in view or scrolled to later. */
async function countsFollow(page: Page): Promise<void> {
  const { group } = await longest(page);
  await toMiddleOf(page, group);
  const { top } = await look(page);
  // Not the top row: the drop-down's click left it focused, so it is drawn wherever the view is.
  const id = await page.evaluate((after) => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-co-row]')].map((el) => el.dataset.coRow!);
    return rows[rows.indexOf(after) + 5]!;
  }, (await topRow(page)).id);
  const count = page.locator(`[data-co-row="${id}"] .ib-co-steps`);
  const from = Number(/^(\d)\/7$/.exec((await count.textContent()) ?? '')?.[1] ?? 0);
  // Scroll away before the first update. A linked refresh can move this worker to the end
  // of Stuck, where the last row stays mounted for Tab even when it is out of view.
  await scrollTo(page, 0);
  await expect(count).toHaveCount(0);
  await stepsOf(id, from + 1);
  await page.waitForTimeout(500);
  await scrollTo(page, top);
  await expect(count).toHaveText(`${from + 1}/7`, { timeout: 1000 });
  await count.scrollIntoViewIfNeeded();
  await expect(count).toBeInViewport();
  await stepsOf(id, from + 2);
  await expect(count).toHaveText(`${from + 2}/7`, { timeout: 1000 });
}

for (const phone of [false, true]) {
  test(`measured: ${phone ? 'a phone' : 'a desktop'} opens the panel and takes one status line`, async ({ browser, browserName }) => {
    test.skip(browserName !== 'chromium', 'the chromium project only');
    test.setTimeout(240_000);
    const context = await browser.newContext(phone ? { ...devices['Pixel 7'], reducedMotion: 'reduce' } : { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')!.value * 1000;
      chat ||= (await coordinatorOf()).thread_id;
      await page.goto(phone ? `${laptop.url}#thread=${chat}` : laptop.url);
      const opener = phone ? page.locator('[data-co-phone-toggle]').first() : page.locator('[data-coordinator-nav]').getByText(NAME).first();
      await expect(opener).toBeVisible({ timeout: 60_000 });
      await page.waitForTimeout(3000);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const idle = await busy();
      const at = Date.now();
      await opener.click();
      await expect(rowsOf(page).first()).toBeVisible({ timeout: 120_000 });
      await frames(page);
      const opened = Date.now() - at;
      await page.waitForTimeout(3000);
      const openWork = (await busy()) - idle;
      const first = rowsOf(page).first();
      const id = (await first.getAttribute('data-co-row'))!;
      const updates: number[] = [];
      for (let i = 0; i < 5; i++) {
        const from = await busy();
        await coordinatorSays({ verb: 'status', thread: id, line: `measured ${i}` });
        await expect(first).toContainText(`measured ${i}`, { timeout: 60_000 });
        await page.waitForTimeout(1500);
        updates.push((await busy()) - from);
      }
      const elements = await page.evaluate(() => document.querySelector('.ib-co-side')!.querySelectorAll('*').length);
      const rows = await page.locator('.ib-co-side :is([data-co-row], [data-co-ask])').count();
      const result = { rows, elements, opened_ms: opened, open_work_ms: Math.round(openWork), update_work_ms: Math.round(updates.sort((a, b) => a - b)[2]!) };
      measures[phone ? 'phone' : 'desktop'] = result;
      console.log(`measured ${before ? 'before' : 'after'} ${phone ? 'phone' : 'desktop'} (CPU slowed 4x)`, JSON.stringify(result));
    } finally {
      await context.close();
    }
  });
}

for (const where of ['Laptop', 'Studio'] as const) {
  test(`desktop, ${where}'s window${where === 'Studio' ? ' (the coordinator on a linked computer)' : ''}: scroll, Tab, the drop-down, a step count, a point and the reading place`, async ({ browser, browserName }) => {
    test.skip(before || browserName !== 'chromium', 'the chromium project only');
    test.setTimeout(240_000);
    // Laptop's with motion (the point scrolls smoothly), Studio's without.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: where === 'Laptop' ? 'no-preference' : 'reduce' });
    try {
      const page = await openPanel(context, where === 'Laptop' ? laptop : studio);
      await scrollsWhole(page);
      await tabsThrough(page);
      await dropDownStays(page);
      await countsFollow(page);
      await pointsFarDown(page);
      await keepsReadingPlace(page);
      await keepsPlacePastTheList(page);
      await page.screenshot({ path: join(shots, `after-${where.toLowerCase()}-middle.png`) });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('a phone: scroll, the drop-down, a step count and a point', async ({ browser, browserName }) => {
  test.skip(before || browserName !== 'chromium', 'the chromium project only');
  test.setTimeout(240_000);
  const context = await browser.newContext({ ...devices['Pixel 7'], reducedMotion: 'reduce' });
  try {
    const page = await openPanel(context, laptop, true);
    await scrollsWhole(page);
    await dropDownStays(page);
    await countsFollow(page);
    await pointsFarDown(page);
    await page.screenshot({ path: join(shots, 'after-phone-middle.png') });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('one jump far down a list just opened, past every drawn row: the reading place holds', async ({ browser, browserName }) => {
  test.skip(before || browserName !== 'chromium', 'the chromium project only');
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await openPanel(context, laptop);
    await scrollTo(page, 0);
    await page.waitForTimeout(300);
    await keepsReadingPlace(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Safari's engine: scroll, a point and the reading place", async ({ browser, browserName }) => {
  test.skip(before || browserName !== 'webkit', 'the webkit project only');
  test.setTimeout(240_000);
  // With motion: the list keeps the place itself here, which must not stop the point's smooth scroll.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  try {
    const page = await openPanel(context, laptop);
    await scrollsWhole(page);
    await pointsFarDown(page);
    await keepsReadingPlace(page);
    await keepsPlacePastTheList(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
