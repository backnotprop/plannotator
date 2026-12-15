import { expect, type Page } from './inbox-test';

/** Sample the actual history traversal, including the frames before the destination exists. */
export async function backFromArtifacts(page: Page) {
  const body = page.locator('[data-co-chat] .ib-pbody');
  await expect(body).toBeVisible();
  await expect(page.locator('.ib-co-dock')).toBeVisible();
  const previous = await body.elementHandle();
  const scroll = await body.evaluate((el) => (el.scrollTop = Math.min(80, el.scrollHeight - el.clientHeight)));
  await page.locator('[data-artifacts-nav]').click();
  await expect(page.locator('[data-artifacts-wall]')).toBeVisible();

  const samples = await page.evaluate(() => new Promise<string[]>((resolve) => {
    const frames: string[] = [];
    const visible = (selector: string) => document.querySelector(selector)?.checkVisibility({ visibilityProperty: true });
    let ready = 0;
    const sample = () => {
      const wall = visible('[data-artifacts-wall]');
      const chat = visible('[data-co-chat] .ib-pbody') && visible('.ib-co-dock');
      const list = visible('.ib-listcol') || visible('[data-thread-wait], [data-thread-panel-empty]');
      frames.push(list ? 'list/panel' : wall ? 'artifacts' : chat ? 'coordinator' : 'gap');
      ready = chat ? ready + 1 : 0;
      if (ready === 3 || frames.length === 240) resolve(frames);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    history.back();
  }));
  expect(samples.filter((state, i) => state !== samples[i - 1])).toEqual(
    samples[0] === 'artifacts' ? ['artifacts', 'coordinator'] : ['coordinator'],
  );
  expect(await body.evaluate((current, old) => current === old, previous)).toBe(true);
  await previous.dispose();
  expect(await body.evaluate((el) => el.scrollTop)).toBeCloseTo(scroll, 0);
}
