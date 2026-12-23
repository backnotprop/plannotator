import type { Page } from './inbox-test';

/** Remember the view, as distinct from closing full screen with Escape or ×. */
export async function chooseSideBySide(page: Page) {
  await page.locator('[data-attachment-pane] [data-full-view-more]').click();
  await page.getByRole('menuitem', { name: 'Side by side', exact: true }).click();
}
