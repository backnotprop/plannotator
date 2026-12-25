/**
 * The large viewer under a finger and the keyboard. What regresses: a phone with no way from a film to the next picture
 * but the list; the finger that scrubs the film's line or marks an area stepping away; Page Down dead on a tall
 * picture until it is pressed; Tab going to the page behind; a Comment tool that does nothing on a film that can't
 * play; a saved comment gone from sight because the file changed meanwhile.
 *
 * In Chromium and WebKit. HANDS_SHOTS: where to keep pictures.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Browser, type Page } from './inbox-test';
import { base, binary, computer, stopComputers, type Computer } from './linked-computers';
import { finger, png } from './phone-touch';

const shots = process.env.HANDS_SHOTS;
const FILES = ['walkthrough.mp4', 'orders.png', 'broken.mp4', 'page.png'];
let laptop: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(180_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  copyFileSync(resolve(__dirname, '../../packages/inbox/tour/content/film-clip.mp4'), join(project, 'walkthrough.mp4'));
  // A film by its first bytes, and nothing to play.
  const broken = Buffer.alloc(4000);
  broken.writeUInt32BE(24, 0);
  broken.write('ftypisom', 4, 'latin1');
  broken.write('isommp42', 16, 'latin1');
  writeFileSync(join(project, 'broken.mp4'), broken);
  writeFileSync(join(project, 'orders.png'), png(1200, 800, [90, 120, 200]));
  writeFileSync(join(project, 'page.png'), png(1440, 5200, [120, 150, 110]));
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
  if (shots) mkdirSync(shots, { recursive: true });
});
test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');
const words = (page: Page) => page.locator('[data-comment-popover] textarea');
const count = (page: Page) => viewer(page).locator('[data-lightbox-count]');
const comment = (page: Page) => viewer(page).getByRole('button', { name: 'Comment', exact: true });

async function open(browser: Browser, thread: string, name: string, phone = false): Promise<{ page: Page; message: string }> {
  const sent = (await claude.send({ project_path: project, subject: 'The orders page', thread, body: 'The film and the pages.', attachments: FILES })) as { thread_id: string; message_id: string };
  const context = await browser.newContext({
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1900, height: 1000 } }),
  });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(laptop) }]);
  const page = await context.newPage();
  await page.goto(`${base(laptop)}/#thread=${sent.thread_id}`);
  await page.locator(`.ib-att-t[data-attachment-name="${name}"]`).first().click();
  await expect(viewer(page)).toBeVisible();
  return { page, message: sent.message_id };
}

const playable = (page: Page) => expect.poll(() => viewer(page).locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);

test('a phone: a swipe on the film steps, a finger on its line or with the Comment tool on does not, a drag down closes', async ({ browser, browserName }) => {
  const { page } = await open(browser, 'swipe', 'walkthrough.mp4', true);
  await playable(page);
  const hand = await finger(page, browserName as 'chromium' | 'webkit');
  const swipe = async (x: number, y: number, dx: number, dy: number) => {
    await hand.down(x, y, dx, dy);
    await hand.up();
    await page.waitForTimeout(500);
  };
  const film = (await viewer(page).locator('video').boundingBox())!;
  const middle = { x: film.x + film.width / 2, y: film.y + film.height / 2 };

  const line = (await viewer(page).locator('[data-film-rail]').boundingBox())!;
  await swipe(line.x + line.width * 0.8, line.y + line.height / 2, -line.width * 0.7, 0);
  await expect(count(page)).toHaveText('1 of 4');

  if (browserName === 'chromium') {
    await comment(page).click();
    await page.waitForTimeout(400);
    const now = (await viewer(page).locator('video').boundingBox())!;
    await swipe(now.x + now.width * 0.8, now.y + now.height * 0.3, -now.width * 0.6, now.height * 0.3);
    await expect(words(page)).toBeVisible();
    await expect(count(page)).toHaveText('1 of 4');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }

  await swipe(middle.x + 120, middle.y, -240, 0);
  await expect(count(page)).toHaveText('2 of 4');
  await expect(viewer(page).locator('[data-lightbox-image]').first()).toBeVisible();
  await swipe(middle.x - 120, middle.y, 240, 0);
  await expect(count(page)).toHaveText('1 of 4');
  await playable(page);
  await swipe(middle.x, middle.y, 0, 260);
  await expect(viewer(page)).toHaveCount(0);
  await page.context().close();
});

test('Page Down reads a tall picture before it was pressed, and Tab goes round the viewer', async ({ browser }) => {
  const { page } = await open(browser, 'keys', 'page.png');
  const image = viewer(page).locator('[data-lightbox-image]').first();
  const top = async () => (await image.boundingBox())?.y ?? 0;
  await expect.poll(async () => (await image.boundingBox())?.height ?? 0).toBeGreaterThan(2000);
  let from = 0;
  await expect.poll(async () => {
    const now = await top();
    const still = now > 50 && now === from;
    from = now;
    return still;
  }).toBe(true);
  await page.keyboard.press('PageDown');
  await expect.poll(top).toBeLessThan(from - 500);
  await page.keyboard.press('Home');
  await expect.poll(top).toBeCloseTo(from, 0);

  const round = async (key: string) => {
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press(key);
      const on = await page.evaluate(() => {
        const at = document.activeElement!;
        const place = at.closest('[data-comment-popover]') ? 'box' : at.closest('[data-image-lightbox]') ? 'viewer' : 'behind';
        return `${place}: ${at.getAttribute('aria-label') ?? at.textContent?.trim() ?? at.tagName}`;
      });
      expect(on).not.toContain('behind');
      seen.add(on);
    }
    return [...seen];
  };
  expect(await round('Tab')).toContain('viewer: Close');
  expect(await round('Shift+Tab')).toContain('viewer: Close');

  await comment(page).click();
  await page.mouse.click(900, 500);
  await words(page).fill('This one is late.');
  const both = await round('Tab');
  expect(both).toContain('viewer: Close');
  expect(both.some((one) => one.startsWith('box: '))).toBe(true);
  await expect(words(page)).toHaveValue('This one is late.');
  await page.context().close();
});

test("a film that can't play has no Comment tool; the picture beside it has", async ({ browser, browserName }) => {
  const { page } = await open(browser, 'broken', 'broken.mp4');
  await expect(viewer(page).locator('[data-video-unplayable]')).toBeVisible();
  await expect(comment(page)).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, `cant-play-${browserName}.png`) });
  await page.keyboard.press(']');
  await expect(count(page)).toHaveText('4 of 4');
  await expect(comment(page)).toBeVisible();
  await page.context().close();
});

test('the file changes while a comment is written: once saved, the picture it is on stays, with its pin', async ({ browser }) => {
  const { page, message } = await open(browser, 'newer', 'orders.png');
  const image = viewer(page).locator('[data-lightbox-image]').first();
  // The small one stands in until the whole picture is here.
  await expect(image).toHaveAttribute('src', /^(?!.*[?&]w=)/);
  const src = await image.getAttribute('src');
  const tile = page.locator('.ib-att-t[data-attachment-name="orders.png"] img').first();
  const small = await tile.getAttribute('src');
  await comment(page).click();
  const at = (await image.boundingBox())!;
  await page.mouse.click(at.x + at.width / 3, at.y + at.height / 2);
  await words(page).fill('Move this up.');

  writeFileSync(join(project, 'orders.png'), png(1200, 800, [220, 90, 60]));
  await claude.send({ project_path: project, reply_to: message, body: 'I changed the page.' });
  await expect.poll(() => tile.getAttribute('src'), { timeout: 40_000 }).not.toBe(small);
  expect(await image.getAttribute('src')).toBe(src);
  await words(page).press('ControlOrMeta+Enter');
  await expect(words(page)).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(await image.getAttribute('src')).toBe(src);
  await expect(viewer(page).locator('[data-region-box]')).toHaveCount(1);

  // Away and back, the newer one is there.
  await page.keyboard.press(']');
  await page.keyboard.press('[');
  await expect.poll(() => image.getAttribute('src')).not.toBe(src);
  await page.context().close();
});
