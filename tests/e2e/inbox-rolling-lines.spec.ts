/**
 * The rolling lines under "<agent> is working" (inbox-launch.md, "The rolling lines"), proved in a real browser against
 * the compiled binary: a launched Pi (tests/helpers/fake-pi/) streams its own RPC events while it works (thinking, a
 * read, an edit, a command that fails, more thinking), and the Inbox shows them as Pi sends them. Nothing in the Inbox
 * is mocked: the steps go through the Pi launcher, the server's steps, the event stream and the window's store.
 *
 *  1. Working: the step before, the step now and its detail; the line counts the steps; pressing the lines opens every
 *     step in a popover on the lines (the lines close it), the failed command marked.
 *  2. Finished: Pi answers; under its answer, "Pi worked for … · 6 steps", which opens the same list in place.
 *
 *  3. A longer turn on a short screen and desktop, in both themes. Both ends of the list are reachable and
 *     scrolling the line out of the message pane dismisses the popup without bringing the line back.
 *
 * A turn gone silent ("no output for N min") is the Inbox's rule after ten minutes of the server's own time, guarded in
 * packages/core/inbox-run-line.test.ts and runLineSteps.test.tsx, not here.
 *
 * Pictures of each, on a desktop and a phone, go to PLANNOTATOR_E2E_SHOTS_DIR (default .local/proof/rolling-lines).
 * Temp HOME and PLANNOTATOR_DATA_DIR, PLANNOTATOR_INBOX_CONNECT=0, NO_BROWSER: the person's Inbox is never touched.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-rolling-lines.spec.ts`.
 */
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { nextPostAnswer } from './page-answer';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_E2E_SHOTS_DIR ?? join(repo, '.local/proof/rolling-lines'));

let root = '';
let url = '';
let port = 0;
let fake: FakePi;
let project = '';
const contexts: BrowserContext[] = [];

const tool = (id: string, toolName: string, args: Record<string, unknown>, waitMs = 900) => ({ waitMs, event: { type: 'tool_execution_start', toolCallId: id, toolName, args } });
const done = (id: string, extra: Record<string, unknown> = {}, waitMs = 700) => ({ waitMs, event: { type: 'tool_execution_end', toolCallId: id, result: { content: [] }, isError: false, ...extra } });
const think = (delta: string, waitMs = 300) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } } });

/** What Pi does in the thread's one turn: six steps, the fourth a failed command, then thinking it keeps on. */
const STEPS = [
  think('The checkbox lives in the project menu. '),
  think('Find where ticks are kept first.', 400),
  tool('t1', 'read', { path: 'src/projects/projectTicks.ts' }),
  done('t1'),
  tool('t2', 'edit', { path: 'src/projects/ProjectMenu.tsx' }),
  done('t2', { result: { content: [], details: { diff: '@@\n-  ticked\n+  ticked: Set<string>\n+  onTick\n' } } }),
  tool('t3', 'bash', { command: 'cd /w/app && bun test projects' }),
  { gate: 'more' },
  done('t3', { isError: true }),
  tool('t4', 'grep', { pattern: 'tickedProjects' }),
  done('t4'),
  think('Two windows can tick at once, ', 600),
  think('so the store has to merge them by id.'),
];

async function page(browser: Browser, phone: boolean, height = 844): Promise<Page> {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light' });
  contexts.push(context);
  const p = await context.newPage();
  return p;
}

const lines = (p: Page) => p.locator('[data-run-steps-reel] .ib-rsl-row');
/** Pixels between the newest line's bottom (the step now, or its detail) and the reel's: 0 is where the eye lands. */
const newestGap = (reel: Locator) =>
  reel.evaluate((el) => {
    const newest = el.querySelector('.ib-rsl-dt') ?? el.querySelector('.ib-rsl-row[data-s="1"]');
    return newest ? Math.round(el.getBoundingClientRect().bottom - newest.getBoundingClientRect().bottom) : null;
  });

const shot = async (p: Page, name: string, scale: 'device' | 'css' = 'device') => {
  mkdirSync(shotsDir, { recursive: true });
  await p.waitForTimeout(500);
  await p.screenshot({ scale, path: join(shotsDir, `${name}.png`) });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  root = inboxScratch('plannotator-inbox-rolling-lines-e2e-');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [home, bin, dataDir]) mkdirSync(dir, { recursive: true });
  fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  port = (JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port;
  await fetch(`http://127.0.0.1:${port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  mkdirSync(join(home, 'notes-app'), { recursive: true });
  project = realpathSync(join(home, 'notes-app'));
  const seeded = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'The notes app builds again.', project_path: project, agent_session: 'ses-seed', agent_host: 'pi' } } }),
  });
  expect(seeded.status).toBe(200);
});

test.afterAll(async () => {
  try {
    fake?.stopAll();
    for (const context of contexts) await context.close();
  } finally {
    await removeInboxScratch();
  }
});

async function startPi(desk: Page, prompt: string) {
  await desk.goto(url);
  await desk.locator('.ib-side [data-open-compose]').click();
  const d = desk.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill(prompt);
  const answer = await nextPostAnswer<{ thread_id: string }>(desk, '/api/inbox/messages');
  await d.locator('[data-compose-send]').click();
  const { thread_id: threadId } = await answer();
  await desk.goto(`${url}#thread=${threadId}`);
  return threadId;
}

test('working and finished: Pi’s own steps under its run line, on a desktop and a phone', async ({ browser }) => {
  fake.configure({ steps: STEPS, hold: true, answer: 'Ticks now merge by project id' });
  const desk = await page(browser, false);
  const threadId = await startPi(desk, 'Let me tick several projects at once in the project menu.');
  const run = desk.locator('.ib-run[data-run="working"]');

  // 1. Working: the lines follow Pi, a step at a time; the line counts them.
  await expect(lines(desk).filter({ hasText: 'Read projectTicks.ts' })).toBeVisible({ timeout: 30_000 });
  await expect(run.locator('[data-run-steps]')).toBeVisible();
  // Pi waits inside its command (the gate): the step before faded, the command running with its own clock.
  await expect(desk.locator('.ib-rsl-row[data-s="1"]')).toContainText('Ran bun test projects', { timeout: 15_000 });
  await expect(desk.locator('.ib-rsl-row[data-s="0"]')).toContainText('Edited ProjectMenu.tsx');
  await expect(desk.locator('.ib-rsl-row[data-s="0"] i')).toHaveText(/^\d+ s$/);
  await expect(desk.locator('.ib-rsl-row[data-s="-1"]')).toContainText('Read projectTicks.ts');
  await expect(run.locator('.ib-run-text')).toHaveText(/^Pi is working( · \d+ min)? · 4 steps$/);
  // The newest line sits on the reel's bottom row, never in the middle with a blank row under it.
  await expect.poll(() => newestGap(desk.locator('[data-run-steps-reel]'))).toBe(0);
  await shot(desk, 'desktop-1-working');
  fake.configure({ steps: STEPS, hold: true, open: ['more'], answer: 'Ticks now merge by project id' });
  // The thinking it ends on: its last whole sentence under it.
  await expect(desk.locator('.ib-rsl-row[data-s="1"]')).toContainText('Thinking', { timeout: 15_000 });
  await expect(desk.locator('.ib-rsl-row.ib-rsl-dt')).toHaveText('Two windows can tick at once, so the store has to merge them by id.');
  await expect(run.locator('.ib-run-text')).toContainText(' · 6 steps');
  await expect.poll(() => newestGap(desk.locator('[data-run-steps-reel]'))).toBe(0);
  await shot(desk, 'desktop-2-working-thinking');

  const phone = await page(browser, true);
  await phone.goto(`${url}#thread=${threadId}`);
  await expect(phone.locator('.ib-rsl-row[data-s="1"]')).toContainText('Thinking', { timeout: 15_000 });
  await expect.poll(() => newestGap(phone.locator('[data-run-steps-reel]'))).toBe(0);
  await shot(phone, 'phone-1-working');

  // Every step: the failed command marked.
  await desk.locator('[data-run-steps-reel]').click();
  const list = desk.locator('[data-run-steps-list] li');
  await expect(list).toHaveCount(6);
  await expect(list.nth(3)).toHaveAttribute('data-failed', '');
  await expect(list.nth(3)).toContainText('Ran bun test projects');
  await expect(list.nth(5)).toContainText('now');
  // In a popover on the lines, not a panel below the messages: the lines stay in place and close it again.
  await expect(desk.locator('[data-run-steps] [data-run-steps-list]')).toHaveCount(0);
  await expect(desk.locator('[data-run-steps-pop]')).toBeInViewport();
  await shot(desk, 'desktop-3-every-step');
  await desk.locator('[data-run-steps-reel]').click();
  await expect(desk.locator('[data-run-steps-pop]')).toHaveCount(0);

  // 2. Finished: Pi answers; the lines leave the run line and the turn's sum stays under its answer.
  fake.configure({ steps: STEPS, hold: false, answer: 'Ticks now merge by project id' });
  for (const p of [desk, phone]) {
    const sum = p.locator('[data-run-steps-done] button');
    await expect(sum).toHaveText(/^Pi worked for \d+ (s|min) · 6 steps$/, { timeout: 20_000 });
    await expect(p.locator('[data-run-steps-reel]')).toHaveCount(0);
  }
  await desk.locator('[data-run-steps-done] button').click();
  await expect(desk.locator('[data-run-steps-pop] [data-run-steps-list] li')).toHaveCount(6);
  await expect(desk.locator('[data-run-steps-pop]')).toBeInViewport();
  await shot(desk, 'desktop-4-finished');
  // Escape closes it, and the same line opens it again; a press on the line closes it.
  await desk.keyboard.press('Escape');
  await expect(desk.locator('[data-run-steps-pop]')).toHaveCount(0);
  await phone.locator('[data-run-steps-done] button').click();
  await expect(phone.locator('[data-run-steps-pop]')).toBeInViewport();
  await shot(phone, 'phone-2-finished');
  await phone.locator('[data-run-steps-done] button').click();
  await expect(phone.locator('[data-run-steps-pop]')).toHaveCount(0);
});

test('a long list fits above or below its line and closes when the line leaves the messages', async ({ browser }) => {
  const files = [
    'ProjectMenu', 'ProjectRow', 'ProjectList', 'ProjectFilter', 'ProjectStore', 'ProjectPicker', 'ProjectSearch', 'ProjectName',
    'ProjectIcon', 'ProjectTag', 'ProjectNotes', 'ProjectLinks', 'ProjectView', 'ProjectSettings', 'ProjectHistory', 'ProjectArchive',
  ];
  fake.configure({
    steps: files.flatMap((file) => [tool(file, 'read', { path: `src/${file}.tsx` }, 20), done(file, {}, 20)]),
    answer: files.map((file) => `### ${file}\n\nChecked how \`${file}.tsx\` handles the selection when switching projects.`).join('\n\n'),
  });
  const desk = await page(browser, false);
  const threadId = await startPi(desk, 'Check how project selection works across the app.');
  const phone = await page(browser, true, 480);
  await phone.goto(`${url}#thread=${threadId}`);
  for (const p of [phone, desk]) {
    const trigger = p.locator('[data-run-steps-done] button');
    const pane = p.locator('.ib-pbody').filter({ has: trigger });
    const popup = p.locator('[data-run-steps-pop]');
    const list = popup.locator('ol');
    await expect(trigger).toContainText(`${files.length} steps`);
    // Leave room after the last message so we can scroll its summary to the middle of the viewport.
    await p.addStyleTag({ content: '[data-run-steps-done] { padding-bottom: 50vh; }' });
    for (const colorScheme of ['light', 'dark'] as const) {
      const name = `${p === phone ? 'short' : 'desktop'}-${colorScheme}`;
      await p.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await trigger.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        el.closest('.ib-pbody')!.scrollTop += rect.top + rect.height / 2 - innerHeight / 2;
      });
      await trigger.click();
      await expect(list.locator('li')).toHaveCount(files.length);
      await shot(p, name + '-first', 'css');
      await expect(popup).toBeInViewport({ ratio: 1 });
      await expect(list.locator('li').first()).toBeInViewport({ ratio: 1 });
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      // Chromium rounds scrollTop to device pixels, leaving a fractional pixel at the list edge.
      await expect(list.locator('li').last()).toBeInViewport({ ratio: 0.99 });
      await shot(p, name + '-last', 'css');
      // Move the line just past the pane edge, still close enough for a stray popup to cover the message.
      const scrolledTo = await pane.evaluate((el) => {
        const line = el.querySelector('[data-run-steps-done] button')!;
        el.scrollTop += line.getBoundingClientRect().top - el.getBoundingClientRect().bottom - 4;
        return el.scrollTop;
      });
      await expect(trigger).not.toBeInViewport();
      await shot(p, name + '-away', 'css');
      await expect(popup).toHaveCount(0);
      await expect(trigger).not.toBeFocused();
      expect(await pane.evaluate((el) => el.scrollTop)).toBe(scrolledTo);
    }
  }
});
