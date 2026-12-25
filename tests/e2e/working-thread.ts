import { expect, type Page } from './inbox-test';

/** An ordinary thread's agent at work: the Inbox knows, the foot says nothing of it. */
export async function expectWorking(page: Page) {
  const pane = page.locator('section.ib-pane:not([data-co-chat])');
  await expect(pane.locator('[data-run="working"]')).toBeAttached({ timeout: 30_000 });
  await expect(pane.locator('.ib-work-line, [data-work-strip], [data-run-stop]')).toHaveCount(0);
  await expect(pane.locator('[data-reply-button]')).toBeVisible();
}

/** Its thread's ⋯, open: the one place with Stop. */
export async function openStop(page: Page) {
  await page.locator('section.ib-pane [data-thread-more]').click();
  const stop = page.locator('[data-thread-menu] [data-launch-item="stop"]');
  await expect(stop).toBeVisible();
  return stop;
}
