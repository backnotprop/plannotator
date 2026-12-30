/**
 * Back to where you were after a link within the thread, proved in a real browser against the compiled binary (the
 * smooth landing is what happy-dom cannot show; the rules are packages/inbox/threadReturnPill.test.tsx):
 *
 * - A link in the latest message to the first one: the thread lands on it (smooth) with no Back while it moves, then
 *   the pill reads "↓ Back". Pressing it scrolls smoothly back and puts the latest message exactly where it was on
 *   screen; the pill goes at once.
 * - The same link again, then the agent writes: the pill reads "1 new", and pressing it lands on the new message;
 *   the place before the link is forgotten, so scrolling back up shows no Back.
 * - On a phone, the same link shows "↓ Back" in the foot row, and pressing it puts the thread back.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-thread-return-pill.spec.ts`.
 * PNG frames land in PLANNOTATOR_RETURN_PILL_SHOTS when set.
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = process.env.PLANNOTATOR_RETURN_PILL_SHOTS ? resolve(process.env.PLANNOTATOR_RETURN_PILL_SHOTS) : null;

const PLAN = ['Here is the retry plan for refund events, step by step.', ...Array.from({ length: 14 }, (_, i) => `**Step ${i + 1}.** The worker reads the refund event, checks its idempotency key against the ledger, and writes the ledger row only when the key is new.`)].join('\n\n');

let world: { url: string; agent: SimAgent; project: string; thread: string; root: string; latest: string };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-return-pill-e2e-');
  const home = join(root, 'home');
  mkdirSync(home);
  const env = { PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim().replace(/\/$/, '');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(root, 'src'), 'harbor');
  const first = await agent.send({ project_path: project, subject: 'Refund retries', body: PLAN, agent_session: 'ses_refunds' });
  const thread = String(first.thread_id);
  await agent.send({ project_path: project, reply_to: String(first.message_id), body: 'Steps 1 to 6 are in.', agent_session: 'ses_refunds' });
  const latestBody = [
    'The dead-letter queue is wired.',
    ...Array.from({ length: 16 }, (_, i) => `Check ${i + 1}: a replayed refund with a reused key lands once.`),
    `This follows step 9 of [the retry plan](#thread=${thread}&msg=${first.message_id}).`,
  ].join('\n\n');
  const latest = await agent.send({ project_path: project, reply_to: String(first.message_id), body: latestBody, agent_session: 'ses_refunds' });
  // Everything read: the thread opens at its latest message, the earlier ones folded.
  const seen = await fetch(`${url}/api/inbox/threads/${thread}/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ through_seq: 999 }) });
  expect(seen.status).toBe(200);
  world = { url, agent, project, thread, root: String(first.message_id), latest: String(latest.message_id) };
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const shot = async (page: Page, name: string) => {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`) });
};
const body = (page: Page) => page.locator('section.ib-pane .ib-pbody');
/** Where the latest message's head sits in the thread's view, in px from the view's top. */
const latestOffset = (page: Page) =>
  page.locator(`[data-message-article="${world.latest}"] [data-fold-head]`).evaluate((head) => Math.round(head.getBoundingClientRect().top - head.closest('.ib-pbody')!.getBoundingClientRect().top) || 0);
/** The thread's scroll, once it has stopped moving (the landing scrolls smoothly). */
async function settled(page: Page): Promise<number> {
  let last = -1;
  for (;;) {
    const now = await body(page).evaluate((b) => b.scrollTop);
    if (now === last) return now;
    last = now;
    await page.waitForTimeout(150);
  }
}
/** The thread's scroll and whether a Back pill shows, sampled every 40 ms for about half a second. */
async function samples(page: Page): Promise<{ top: number; back: number; shown: number }[]> {
  const path: { top: number; back: number; shown: number }[] = [];
  for (let i = 0; i < 12; i++) {
    path.push(await body(page).evaluate((b) => ({ top: b.scrollTop, back: document.querySelectorAll('[data-back-pill]:not([data-off])').length, shown: document.querySelectorAll('[data-new-pill]:not([data-off])').length })));
    await page.waitForTimeout(40);
  }
  return path;
}

test('desktop: a link in the thread shows "↓ Back" once it has landed, which puts the thread back; a new message after it takes the pill and forgets the place', async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${world.url}/#thread=${world.thread}`);
    await expect(page.locator('section.ib-pane')).toBeVisible();
    await settled(page);
    const before = await latestOffset(page);
    const pill = page.locator('[data-new-pill]');
    await expect(page.locator('[data-back-pill]')).toHaveCount(0);
    await shot(page, '01-open');

    const link = page.locator(`[data-message-article="${world.latest}"] a[href*="msg="]`);
    const start = await body(page).evaluate((b) => b.scrollTop);
    await link.click();
    // The landing scrolls smoothly; Back never shows while it moves, only once the thread is still.
    const landing = await samples(page);
    const landed = await settled(page);
    expect(landing.some(({ top }) => top < start - 1 && top > landed + 1)).toBe(true);
    expect(landing.filter(({ back }) => back > 0).every(({ top }) => Math.abs(top - landed) < 1)).toBe(true);
    await expect(page.locator(`[data-message-article="${world.root}"]`)).toBeInViewport();
    await expect(pill).not.toHaveAttribute('data-off', '');
    await expect(pill).toHaveAttribute('data-back-pill', 'down');
    await expect(pill).toHaveText('Back');
    await expect(pill).toHaveAccessibleName('Back to where you were');
    await shot(page, '02-link-followed-back');

    // Back scrolls smoothly (as the link's landing did): mid-way a frame after the press, with no pill showing while it moves.
    const from = await body(page).evaluate((b) => b.scrollTop);
    await pill.click();
    const path = await samples(page);
    const to = await settled(page);
    expect(path.some(({ top }) => top > from + 1 && top < to - 1)).toBe(true);
    expect(path.every(({ shown }) => shown === 0)).toBe(true);
    expect(await latestOffset(page)).toBe(before);
    await expect(page.locator('[data-new-pill]:not([data-off])')).toHaveCount(0);
    await shot(page, '03-back-pressed');

    await link.click();
    await settled(page);
    await expect(pill).toHaveAttribute('data-back-pill', 'down');
    const arrived = await world.agent.send({ project_path: world.project, reply_to: world.root, body: 'The queue-depth alert is in.', agent_session: 'ses_refunds' });
    await expect(pill).toHaveText('1 new');
    await expect(pill).not.toHaveAttribute('data-back-pill');
    await shot(page, '04-arrival-new');

    await pill.click();
    await settled(page);
    await expect(page.locator(`[data-message-article="${arrived.message_id}"]`)).toBeInViewport();
    await body(page).evaluate((b) => (b.scrollTop = 0));
    await settled(page);
    await expect(page.locator('[data-new-pill]:not([data-off])')).toHaveCount(0);
    await shot(page, '05-new-pressed-place-forgotten');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test('phone: the same link shows "↓ Back" in the foot row, and pressing it puts the thread back', async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${world.url}/#thread=${world.thread}`);
    await expect(page.locator('section.ib-pane')).toBeVisible();
    // The newest message (the arrival of the desktop case) is the end of the thread; the link is in the one before it.
    const link = page.locator(`[data-message-article="${world.latest}"] a[href*="msg="]`);
    // With an arrival after it, the message with the link opens folded to one line: open it first.
    if ((await link.count()) === 0) await page.locator(`[data-message-article="${world.latest}"] [data-fold-head]`).click();
    await expect(link).toBeVisible();
    await link.scrollIntoViewIfNeeded();
    await settled(page);
    const before = await latestOffset(page);
    await expect(page.locator('[data-back-pill]:not([data-off])')).toHaveCount(0);
    await link.click();
    await settled(page);
    const pill = page.locator('[data-new-pill]');
    await expect(pill).toHaveAttribute('data-back-pill', 'down');
    await expect(pill).toBeInViewport();
    await shot(page, '06-phone-back');
    await pill.click();
    await settled(page);
    // A phone's scroll offsets are fractional: the place comes back to within a pixel of rounding.
    expect(Math.abs((await latestOffset(page)) - before)).toBeLessThanOrEqual(1);
    await expect(page.locator('[data-new-pill]:not([data-off])')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
