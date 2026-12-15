import { expect, type Page } from './inbox-test';

/** Sample the actual history traversal, including the frames before the destination exists. */
export async function backToCoordinator(page: Page, worker?: string) {
  const body = page.locator('[data-co-chat] .ib-pbody');
  await expect(body).toBeVisible();
  await expect(page.locator('.ib-co-dock')).toBeVisible();
  const previous = await body.elementHandle();
  const scroll = await body.evaluate((el) => (el.scrollTop = Math.min(80, el.scrollHeight - el.clientHeight)));
  if (worker) {
    await page.evaluate((id) => { location.hash = 'thread=' + id; }, worker);
    await expect(page.locator(`section.ib-pane[data-thread-id="${worker}"]`)).toBeVisible();
    await expect(body).toBeHidden();
  } else {
    await page.locator('[data-artifacts-nav]').click();
    await expect(page.locator('[data-artifacts-wall]')).toBeVisible();
  }

  const samples = await page.evaluate((worker) => new Promise<string[]>((resolve) => {
    const frames: string[] = [];
    const visible = (selector: string) => document.querySelector(selector)?.checkVisibility({ visibilityProperty: true });
    let ready = 0;
    const sample = () => {
      const wall = visible('[data-artifacts-wall]');
      const chat = visible('[data-co-chat] .ib-pbody') && visible('.ib-co-dock');
      const leaving = worker ? visible(`section.ib-pane[data-thread-id="${worker}"]`) : wall;
      const list = visible('.ib-listcol') || visible('[data-thread-wait], [data-thread-panel-empty]');
      frames.push(leaving && !chat ? 'source' : list ? 'list/panel' : chat ? 'coordinator' : 'gap');
      ready = chat ? ready + 1 : 0;
      if (ready === 3 || frames.length === 240) resolve(frames);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    history.back();
  }), worker);
  expect(samples.filter((state, i) => state !== samples[i - 1])).toEqual(
    samples[0] === 'source' ? ['source', 'coordinator'] : ['coordinator'],
  );
  expect(await body.evaluate((current, old) => current === old, previous)).toBe(true);
  await previous.dispose();
  expect(await body.evaluate((el) => el.scrollTop)).toBeCloseTo(scroll, 0);
}
