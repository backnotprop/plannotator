/**
 * A comment on a stretch of a film goes with the frame of its start and of its end, also when it is saved the moment
 * the drag ends, and the film stays the person's: played after the save, it is never moved. In the viewer's list a film
 * shows a picture of itself where one is drawn already, else its type. What regresses: an agent told "no frame of its end could be read"; a film
 * that jumps back while it plays; broken pictures in the list.
 *
 * In Chromium and WebKit. FILM_SHOTS: where to keep pictures.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Browser, type Page } from './inbox-test';
import { base, binary, computer, read, stopComputers, type Computer } from './linked-computers';
import { png } from './phone-touch';

const shots = process.env.FILM_SHOTS;
let laptop: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(240_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  for (const name of ['walkthrough.mp4', 'checkout.mp4']) copyFileSync(resolve(__dirname, '../../packages/inbox/tour/content/film-clip.mp4'), join(project, name));
  writeFileSync(join(project, 'orders.png'), png(1200, 800, [90, 120, 200]));
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
  if (shots) mkdirSync(shots, { recursive: true });
});
test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');
const words = (page: Page) => page.locator('[data-comment-popover] textarea');
const clock = (page: Page) => viewer(page).locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

async function open(browser: Browser, thread: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(laptop) }]);
  const page = await context.newPage();
  await page.goto(`${base(laptop)}/#thread=${thread}`);
  return page;
}

/** The stretch from 10% to 75% of the film, drawn on its line. */
async function draw(page: Page): Promise<void> {
  const line = (await viewer(page).locator('[data-film-scrub]').first().boundingBox())!;
  const y = line.y + line.height * 0.7;
  await page.keyboard.down('Shift');
  await page.mouse.move(line.x + line.width * 0.1, y);
  await page.mouse.down();
  await page.mouse.move(line.x + line.width * 0.75, y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
}

/** The film's own pictures at `times`, small. */
const own = (page: Page, times: number[]) =>
  viewer(page).locator('video').evaluate(async (film: HTMLVideoElement, times) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 96, height: 54 });
    const context = canvas.getContext('2d')!;
    const out: number[][] = [];
    for (const time of times) {
      film.currentTime = time;
      do await new Promise((done) => setTimeout(done, 400));
      while (film.seeking);
      context.drawImage(film, 0, 0, 96, 54);
      out.push([...context.getImageData(0, 0, 96, 54).data]);
    }
    return out;
  }, times);

/** How far each kept frame is from each of `others`, 0 to 255. */
const apart = (page: Page, frames: string[], others: number[][]) =>
  page.evaluate(({ frames, others }) => Promise.all(frames.map(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const context = Object.assign(document.createElement('canvas'), { width: 96, height: 54 }).getContext('2d')!;
    context.drawImage(image, 0, 0, 96, 54);
    const frame = context.getImageData(0, 0, 96, 54).data;
    return others.map((other) => frame.reduce((sum, value, i) => sum + Math.abs(value - other[i]!), 0) / frame.length);
  })), { frames, others });

for (const quick of [false, true]) {
  test(`a stretch goes with both its frames, ${quick ? 'saved the moment the drag ends' : 'and the film played after the save is never moved'}`, async ({ browser }) => {
    const sent = (await claude.send({ project_path: project, subject: 'The clip', thread: `range-${quick}`, body: 'Look.', attachments: ['walkthrough.mp4'] })) as { thread_id: string };
    const page = await open(browser, sent.thread_id);
    await page.locator('.ib-att-t[data-attachment-name="walkthrough.mp4"]').first().click();
    await expect.poll(() => viewer(page).locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
    const ends = await own(page, [1.2, 9]);
    await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
    await page.waitForTimeout(600);
    await draw(page);
    await expect(words(page)).toBeVisible();
    if (!quick) await page.waitForTimeout(1200);
    await words(page).fill('Hold this part longer.');
    await words(page).press('ControlOrMeta+Enter');
    if (!quick) {
      await expect(words(page)).toHaveCount(0);
      await viewer(page).locator('[data-film-play]').click();
      const at = [await clock(page)];
      for (let i = 0; i < 50; i++) {
        await page.waitForTimeout(100);
        at.push(await clock(page));
      }
      expect(at[0], `${at}`).toBeLessThan(2.5);
      expect(at.at(-1)!, `${at}`).toBeGreaterThan(4);
      for (let i = 1; i < at.length; i++) expect(Math.abs(at[i]! - at[i - 1]! - 0.1), `${at}`).toBeLessThan(0.9);
    }
    const kept = async () => (await read<{ annotations?: { annotation: { images?: { path: string }[] } }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`)).annotations?.[0]?.annotation.images?.map((one) => one.path) ?? [];
    await expect.poll(async () => (await kept()).length, { timeout: 30_000 }).toBe(2);
    const frames = (await kept()).map((path) => `data:image/jpeg;base64,${readFileSync(path).toString('base64')}`);
    const [start, end] = (await apart(page, frames, ends)) as [[number, number], [number, number]];
    expect(start[0], 'the first is the start').toBeLessThan(start[1] / 3);
    expect(end[1], 'the second is the end').toBeLessThan(end[0] / 3);

    for (let i = 0; i < 4 && (await viewer(page).count()); i++) await page.keyboard.press('Escape');
    await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Send' }).first().click();
    const body = (await claude.nextReply(sent.thread_id, 40)).body as string;
    expect(body).toMatch(/From 0:01 to 0:0[89] \([^)]*\)\n/);
    expect(body).not.toContain('could be read');
    await page.context().close();
  });
}

for (const wrote of [true, false]) {
  test(`Send pressed while the film's frames are still being kept waits for the comment, ${wrote ? 'with words in the box' : 'with none'}`, async ({ browser }) => {
    const sent = (await claude.send({ project_path: project, subject: 'The clip', thread: `early-${wrote}`, body: 'Look.', attachments: ['walkthrough.mp4'] })) as { thread_id: string };
    const page = await open(browser, sent.thread_id);
    let held = 0;
    await page.route('**/markups**', async (route) => {
      held++;
      await new Promise((done) => setTimeout(done, 3_000));
      await route.continue();
    });
    const box = page.locator('section.ib-pane .ib-pfoot');
    if (wrote) {
      await box.getByRole('button', { name: 'Reply', exact: true }).first().click();
      await page.keyboard.type('Two things.');
    }
    await page.locator('.ib-att-t[data-attachment-name="walkthrough.mp4"]').first().click();
    await expect.poll(() => viewer(page).locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
    await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
    await page.waitForTimeout(600);
    await draw(page);
    await words(page).fill('Hold this part longer.');
    await words(page).press('ControlOrMeta+Enter');
    await expect(words(page)).toHaveCount(0);
    for (let i = 0; i < 4 && (await viewer(page).count()); i++) await page.keyboard.press('Escape');
    await box.getByRole('button', { name: 'Send' }).first().click();
    const body = (await claude.nextReply(sent.thread_id, 40)).body as string;
    expect(held, 'the frames were held').toBeGreaterThan(0);
    expect(body).toContain('Hold this part longer.');
    if (wrote) expect(body).toContain('Two things.');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.context().close();
  });
}

for (const lost of [1, 2]) {
  test(`a stretch goes with ${lost === 1 ? 'the frame that could be kept' : 'its words when no frame could be kept'}, and the viewer says so`, async ({ browser }) => {
    const sent = (await claude.send({ project_path: project, subject: 'The clip', thread: `lost-${lost}`, body: 'Look.', attachments: ['walkthrough.mp4'] })) as { thread_id: string };
    const page = await open(browser, sent.thread_id);
    let asked = 0;
    await page.route('**/markups**', (route) => (++asked <= lost ? route.abort() : route.continue()));
    await page.locator('.ib-att-t[data-attachment-name="walkthrough.mp4"]').first().click();
    await expect.poll(() => viewer(page).locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
    await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
    await page.waitForTimeout(600);
    await draw(page);
    await words(page).fill('Hold this part longer.');
    await words(page).press('ControlOrMeta+Enter');
    await expect(viewer(page).locator('[data-picture-comment-line]')).toContainText('The frame was not kept');
    if (shots) await page.screenshot({ path: join(shots, `lost-${lost}.png`) });
    const { annotations } = await read<{ annotations?: { annotation: { text: string; images?: unknown[] } }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
    expect(annotations?.map(({ annotation }) => [annotation.text, annotation.images?.length ?? 0])).toEqual([['Hold this part longer.', 2 - lost]]);
    await page.context().close();
  });
}

test('the list shows a film by its type, and by its picture once there is one', async ({ browser, browserName }) => {
  const attached = (await claude.send({ project_path: project, subject: 'The orders page', thread: 'list', body: 'The films and the page.', attachments: ['walkthrough.mp4', 'checkout.mp4', 'orders.png'] })) as { thread_id: string };
  const cells = (page: Page) => viewer(page).locator('[data-peek-item]').evaluateAll((all) => all.map((cell) => {
    const image = cell.querySelector('img');
    return image ? (image.complete && image.naturalWidth > 0 ? 'picture' : 'broken') : cell.querySelector('.font-mono')?.textContent;
  }));

  const page = await open(browser, attached.thread_id);
  await page.locator('.ib-att-t[data-attachment-name="orders.png"]').first().click();
  const list = viewer(page).locator('[data-peek-opener]');
  await list.click();
  await expect.poll(() => cells(page)).toEqual(['MP4', 'MP4', 'picture']);
  await viewer(page).locator('[data-peek-item]').first().click();
  await expect.poll(() => viewer(page).locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  await list.click();
  await expect.poll(() => cells(page)).toEqual(['picture', 'MP4', 'picture']);
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: join(shots, `list-${browserName}.png`) });
  await page.context().close();
});
