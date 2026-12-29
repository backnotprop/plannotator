/** Opens every message of the thread in `pane` by hand, without the bar's Expand all: each fold, then each folded line. */
import type { Locator } from '@playwright/test';

export async function openEveryMessage(pane: Locator): Promise<void> {
  await pane.locator('[data-message-article]').first().waitFor(); // Before the thread is drawn nothing looks folded.
  for (let left = 100; left > 0; left -= 1) {
    const all = pane.locator('[data-middle-fold] [data-fold-all]');
    const step = pane.locator('[data-middle-fold] [data-fold-step]');
    if ((await all.count()) > 0) await all.first().click();
    else if ((await step.count()) > 0) await step.first().click();
    else break;
  }
  for (let left = 1000; left > 0; left -= 1) {
    const line = pane.locator('[data-message-article][data-folded] [data-fold-head]');
    if ((await line.count()) === 0) break;
    await line.first().click();
  }
}
