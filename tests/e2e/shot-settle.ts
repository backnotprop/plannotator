import type { Page } from '@playwright/test';

/**
 * What a fixed pause before a screenshot stood for: the page restyled after a change of scheme or size, and the CSS
 * transitions that change started at their end. Two frames (three after a change of scheme, which the page hears a
 * frame later), so a transition the change starts has begun; then each running transition is finished (the picture
 * shows where it ends) and one more frame is drawn. Keyframe animations, a spinner or an entrance, are the page's own
 * state and are left as they are.
 */
export async function transitionsDone(page: Page, frames = 2): Promise<void> {
  await page.evaluate(async (count) => {
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    for (let i = 0; i < count; i++) await frame();
    for (const a of document.getAnimations()) if (a instanceof CSSTransition && a.playState === 'running') a.finish();
    await frame();
  }, frames);
}

/** After `emulateMedia`: the page has heard the new scheme and restyled, and its crossfade is at its end. */
export const schemeShown = (page: Page) => transitionsDone(page, 3);
