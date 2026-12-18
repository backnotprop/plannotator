/**
 * Chromium's side of inbox-view-after-drop-webkit.spec.ts: a file's view cut off on its first load by a dropped line
 * comes back by asking for its chunk again once the line is back. What regresses: the window reloads for it (the
 * reload is only for a module WebKit keeps failed, packages/inbox/stuckPart.ts), or the view stays failed.
 */

import { devices, expect, test } from './inbox-test';
import { VIEWS, dropLine, failed, openThread, startWorld, stopWorld, tile } from './view-drop-world';

test.beforeAll(startWorld);
test.afterAll(stopWorld);

for (const view of VIEWS.slice(0, 2)) {
  test(`${view.name} cut off on its first load comes back without a reload`, async ({ browser }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await context.newPage();
    try {
      const line = await dropLine(context, page);
      await openThread(page);
      await tile(page, view.name).click();
      await expect.poll(line.cuts, { timeout: 10_000 }).toBe(1);
      await expect(view.drawn(page)).toBeVisible({ timeout: 30_000 });
      await expect(failed(page)).toHaveCount(0);
      expect(line.loads()).toBe(1);
    } finally {
      await context.close().catch(() => {});
    }
  });
}
