/**
 * The plan card (#4844, docs/agent-guides/inbox-plan-card.md), in a real Chromium against the compiled binary, with an
 * agent writing through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 *  - the agent's `:::plan` draws as the card: band "Waiting for you to start", its steps, Start in the foot; the
 *    thread's foot offers "Plan waiting on you";
 *  - words selected in a step take a comment; the foot turns into "Send back 1 comment" / Start anyway and says where
 *    the comment is ("1 on step 2");
 *  - Send back: the agent reads the lead line and the comment; the card reads "Sent back with 1 comment" and waits
 *    for a new version;
 *  - version 2 arrives: version 1 folds to one line, version 2's band reads "Version 2 · Waiting for you to start";
 *  - Start: the agent reads "go ahead" and that the steps are its checklist; the thread's checklist holds the steps
 *    (plain words, no code marks); the list row reads "You started the plan".
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`. On a failure the window's picture, the
 * card's HTML and the page's errors are attached to the report.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-plan-card');

const plan = (version: string, steps: string[]) =>
  [
    version,
    '',
    ':::plan',
    "Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.",
    ...steps,
    'Full plan: backup-move-plan.md',
    ':::',
  ].join('\n');

const V1 = plan('Here is the plan; the full version is attached.', [
  '1. Check the import window',
  '   The ledger import ended by 03:40 on 29 of the last 30 nights.',
  '2. Move the cron entry in `deploy/backup.cron` to 04:00',
  '3. Push the retention sweep to 05:30',
]);
const V2 = plan('Version 2: the month-end import is checked first.', [
  '1. Check the import window, month-end included',
  '2. Move the cron entry in `deploy/backup.cron` to 04:00',
  '3. Push the retention sweep to 05:30',
  '   - [ ] Weeknights only',
  '   - [x] Every night',
]);

/** Drag across `phrase` inside `scope` the way a person does, from its first letter to its last. */
async function dragAcross(page: Page, scope: string, phrase: string): Promise<void> {
  const points = await page.evaluate(
    ({ scope, words }) => {
      const root = document.querySelector(scope);
      if (!root) return null;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
        const at = n.data.indexOf(words);
        if (at < 0) continue;
        const rect = (offset: number) => {
          const range = document.createRange();
          range.setStart(n!, offset);
          range.setEnd(n!, offset + 1);
          return range.getBoundingClientRect();
        };
        const first = rect(at);
        const last = rect(at + words.length - 1);
        return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 };
      }
      return null;
    },
    { scope, words: phrase },
  );
  expect(points, `"${phrase}" in ${scope}`).not.toBeNull();
  await page.mouse.move(points!.x1, points!.y1);
  await page.mouse.down();
  await page.mouse.move(points!.x2, points!.y2, { steps: 8 });
  await page.mouse.up();
}

/** Opens a message the thread drew folded until its body shows (an open message's head folds it again). */
async function openMessage(page: Page, id: string) {
  await expect(async () => {
    const folded = page.locator(`[data-message-article="${id}"][data-folded] [data-fold-head]`);
    if ((await folded.count()) > 0) await folded.first().click();
    await expect(page.locator(`[data-message-id="${id}"]`)).toBeVisible({ timeout: 1000 });
  }).toPass();
}

const card = (id: string) => `[data-plan-card="${id}"]`;

test('a plan card: comment on a step, Send back, version 2, Start, and the checklist holds its steps', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-plan-card-e2e-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim().replace(/\/$/, '');
  // The row's last words are read with the preview on.
  const { serverSession } = (await (await fetch(new URL('/api/inbox/health', url))).json()) as { serverSession: string };
  const look = await fetch(new URL('/api/inbox/settings', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], serverSession }) });
  expect(look.ok).toBe(true);
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    const project = scratchProject(join(root, 'src'), 'harbor');
    writeFileSync(join(project, 'backup-move-plan.md'), '# Move the nightly backup\n\nThe full plan: why 04:00, the import window, the rollback.\n');
    const v1 = (await claude.send({ project_path: project, subject: "Move harbor's nightly backup", body: V1, attachments: ['backup-move-plan.md'] })) as { message_id: string; thread_id: string };

    // The card in place of the block, waiting on the person; the thread's foot points at it.
    await page.goto(`${url}/#thread=${v1.thread_id}`);
    await openMessage(page, v1.message_id);
    const one = page.locator(card(v1.message_id));
    await expect(one).toBeVisible();
    await expect(one.locator('[data-plan-status]')).toHaveText('Waiting for you to start');
    await expect(one.locator('[data-plan-step]')).toHaveCount(3);
    await expect(one.locator('[data-plan-file][data-plan-full]')).toContainText('Full plan');
    await expect(one.locator('[data-plan-foot="start"] [data-plan-start]')).toBeVisible();
    await expect(page.locator(`[data-plan-waiting="${v1.message_id}"]`)).toBeVisible();

    // A comment on step 2's words: the foot says where it is and offers Send back.
    await dragAcross(page, `${card(v1.message_id)} [data-plan-step="2"]`, 'Move the cron entry');
    await expect(page.locator('.annotation-toolbar')).toBeVisible();
    await page.locator('.annotation-toolbar').getByRole('button', { name: 'Comment' }).click();
    const box = page.locator('[data-comment-popover] textarea');
    await expect(box).toBeVisible();
    await box.fill('Check month-end first: that import runs late.');
    await box.press('ControlOrMeta+Enter');
    await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
    await page.mouse.click(5, 5);
    await expect(one.locator('[data-plan-foot="send_back"] [data-plan-comments]')).toHaveText('1 on step 2');
    await expect(one.locator('[data-plan-send-back]')).toHaveText('Send back 1 comment');

    // Send back: the agent reads the lead and the comment; the card waits for a new version.
    await one.locator('[data-plan-send-back]').click();
    const back = await claude.nextReply(v1.thread_id, 20);
    expect((back.body as string).split('\n\n')[0]).toBe(`The person sent your plan (message ${v1.message_id}, version 1) back with 1 comment, below. Don't start: change the plan and send a new version as a :::plan block.`);
    expect(back.body as string).toContain('Check month-end first: that import runs late.');
    await expect(one.locator('[data-plan-status]')).toHaveText('Sent back with 1 comment');
    await expect(one.locator('[data-plan-foot="waiting"]')).toHaveText('Waiting for a new version');

    // Version 2: version 1 folds to one line; version 2 waits.
    const v2 = (await claude.send({ project_path: project, reply_to: back.id as string, body: V2, attachments: ['backup-move-plan.md'] })) as { message_id: string };
    await openMessage(page, v2.message_id);
    const two = page.locator(card(v2.message_id));
    await expect(two.locator('[data-plan-status]')).toHaveText('Version 2 · Waiting for you to start');
    await openMessage(page, v1.message_id);
    await expect(page.locator('[data-plan-fold]')).toContainText('version 1 · sent back with 1 comment');
    await expect(one).toHaveCount(0);

    // The choice the agent picked in a step is ticked, not crossed out like finished work.
    const picked = two.locator('[data-rich-list-checked="true"] > :last-child');
    await expect(picked).toHaveText('Every night');
    await expect(picked).toHaveCSS('text-decoration-line', 'none');
    mkdirSync(proofDir, { recursive: true });
    await two.screenshot({ path: join(proofDir, `picked-${testInfo.project.name}.png`) });

    // Start: the agent reads go-ahead and the checklist; the checklist holds the steps; the row says what was done.
    await two.locator('[data-plan-start]').click();
    const go = await claude.nextReply(v1.thread_id, 20, v2.message_id);
    expect(go.body as string).toBe(`The person approved your plan (message ${v2.message_id}, version 2): start now. Its 3 steps are now this thread's checklist: update them as you work.`);
    await expect(two.locator('[data-plan-status]')).toHaveText(/^Started \d{1,2}:\d{2}/);
    await page.locator('[data-steps-button]').click();
    const panel = page.locator('[data-steps-panel]');
    await expect(panel).toContainText('Check the import window, month-end included');
    await expect(panel).toContainText('Move the cron entry in deploy/backup.cron to 04:00');
    await page.keyboard.press('Escape');
    await expect(page.locator(`[data-thread-id="${v1.thread_id}"]`).first()).toContainText('You started the plan');
    expect(errors, errors.join('\n')).toEqual([]);
  } catch (error) {
    // What the card looked like when it failed: the window, the card's HTML, the page's errors.
    await testInfo.attach('window.png', { body: await page.screenshot({ fullPage: false }).catch(() => Buffer.from('')), contentType: 'image/png' });
    const html = await page.locator('[data-plan-card], [data-plan-fold]').evaluateAll((els) => els.map((el) => el.outerHTML).join('\n\n')).catch((e) => String(e));
    await testInfo.attach('plan-cards.html', { body: html, contentType: 'text/html' });
    await testInfo.attach('page-errors.txt', { body: errors.join('\n') || '(none)', contentType: 'text/plain' });
    throw error;
  } finally {
    await claude.close().catch(() => {});
    await context.close().catch(() => {});
    await removeInboxScratch(root);
  }
});
