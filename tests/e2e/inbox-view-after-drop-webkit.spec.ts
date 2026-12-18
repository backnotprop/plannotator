/**
 * A file's view whose first load is cut off by a dropped line comes back by itself once the line is back, in WebKit
 * (Safari, every iPhone browser), on a phone. WebKit keeps a module failed for the life of the page once a file it
 * imports did not arrive, so the window reloads at a quiet moment (packages/inbox/stuckPart.ts). What regresses: the
 * Markdown, code or video view stays on "Couldn't load this view · Reload" after the line is back (QA 0.29.43, round
 * 2); the reload loses the open thread, the open file or a reply draft; it reloads while the person is typing; or it
 * reloads again when the module is stuck again after the reload.
 *
 * Made-up files (view-drop-world.ts). Build the binary first (see inbox.spec.ts). VIEW_DROP_RUNS repeats each view.
 */

import { devices, expect, test } from './inbox-test';
import { VIEWS, dropLine, failed, lineBack, openThread, replyBox, startWorld, stopWorld, tile, world, writeReply } from './view-drop-world';

const RUNS = Number(process.env.VIEW_DROP_RUNS ?? 1);
const WORDS = 'The totals look right to me.';

test.beforeAll(startWorld);
test.afterAll(stopWorld);

for (const view of VIEWS) {
  for (let run = 1; run <= RUNS; run++) {
    test(`${view.name} cut off on its first load comes back by itself, with the thread, the file and the draft (${run})`, async ({ browser }) => {
      test.setTimeout(90_000);
      const context = await browser.newContext({ ...devices['iPhone 13'] });
      const page = await context.newPage();
      const logs: string[] = [];
      page.on('console', (message) => logs.push(message.text().slice(0, 200)));
      const line = await dropLine(context, page);
      try {
        await openThread(page);
        await writeReply(page, WORDS);
        await tile(page, view.name).click();
        await expect.poll(line.cuts, { timeout: 10_000 }).toBe(1);
        // Once the line is back, with no further press.
        await expect(view.drawn(page)).toBeVisible({ timeout: 30_000 });
        await expect(failed(page)).toHaveCount(0);
        expect(line.loads()).toBeLessThanOrEqual(2);
        expect(page.url()).toContain(world.threadId);
        expect(page.url()).toContain('file=');
        await page.goBack();
        await expect(replyBox(page)).toHaveValue(WORDS);
      } catch (error) {
        const shown = await page.locator('[data-attachment-pane]').first().innerText().catch(() => '(no pane)');
        console.log(`[diag] ${view.name}: ${String(error).split('\n')[0]} loads=${line.loads()} notice=${await failed(page).count()} url=${page.url()} pane=${shown.slice(0, 120).replace(/\s+/g, ' ')} console=${logs.slice(-6).join(' | ')}`);
        throw error;
      } finally {
        await context.close().catch(() => {});
      }
    });
  }
}

test('no reload while the person types; once they stop, it reloads and keeps their words', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  try {
    const line = await dropLine(context, page);
    await openThread(page);
    await writeReply(page, WORDS);
    await tile(page, 'app.ts').click();
    await expect.poll(line.cuts, { timeout: 10_000 }).toBe(1);
    await replyBox(page).focus();
    await replyBox(page).pressSequentially(' Ship it');
    await lineBack(page);
    // Past the window's quiet checks: still the same page, the notice where it was.
    await page.waitForTimeout(3_000);
    expect(line.loads()).toBe(1);
    await expect(failed(page).first()).toBeVisible();
    await replyBox(page).evaluate((box) => (box as HTMLTextAreaElement).blur());
    await expect(VIEWS[1]!.drawn(page)).toBeVisible({ timeout: 30_000 });
    expect(line.loads()).toBe(2);
    await expect(replyBox(page)).toHaveValue(`${WORDS} Ship it`);
  } finally {
    await context.close().catch(() => {});
  }
});

test('a module stuck again after the reload does not reload a second time', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  try {
    const line = await dropLine(context, page, true);
    await openThread(page);
    await tile(page, 'app.ts').click();
    // The reload brings the file back by the address, and the line is cut again on that load.
    await expect.poll(line.cuts, { timeout: 40_000 }).toBe(2);
    expect(line.loads()).toBe(2);
    await lineBack(page);
    await page.waitForTimeout(3_000);
    expect(line.loads()).toBe(2);
    await expect(failed(page).first()).toBeVisible();
    expect(page.url()).toContain(world.threadId);
  } finally {
    await context.close().catch(() => {});
  }
});
