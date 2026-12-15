import { expect, type Page } from './inbox-test';

/** Sample the actual history traversal, including the frames before the destination exists. */
export async function backToCoordinator(page: Page, worker?: string) {
  const body = page.locator('[data-co-chat] .ib-pbody');
  await expect(body).toBeVisible();
  const phone = await page.locator('[data-co-phone-toggle]').isVisible();
  if (!phone) await expect(page.locator('.ib-co-dock')).toBeVisible();
  const destination = page.url();
  const previous = await body.elementHandle();
  const scroll = await body.evaluate((el) => (el.scrollTop = Math.min(80, el.scrollHeight - el.clientHeight)));
  if (worker) {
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
  await page.locator('.ib-co-recap').first().click();
  await expect(page.locator('dialog[data-dialog="coordinator-recap"]')).toBeVisible();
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
