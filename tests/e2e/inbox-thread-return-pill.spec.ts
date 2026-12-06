/**
 * Back to where you were after a link within the thread, proved in a real browser against the compiled binary (the
 * smooth landing is what happy-dom cannot show; the rules are packages/inbox/threadReturnPill.test.tsx):
 *
 * - A link in the latest message to the first one: the thread lands on it (smooth), and the pill reads "↓ Back".
 *   Pressing it scrolls smoothly back and puts the latest message exactly where it was on screen; the pill goes at once.
 * - The same link again, then the agent writes: the pill reads "1 new", and pressing it lands on the new message;
 *   the place before the link is forgotten, so scrolling back up shows no Back.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox inbox-thread-return-pill`.
 * PNGs land in .local/proof/return-pill/ (PLANNOTATOR_E2E_PROOF_DIR).
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'return-pill');

const PLAN = ['Here is the retry plan for refund events, step by step.', ...Array.from({ length: 14 }, (_, i) => `**Step ${i + 1}.** The worker reads the refund event, checks its idempotency key against the ledger, and writes the ledger row only when the key is new.`)].join('\n\n');

let world: { url: string; agent: SimAgent; project: string; thread: string; root: string; latest: string };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-return-pill-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim().replace(/\/$/, '');
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(root, 'src'), 'billing-returns');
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

const shot = (page: Page, name: string) => page.screenshot({ path: join(proofDir, `${name}.png`) });
/** Where the latest message's head sits in the thread's view, in px from the view's top. */
const latestOffset = (page: Page) =>
  page.locator(`[data-message-article="${world.latest}"] [data-fold-head]`).evaluate((head) => Math.round(head.getBoundingClientRect().top - head.closest('.ib-pbody')!.getBoundingClientRect().top));
/** The thread's scroll, once it has stopped moving (the landing scrolls smoothly). */
async function settled(page: Page): Promise<number> {
  const body = page.locator('section.ib-pane .ib-pbody');
  let last = -1;
  for (;;) {
    const now = await body.evaluate((b) => b.scrollTop);
    if (now === last) return now;
    last = now;
    await page.waitForTimeout(150);
  }
}

test('desktop: a link in the thread shows "↓ Back", which puts the thread back; a new message after it takes the pill and forgets the place', async ({ browser }: { browser: Browser }) => {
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
    await link.click();
    await settled(page);
    await expect(page.locator(`[data-message-article="${world.root}"]`)).toBeInViewport();
    await expect(pill).not.toHaveAttribute('data-off', '');
    await expect(pill).toHaveAttribute('data-back-pill', 'down');
    await expect(pill).toHaveText('Back');
    await expect(pill).toHaveAccessibleName('Back to where you were');
    await shot(page, '02-link-followed-back');

    // Back scrolls smoothly (as the link's landing did): mid-way a frame after the press, with no pill showing while it moves.
    const body = page.locator('section.ib-pane .ib-pbody');
    const from = await body.evaluate((b) => b.scrollTop);
    await pill.click();
    const path: { top: number; shown: number }[] = [];
    for (let i = 0; i < 12; i++) {
      path.push(await body.evaluate((b) => ({ top: b.scrollTop, shown: document.querySelectorAll('[data-new-pill]:not([data-off])').length })));
      await page.waitForTimeout(40);
    }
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
    await page.locator('section.ib-pane .ib-pbody').evaluate((b) => (b.scrollTop = 0));
    await settled(page);
    await expect(page.locator('[data-new-pill]:not([data-off])')).toHaveCount(0);
    await shot(page, '05-new-pressed-place-forgotten');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
