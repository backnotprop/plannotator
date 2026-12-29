/**
 * The large viewer under a finger and the keyboard. What regresses: a phone with no way from a film to the next picture
 * but the list; the finger that scrubs the film's line or marks an area stepping away; Page Down dead on a tall
 * picture until it is pressed; Tab going to the page behind; a Comment tool that does nothing on a film that can't
 * play; a saved comment gone from sight because the file changed meanwhile.
 *
 * In Chromium and WebKit. HANDS_SHOTS: where to keep pictures.
 */
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Browser, type Page } from './inbox-test';
import { base, binary, computer, link, stopComputers, type Computer } from './linked-computers';
import { finger, png } from './phone-touch';

const shots = process.env.HANDS_SHOTS;
const FILES = ['walkthrough.mp4', 'orders.png', 'broken.mp4', 'page.png'];
let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(180_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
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

for (const where of ['its own computer', 'a linked computer'] as const)
  test(`${where}: a file that changes just after a comment was saved on it: the picture and the film stay, a text takes the newer words and keeps the comment`, async ({ browser }) => {
    const on = where === 'its own computer' ? laptop : studio;
    const folder = scratchProject(join(laptop.root, 'code', on === laptop ? 'after-one' : 'after-two'), 'harbor');
    const [shot, film, plan] = ['orders.png', 'walkthrough.mp4', 'plan.md'].map((name) => join(folder, name)) as [string, string, string];
    const text = (berths: string) => `# Plan\n\nThe crane stops at noon.\n\nWe have ${berths} berths.\n`;
    writeFileSync(shot, png(1200, 800, [90, 120, 200]));
    copyFileSync(resolve(__dirname, '../../packages/inbox/tour/content/film-clip.mp4'), film);
    writeFileSync(plan, text('four'));
    const sent = (await claude.send({ project_path: folder, subject: 'The orders page', thread: `after ${where}`, body: 'The film and the pages.', attachments: ['walkthrough.mp4', 'orders.png', 'plan.md'] })) as { thread_id: string; message_id: string };
    const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
    const page = await context.newPage();
    await page.goto(`${base(on)}/#thread=${sent.thread_id}`);
    const card = (name: string) => page.locator(`.ib-att-t[data-attachment-name="${name}"]`).first();
    const reply = () => claude.send({ project_path: folder, reply_to: sent.message_id, body: 'I changed it.' });
    const save = async (said: string) => {
      await words(page).fill(said);
      await words(page).press('ControlOrMeta+Enter');
      await expect(words(page)).toHaveCount(0);
    };

    await card('orders.png').click({ timeout: 30_000 });
    const image = viewer(page).locator('[data-lightbox-image]').first();
    await expect(image).toHaveAttribute('src', /^(?!.*[?&]w=)/);
    const src = await image.getAttribute('src');
    const small = await card('orders.png').locator('img').first().getAttribute('src');
    await comment(page).click();
    const at = (await image.boundingBox())!;
    await page.mouse.click(at.x + at.width / 3, at.y + at.height / 2);
    await save('Move this up.');
    writeFileSync(shot, png(1200, 800, [220, 90, 60]));
    await reply();
    await expect.poll(() => card('orders.png').locator('img').first().getAttribute('src'), { timeout: 40_000 }).not.toBe(small);
    await page.waitForTimeout(3000);
    expect(await image.getAttribute('src')).toBe(src);
    await expect(viewer(page).locator('[data-region-box]')).toHaveCount(1);
    if (on === studio) {
      // The only comment made here is taken away: nothing holds the old picture.
      await viewer(page).locator('[data-region-count]').click();
      const kept = viewer(page).locator('[data-region-drawer] [data-annotation-id]');
      await kept.hover();
      await kept.getByRole('button', { name: /delete/i }).click();
      await expect.poll(() => image.getAttribute('src')).not.toBe(src);
      await viewer(page).locator('[data-region-drawer-close]').click();
    }

    await page.keyboard.press('[');
    await playable(page);
    // The Comment tool is still on, from the picture.
    await expect(comment(page)).toHaveAttribute('aria-pressed', 'true');
    const frame = (await viewer(page).locator('[data-video-film]').boundingBox())!;
    await page.mouse.click(frame.x + frame.width / 3, frame.y + frame.height / 2);
    await save('Slower here.');
    // A film changed on disk is another element (its key), under the same address.
    const video = viewer(page).locator('video');
    await video.evaluate((v) => void ((v as HTMLElement).dataset.commented = ''));
    appendFileSync(film, Buffer.from([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65]));
    await reply();
    await page.waitForTimeout(6000);
    await expect(video).toHaveAttribute('data-commented', '');
    await page.keyboard.press(']');
    await expect.poll(() => image.getAttribute('src')).not.toBe(src);
    await page.keyboard.press('[');
    await playable(page);
    await expect(video).not.toHaveAttribute('data-commented', '');
    await viewer(page).locator('[data-lightbox-close]').click();

    await card('plan.md').click();
    const pane = page.locator('[data-attachment-pane]');
    await pane.getByText('The crane stops').dblclick({ position: { x: 20, y: 10 } });
    await page.locator('.annotation-toolbar button[aria-label="Comment"]').click();
    await words(page).fill('Why noon?');
    writeFileSync(plan, text('five'));
    await reply();
    await page.waitForTimeout(3000);
    await expect(pane.getByText('We have four berths.')).toBeVisible();
    await words(page).press('ControlOrMeta+Enter');
    await expect(pane.getByText('We have five berths.')).toBeVisible();
    await expect(pane.locator('.annotation-highlight')).toHaveCount(1);
    await context.close();
  });

test('an open code or data file takes newer text from disk where it stands, and waits for a comment being written', async ({ browser }) => {
  const folder = scratchProject(join(laptop.root, 'code', 'code-live'), 'harbor');
  const source = (word: string, above = '') => `${above}${Array.from({ length: 300 }, (_, i) => `export const berth${i} = ${i === 200 ? `'${word}'` : i};`).join('\n')}\n`;
  const [code, data] = [join(folder, 'berths.ts'), join(folder, 'berths.csv')];
  writeFileSync(code, source('first'));
  writeFileSync(data, 'berth,ship\n1,Alba\n');
  const sent = (await claude.send({ project_path: folder, subject: 'The berths', thread: 'code live', body: 'The code.', attachments: ['berths.ts', 'berths.csv'] })) as { thread_id: string };
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${base(laptop)}/#thread=${sent.thread_id}`);
  const pane = page.locator('[data-attachment-pane]');
  const line = (n: number) => pane.locator(`[data-line="${n}"]`).first();
  await page.locator('.ib-att-t[data-attachment-name="berths.ts"]').first().click();
  await expect(line(201)).toContainText('first');
  await line(201).scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const top = (await line(201).boundingBox())!.y;

  writeFileSync(code, source('second', '// One\n// Two\n// Three\n'));
  await expect(line(204)).toContainText('second', { timeout: 10_000 });
  expect(Math.abs((await line(204).boundingBox())!.y - top)).toBeLessThan(2);

  await pane.locator('[data-column-number="204"]').first().click();
  await words(page).fill('Why this word?');
  writeFileSync(code, source('third', '// One\n// Two\n// Three\n'));
  await page.waitForTimeout(3000);
  await expect(line(204)).toContainText('second');
  await expect(words(page)).toHaveValue('Why this word?');
  await words(page).press('ControlOrMeta+Enter');
  await expect(line(204)).toContainText('third', { timeout: 10_000 });
  await expect(page.getByText('Why this word?').first()).toBeAttached();

  await page.locator('.ib-att-t[data-attachment-name="berths.csv"]').first().click();
  await expect(line(2)).toContainText('Alba');
  writeFileSync(data, 'berth,ship\n1,Brio\n');
  await expect(line(2)).toContainText('Brio', { timeout: 10_000 });
  await context.close();
});
