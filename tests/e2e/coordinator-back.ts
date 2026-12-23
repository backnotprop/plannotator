import { expect, type Page } from './inbox-test';

/**
 * Sample the actual history traversal, including the frames before the destination exists. `sameTask`: from the end, the scroll is
 * set in the task that leaves, so its scroll event has not come when the chat hides (a phone under load).
 */
export async function backToCoordinator(page: Page, worker?: string, sameTask = false) {
  const body = page.locator('[data-co-chat] .ib-pbody');
  await expect(body).toBeVisible();
  const phone = await page.locator('[data-co-phone-toggle]').isVisible();
  if (!phone) await expect(page.locator('.ib-co-dock')).toBeVisible();
  const destination = page.url();
  const previous = await body.elementHandle();
  const scroll = await body.evaluate(async (el, leave) => {
    if (leave) {
      el.scrollTop = el.scrollHeight;
      await new Promise((settled) => requestAnimationFrame(() => requestAnimationFrame(settled)));
    }
    el.scrollTop = Math.min(80, el.scrollHeight - el.clientHeight);
    if (leave) location.hash = leave;
    return el.scrollTop;
  }, sameTask ? (worker ? `thread=${worker}` : 'artifacts') : null);
  if (sameTask) {
    if (worker) await expect(page.locator(`section.ib-pane[data-thread-id="${worker}"]`)).toBeVisible();
    else await expect(page.locator('[data-artifacts-wall]')).toBeVisible();
    await expect(body).toBeHidden();
  } else if (worker) {
    await page.evaluate((id) => { location.hash = 'thread=' + id; }, worker);
    await expect(page.locator(`section.ib-pane[data-thread-id="${worker}"]`)).toBeVisible();
    await expect(body).toBeHidden();
  } else {
    if (phone) await page.evaluate(() => { location.hash = 'artifacts'; });
    else await page.locator('[data-artifacts-nav]').click();
    await expect(page.locator('[data-artifacts-wall]')).toBeVisible();
  }

  const samples = await page.evaluate(({ worker, phone }) => new Promise<string[]>((resolve) => {
    const frames: string[] = [];
    const visible = (selector: string) => document.querySelector(selector)?.checkVisibility({ visibilityProperty: true });
    let ready = 0;
    const sample = () => {
      const wall = visible('[data-artifacts-wall]');
      const chat = visible('[data-co-chat] .ib-pbody') && visible('.ib-co-head') && (phone || visible('.ib-co-dock'));
      const leaving = worker ? visible(`section.ib-pane[data-thread-id="${worker}"]`) : wall;
      const list = visible('.ib-listcol') || visible('[data-thread-wait], [data-thread-panel-empty]');
      frames.push(leaving && !chat ? 'source' : list ? 'list/panel' : chat ? 'coordinator' : 'gap');
      ready = chat ? ready + 1 : 0;
      if (ready === 3 || frames.length === 240) resolve(frames);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    history.back();
  }), { worker, phone });
  await expect(page).toHaveURL(destination);
  expect(samples.filter((state, i) => state !== samples[i - 1])).toEqual(
    samples[0] === 'source' ? ['source', 'coordinator'] : ['coordinator'],
  );
  expect(await body.evaluate((current, old) => current === old, previous)).toBe(true);
  await previous.dispose();
  expect(await body.evaluate((el) => el.scrollTop)).toBeCloseTo(scroll, 0);
}

/** A second Back can arrive before the wall reads finish. A modal belongs to its route. */
export async function backThroughWall(page: Page, worker: string) {
  const destination = page.url();
  await page.locator('[data-artifacts-nav]').click();
  await expect(page.locator('[data-artifacts-wall]')).toBeVisible();
  await page.evaluate((id) => { location.hash = 'thread=' + id; }, worker);
  const pane = page.locator(`section.ib-pane[data-thread-id="${worker}"]`);
  await expect(pane).toBeVisible();
  await page.evaluate(() => {
    window.addEventListener('popstate', () => history.back(), { once: true });
    history.back();
  });
  await expect(page).toHaveURL(destination);
  await expect(page.locator('[data-co-chat] .ib-pbody')).toBeVisible();
  await expect(page.locator('[data-artifacts-wall]')).toHaveCount(0);

  await page.evaluate((id) => { location.hash = 'thread=' + id; }, worker);
  await expect(pane).toBeVisible();
  await page.locator('[data-coordinator-nav]').first().click();
  await expect(page.locator('[data-co-chat] .ib-pbody')).toBeVisible();
  await page.goBack();
  await expect(pane).toBeVisible();
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  const button = pane.locator('button:visible:enabled').first();
  await button.focus();
  await expect(button).toBeFocused();
  await page.goForward();
  await expect(page.locator('[data-co-chat] .ib-pbody')).toBeVisible();
  await expect(page.locator('dialog:modal')).toHaveCount(0);
}

/** Hold the read itself, so even a fast machine draws the pending history entry. */
export async function coldCoordinator(page: Page, chat: string, message: string) {
  const wall = page.locator('[data-artifacts-wall]');
  await page.locator('[data-artifacts-nav]').click();
  await expect(wall).toBeVisible();
  await page.reload();
  await expect(wall).toBeVisible();
  // These two holds are the last actions on this page. Leave interception
  // enabled until the context closes. Removing the last route while its
  // handler resumes can make Chromium continue the request twice.
  const path = `**/threads/${chat}`;
  let release = () => {};
  const reading = new Promise<void>((resolve) => { release = resolve; });
  await page.route(path, async (route) => {
    await reading;
    // Forward retires the unfinished open. Playwright can already have
    // finished that request by the time the hold is released.
    await route.continue().catch((error: unknown) => {
      if (!(error instanceof Error && error.message.includes('Route is already handled'))) throw error;
    });
  });
  try {
    await page.goBack();
    await expect(page.locator('[data-co-opening]')).toBeVisible();
    await expect(page.locator('.ib-listcol, [data-thread-wait]')).toHaveCount(0);
    await page.goForward();
    await expect(wall).toBeVisible();
    await expect(page.locator('[data-co-opening], [data-thread-wait]')).toHaveCount(0);
  } finally {
    release();
  }
  await page.goBack();
  await expect(page.locator('[data-co-chat]')).toBeVisible();

  // The thread can land and consume &msg before the coordinator index arrives.
  const target = new URL(page.url());
  target.hash = `thread=${chat}&msg=${message}`;
  await page.goto('about:blank');
  const index = /\/api\/inbox\/coordinators(\?|$)/;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(index, async (route) => {
    await pending;
    await route.continue();
  });
  const article = page.locator(`[data-message-article="${message}"]`);
  try {
    await page.goto(target.href);
    await expect(article).toBeFocused({ timeout: 30_000 });
  } finally {
    release();
  }
  await expect(page.locator('[data-co-chat] .ib-co-head')).toBeVisible();
  await expect(article).toBeFocused();
  await expect(article).toBeInViewport();
}
