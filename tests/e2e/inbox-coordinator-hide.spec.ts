/**
 * Hide in the coordinator's Threads panel (the person, 2026-12-17: "I want to be able to hide threads ... and goals, and
 * they'll just go to some way bottom hidden panel, and I can unhide them down there"), in a real browser against two
 * compiled Inboxes linked both ways. The coordinator and its threads live on Laptop: what is hidden or unhidden in
 * Laptop's window or in Studio's (the linked one) holds in both, and the coordinator's own commands still list it. PLANNOTATOR_HIDE_SHOTS
 * (default .local/proof/coordinator-hide) takes the pictures. Made-up projects and people only. Build the binary first
 * (see inbox.spec.ts).
 */
import { expect, test, devices, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, E2E_GROUP_TIP_SEEN } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_HIDE_SHOTS ?? join(repo, '.local/proof/coordinator-hide'));
const CHAT_SESSION = 'ses-laptop-desk';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
let waiting = '';
let working = '';
let changelog = '';
let finished = '';

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-hide-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], inboxReveals: { ...E2E_GROUP_TIP_SEEN },
  }));
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
      PLANNOTATOR_UPDATE_API_URL: 'http://127.0.0.1:9/releases/latest', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return (run.stdout ?? '').trim();
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  m.url = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

async function say(owner: Machine, session: string, args: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base(owner)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result?: { structuredContent?: { thread_id: string } } };
  if (!json.result?.structuredContent) throw new Error(text.slice(0, 400));
  return json.result.structuredContent.thread_id;
}

/** The coordinator's own command (its session's `plannotator inbox coordinator …`). */
async function coordinatorSays(body: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, ...body }) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return text;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', base(laptop), '--back', base(studio));
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');

  chat = await say(laptop, CHAT_SESSION, { subject: 'Release desk', body: 'I am keeping an eye on the release, the search index and the sign-in fix.' });
  waiting = await say(laptop, 'ses-signing', { subject: 'Signing fix for the Windows build', body: ':::question\nShip the signing fix now, or wait for Monday?\n\n- [ ] Now\n- [ ] Monday\n:::' });
  working = await say(laptop, 'ses-search', { subject: 'Docs search index is too large to load on a phone and times out on a slow connection', body: 'Halving the index now.', steps: [{ step: 'Measure', status: 'done' }, { step: 'Split the index', status: 'doing' }, { step: 'Check on a phone', status: 'todo' }] });
  changelog = await say(laptop, 'ses-changelog', { subject: 'Changelog for 4.2', body: 'Drafting it from the merged work.', steps: [{ step: 'Collect changes', status: 'done' }, { step: 'Write it', status: 'doing' }] });
  finished = await say(laptop, 'ses-old', { subject: 'Old theme cleanup', body: 'Merged.', steps: [{ step: 'Ship it', status: 'done' }] });

  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  const window = (path: string, body: Record<string, unknown>) => fetch(`${base(laptop)}${path}`, { method: 'POST', headers: { Origin: base(laptop), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  const made = await window('/api/inbox/coordinators', { thread_id: chat, name: 'Release desk' });
  expect(made.status, await made.clone().text()).toBe(200);
  for (const thread of [waiting, working, changelog, finished]) await coordinatorSays({ verb: 'adopt', thread });
  await coordinatorSays({ verb: 'done', thread: finished });
  const chatFirst = (await read<{ thread: { messages: { id: string }[] } }>(laptop, `/api/inbox/threads/${chat}`)).thread.messages[0]!.id;
  const wrote = await window(`/api/inbox/messages/${chatFirst}/reply`, { idempotency_key: 'asks', words: 'Get 4.2 out, make search fit on a phone, and look at dark mode some day.' });
  expect(wrote.status, await wrote.clone().text()).toBe(200);
  const from = ((await wrote.json()) as { reply: { id: string } }).reply.id;
  for (const [key, name, state] of [['release', 'Release 4.2', 'in-progress'], ['search', 'Search fits on a phone', 'in-progress'], ['dark', 'Dark mode for the docs site, when there is time, with the same colours on the blog', 'open']]) {
    await coordinatorSays({ verb: 'ask', key, from, name, state });
  }
  // Answered, so its row has both links: the most a goal row's hover group holds.
  await coordinatorSays({ verb: 'ask', key: 'said', from, name: 'Which colours the blog, the changelog and the docs site should share, and why', state: 'complete', answer: chatFirst });
});

test.afterAll(async () => removeInboxScratch());

const panel = (page: Page) => page.locator('[data-coordinator-list]').first();
const row = (page: Page, thread: string) => panel(page).locator(`[data-co-row="${thread}"]`);
const ask = (page: Page, key: string) => panel(page).locator(`[data-co-ask="${key}"]`);
const hidden = (page: Page) => panel(page).locator('.ib-co-hidden');
const hiddenRow = (page: Page, id: string) => panel(page).locator(`[data-co-hidden="${id}"]`);
const hideOn = (page: Page, el: ReturnType<typeof row>) => el.locator('xpath=ancestor::li[1]').locator('.ib-co-hide');

/** Pointing at a row moves nothing in it; its hover actions are one group after its words, never over them, inside the panel. */
async function hoverHoldsStill(page: Page, el: ReturnType<typeof row>, name: string): Promise<void> {
  const li = el.locator('xpath=ancestor::li[1]');
  await page.mouse.move(1, 1);
  const before = await li.locator(name).boundingBox();
  await el.hover();
  expect(await li.locator(name).boundingBox()).toEqual(before);
  // The words end before the first action: a long name is cut, not lain on.
  const words = before!;
  expect(words.x + words.width).toBeLessThanOrEqual((await li.locator('.ib-co-go').first().boundingBox())!.x);
  const arrow = (await li.locator('.ib-co-go').last().boundingBox())!;
  const hide = (await li.locator('.ib-co-hide').boundingBox())!;
  expect(Math.abs(hide.x - (arrow.x + arrow.width))).toBeLessThanOrEqual(3);
  const list = (await panel(page).boundingBox())!;
  expect(hide.x + hide.width).toBeLessThanOrEqual(list.x + list.width);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The coordinator's chat with its panel, sidebar closed, as the person keeps it. */
async function openOn(browser: Browser, m: Machine, phone = false, panelWidth?: number): Promise<Page> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 15']!;
  const context = await browser.newContext({ ...(phone ? iphone : { viewport: { width: 1900, height: 1100 } }), colorScheme: 'dark' });
  const host = new URL(m.url).hostname;
  await context.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'plannotator'], ['plannotator-inbox-text-size', '14'], ['plannotator-inbox-sidebar-open', 'false'], ...(panelWidth ? [['plannotator-inbox-coordinator-threads-width', String(panelWidth)]] : [])].map(([name, value]) => ({ name: name!, value: value!, domain: host, path: '/' })));
  await context.addInitScript(() => localStorage.setItem('plannotator-inbox-sidebar-open', 'false'));
  const page = await context.newPage();
  await page.goto(`${m.url}#thread=${chat}`);
  if (phone) await page.locator('[data-co-phone-toggle]').first().tap({ timeout: 30_000 });
  await expect(panel(page)).toBeVisible({ timeout: 30_000 });
  return page;
}

test('a computer: hide a thread and a goal from either Inbox, find them at the bottom, and unhide', async ({ browser }) => {
  test.setTimeout(180_000);
  const here = await openOn(browser, studio);
  const there = await openOn(browser, laptop);
  for (const page of [here, there]) {
    for (const thread of [waiting, working, changelog]) await expect(row(page, thread)).toBeVisible({ timeout: 30_000 });
    await expect(ask(page, 'dark')).toBeVisible();
    await expect(hidden(page)).toHaveCount(0);
  }
  await here.mouse.move(1, 1);
  await shot(here, '01-today');

  // Studio's window on Laptop's coordinator. Short and long names, threads and goals: one group of hover actions.
  for (const [el, name, picture] of [[row(here, changelog), '.ib-co-name', '02-thread-short'], [row(here, working), '.ib-co-name', '03-thread-long'], [ask(here, 'release'), '.ib-co-askrow-name', '04-goal-short'], [ask(here, 'dark'), '.ib-co-askrow-name', '05-goal-long'], [ask(here, 'said'), '.ib-co-askrow-name', '05b-goal-answered-long']] as const) {
    await hoverHoldsStill(here, el, name);
    await shot(here, picture);
  }

  // The thread that needs the person, one still working, and a goal.
  for (const el of [row(here, waiting), row(here, changelog), ask(here, 'dark')]) {
    await el.hover();
    await hideOn(here, el).click();
    await expect(el).toHaveCount(0);
  }
  await here.mouse.move(1, 1);
  await shot(here, '06-hidden-folded');

  // Laptop, where the coordinator lives, has the same three.
  for (const thread of [waiting, changelog]) await expect(row(there, thread)).toHaveCount(0, { timeout: 20_000 });
  await expect(ask(there, 'dark')).toHaveCount(0);
  await expect(hidden(there).locator('.ib-co-hiddenfold')).toHaveText('Hidden 3');
  await expect(hiddenRow(there, waiting)).toHaveCount(0);
  // Hiding is the person's view: the coordinator still tracks all of it.
  const list = await coordinatorSays({ verb: 'list' });
  for (const thread of [waiting, changelog]) expect(list).toContain(thread);
  expect(await coordinatorSays({ verb: 'asks' })).toContain('dark');

  // A reload keeps them hidden; the fold opens onto the three.
  await here.reload();
  await expect(panel(here)).toBeVisible({ timeout: 30_000 });
  await expect(row(here, working)).toBeVisible({ timeout: 30_000 });
  await expect(row(here, waiting)).toHaveCount(0);
  await hidden(here).locator('.ib-co-hiddenfold').click();
  for (const id of [waiting, changelog, 'ask:dark']) await expect(hiddenRow(here, id.replace('ask:', ''))).toBeVisible();
  await here.mouse.move(1, 1);
  await shot(here, '07-hidden-open');

  // Unhide on Laptop: back in its section on both.
  await hidden(there).locator('.ib-co-hiddenfold').click();
  await hiddenRow(there, waiting).locator('xpath=ancestor::li[1]').locator('.ib-co-unhide').click();
  await expect(row(there, waiting)).toBeVisible();
  await expect(row(here, waiting)).toBeVisible({ timeout: 20_000 });
  await expect(hidden(here).locator('.ib-co-hiddenfold')).toHaveText('Hidden 2');
  await here.mouse.move(1, 1);
  await shot(here, '08-after-unhide');

  // And a goal, from Studio.
  await hiddenRow(here, 'dark').locator('xpath=ancestor::li[1]').locator('.ib-co-unhide').click();
  await expect(ask(here, 'dark')).toBeVisible();
  await expect(ask(there, 'dark')).toBeVisible({ timeout: 20_000 });
  for (const page of [here, there]) await page.context().close();
});

/** What lies past the list's right edge, by class: empty when nothing can scroll it sideways. */
const sideways = (page: Page) => panel(page).locator('.ib-co-scroll').evaluate((scroller) => {
  const edge = scroller.getBoundingClientRect().right + 0.5;
  const past = [...scroller.querySelectorAll<HTMLElement>('*')].filter((el) => el.getBoundingClientRect().right > edge).map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
  return { over: scroller.scrollWidth - scroller.clientWidth, past: past.slice(0, 8) };
});

// The person, 2026-12-17: "The threads panel has a weird horizontal scroll ... I don't think there should ever be a scroll over there."
test('a computer: the Threads panel never scrolls sideways, at its narrowest, with long words and the hover actions', async ({ browser }) => {
  test.setTimeout(120_000);
  await coordinatorSays({ verb: 'status', thread: working, line: 'Splitting the search index into per-section shards so a phone on a slow connection loads only what it needs first' });
  await coordinatorSays({ verb: 'status', thread: waiting, line: 'Waits-on-the-signing-certificate-and-the-notarization-ticket-from-the-release-machine-before-anything-else-ships' });
  const page = await openOn(browser, laptop, false, 360);
  await expect(row(page, working).locator('.ib-co-status')).toContainText('Splitting', { timeout: 20_000 });
  const fold = hidden(page).locator('.ib-co-hiddenfold');
  if (await fold.count()) await fold.click();
  await page.mouse.move(1, 1);
  expect(await sideways(page)).toEqual({ over: 0, past: [] });
  for (const el of [row(page, waiting), row(page, working), ask(page, 'dark'), ask(page, 'said')]) {
    await el.hover();
    expect(await sideways(page)).toEqual({ over: 0, past: [] });
    await el.locator('xpath=ancestor::li[1]').locator('.ib-co-go').last().focus();
    expect(await sideways(page)).toEqual({ over: 0, past: [] });
    expect(await panel(page).locator('.ib-co-scroll').evaluate((el) => el.scrollLeft)).toBe(0);
  }
  // Whatever a row may hold later: one far wider than the panel is cut at its edge, and nothing can scroll to it.
  await ask(page, 'dark').locator('.ib-co-askrow-name').evaluate((el) => { el.style.cssText = 'flex: none; width: 2000px'; });
  await ask(page, 'dark').locator('xpath=ancestor::li[1]').locator('.ib-co-go').last().focus();
  const scroller = panel(page).locator('.ib-co-scroll');
  expect(await scroller.evaluate((el) => { el.scrollLeft = 400; return [el.scrollWidth - el.clientWidth, el.scrollLeft]; })).toEqual([0, 0]);
  await ask(page, 'dark').locator('.ib-co-askrow-name').evaluate((el) => { el.style.cssText = ''; });
  await page.mouse.move(1, 1);
  await shot(page, '12-narrow-panel');
  await page.context().close();
});

test('a phone: hide a thread from its drop-down and a goal from its page', async ({ browser }) => {
  test.setTimeout(180_000);
  const phone = await openOn(browser, laptop, true);
  await expect(row(phone, working)).toBeVisible({ timeout: 30_000 });
  await expect(panel(phone).locator('.ib-co-hide').first()).toBeHidden();
  await row(phone, working).tap();
  const hide = panel(phone).locator(`[data-co-peek="${working}"] .ib-co-peekhide`);
  await expect(hide).toBeVisible({ timeout: 20_000 });
  await shot(phone, '09-phone-thread-hide');
  await hide.tap();
  await expect(row(phone, working)).toHaveCount(0);

  await ask(phone, 'search').tap();
  const onPage = phone.locator('.ib-goal-hide').first();
  await expect(onPage).toHaveText('Hide', { timeout: 20_000 });
  await shot(phone, '10-phone-goal-hide');
  await onPage.tap();
  await expect(onPage).toHaveText('Unhide');
  await phone.getByRole('tab', { name: /^Threads/ }).tap();
  await expect(ask(phone, 'search')).toHaveCount(0);
  await hidden(phone).locator('.ib-co-hiddenfold').tap();
  await expect(hiddenRow(phone, working)).toBeVisible();
  await shot(phone, '11-phone-hidden-open');
  await hiddenRow(phone, working).locator('xpath=ancestor::li[1]').locator('.ib-co-unhide').tap();
  await expect(row(phone, working)).toBeVisible();
  await phone.context().close();
});

// The person, 2026-12-20: "The artifacts part of the threads panel should be collapsible." Folded is kept where the
// coordinator lives, so it holds over a reload and in the linked Inbox's window too.
test('a computer: the artifacts strip folds from either Inbox and stays folded over a reload', async ({ browser }) => {
  test.setTimeout(180_000);
  const draw = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  mkdirSync(join(folder, 'shots'), { recursive: true });
  const tones = ['#3b5bdb', '#c2255c', '#2b8a3e', '#e67700', '#0b7285'];
  for (const [i, tone] of tones.entries()) {
    await draw.setContent(`<body style="margin:0;height:100vh;display:grid;place-content:center;background:${tone};color:#fff;font:64px system-ui">Screen ${i + 1}</body>`);
    await draw.screenshot({ path: join(folder, 'shots', `screen-${i + 1}.png`) });
  }
  await draw.close();
  await say(laptop, 'ses-search', { reply_to: working, body: 'The search page on a phone, before and after.', attachments: tones.map((_, i) => `shots/screen-${i + 1}.png`) });
  const strip = (page: Page) => panel(page).locator('[data-co-strip]');
  const head = (page: Page) => strip(page).locator('.ib-co-fold');
  const here = await openOn(browser, studio);
  const there = await openOn(browser, laptop);
  for (const page of [here, there]) {
    await expect(strip(page).locator('li')).toHaveCount(tones.length, { timeout: 30_000 });
    await expect(head(page)).toHaveText(`Artifacts ${tones.length}`);
    await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  }
  const hiddenBefore = await hidden(here).locator('.ib-co-hiddenfold').allInnerTexts();
  await here.mouse.move(1, 1);
  await shot(here, '20-strip-open');
  await head(here).hover();
  await shot(here, '21-strip-open-pointed');

  await head(here).click();
  await expect(strip(here).locator('li')).toHaveCount(0);
  await expect(head(here)).toHaveAttribute('aria-expanded', 'false');
  await expect(strip(there).locator('li')).toHaveCount(0, { timeout: 20_000 });
  await here.reload();
  await expect(head(here)).toHaveAttribute('aria-expanded', 'false', { timeout: 30_000 });
  await expect(strip(here).locator('li')).toHaveCount(0);
  // A fold is not a hidden row: the bottom's Hidden says what it said.
  expect(await hidden(here).locator('.ib-co-hiddenfold').allInnerTexts()).toEqual(hiddenBefore);
  await here.mouse.move(1, 1);
  await shot(here, '22-strip-folded');

  await head(there).click();
  await expect(strip(there).locator('li')).toHaveCount(tones.length);
  await expect(strip(here).locator('li')).toHaveCount(tones.length, { timeout: 20_000 });
  for (const page of [here, there]) await page.context().close();
});
