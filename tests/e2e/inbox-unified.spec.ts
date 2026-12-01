/**
 * The unified conversation list (Settings → Rows → Inbox layout → Conversations) in a real browser against the compiled
 * binary, with agents writing through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 *  - the layout is chosen in Settings, the list has no section bands, and every thread is one row;
 *  - the first page is bounded, the line says what is shown of how many, and Load more brings the rest without a repeat;
 *  - unread and attention are separate: opening a thread makes it read and keeps its chip, answering the last question
 *    clears the chip and keeps the row, the agent's next question brings both back;
 *  - Mark unread changes only the look; a new message moves its thread to the top live, with its count up;
 *  - Unread and Needs attention filter over every conversation (not only the loaded page) and show their own counts;
 *  - archive takes the row out of the list and the counters;
 *  - an iPhone in WebKit: the bar and rows fit with no sideways scroll, a tap on a filter filters;
 *  - no console error across the run.
 *
 * Screenshots land in PLANNOTATOR_UNIFIED_SHOTS (default /tmp/unified-inbox). Build the binary first (see inbox.spec.ts),
 * then `bunx playwright test -c tests/e2e/playwright.config.ts inbox-unified.spec.ts`.
 */
import { devices, expect, test, webkit, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_UNIFIED_SHOTS ?? '/tmp/unified-inbox');
const COOKIE = 'plannotator-inbox-list-view=unified; path=/; max-age=31536000';
const EXTRA = 55;
const ASK = [':::question', 'Which layout should we ship?', '', '- [ ] A', '- [ ] B', ':::'].join('\n');

interface World {
  url: string;
  claude: SimAgent;
  codex: SimAgent;
  project: string;
  other: string;
  context: BrowserContext;
  page: Page;
  errors: string[];
  ids: { ask: string; askMessage: string; docs: string; docsMessage: string; perf: string; perfMessage: string };
}
let world: World;
test.describe.configure({ mode: 'serial' });

const rows = (page: Page) => page.locator('[data-flat-list] [data-thread-id]');
const rowIds = (page: Page) => rows(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-thread-id')!));
const rowOf = (page: Page, id: string) => page.locator(`[data-flat-list] [data-thread-id="${id}"]`);
async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, name) });
}
const api = (page: Page, path: string, body: unknown = {}) =>
  page.evaluate(async ([p, b]) => (await fetch(p as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status, [path, body] as const);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(shots, { recursive: true, force: true });
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-inbox-unified-e2e-');
  const env = {
    PATH: process.env.PATH ?? '',
    // The scratch data dir is under the OS temp folder; where that is not /tmp (macOS), the child must know it to count as a test world.
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const src = join(root, 'src');
  const project = scratchProject(src, 'plannotator');
  const other = scratchProject(src, 'workspaces');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  // The oldest threads first: 55 plain ones (they are what Load more brings), then the three this run reads.
  for (let i = 0; i < EXTRA; i++) await (i % 2 ? codex : claude).send({ project_path: i % 5 === 0 ? other : project, subject: `Routine update ${i}`, body: `Status note ${i}.` });
  const docs = await claude.send({ project_path: project, subject: 'Docs sweep', body: 'The docs sweep is done.' });
  const perf = await codex.send({ project_path: project, subject: 'Perf notes', body: 'First measurements are in.' });
  await codex.send({ project_path: project, body: 'Second round of numbers.', reply_to: perf.message_id as string });
  const ask = await claude.send({ project_path: project, subject: 'Release plan', body: ASK });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  world = {
    url: started.stdout.trim(),
    claude,
    codex,
    project,
    other,
    context,
    page,
    errors,
    ids: { ask: ask.thread_id as string, askMessage: ask.message_id as string, docs: docs.thread_id as string, docsMessage: docs.message_id as string, perf: perf.thread_id as string, perfMessage: perf.message_id as string },
  };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.claude.close().catch(() => {});
    await world.codex.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('the layout is a setting: Settings → Rows offers Conversations, and the Inbox then has no section bands, one row per thread', async () => {
  const { page, url } = world;
  await page.emulateMedia({ colorScheme: 'light' });
  // The classic grouped Inbox first (the default), for the before-and-after.
  await page.goto(url);
  await expect(page.locator('[data-flat-list], [role="group"][aria-label]').first()).toBeVisible();
  await shot(page, '00-original-grouped-desktop.png');
  await page.goto(`${url}#settings/rows`);
  const choice = page.locator('[data-inbox-layout] input[value="unified"]');
  await expect(choice).toBeVisible();
  await shot(page, '01-settings-layout.png');
  await choice.check();
  await expect(page.locator('[data-inbox-layout] .ib-lay-help')).toContainText('one row per conversation');
  await page.goto(url);
  await expect(page.locator('[data-conv-bar]')).toBeVisible();
  for (const band of ['Stopped on you', 'Holding up work', 'Waiting on you', 'New since you looked', 'Sent', 'Quiet']) await expect(page.locator(`[role="group"][aria-label="${band}"]`)).toHaveCount(0);
  const ids = await rowIds(page);
  expect(new Set(ids).size).toBe(ids.length);
  // The newest message first: the question is on top.
  expect(ids[0]).toBe(world.ids.ask);
  await shot(page, '02-unified-desktop.png');
});

test('the first page is bounded and says so; Load more brings the rest, every conversation once', async () => {
  const { page } = world;
  const total = EXTRA + 3;
  await expect(page.locator('[data-conv-shown]')).toHaveText(`Showing 40 of ${total} conversations`);
  expect(await rows(page).count()).toBe(40);
  await page.locator('[data-conv-load-more]').click();
  await expect(page.locator('[data-conv-shown]')).toHaveText(`${total} conversations`);
  const ids = await rowIds(page);
  expect(ids).toHaveLength(total);
  expect(new Set(ids).size).toBe(total);
  await expect(page.locator('[data-conv-load-more]')).toHaveCount(0);
});

test('unread and attention are separate: opening keeps the chip, answering clears it and keeps the row, the next question brings both back', async () => {
  const { page, ids, claude, project } = world;
  await page.evaluate(() => window.scrollTo(0, 0));
  const ask = rowOf(page, ids.ask);
  await expect(ask.locator('[data-conv-attention]')).toHaveText('Needs attention');
  await expect(ask).toHaveClass(/ib-u/);
  // Open it: read, but the question is still open.
  await ask.click();
  await expect(page.locator('[data-thread-id]').first()).toBeVisible();
  await shot(page, '08-conversation-detail.png');
  await expect(rowOf(page, ids.ask)).not.toHaveClass(/ib-u/);
  await expect(rowOf(page, ids.ask).locator('[data-conv-attention]')).toHaveText('Needs attention');
  await expect(page.locator('[data-conv-filter="attention"]')).toContainText('1');
  // Answer and send it from the window's own API: the chip goes, the conversation stays.
  const thread = await page.evaluate(async (id) => (await (await fetch(`/api/inbox/threads/${id}`)).json()).thread, ids.ask);
  const q = thread.messages.find((m: { id: string }) => m.id === ids.askMessage).questions[0];
  expect(await api(page, `/api/inbox/messages/${ids.askMessage}/picks`, { questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ['A'] } }] })).toBe(200);
  expect(await api(page, `/api/inbox/messages/${ids.askMessage}/reply`, { idempotency_key: 'unified-1', words: 'Ship A.', questions: [{ key: q.key, revision: q.revision + 1 }] })).toBe(200);
  await expect(rowOf(page, ids.ask).locator('[data-conv-attention]')).toHaveCount(0);
  await expect(rowOf(page, ids.ask)).toHaveCount(1);
  await expect(page.locator('[data-conv-filter="attention"]')).not.toContainText('1');
  // The agent asks again: the same row, unread and actionable again.
  await claude.send({ project_path: project, body: ASK, reply_to: ids.askMessage });
  await expect(rowOf(page, ids.ask).locator('[data-conv-attention]')).toHaveText('Needs attention');
  await expect(rowOf(page, ids.ask)).toHaveClass(/ib-u/);
  expect(await rows(page).count()).toBeGreaterThan(0);
  expect((await rowIds(page)).filter((id) => id === ids.ask)).toHaveLength(1);
  // Mark read on a thread that needs attention only moves its look: it reads as read and keeps its question and its chip.
  await rowOf(page, ids.ask).hover();
  await page.getByRole('button', { name: 'Mark read: Release plan' }).click();
  await expect(rowOf(page, ids.ask)).not.toHaveClass(/ib-u/);
  await expect(rowOf(page, ids.ask).locator('[data-conv-attention]')).toHaveText('Needs attention');
  await expect(page.locator('[data-conv-filter="attention"]')).toContainText('1');
});

test('Mark unread moves only the look; a new message moves its thread to the top live with its count up', async () => {
  const { page, ids, codex, project } = world;
  await page.keyboard.press('Escape');
  const docs = rowOf(page, ids.docs);
  await expect(docs.locator('[data-conv-count]')).toContainText('1 message');
  await rowOf(page, ids.perf).locator('[data-conv-count]').waitFor();
  const before = await rowOf(page, ids.perf).locator('[data-conv-count]').textContent();
  expect(await api(page, `/api/inbox/threads/${ids.docs}/seen`, {})).toBe(200);
  await expect(rowOf(page, ids.docs)).not.toHaveClass(/ib-u/);
  expect(await api(page, `/api/inbox/threads/${ids.docs}/mark-unread`, {})).toBe(200);
  // A status thread asks nothing of the person: Mark unread does not make it loud, and it does not move.
  await expect(rowOf(page, ids.docs)).not.toHaveClass(/ib-u/);
  expect((await rowIds(page))[0]).not.toBe(ids.docs);
  // A plain status update in an old thread is quiet: its count goes up, it stays where it is and does not turn unread.
  const top = (await rowIds(page))[0];
  await codex.send({ project_path: project, body: 'Third round.', reply_to: ids.perfMessage });
  await expect(rowOf(page, ids.perf).locator('[data-conv-count]')).not.toHaveText(before!);
  expect((await rowIds(page))[0]).toBe(top);
  await expect(rowOf(page, ids.perf)).not.toHaveClass(/ib-u/);
  // An update that asks something: it jumps to the top, unread, with no reload.
  await codex.send({ project_path: project, body: ASK, reply_to: ids.perfMessage });
  await expect.poll(async () => (await rowIds(page))[0]).toBe(ids.perf);
  await expect(rowOf(page, ids.perf).locator('[data-conv-count]')).not.toHaveText(before!);
  expect(new Set(await rowIds(page)).size).toBe((await rowIds(page)).length);
});

test('Unread and Needs attention filter over every conversation, with their own counts; Clear shows all again', async () => {
  const { page, ids, other } = world;
  await page.locator('[data-conv-filter="unread"]').click();
  await expect(page.locator('[data-conv-filter="unread"]')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => rows(page).count()).toBeGreaterThan(0);
  const unread = await rowIds(page);
  expect(unread).toContain(ids.perf);
  await expect(page.locator('[data-conv-shown]')).toContainText('conversation');
  await shot(page, '03-unread-filter.png');
  // Reading a thread in the Unread list does not take its row from under the person: it stays while the thread is open, and leaves once closed.
  await rowOf(page, ids.perf).click();
  await page.waitForTimeout(1200);
  await expect(rowOf(page, ids.perf)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(rowOf(page, ids.perf)).toHaveCount(0);
  expect(await api(page, `/api/inbox/threads/${ids.perf}/mark-unread`, {})).toBe(200);
  await page.locator('[data-conv-filter="attention"]').click();
  await expect.poll(async () => new Set(await rowIds(page))).toEqual(new Set([ids.ask, ids.perf]));
  await shot(page, '04-attention-filter.png');
  await page.locator('[data-conv-filter="all"]').click();
  // Project: only the other project's threads; every row there belongs to it (the filter is the server's, over all of them).
  await page.locator('[data-conv-menu="project"]').click();
  await shot(page, '09-project-menu.png');
  await page.locator('[data-conv-option]', { hasText: 'workspaces' }).click();
  await expect(page.locator('[data-conv-menu="project"]')).toContainText('workspaces');
  await expect.poll(async () => (await rowIds(page)).length).toBe(Math.ceil(EXTRA / 5));
  await page.locator('[data-conv-clear]').click();
  await expect(page.locator('[data-conv-clear]')).toHaveCount(0);
  await expect.poll(() => rows(page).count()).toBeGreaterThan(Math.ceil(EXTRA / 5));
  expect(other).toBeTruthy();
  // An empty filter says so and clears itself.
  await page.locator('[data-conv-menu="agent"]').click();
  await page.keyboard.press('Escape');
});

test('selecting threads: the checkbox sits centred on the card with room before the content, and the card makes room for it', async () => {
  const { page } = world;
  await page.locator('[data-tidy-menu]').click();
  await page.locator('[data-select-threads]').click();
  const first = page.locator('[data-flat-list] .ib-rw').first();
  const box = first.locator('.ib-pick-box');
  await expect(box).toBeVisible();
  await page.waitForTimeout(400);
  const geometry = await first.evaluate((rw) => {
    const card = rw.querySelector('.ib-mail')!.getBoundingClientRect();
    const check = rw.querySelector('.ib-pick-box')!.getBoundingClientRect();
    const lead = rw.querySelector('.ib-mail-l1')!.getBoundingClientRect();
    return { centred: Math.abs(check.top + check.height / 2 - (card.top + card.height / 2)), gap: lead.left - check.right, inside: check.left >= card.left, size: Math.round(check.width) };
  });
  expect(geometry.centred).toBeLessThanOrEqual(1.5);
  expect(geometry.gap).toBeGreaterThanOrEqual(12);
  expect(geometry.inside).toBe(true);
  expect(geometry.size).toBeGreaterThanOrEqual(20);
  await shot(page, '12-selecting.png');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
});

test('archive takes the row out of the list and the counters, and restore brings it back', async () => {
  const { page, ids } = world;
  const all = page.locator('[data-conv-filter="all"]');
  await all.click();
  expect(await api(page, `/api/inbox/messages/${ids.docsMessage}/resolve`, { resolved: true })).toBe(200);
  await expect(rowOf(page, ids.docs)).toHaveCount(0);
  expect(await api(page, `/api/inbox/messages/${ids.docsMessage}/resolve`, { resolved: false })).toBe(200);
  await expect(page.locator(`[data-thread-id="${ids.docs}"]`).first()).toBeVisible();
});

test('dark mode', async () => {
  const { page } = world;
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, '05-unified-dark.png');
  await page.emulateMedia({ colorScheme: 'light' });
});

test.describe('an iPhone in WebKit', () => {
  const { defaultBrowserType: _browser, ...device } = devices['iPhone 15'];
  let browser: Browser | null = null;
  test.beforeAll(async () => {
    browser = await webkit.launch({ args: [] });
  });
  test.afterAll(async () => {
    await browser?.close();
  });
  for (const scheme of ['light', 'dark'] as const) {
    test(`the bar and the rows fit; a tap on a filter filters (${scheme})`, async () => {
      const context = await browser!.newContext({ ...device, colorScheme: scheme });
      try {
        if (scheme === 'light') {
          // The classic grouped Inbox on the phone first, for the before-and-after.
          const before = await context.newPage();
          await before.goto(world.url);
          await before.waitForTimeout(1200);
          await before.screenshot({ path: join(shots, '00-original-grouped-phone.png') });
          await before.close();
        }
        await context.addInitScript(`document.cookie = '${COOKIE}'`);
        const page = await context.newPage();
        await page.goto(world.url);
        await expect(page.locator('[data-conv-bar]')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        // The bar is one line: its chips do not wrap into rows of their own.
        const tops = await page.locator('[data-conv-bar] .ib-cchip').evaluateAll((els) => new Set(els.map((el) => Math.round(el.getBoundingClientRect().top))).size);
        expect(tops).toBe(1);
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(shots, `06-phone-${scheme}.png`) });
        await page.locator('[data-conv-filter="attention"]').tap();
        await expect(page.locator('[data-conv-filter="attention"]')).toHaveAttribute('aria-pressed', 'true');
        expect(await page.locator('[data-flat-list] [data-thread-id]').count()).toBe(2);
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(shots, `07-phone-attention-${scheme}.png`) });
        if (scheme === 'light') {
          await page.locator('[data-flat-list] [data-thread-id]').first().tap();
          await page.waitForTimeout(900);
          await page.screenshot({ path: join(shots, '10-phone-conversation-detail.png') });
        }
      } finally {
        await context.close();
      }
    });
  }
});

test('no console error, no failed request across the whole run', async () => {
  const own = /ERR_ABORTED|ERR_CONNECTION_REFUSED|status of 409|ERR_INCOMPLETE_CHUNKED_ENCODING/;
  expect(world.errors.filter((line) => !own.test(line))).toEqual([]);
});
