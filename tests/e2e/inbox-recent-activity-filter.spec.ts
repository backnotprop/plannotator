/**
 * "Recent activity" (approval "inbox-recent-activity-filter"; since 2026-11-26 a view of the list, not a filter:
 * listRecentView.ts, the views' bar ViewSwitchBar.tsx) in a real Chromium against the compiled binary, agents writing
 * through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 *  - before anything else, three threads seeded with the person's replies minutes apart (Ada Novak's 4 min ago, Bob
 *    Tully's 18, Charlie Dunn's 41, which its agent has answered since, 30 min ago): with the pick on they draw newest
 *    first, though Smart groups put Charlie Dunn's first, and each row shows the time of the person's act, the time the
 *    list is sorted by, so the times read 4, 18 and 41 minutes ago down the list (never Charlie Dunn's agent's 30), on
 *    a desktop and on a phone 390 and 320 wide (no row wider than the screen);
 *  - the person opens two threads by clicking their rows (Charlie Dunn's, then Bob Tully's: both wait on them): a look
 *    is not an act, so neither open records anything; a film played in each does. They give a third a 👍 Looks good
 *    (Ada Novak's, which goes to Quiet), star a fourth (tidying, which never counts) and leave a fifth alone (only an
 *    agent wrote there);
 *  - the funnel's menu offers Recent activity right under Not seen, with a mark of its own (not Updated's clock), with
 *    no count and, while off, no tick; picking it closes the menu and the bar shows above the list ("Recent activity", Done);
 *  - on, the list holds those three only, as one list with no group bands, newest act first: Ada Novak's (the 👍, in
 *    Quiet), Bob Tully's, Charlie Dunn's (though Charlie Dunn's has the newest message); the funnel has no badge (it is
 *    not a filter); the Agents view keeps it; a reload ends it (it is kept nowhere), and so does leaving the list;
 *  - with the view on, the person opens a row (which records nothing) and plays a film there: the row stays where it
 *    is while the thread is open and through the list read after it, and a thread acted in meanwhile (a film played
 *    in another window) is not drawn yet; closing the thread settles the list, both now at the top, the view still on;
 *  - Escape, one layer at a time: with a thread open it closes the thread and the view stays; the next leaves the
 *    view; Done leaves it too: the Smart groups back as they were, every thread in the list's own order, no badge;
 *  - a reply being typed, then the mouse resting on the funnel and a click on the short list's Recent activity: the
 *    view switches and the reply box keeps focus, its words and caret, never blurred.
 *
 * What this catches: the funnel's short list taking focus from a reply on a click (a blur, a caret lost, focus left on
 * the page), an open that counts as an act (the opening look, `opened`, stamping the thread), a film played that does
 * not, a 👍 that does not count, a star that does, the view sorting by the newest message instead of the person's own act, a
 * view counted as a filter (a badge or a count), one that survives a reload or leaving the list, one that a
 * thread's open or close ends, an Escape that leaves it before the open thread closes or does not leave it after, the
 * row drawn with Updated's clock, a list that still draws groups (a fresh act in Quiet under an old one waiting), a view
 * that does not come back, the row acted in while open jumping to the top under the pointer, a thread pushed in at the top while the
 * list holds, a row time that is the thread's newest message's while the list is sorted by the act (the times then
 * read out of order).
 *
 * Shots land in PLANNOTATOR_E2E_PROOF_DIR/recent-activity-filter: 01 the menu open, 02 the list with the view on,
 * 03 the list after leaving it, 04 a thread open with the view on, 08 (dark) and 09 (light) the seeded threads filtered, one list newest first by
 * replies minutes apart, each row at its act's time (no pointer, no focus ring on them), 10 (dark) and 11 (light) the
 * same on a phone 390 wide, 12 (light) on a phone 320 wide. Build the binary first (see inbox.spec.ts), then
 * `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { InboxStore } from '../../packages/shared/inbox/store';
import { TITLE_FILTER_LABEL } from '../../packages/inbox/listTitleFilter';
import { NO_BROWSER } from '../helpers/no-browser';
import { E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'recent-activity-filter');

interface World {
  url: string;
  agents: SimAgent[];
  context: BrowserContext;
  page: Page;
  errors: string[];
  threads: { ada: string; bob: string; charlie: string; starred: string; untouched: string };
  /** Seeded before the Inbox starts: the person's replies minutes apart (`seed`). */
  seeded: { ada: string; bob: string; charlie: string };
  /** Claude Code's connection and the project it writes in, to write into a live thread. */
  claude: SimAgent;
  billing: string;
  /** Ada Novak's agent message: the one the 👍 goes on. */
  adaMessage: string;
}

let world: World;

test.describe.configure({ mode: 'serial' });

const rowButton = (page: Page, id: string) => page.locator(`.ib-lbody [data-thread-id="${id}"]`);
const listFilter = (page: Page) => page.locator('.ib-lhead [data-list-filter]');
const recentPick = (page: Page) => page.locator('[data-list-filter-menu] [data-list-filter-recent]');
/** The views' bar above the list with Recent activity the one on (shown while a view is on). */
const recentBar = (page: Page) => page.locator('.ib-listcol [data-view-switch]', { has: page.locator('[data-view-switch-to="recent"][aria-pressed="true"]') });
const onButton = (page: Page) => page.locator('.ib-listcol [data-view-switch-to][aria-pressed="true"]');

/** The menu's Recent activity row: the menu closes, the bar shows, and the funnel stays at rest (not a filter). */
async function viewOn(page: Page) {
  await listFilter(page).click();
  await recentPick(page).click();
  await expect(page.locator('[data-list-filter-menu]')).toHaveCount(0);
  await expect(recentBar(page)).toBeVisible();
  await expect(recentBar(page)).toContainText('Recent');
  await expect(page.locator('[data-list-filter-count]')).toHaveCount(0);
}
/** The list's thread ids, top to bottom. */
const listOrder = (page: Page) => page.locator('.ib-lbody [data-thread-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-thread-id')));

async function shot(page: Page, name: string) {
  // The menu's entrance has played.
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(proofDir, name) });
}

/** The same list in dark (`dark`) and light (`light`), then back to the page's light. */
async function shotBoth(page: Page, dark: string, light: string) {
  for (const [scheme, name] of [['dark', dark], ['light', light]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(page, name);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** The list's group bands (none while the list is one list). */
const bands = (page: Page) => page.locator('.ib-lbody .ib-band');

/** The ⋮ menu's View choice. */
async function chooseView(page: Page, view: 'grouped' | 'list' | 'agents') {
  await page.locator('.ib-listcol [data-tidy-menu]').first().click();
  await page.locator(`[data-tidy-menu-popup] [data-list-view="${view}"]`).click();
  await expect(page.locator(`[data-tidy-menu-popup] [data-list-view="${view}"]`)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-tidy-menu-popup]')).toHaveCount(0);
}

/** Quiet's band, opened when it is folded. */
async function openQuiet(page: Page) {
  const band = page.locator('.ib-lbody [data-section-id="quiet"] .ib-band');
  await expect(band).toBeVisible();
  if ((await band.getAttribute('aria-expanded')) !== 'true') await band.click();
  await expect(band).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Three threads whose last act is the person's own reply, minutes apart, so the row times read the order: Ada Novak's
 * reply 4 min ago (Sent), Bob Tully's 18 (Sent), Charlie Dunn's 41, which its agent answered 30 min ago with a
 * question (Waiting on you, so Smart groups draw it first). Written before the Inbox starts, as inbox-tidy.spec.ts does.
 */
function seed(dataDir: string, project: string): World['seeded'] {
  const now = Date.now();
  let clock = now;
  const store = InboxStore.open(dataDir, { now: () => new Date(clock) });
  const at = (minutesAgo: number) => void (clock = now - minutesAgo * 60_000);
  const projectId = store.ensureProject({ root: project, name: 'billing-svc' }).id;
  const agent = { kind: 'agent', host: 'claude-code', session: 'ses-seeded-claude', name: 'Claude Code' } as const;
  const send = (subject: string, body: string) => store.sendMessage({ project_id: projectId, author: agent, subject, thread: subject, body } as never).message;
  const reply = (messageId: string, words: string, key: string) => store.sendReply(messageId, { words, idempotency_key: key });
  at(180);
  const ada = send('Ada Novak: billing emails', 'The billing email templates are updated.');
  at(150);
  const bob = send('Bob Tully: pricing page', 'The pricing page copy is in review.');
  at(120);
  const charlie = send('Charlie Dunn: CSV import', 'The CSV import handles quoted commas now.');
  at(41);
  reply(charlie.id, 'Does it keep empty columns?', 'seed-charlie');
  at(30);
  const again = send('Charlie Dunn: CSV import', ask('Keep empty columns as blank fields?'));
  at(18);
  reply(bob.id, 'Looks good, ship the copy.', 'seed-bob');
  at(4);
  reply(ada.id, 'Thanks, these read well.', 'seed-ada');
  for (const id of [ada.thread_id, bob.thread_id, charlie.thread_id, again.thread_id]) store.markSeen(id);
  return { ada: ada.thread_id, bob: bob.thread_id, charlie: charlie.thread_id };
}

/**
 * A time zone where it is about noon now (12:00 to 12:59), so every seeded act (three hours back at most) and the
 * whole run fall on one day there, and each row writes its time as a time of day. Run near midnight in the runner's
 * zone, Charlie Dunn's act (41 min ago) and his agent's message (30 min ago) both fell on the day before: both read
 * "Nov 23", and the row could not show which of the two it draws.
 */
function noonZone(now = new Date()): string {
  const east = 12 - now.getUTCHours();
  return east === 0 ? 'Etc/GMT' : `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}`;
}

const ask = (prompt: string) => ['The draft is ready for a look.', '', ':::question', prompt, '', '- [ ] Yes', '- [ ] Not yet', ':::'].join('\n');

/** When the person last acted in each thread, as the window's list read says. */
const actedAt = (page: Page) =>
  page.evaluate(async () => {
    const model = (await (await fetch('/api/inbox/threads?archived=exclude')).json()) as { sections: { threads: { thread_id: string; acted_at?: string }[] }[] };
    return Object.fromEntries(model.sections.flatMap((s) => s.threads).map((row) => [row.thread_id, row.acted_at ?? null]));
  });

/** The window's opening look at a thread (`opened`), answered by the server. */
const openingLook = (page: Page, id: string) =>
  page.waitForResponse((response) => {
    const request = response.request();
    return request.method() === 'POST' && new URL(response.url()).pathname === `/api/inbox/threads/${id}/seen` && (request.postDataJSON() as { opened?: boolean } | null)?.opened === true;
  });

/** A film played in the thread: an act with a write of its own (inbox-acted.ts). */
const playFilm = (page: Page, id: string) =>
  page.evaluate(async (id) => (await fetch(`/api/inbox/threads/${id}/acted`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, id);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-recent-activity-e2e-');
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'config.json'), JSON.stringify(E2E_LAUNCH_OFF));
  const billing = scratchProject(join(root, 'src'), 'billing-svc');
  const seeded = seed(data, billing);
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: data, PLANNOTATOR_TEST_SANDBOX: '1', PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  // Oldest first: the list's own order is newest message first. Ada Novak's asks nothing, so a 👍 can close it.
  const ada = await claude.send({ project_path: billing, subject: 'Ada Novak: refund retries', thread: 'ada', body: 'Refund retries now wait 24 hours. CI is green.' });
  const bob = await codex.send({ project_path: billing, subject: 'Bob Tully: landing copy', thread: 'bob', body: ask('Ship the new hero line?') });
  const charlie = await claude.send({ project_path: billing, subject: 'Charlie Dunn: invoice export', thread: 'charlie', body: ask('Export invoices as CSV too?') });
  const starred = await codex.send({ project_path: billing, subject: 'Release notes for 2.4', thread: 'notes', body: ask('Lead with the export change?') });
  const untouched = await codex.send({ project_path: billing, subject: 'Nightly e2e run', thread: 'nightly', body: 'All green tonight.' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: noonZone() });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = started.stdout.trim();
  await page.goto(url);
  world = {
    url,
    agents: [claude, codex],
    context,
    page,
    errors,
    threads: { ada: ada.thread_id as string, bob: bob.thread_id as string, charlie: charlie.thread_id as string, starred: starred.thread_id as string, untouched: untouched.thread_id as string },
    adaMessage: ada.message_id as string,
    seeded,
    claude,
    billing,
  };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    for (const agent of world.agents) await agent.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

/**
 * Each row's time as drawn, beside the person's last act there, the thread's newest message and the row's own time,
 * each written as a row writes a time today ("4:48 PM"; another day "Nov 22": format.ts `shortTime`).
 */
const rowTimes = (page: Page, ids: string[]) =>
  page.evaluate(async (ids) => {
    const model = (await (await fetch('/api/inbox/threads?archived=exclude')).json()) as { sections: { threads: { thread_id: string; acted_at?: string; last_at: string; snooze_back?: unknown; delivery?: { state: string; at?: string | null } | null }[] }[] };
    const rows = new Map(model.sections.flatMap((s) => s.threads).map((row) => [row.thread_id, row]));
    const now = new Date();
    const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
    const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
    const short = (iso: string) => (new Date(iso).toDateString() === now.toDateString() ? time : day).format(new Date(iso));
    return ids.map((id) => {
      const row = rows.get(id)!;
      const cell = [...document.querySelectorAll(`.ib-lbody [data-thread-id="${id}"] .ib-t`)].find((el) => el.getClientRects().length > 0);
      // The row's own time with the pick off (rowDelivery.ts `rowTimeIso`): its delivery's once delivered, else its newest message's.
      const own = !row.snooze_back && row.delivery?.state === 'delivered' && row.delivery.at ? row.delivery.at : row.last_at;
      return { shown: cell?.textContent ?? null, actedAt: row.acted_at ?? null, act: row.acted_at ? short(row.acted_at) : null, last: short(row.last_at), own: short(own) };
    });
  }, ids);

/** The seeded rows' times read in order down the list: each its act's, newest first; Charlie Dunn's not its agent's. */
async function timesReadDown(page: Page, seeded: World['seeded']) {
  const times = await rowTimes(page, [seeded.ada, seeded.bob, seeded.charlie]);
  for (const t of times) expect(t.shown).toBe(t.act);
  const acts = times.map((t) => Date.parse(t.actedAt!));
  expect(acts[0]).toBeGreaterThan(acts[1]!);
  expect(acts[1]).toBeGreaterThan(acts[2]!);
  expect(times[2]!.shown).not.toBe(times[2]!.last);
  // Today (the page's zone is `noonZone`), as the clock writes it: each time earlier than the one above it.
  const minutes = times.map((t) => /^(\d{1,2}):(\d{2})\s([AP])M$/.exec(t.shown ?? ''));
  expect(minutes.map((m, i) => (m ? null : times[i]!.shown))).toEqual([null, null, null]);
  const at = minutes.map((m) => ((Number(m![1]) % 12) + (m![3] === 'P' ? 12 : 0)) * 60 + Number(m![2]));
  expect(at[0]).toBeGreaterThan(at[1]!);
  expect(at[1]).toBeGreaterThan(at[2]!);
}

/**
 * Nothing on the page is wider than the screen: no sideways scroll, every row and its time inside it. Asked until it
 * holds: right after the window narrows, the list column takes its narrow layout a frame or two after the rows do.
 */
async function noOverflow(page: Page) {
  await expect(() => overflowNow(page)).toPass({ timeout: 5_000 });
}

async function overflowNow(page: Page) {
  const widths = await page.evaluate(() => {
    const screen = document.documentElement.clientWidth;
    const rows = [...document.querySelectorAll('.ib-lbody [data-thread-id]')].map((row) => {
      const box = row.getBoundingClientRect();
      const time = [...row.querySelectorAll('.ib-t')].find((el) => el.getClientRects().length > 0)?.getBoundingClientRect();
      return { left: box.left, right: box.right, timeRight: time?.right ?? 0, timeLeft: time?.left ?? 0 };
    });
    return { screen, scroll: document.documentElement.scrollWidth, rows };
  });
  expect(widths.scroll).toBeLessThanOrEqual(widths.screen);
  expect(widths.rows.length).toBeGreaterThan(0);
  for (const row of widths.rows) {
    expect(row.left).toBeGreaterThanOrEqual(0);
    expect(row.right).toBeLessThanOrEqual(widths.screen + 0.5);
    expect(row.timeLeft).toBeGreaterThanOrEqual(row.left);
    expect(row.timeRight).toBeLessThanOrEqual(row.right + 0.5);
  }
}

/** No pointer over a row (no tooltip, no hover) and no focus ring: the list as it reads. */
async function still(page: Page) {
  const size = page.viewportSize();
  // Below the rows, at the right, clear of the phone's corner button.
  await page.mouse.move((size?.width ?? 1440) - 10, (size?.height ?? 900) - 200);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test("the seeded replies minutes apart: one list newest first, each row at its act's time, the times reading it down the list", async () => {
  const { page, seeded } = world;
  await expect(rowButton(page, seeded.charlie)).toBeVisible();
  // Off, a row shows its own time, as before the pick: Charlie Dunn's (Waiting on you, drawn first) never its act's.
  const [off] = await rowTimes(page, [seeded.charlie]);
  expect(off!.shown).toBe(off!.own);
  expect(off!.shown).not.toBe(off!.act);
  await viewOn(page);
  await expect.poll(() => listOrder(page)).toEqual([seeded.ada, seeded.bob, seeded.charlie]);
  await expect(bands(page)).toHaveCount(0);
  await timesReadDown(page, seeded);
  await still(page);
  await shotBoth(page, '08-flat-act-times-dark.png', '09-flat-act-times-light.png');
  // A phone, 390 wide: the same one list, the same times.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => listOrder(page)).toEqual([seeded.ada, seeded.bob, seeded.charlie]);
  await expect(bands(page)).toHaveCount(0);
  await timesReadDown(page, seeded);
  await noOverflow(page);
  // The view's button is a thumb's target on a phone: 44 px of it takes the touch.
  const reach = await onButton(page).evaluate((button) => {
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return [y - 21, y + 21].map((at) => button.contains(document.elementFromPoint(x, at)));
  });
  expect(reach).toEqual([true, true]);
  await still(page);
  await shotBoth(page, '10-phone-act-times-dark.png', '11-phone-act-times-light.png');
  // The narrowest phone, 320 wide: the same, and nothing wider than the screen.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => listOrder(page)).toEqual([seeded.ada, seeded.bob, seeded.charlie]);
  await timesReadDown(page, seeded);
  await noOverflow(page);
  await still(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await shot(page, '12-phone-320-light.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(listFilter(page)).toBeVisible();
  // Its button again leaves it for what follows.
  await onButton(page).click();
  await expect(recentBar(page)).toHaveCount(0);
  await expect(bands(page).first()).toBeVisible();
  await expect(page.locator('[data-list-filter-count]')).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test('the person opens two threads and plays a film in each, gives a third a 👍 and stars a fourth; the opens and the star record nothing, the films and the 👍 do', async () => {
  const { page, threads } = world;
  await expect(rowButton(page, threads.charlie)).toBeVisible();
  // Nothing done yet in the agents' threads: none carries a time (the page loading on the list opened none).
  const first = await actedAt(page);
  expect(Object.values(threads).map((id) => first[id])).toEqual(Object.values(threads).map(() => null));

  // An open is a look, not an act: once the server has answered the opening look, the thread still carries no time.
  // A film played there is an act.
  for (const id of [threads.charlie, threads.bob]) {
    const looked = openingLook(page, id);
    await rowButton(page, id).click();
    expect((await looked).status()).toBe(200);
    expect((await actedAt(page))[id]).toBeNull();
    expect(await playFilm(page, id)).toBe(200);
    await expect.poll(async () => (await actedAt(page))[id]).not.toBeNull();
    await page.waitForTimeout(50);
  }
  // 👍 Looks good on Ada Novak's thread, never opened: the press alone counts, and the thread goes to Quiet.
  const acked = await page.evaluate(async (id) => (await fetch(`/api/inbox/messages/${id}/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, world.adaMessage);
  expect(acked).toBe(200);
  await expect.poll(async () => (await actedAt(page))[threads.ada]).not.toBeNull();
  // A star is tidying: it never counts.
  const pinned = await page.evaluate(async (id) => (await fetch(`/api/inbox/threads/${id}/pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true }) })).status, threads.starred);
  expect(pinned).toBe(200);

  const acted = await actedAt(page);
  expect(acted[threads.starred]).toBeNull();
  expect(acted[threads.untouched]).toBeNull();
  expect(Date.parse(acted[threads.bob]!)).toBeGreaterThanOrEqual(Date.parse(acted[threads.charlie]!));
  expect(Date.parse(acted[threads.ada]!)).toBeGreaterThanOrEqual(Date.parse(acted[threads.bob]!));
  expect(world.errors).toEqual([]);
});

test("the funnel's menu offers Recent activity right under Not seen, with its own mark, no count and, while off, no tick", async () => {
  const { page, threads } = world;
  // Back to the list with no thread open.
  await page.goto(world.url);
  await expect(rowButton(page, threads.charlie)).toBeVisible();
  await listFilter(page).click();
  await expect(recentPick(page)).toBeVisible();
  await expect(recentPick(page)).toHaveText(/Recent activity/);
  // A view, not a pick: no count; off, so no tick and unchecked.
  await expect(recentPick(page).locator('.ib-pmi-n')).toHaveCount(0);
  await expect(recentPick(page).locator('.ib-pc-tick svg')).toHaveCount(0);
  expect(await recentPick(page).getAttribute('aria-checked')).toBe('false');
  // It sits right under Not seen, then its sibling Last sent, before Updated (Filter by typing's row is alone above them).
  const items = page.locator('[data-list-filter-menu] [role="menuitemcheckbox"], [data-list-filter-menu] [role="menuitem"]');
  const words = await items.evaluateAll((all) => all.map((item) => item.querySelector('.ib-pmi-l')?.textContent ?? ''));
  expect(words.slice(0, 6)).toEqual([TITLE_FILTER_LABEL, 'Not seen', 'Recent activity', 'Last sent', 'Priority', 'Today']);
  // Its mark is its own, not the clock the Updated rows under it draw.
  const marks = await items.evaluateAll((all) => [all[2], all[4]].map((item) => item?.querySelector('svg')?.innerHTML ?? ''));
  expect(marks[0]).not.toBe('');
  expect(marks[0]).not.toBe(marks[1]);
  await shot(page, '01-menu-open.png');
  expect(world.errors).toEqual([]);
});

test('on: only the six, one list newest first by the act, no group bands, no badge; the Agents view keeps it; a reload and leaving the list end it', async () => {
  const { page, threads, seeded } = world;
  const newestFirst = [threads.ada, threads.bob, threads.charlie, seeded.ada, seeded.bob, seeded.charlie];
  await recentPick(page).click();
  await expect(page.locator('[data-list-filter-menu]')).toHaveCount(0);
  await expect(recentBar(page)).toBeVisible();
  await expect(rowButton(page, threads.starred)).toHaveCount(0);
  await expect(rowButton(page, threads.untouched)).toHaveCount(0);
  // Not a filter: no badge, and nothing kept in the filter's cookie.
  await expect(page.locator('[data-list-filter-count]')).toHaveCount(0);
  expect((await world.context.cookies()).find((c) => c.name === 'plannotator-inbox-list-filter')?.value ?? '').not.toContain('recent');
  // One list: Ada Novak's 👍 (in Quiet) first, then Bob Tully's and Charlie Dunn's films (both waiting on the person),
  // then the seeded replies, minutes old.
  await expect.poll(() => listOrder(page)).toEqual(newestFirst);
  await expect(bands(page)).toHaveCount(0);
  await still(page);
  await shot(page, '02-filter-on.png');

  // The Agents view draws the same one list while the view is on, and the groups' view is chosen back.
  await chooseView(page, 'agents');
  await expect.poll(() => listOrder(page)).toEqual(newestFirst);
  await expect(bands(page)).toHaveCount(0);
  await chooseView(page, 'grouped');
  await expect(recentBar(page)).toBeVisible();

  // A reload: kept nowhere, so the list comes back as it was.
  await page.reload();
  await expect(rowButton(page, threads.bob)).toBeVisible();
  await expect(recentBar(page)).toHaveCount(0);
  await expect(bands(page).first()).toBeVisible();
  // Leaving the list (Artifacts) and coming back: off too.
  await viewOn(page);
  await page.evaluate(() => void (location.hash = 'artifacts'));
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#artifacts');
  await page.waitForTimeout(400);
  await page.evaluate(() => void (location.hash = ''));
  await expect(rowButton(page, threads.bob)).toBeVisible();
  await expect(recentBar(page)).toHaveCount(0);
  // On again for what follows.
  await viewOn(page);
  await expect.poll(() => listOrder(page)).toEqual(newestFirst);
  expect(world.errors).toEqual([]);
});

test('on, a row acted in while its thread is open stays put through the read after it; a thread acted in meanwhile waits; both go to the top at the close', async () => {
  const { page, threads, seeded } = world;
  const before = [threads.ada, threads.bob, threads.charlie, seeded.ada, seeded.bob, seeded.charlie];
  await expect.poll(() => listOrder(page)).toEqual(before);
  const earlier = (await actedAt(page))[threads.charlie]!;
  await page.waitForTimeout(50);
  // The person opens Charlie Dunn's thread from the list: a look, which moves its time nowhere.
  const looked = openingLook(page, threads.charlie);
  await rowButton(page, threads.charlie).click();
  await expect(page.locator('section.ib-pane [aria-label="Close the thread"]')).toBeVisible();
  expect((await looked).status()).toBe(200);
  expect((await actedAt(page))[threads.charlie]).toBe(earlier);
  // They play a film in it: an act, newer than the one that placed the row.
  expect(await playFilm(page, threads.charlie)).toBe(200);
  await expect.poll(async () => Date.parse((await actedAt(page))[threads.charlie]!)).toBeGreaterThan(Date.parse(earlier));
  await page.waitForTimeout(50);
  // A film played in the untouched thread in another window: it is now an act there too.
  expect(await playFilm(page, threads.untouched)).toBe(200);
  await expect.poll(async () => (await actedAt(page))[threads.untouched]).not.toBeNull();
  // Charlie Dunn's agent writes in the open thread: the window reads the list again, with both new times.
  await world.claude.send({ project_path: world.billing, thread: 'charlie', body: 'CSV is in the export too.' });
  await expect(page.locator('section.ib-pane')).toContainText('CSV is in the export too.');
  await page.waitForTimeout(1_000);
  // Held: nothing moved, and the untouched thread is not drawn yet.
  expect(await listOrder(page)).toEqual(before);
  await expect(rowButton(page, threads.untouched)).toHaveCount(0);
  await expect(recentBar(page)).toBeVisible();
  await still(page);
  await shot(page, '04-thread-open.png');
  // The close settles the list: the other window's film and the open thread's on top, newest first; the view stays.
  await page.locator('section.ib-pane [aria-label="Close the thread"]').click();
  await expect.poll(() => listOrder(page)).toEqual([threads.untouched, threads.charlie, threads.ada, threads.bob, seeded.ada, seeded.bob, seeded.charlie]);
  await expect(recentBar(page)).toBeVisible();
  expect(world.errors).toEqual([]);
});

test('Escape, one layer at a time: search closed first leaves no hold; the open thread closes first, the view stays; the next Escape leaves it: the Smart groups back, no badge', async () => {
  const { page, threads } = world;
  // Search once and close it: App keeps its <dialog> (and the results' listbox) mounted, closed. Its Escape is its own,
  // and once closed it never takes the view's.
  await expect(recentBar(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('dialog[data-search-palette][open]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[data-search-palette][open]')).toHaveCount(0);
  await expect(page.locator('dialog[data-search-palette]')).toHaveCount(1);
  await expect(recentBar(page)).toBeVisible();
  await rowButton(page, threads.bob).click();
  await expect(page.locator('section.ib-pane [aria-label="Close the thread"]')).toBeVisible();
  // Focus where the app leaves it: no blur before either Escape.
  const focusedRow = () => page.evaluate(() => document.activeElement?.closest('.ib-lbody [data-thread-id]')?.getAttribute('data-thread-id') ?? null);
  await page.keyboard.press('Escape');
  await expect(page.locator('section.ib-pane [aria-label="Close the thread"]')).toHaveCount(0);
  await expect(recentBar(page)).toBeVisible();
  // The close puts focus back on Bob Tully's row.
  await expect.poll(focusedRow).toBe(threads.bob);
  await page.keyboard.press('Escape');
  await expect(recentBar(page)).toHaveCount(0);
  // The groups drawn back: focus stays on Bob Tully's row (it waits on the person, so a group shows it), never on the page.
  await expect.poll(focusedRow).toBe(threads.bob);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  await expect(page.locator('[data-list-filter-count]')).toHaveCount(0);
  await openQuiet(page);
  for (const id of Object.values(threads)) await expect(rowButton(page, id)).toBeVisible();
  // The groups again: Ada Novak's in Quiet, and Charlie Dunn's newer message above Bob Tully's.
  await expect(page.locator(`.ib-lbody [data-section-id="quiet"] [data-thread-id="${threads.ada}"]`)).toBeVisible();
  const order = await listOrder(page);
  expect(order.indexOf(threads.charlie)).toBeLessThan(order.indexOf(threads.bob));
  await shot(page, '03-filter-off.png');
  expect(world.errors).toEqual([]);
});

test("the funnel's hover list leaves a reply being typed alone: a click on its row switches the view, the box keeps focus, words and caret, never blurred", async () => {
  const { page, threads } = world;
  const pane = page.locator('section.ib-pane');
  await rowButton(page, threads.untouched).click();
  await expect(pane.locator('[aria-label="Close the thread"]')).toBeVisible();
  await pane.locator('[data-reply-button]').click();
  const reply = pane.locator('.ib-rbox textarea');
  await reply.click();
  await page.keyboard.type('Ship the copy today');
  // The caret after "Ship the copy", before " today".
  for (let i = 0; i < ' today'.length; i += 1) await page.keyboard.press('ArrowLeft');
  // Its blurs, counted (a blur saves the draft and fires the box's own handlers).
  await reply.evaluate((el) => {
    const counted = window as unknown as { replyBlurs: number };
    counted.replyBlurs = 0;
    el.addEventListener('blur', () => void (counted.replyBlurs += 1));
  });
  const box = () => reply.evaluate((el: HTMLTextAreaElement) => [el.value, el.selectionStart, el.selectionEnd, (window as unknown as { replyBlurs: number }).replyBlurs]);
  expect(await box()).toEqual(['Ship the copy today', 13, 13, 0]);
  // The mouse rests on the funnel: the short list opens; a click on Recent activity switches the view and closes it.
  await listFilter(page).hover();
  const peekList = page.locator('[data-view-peek]');
  await expect(peekList).toBeVisible();
  await peekList.locator('[data-view-peek-to="recent"]').click();
  await expect(peekList).toHaveCount(0);
  await expect(recentBar(page)).toBeVisible();
  // The same box still has focus, its words and caret as they were, and it was never blurred.
  await expect(reply).toBeFocused();
  expect(await box()).toEqual(['Ship the copy today', 13, 13, 0]);
  // Typing goes on at the caret.
  await page.keyboard.type(' now');
  await expect(reply).toHaveValue('Ship the copy now today');
  // Left as found: the view off, the box empty, the thread closed.
  await onButton(page).click();
  await expect(recentBar(page)).toHaveCount(0);
  await reply.fill('');
  await pane.locator('[aria-label="Close the thread"]').click();
  await expect(pane.locator('[aria-label="Close the thread"]')).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test('the chips: in the first paint with the rows, New lit; a pick, New, Last sent joining from the menu move no chip; no number drawn; tooltips; "Filter row" hides them', async () => {
  const { page, threads } = world;
  await page.addInitScript(() => {
    const seen = window as unknown as { chipsWithRows?: boolean };
    new MutationObserver((_, observer) => {
      if (!document.querySelector('.ib-lbody [data-thread-id]')) return;
      seen.chipsWithRows = !!document.querySelector('.ib-listcol [data-view-bar] [data-view-switch-to]');
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { chipsWithRows?: boolean }).chipsWithRows)).toBe(true);
  const chip = (key: string) => page.locator(`.ib-listcol [data-view-switch-to="${key}"]`);
  const fresh = page.locator('.ib-listcol [data-view-switch-new]');
  await expect(fresh).toHaveAttribute('aria-pressed', 'true');
  const xs = () => page.locator('.ib-listcol .ib-vsw-i').evaluateAll((els) => els.slice(0, 4).map((el) => { const box = el.getBoundingClientRect(); return [box.left, box.right]; }));
  // The tooltips: on hover, and on keyboard focus.
  await chip('recent').hover();
  await expect(page.locator('[data-pn-tooltip]:not([data-closed])')).toHaveText('Threads you acted in, last 8 hours');
  await page.mouse.move(700, 600);
  await expect(page.locator('[data-pn-tooltip]:not([data-closed])')).toHaveCount(0);
  await chip('notSeen').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-pn-tooltip]:not([data-closed])')).toHaveText(/^(\d+ threads?|Threads) with news you haven’t opened$/);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('[data-pn-tooltip]:not([data-closed])')).toHaveText('Threads waiting on you, ranked');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const beside of [false, true]) {
    if (beside) {
      await rowButton(page, threads.untouched).click();
      await expect(page.locator('.ib-listcol.ib-narrow')).toHaveCount(1);
    }
    await expect(chip('sent')).toHaveCount(0);
    const rest = await xs();
    for (const key of ['priority', 'recent', 'notSeen']) {
      await chip(key).click();
      await expect(chip(key)).toHaveAttribute('aria-pressed', 'true');
      await expect(fresh).toHaveAttribute('aria-pressed', 'false');
      expect(await xs(), `${key} on`).toEqual(rest);
      await fresh.click();
      await expect(chip(key)).toHaveAttribute('aria-pressed', 'false');
      expect(await xs(), `${key} back to New`).toEqual(rest);
      await chip(key).click();
      await chip(key).click();
      await expect(fresh).toHaveAttribute('aria-pressed', 'true');
      expect(await xs(), `${key} pressed again`).toEqual(rest);
    }
    await listFilter(page).click();
    await page.locator('[data-list-filter-menu] [data-list-filter-sent]').click();
    await expect(chip('sent')).toHaveAttribute('aria-pressed', 'true');
    expect(await xs(), 'Last sent on').toEqual(rest);
    await chip('sent').click();
    await expect(chip('sent')).toHaveCount(0);
    await expect(fresh).toBeFocused();
    expect(await xs(), 'Last sent off').toEqual(rest);
    await expect(page.locator('.ib-listcol [data-view-bar] .ib-vsw-b')).toHaveText(['New', 'Priority', 'Recent', 'Not seen']);
  }
  await page.locator('section.ib-pane [aria-label="Close the thread"]').click();
  // "Filter row" hides the chips, the list rising into their room, and shows them again.
  const top = () => page.locator('.ib-listcol .ib-lbody').evaluate((el) => el.getBoundingClientRect().top);
  const shownTop = await top();
  await listFilter(page).click();
  await page.locator('[data-list-filter-menu] [data-list-filter-chips]').click();
  await expect(page.locator('.ib-listcol [data-view-bar]')).toHaveCount(0);
  expect(await top()).toBeLessThan(shownTop);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible();
  await expect(page.locator('.ib-listcol [data-view-bar]')).toHaveCount(0);
  await listFilter(page).click();
  await expect(page.locator('[data-list-filter-menu] [data-list-filter-chips]')).toHaveAttribute('aria-checked', 'false');
  await page.locator('[data-list-filter-menu] [data-list-filter-chips]').click();
  await expect(page.locator('.ib-listcol [data-view-bar]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  expect(await top()).toBe(shownTop);
  expect(world.errors).toEqual([]);
});

// Last: it writes a hundred threads the person has not seen.
test('the narrowest phone, a hundred not seen: the row draws no number; scrolled to its end, each view inside the list', async () => {
  const { page, claude, billing } = world;
  for (let i = 0; i < 100; i += 1) await claude.send({ project_path: billing, subject: `Nightly check ${i + 1}`, thread: `nightly-${i + 1}`, body: 'All green.' });
  await page.setViewportSize({ width: 320, height: 640 });
  // The list holds threads that came while the person looked (its notice); a reload draws them all.
  await page.reload();
  await expect(listFilter(page)).toBeVisible();
  await listFilter(page).click();
  await page.locator('[data-list-filter-menu] [data-list-filter-not-seen]').click();
  const notSeen = page.locator('.ib-listcol [data-view-switch-to="notSeen"]');
  await expect(notSeen).toHaveAttribute('aria-pressed', 'true');
  await expect(notSeen).toHaveText('Not seen');
  await expect(notSeen).toHaveAttribute('aria-label', /^Not seen, 1\d\d$/);
  await noOverflow(page);
  // Scrolled fully to the end: each button showing is itself at its right edge, inside the list.
  const ends = await page.evaluate(() => {
    const set = document.querySelector<HTMLElement>('.ib-listcol .ib-vsw-set')!;
    set.scrollLeft = set.scrollWidth;
    const done = { left: document.querySelector('.ib-listcol')!.getBoundingClientRect().right };
    const shownFrom = set.getBoundingClientRect().left;
    return [...set.querySelectorAll<HTMLElement>('[data-view-switch-to]')]
      .map((button) => ({ button, box: button.getBoundingClientRect() }))
      .filter(({ box }) => box.right - 1 > shownFrom)
      .map(({ button, box }) => ({
        key: button.getAttribute('data-view-switch-to'),
        hit: button.contains(document.elementFromPoint(box.right - 1, box.top + box.height / 2)),
        beforeDone: box.right <= done.left,
      }));
  });
  expect(ends.map((end) => end.key)).toContain('notSeen');
  for (const end of ends) expect(end, `${end.key} at its right edge`).toEqual({ key: end.key, hit: true, beforeDone: true });
  await onButton(page).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(world.errors).toEqual([]);
});
