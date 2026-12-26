/**
 * Nothing in a thread is wider than a phone's screen, so it never slides sideways: every kind of message, with long
 * agent names, addresses and code (thread-width-world.ts), at 390 px in iPhone WebKit against the compiled binary.
 * Was: a message to several agents kept "to … · tagged …" on one line, hundreds of pixels past the screen.
 */
import { join, resolve } from 'node:path';
import { devices, expect, test } from './inbox-test';
import { removeInboxScratch } from './inbox-scratch';
import { openEveryMessage } from './open-every-message';
import { sideways } from './sideways';
import { widthWorld } from './thread-width-world';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));

test('390 px: no part of a thread is wider than the screen', async ({ browser }) => {
  const world = await widthWorld(binary);
  try {
    const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 15'];
    const context = await browser.newContext({ userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: { width: 390, height: 760 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const articles = page.locator('.ib-pbody [data-message-article]');
    await expect(articles.first()).toBeVisible({ timeout: 30_000 });
    await openEveryMessage(page.locator('section.ib-pane'));
    // Pictures, diagrams and code draw when they come on screen.
    for (let i = 0; i < (await articles.count()); i++) {
      await articles.nth(i).scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
    }
    await expect(page.locator('[data-tagged-names]').first()).toBeVisible();
    expect(await sideways(page)).toEqual({ wide: [], slid: 0, page: 0 });
    // A list item's one long word wraps inside its line (it ran past the edge, cut off and out of reach).
    const past = () => page.locator('.ib-pbody [data-rich-list-kind]').evaluateAll((rows) => rows.filter((row) => row.children[1]!.getBoundingClientRect().right > row.getBoundingClientRect().right + 1).map((row) => row.textContent!.slice(0, 60)));
    expect(await page.locator('.ib-pbody [data-rich-list-kind]').count()).toBeGreaterThan(5);
    expect(await past()).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(300);
    expect(await past()).toEqual([]);
    await context.close();
  } finally {
    await world.stop();
    await removeInboxScratch();
  }
});
