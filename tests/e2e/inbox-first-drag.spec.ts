/**
 * The first drag of the Comment tool counts, however late what draws it is. What regresses: a box drawn right after
 * the press on Comment is lost, in a thread of this computer or of a linked one; the boxes' part asked for only then;
 * a drag that began before the large viewer's picture was here comes to nothing.
 *
 * In Chromium and WebKit.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Browser, type Page } from './inbox-test';
import { base, binary, computer, link, read, stopComputers, type Computer } from './linked-computers';
import { png } from './phone-touch';

const LATE_MS = 600;
let studio: Computer;
let laptop: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(120_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  studio = await computer('Studio', { project: 'atlas', subject: 'Hello', body: 'Ready.' });
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  writeFileSync(join(project, 'orders.png'), png(1200, 800, [90, 120, 200]));
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});
test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');

async function open(browser: Browser, on: Computer, thread: string, file = ''): Promise<{ page: Page; go: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
  const page = await context.newPage();
  return { page, go: async () => void (await page.goto(`${base(on)}/#thread=${thread}${file && `&file=${file}&view=full`}`)) };
}

async function drag(page: Page, selector: string, whileHeld?: () => Promise<void>): Promise<void> {
  const at = (await page.locator(selector).first().boundingBox())!;
  const point = (x: number, y: number) => [at.x + at.width * x, at.y + at.height * y] as const;
  await page.mouse.move(...point(0.4, 0.4));
  await page.mouse.down();
  await page.mouse.move(...point(0.5, 0.5), { steps: 4 });
  await whileHeld?.();
  await page.mouse.move(...point(0.6, 0.6), { steps: 4 });
  await page.mouse.up();
}

for (const linked of [false, true]) {
  test(`${linked ? "a linked computer's thread" : 'an own thread'}: a box drawn before its part is here stands once it comes, and is saved`, async ({ browser }) => {
    const sent = (await claude.send({ project_path: project, subject: 'The orders page', thread: `late-${linked}`, body: 'The page.', attachments: ['orders.png'] })) as { thread_id: string };
    const files = () => read<{ attachments: { id: string }[]; annotations?: { annotation: { text: string; imageRegion?: { box: { x: number; y: number; w: number; h: number } } } }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
    const { page, go } = await open(browser, linked ? studio : laptop, sent.thread_id, (await files()).attachments[0]!.id);
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    let arrived = false;
    await page.route(/imageBoxes[^/]*\.js/, async (route) => {
      await held;
      await route.continue();
      arrived = true;
    });
    await go();
    await expect(page.locator('[data-image-size]').first()).toContainText('×', { timeout: 40_000 });
    await page.locator('[data-image-box]').first().click();
    await drag(page, '[data-image-zoom-stage] .ib-zoomimg');
    expect(arrived, 'the part was late').toBe(false);
    await page.waitForTimeout(LATE_MS);
    release();
    await expect(page.locator('[data-region-pending]')).toBeVisible();
    await page.getByRole('textbox', { name: /^Comment on / }).first().fill('Too close to the date.');
    await page.locator('[data-image-comment-save]').first().click();
    await expect.poll(async () => (await files()).annotations?.map(({ annotation: { text, imageRegion } }) => [text, imageRegion && Math.round(imageRegion.box.w / 60), imageRegion && Math.round(imageRegion.box.h / 40)]), { timeout: 30_000 }).toEqual([['Too close to the date.', 4, 4]]);
    await page.context().close();
  });
}

test("the boxes' part is fetched while idle, before Comment is pressed", async ({ browser }) => {
  const sent = (await claude.send({ project_path: project, subject: 'The orders page', thread: 'idle', body: 'The page.', attachments: ['orders.png'] })) as { thread_id: string };
  const { attachments } = await read<{ attachments: { id: string }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
  const { page, go } = await open(browser, laptop, sent.thread_id, attachments[0]!.id);
  const part = page.waitForResponse(/imageBoxes[^/]*\.js/, { timeout: 15_000 });
  await go();
  expect((await part).ok()).toBe(true);
  await expect(page.locator('[data-image-box]').first()).toHaveAttribute('aria-pressed', 'false');
  await page.context().close();
});

test('the large viewer: a drag that began before the picture was here draws its box', async ({ browser }) => {
  const sent = (await claude.send({ project_path: project, subject: 'The orders page', thread: 'early', body: 'The page.', attachments: ['orders.png'] })) as { thread_id: string };
  const { page, go } = await open(browser, laptop, sent.thread_id);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(/\/attachments\/[^/]+\/image/, async (route) => {
    await held;
    await route.continue();
  });
  await go();
  await page.locator('.ib-att-t[data-attachment-name="orders.png"]').first().click();
  await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
  await drag(page, '[data-lightbox-stage]', async () => {
    release();
    await expect.poll(() => viewer(page).locator('[data-lightbox-image]').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await page.waitForTimeout(200);
  });
  await expect(viewer(page).locator('[data-region-pending]')).toBeVisible();
  await page.context().close();
});
