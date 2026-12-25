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
import { openInFileViewer } from './option-viewer';
import { VIEWS, dropLine, failed, lineBack, openThread, replyBox, startWorld, stopWorld, tile, world, writeReply } from './view-drop-world';

const RUNS = Number(process.env.VIEW_DROP_RUNS ?? 1);
const WORDS = 'The totals look right to me.';

// An Inbox of its own for each test, as on a first visit: with one shared by the repeats, the second found the first's
// thread and draft, its line was cut while the reply box opened, before the view was asked for, and it never got there.
test.beforeEach(startWorld);
test.afterEach(stopWorld);

for (const view of VIEWS) {
  for (let run = 1; run <= RUNS; run++) {
    test(`${view.name} cut off on its first load comes back by itself, with the thread, the file and the draft (${run})`, async ({ browser }) => {
      test.setTimeout(90_000);
      const context = await browser.newContext({ ...devices['iPhone 13'] });
      const page = await context.newPage();
      const logs: string[] = [];
      const steps: string[] = [];
      const t0 = Date.now();
      page.on('console', (message) => logs.push(message.text().slice(0, 200)));
      page.on('framenavigated', (frame) => frame === page.mainFrame() && steps.push(`nav@${Date.now() - t0} ${frame.url().replace(world.url, '')}`));
      const line = await dropLine(context, page);
      const step = (name: string) => steps.push(`${name}@${Date.now() - t0} loads=${line.loads()} cuts=${line.cuts()}`);
      try {
        step('open');
        await openThread(page);
        step('reply');
        await writeReply(page, WORDS);
        step('tile');
        await tile(page, view.name).click({ timeout: 15_000 });
        if (view.name === 'clip.webm') await openInFileViewer(page);
        await expect.poll(line.cuts, { timeout: 10_000 }).toBe(1);
        step('cut');
        // Once the line is back, with no further press.
        await expect(view.drawn(page)).toBeVisible({ timeout: 30_000 });
        step('drawn');
        await expect(failed(page)).toHaveCount(0);
        expect(line.loads()).toBeLessThanOrEqual(2);
        expect(page.url()).toContain(world.threadId);
        expect(page.url()).toContain('file=');
        step('back');
        await page.goBack({ timeout: 15_000 });
        step('backed');
        await expect(replyBox(page)).toHaveValue(WORDS);
        console.log(`[ok] ${view.name}: steps=${steps.join(' ; ')}`);
      } catch (error) {
        step('caught');
        const shown = await page.locator('[data-attachment-pane]').first().innerText({ timeout: 2_000 }).catch(() => '(no pane)');
        const notices = await failed(page).count().catch(() => -1);
        console.log(`[diag] ${view.name}: ${String(error).split('\n')[0]} notice=${notices} url=${page.url().replace(world.url, '')} steps=${steps.join(' ; ')} pane=${shown.slice(0, 120).replace(/\s+/g, ' ')} console=${logs.slice(-8).join(' | ')}`);
        throw error;
      } finally {
        await context.close().catch(() => {});
      }
    });
  }
}

test('the large viewer cut off comes back by itself, with the thread and the draft', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  try {
    const line = await dropLine(context, page, false, /^ImageLightbox-/);
    await openThread(page);
    await writeReply(page, WORDS);
    await tile(page, 'clip.webm').click();
    await expect.poll(line.loads, { timeout: 40_000 }).toBe(2);
    await tile(page, 'clip.webm').click();
    await expect(page.locator('[data-image-lightbox]')).toBeVisible({ timeout: 20_000 });
    await page.locator('[data-lightbox-close]').click();
    await expect(replyBox(page)).toHaveValue(WORDS);
  } finally {
    await context.close().catch(() => {});
  }
});

test('a film whose player was cut off says so in the large viewer, and Reload brings it', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  try {
    const line = await dropLine(context, page, false, /^film-/);
    await openThread(page);
    await writeReply(page, WORDS);
    await tile(page, 'clip.webm').click();
    await expect(page.locator('[data-image-lightbox]').locator('[data-lazy-load-failed]')).toBeVisible({ timeout: 20_000 });
    expect(line.cuts()).toBe(1);
    await page.waitForTimeout(4_000);
    await page.locator('[data-lazy-load-failed] button').click();
    await tile(page, 'clip.webm').click();
    await expect(page.locator('[data-image-lightbox] video, [data-image-lightbox] [data-lightbox-failed]').first()).toBeAttached({ timeout: 20_000 });
    await expect(failed(page)).toHaveCount(0);
  } finally {
    await context.close().catch(() => {});
  }
});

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
