import type { Page } from '@playwright/test';

/**
 * Waits for what a fixed pause before a screenshot stood for: the page restyled after a change of scheme or size, and
 * the transitions that change started run to their end. Two frames first, so a transition the change starts has
 * begun; then until no CSS transition is running in the page (keyframe animations, a spinner or an entrance, are the
 * page's own state and are left as they are).
 */
export async function transitionsDone(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.waitForFunction(() => document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState !== 'running'), undefined, { timeout: 5_000 });
}

/** The Inbox has taken `scheme` from the emulated media (its `light` class on the root), and its crossfade is over. */
export async function schemeShown(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.waitForFunction((dark) => document.documentElement.classList.contains('light') !== dark, scheme === 'dark', { timeout: 5_000 });
  await transitionsDone(page);
}
