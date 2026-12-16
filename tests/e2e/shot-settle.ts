import type { Page } from '@playwright/test';

/**
 * What a fixed pause before a screenshot stood for: the page restyled after a change of scheme or size, and the CSS
 * transitions that change started at their end. Two frames, so a transition the change starts has begun; then each
 * running transition is finished (the picture shows where it ends) and one more frame is drawn. Keyframe animations,
 * a spinner or an entrance, are the page's own state and are left as they are.
 */
export async function transitionsDone(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    await frame();
    await frame();
    for (const a of document.getAnimations()) if (a instanceof CSSTransition && a.playState === 'running') a.finish();
    await frame();
  });
}

/** The Inbox has taken `scheme` from the emulated media (its `light` class on the root), and its crossfade is over. */
export async function schemeShown(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.waitForFunction((dark) => document.documentElement.classList.contains('light') !== dark, scheme === 'dark', { timeout: 5_000 });
  await transitionsDone(page);
}
