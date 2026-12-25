import { expect, type Locator } from './inbox-test';

/** In an ordinary thread, Stop leads the progress line, right beside its words, including when the person opens the input. */
export async function expectWorkStop(pane: Locator, phone = false) {
  const strip = pane.locator('[data-work-strip]');
  const button = strip.locator('[data-run-stop]');
  await expect(button).toBeVisible({ timeout: 30_000 });
  await expect(button).toHaveAccessibleName('Stop');
  await expect(pane.locator('[data-run-stop]')).toHaveCount(1);
  await expect(pane.locator('.ib-rbox [data-run-stop], .ib-footrow [data-run-stop]')).toHaveCount(0);
  const stop = (await button.boundingBox())!;
  const progress = (await strip.locator('.ib-work-line').boundingBox())!;
  const words = (await strip.locator('.ib-work-current').boundingBox())!;
  expect(stop.x + stop.width).toBeLessThanOrEqual(progress.x + 1);
  expect(words.x - stop.x - stop.width).toBeLessThan(16);
  expect(Math.abs(stop.y + stop.height / 2 - progress.y - progress.height / 2)).toBeLessThan(2);
  if (phone) expect(Math.min(stop.width, stop.height)).toBeGreaterThanOrEqual(44);
  await expect(strip).toBeInViewport({ ratio: 1 });
}
