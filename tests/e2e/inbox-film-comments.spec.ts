/**
 * A film in the media viewer takes comments at a spot and a moment, on the computer that has the thread and on one
 * linked to it. What regresses: a comment lost, or told to the agent at another moment or spot than the one pressed;
 * words lost by closing the viewer, by a reload, or by files that come and go in the list it was opened from; a comment
 * on a file that was sent again under it landing on the new one; the frame missing from the reply; a sent comment without its place, or standing on
 * a newer version of the film; the film's box growing in the text as it loads, under a press on "Open"; on a phone, a
 * held finger that comments elsewhere than it rests, or a tap that no longer plays.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { appendFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, link, press, read, stopComputers, type Computer } from './linked-computers';

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(240_000);
test.use({ actionTimeout: 20_000 });

/** Six seconds, one colour a second, so a frame says its moment. */
async function record(browser: Browser, to: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 640, height: 360 }, recordVideo: { dir: join(to, 'rec'), size: { width: 640, height: 360 } } });
  const page = await context.newPage();
  await page.setContent('<body style="margin:0;height:100vh;transition:none"></body>');
  for (const color of ['#224', '#242', '#422', '#244', '#424', '#442']) {
    await page.evaluate((c) => (document.body.style.background = c), color);
    await page.waitForTimeout(1000);
  }
  const video = page.video()!;
  await context.close();
  copyFileSync(await video.path(), join(to, 'clip.webm'));
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  mkdirSync(project, { recursive: true });
  await record(browser, project);
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});
test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');
const words = (page: Page) => page.locator('[data-comment-popover] textarea');

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: a spot and an area at their moments, words kept over a close, sent with their frames`, async ({ browser }) => {
    const on = where === 'its own computer' ? laptop : studio;
    const sent = (await claude.send({ project_path: project, subject: 'The clip', thread: where, body: 'Look at this.\n\n![Clip](clip.webm)' })) as { thread_id: string };
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
    const page = await context.newPage();
    await page.addInitScript(() => {
      const boxes: string[] = ((window as unknown as { filmBoxes: string[] }).filmBoxes = []);
      const look = () => {
        const film = document.querySelector('video[data-inline-media]');
        const under = film?.nextElementSibling;
        if (film && under) {
          const box = `${Math.round(film.getBoundingClientRect().height)}, open ${Math.round(under.getBoundingClientRect().top - film.getBoundingClientRect().top)}`;
          if (boxes.at(-1) !== box) boxes.push(box);
        }
        requestAnimationFrame(look);
      };
      look();
    });
    await page.goto(`${on.url.split('#')[0]}#thread=${sent.thread_id}`);
    await expect.poll(() => page.locator('video[data-inline-media]').evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 30_000 }).toBe(640);
    expect(await page.evaluate(() => (window as unknown as { filmBoxes: string[] }).filmBoxes), 'one box from the first frame').toEqual(['360, open 366']);
    const openFilm = page.locator('[data-ib-media-open] button').first();
    await openFilm.click({ timeout: 30_000 });
    const film = viewer(page).locator('video');
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
    const seek = async (to: number) => {
      await film.evaluate((v: HTMLVideoElement, t) => void (v.currentTime = t), to);
      await expect.poll(() => film.evaluate((v: HTMLVideoElement) => !v.seeking)).toBe(true);
    };
    const at = async (x: number, y: number) => {
      const box = (await viewer(page).locator('[data-video-film]').boundingBox())!;
      return { x: box.x + box.width * x, y: box.y + box.height * y };
    };
    const tool = viewer(page).getByRole('button', { name: 'Comment', exact: true });

    await seek(3.4);
    await tool.click();
    const spot = await at(0.25, 0.4);
    await page.mouse.click(spot.x, spot.y);
    await words(page).fill('Too dark here.');
    // Closed with the words in the box: they come back at the same spot and moment.
    await viewer(page).locator('[data-lightbox-close]').click();
    await expect(viewer(page)).toHaveCount(0);
    await openFilm.click();
    await expect(words(page)).toHaveValue('Too dark here.');
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => Math.round(v.currentTime * 10) / 10)).toBe(3.4);
    await words(page).press('ControlOrMeta+Enter');
    await expect(viewer(page).locator('[data-region-count]')).toHaveText('1');

    await seek(1.2);
    const [from, to] = [await at(0.5, 0.5), await at(0.8, 0.9)];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await words(page).fill('Crop this part.');
    await words(page).press('ControlOrMeta+Enter');
    await expect(viewer(page).locator('[data-film-dot]')).toHaveCount(2);

    // The list goes to a comment's moment.
    await viewer(page).locator('[data-region-count]').click();
    const card = viewer(page).locator('[data-region-drawer] [data-annotation-id]').filter({ hasText: 'Too dark here.' });
    await card.getByRole('button', { name: 'Go to 0:03' }).click();
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => Math.round(v.currentTime * 10) / 10)).toBe(3.4);
    await expect(card.locator('[data-film-card] img')).toHaveCount(1, { timeout: 20_000 });
    for (let i = 0; i < 4 && (await viewer(page).count()); i++) await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);

    await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Send' }).first().click();
    const body = (await claude.nextReply(sent.thread_id, 40)).body as string;
    expect(body).toMatch(/0:03[^\n]*pinned 25% from the left, 40% from the top/);
    expect(body).toMatch(/0:01[^\n]*an area marked 50% to 80% from the left, 50% to 90% from the top/);
    expect(body).toContain('Too dark here.');
    expect(body).toContain('Crop this part.');
    expect(body.match(/clip at 0:0[13], marked up/g)?.length ?? 0, body).toBeGreaterThanOrEqual(2);

    // Sent, they keep their places; pressing one in the list goes to its moment.
    await expect(async () => {
      await openFilm.click({ timeout: 2000 });
      await expect(viewer(page).locator('[data-film-dot-sent]')).toHaveCount(2, { timeout: 8000 });
    }).toPass({ timeout: 40_000 });
    await expect(viewer(page).locator('[data-film-dot]')).toHaveCount(0);
    await viewer(page).locator('[data-region-count]').click();
    await viewer(page).locator('[data-sent-comment]').filter({ hasText: 'Too dark here.' }).click();
    await expect(viewer(page).locator('[data-sent-comment]').filter({ hasText: 'Too dark here.' })).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => Math.round(v.currentTime * 10) / 10)).toBe(3.4);
    const pin = (await viewer(page).locator('[data-video-mark][data-on] [data-video-mark-sent]:has([aria-label="Sent comment at 0:03"])').boundingBox())!;
    const there = await at(0.25, 0.4);
    expect(Math.hypot(pin.x + pin.width / 2 - there.x, pin.y + pin.height / 2 - there.y)).toBeLessThan(3);
    if (on === studio) {
      appendFileSync(join(project, 'clip.webm'), Buffer.from([0xec, 0x81, 0x00]));
      await page.reload();
      // Answered, its message is folded.
      await page.locator('section.ib-pane').getByText('Look at this.').first().click();
      await openFilm.click({ timeout: 30_000 });
      await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
      await expect(viewer(page).locator('[data-region-tool]')).toBeVisible();
      await page.waitForTimeout(1500);
      await expect(viewer(page).locator('[data-film-dot-sent]')).toHaveCount(0);
    }
    await context.close();
  });
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: files come, go and change under a half-written comment, and a reload keeps it`, async ({ browser }) => {
    const on = where === 'its own computer' ? laptop : studio;
    const folder = scratchProject(join(laptop.root, 'code', on === laptop ? 'one' : 'two'), 'harbor');
    mkdirSync(folder, { recursive: true });
    copyFileSync(join(project, 'clip.webm'), join(folder, 'clip.webm'));
    const paint = async (name: string, color: string) => {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(`<body style="margin:0;background:${color}"><h1>${name}</h1></body>`);
      await page.screenshot({ path: join(folder, name) });
      await page.close();
    };
    for (const [name, color] of [['a.png', '#a33'], ['b.png', '#3a3'], ['c.png', '#33a'], ['d.png', '#a3a']] as const) await paint(name, color);
    type Sent = { thread_id: string; message_id: string; attachments: { id: string; name: string; sent_sha256?: string }[] };
    const sent = (await claude.send({ project_path: folder, subject: 'Files', thread: `files ${where}`, body: 'Look.', attachments: ['a.png', 'b.png', 'clip.webm'] })) as Sent;
    const idOf = (name: string) => sent.attachments.find((one) => one.name === name)!.id;
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${on.url.split('#')[0]}#thread=${sent.thread_id}`);
    const tile = (name: string) => page.locator('[data-artifacts-view] [data-artifact-tile]').filter({ hasText: name }).first();
    const openTile = async (name: string) => {
      await expect(page.locator('[data-artifacts-button]')).toBeVisible({ timeout: 30_000 });
      if (!(await page.locator('[data-artifacts-view]').count())) await page.locator('[data-artifacts-button]').click();
      await tile(name).click();
      await expect(viewer(page).locator('[data-lightbox-image], [data-video-film]').first()).toBeVisible();
    };
    const start = async (x: number, y: number, text: string) => {
      await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
      await page.waitForTimeout(300);
      const box = (await viewer(page).locator('[data-lightbox-image], [data-video-film]').first().boundingBox())!;
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
      await words(page).fill(text);
    };
    const near = (box?: { x: number; y: number }) => box && [Math.round(box.x / 5) * 5, Math.round(box.y / 5) * 5];
    const kept = async () => {
      const files = await read<{ annotations?: { attachment_id: string; version: string; annotation: { text?: string; imageRegion?: { box: { x: number; y: number } } } }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
      return (files.annotations ?? []).map((one) => ({ on: one.attachment_id, version: one.version, text: one.annotation.text, at: near(one.annotation.imageRegion?.box) }));
    };
    const picture = viewer(page).locator('[data-lightbox-image]').first();

    await openTile('b.png');
    await start(0.5, 0.5, 'About B');
    const src = await picture.getAttribute('src');
    // One added in front, then one removed.
    const count = viewer(page).locator('[data-lightbox-count]');
    await expect(count).toHaveText('2 of 3');
    await claude.send({ project_path: folder, reply_to: sent.message_id, body: 'One more.', attachments: ['c.png'] });
    await expect(count).toHaveText('3 of 4', { timeout: 40_000 });
    await press(laptop, '/api/inbox/artifact-marks', { thread_id: sent.thread_id, key: idOf('a.png'), trashed: true });
    await expect(count).toHaveText('2 of 3', { timeout: 40_000 });
    await expect(words(page)).toHaveValue('About B');
    expect(await picture.getAttribute('src')).toBe(src);

    // The same file sent again: the version commented on stays, and has the comment.
    await paint('b.png', '#dd3');
    await claude.send({ project_path: folder, reply_to: sent.message_id, body: 'B again.', attachments: ['b.png'] });
    await expect(count).toHaveCount(0, { timeout: 40_000 });
    await expect(words(page)).toHaveValue('About B');
    expect(await picture.getAttribute('src')).toBe(src);
    await words(page).press('ControlOrMeta+Enter');
    const files = await read<{ attachments: { id: string; sent_sha256: string }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
    const version = files.attachments.find((one) => one.id === idOf('b.png'))!.sent_sha256;
    await expect.poll(kept, { timeout: 30_000 }).toEqual([{ on: idOf('b.png'), version, text: 'About B', at: [400, 300] }]);
    await viewer(page).locator('[data-lightbox-close]').click();

    // A reload keeps the words, and where they stand.
    await openTile('c.png');
    await start(0.25, 0.75, 'Half a thought');
    await page.reload();
    await openTile('c.png');
    await expect(words(page)).toHaveValue('Half a thought');
    await words(page).press('ControlOrMeta+Enter');
    await expect.poll(async () => (await kept()).find((one) => one.text === 'Half a thought')?.at, { timeout: 30_000 }).toEqual([200, 450]);
    await viewer(page).locator('[data-lightbox-close]').click();

    await openTile('clip.webm');
    const film = viewer(page).locator('video');
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
    await film.evaluate((v: HTMLVideoElement) => void (v.currentTime = 3.4));
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => !v.seeking)).toBe(true);
    await start(0.25, 0.4, 'Too dark');
    await page.reload();
    await openTile('clip.webm');
    await expect(words(page)).toHaveValue('Too dark');
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => Math.round(v.currentTime * 10) / 10)).toBe(3.4);
    await words(page).press('ControlOrMeta+Enter');
    await expect.poll(async () => (await kept()).filter((one) => one.on === idOf('clip.webm')).length, { timeout: 30_000 }).toBe(1);
    // Saved, it is no draft any more.
    await page.reload();
    await openTile('clip.webm');
    await expect(viewer(page).locator('[data-film-dot]')).toHaveCount(1);
    await expect(words(page)).toHaveCount(0);
    await viewer(page).locator('[data-lightbox-close]').click();
    await page.keyboard.press('Escape');

    await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Send' }).first().click();
    const body = (await claude.nextReply(sent.thread_id, 40)).body as string;
    expect(body).toMatch(/0:03[^\n]*pinned 25% from the left, 40% from the top/);
    for (const text of ['About B', 'Half a thought', 'Too dark']) expect(body.split(text)).toHaveLength(2);
    expect(body).toMatch(/clip at 0:03, marked up/);

    // Approve is for the version on screen, also when a newer one came meanwhile.
    const asked = (await claude.send({ project_path: folder, reply_to: sent.message_id, body: 'And this one.', approval: 'd.png' })) as Sent;
    await openTile('d.png');
    await start(0.5, 0.5, 'Hm');
    const before = await picture.getAttribute('src');
    await paint('d.png', '#fff');
    await claude.send({ project_path: folder, reply_to: asked.message_id, body: 'D again.', attachments: ['d.png'] });
    await expect(count).toHaveCount(0, { timeout: 40_000 });
    await page.keyboard.press('Escape');
    await expect(words(page)).toHaveCount(0);
    expect(await picture.getAttribute('src')).toBe(before);
    const went = page.waitForRequest((request) => (request.postData() ?? '').includes('attachment_verdict'));
    await viewer(page).locator('[data-lightbox-verdict]').getByRole('button', { name: 'Approve' }).first().click();
    const { attachment_verdict } = (await went).postDataJSON() as { attachment_verdict: { attachment_id: string; sha256: string } };
    expect(before).toContain(attachment_verdict.sha256);
    expect(errors).toEqual([]);
    await context.close();
  });
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: on a phone, a finger held on a playing film comments on that spot, and a tap still plays`, async ({ browser }) => {
    const on = where === 'its own computer' ? laptop : studio;
    const sent = (await claude.send({ project_path: project, subject: 'The clip', thread: `held, ${where}`, body: 'Look at this.\n\n![Clip](clip.webm)' })) as { thread_id: string };
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${on.url.split('#')[0]}#thread=${sent.thread_id}`);
    await page.locator('[data-ib-media-open] button').first().tap({ timeout: 30_000 });
    const film = viewer(page).locator('video');
    await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
    const facts = () => film.evaluate((v: HTMLVideoElement) => ({ paused: v.paused, at: v.currentTime }));
    const spot = async () => {
      const box = (await viewer(page).locator('[data-video-film]').boundingBox())!;
      return { x: box.x + box.width * 0.25, y: box.y + box.height * 0.4 };
    };
    await viewer(page).locator('[data-film-play]').tap();
    await expect.poll(async () => (await facts()).at).toBeGreaterThan(1);
    const cdp = await context.newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    const at = await spot();
    const before = (await facts()).at;
    await touch('touchStart', at);
    await expect(words(page)).toBeVisible();
    // The same finger slipping down afterwards closes nothing.
    for (let i = 1; i <= 10; i++) await touch('touchMove', { x: at.x, y: at.y + 16 * i });
    await touch('touchEnd');
    await expect(words(page)).toBeVisible();
    expect((await facts()).paused).toBe(true);
    await words(page).fill('Too dark here.');
    await words(page).press('ControlOrMeta+Enter');
    await expect(words(page)).toHaveCount(0);
    type Kept = { annotations?: { annotation: { text?: string; inboxVideo?: { time: number; mark?: { shape: string; x: number; y: number } } } }[] };
    const kept = async () => (await read<Kept>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`)).annotations?.[0]?.annotation;
    await expect.poll(async () => (await kept())?.text, { timeout: 30_000 }).toBe('Too dark here.');
    const { time, mark } = (await kept())!.inboxVideo!;
    // The moment the finger came down, not the one the hold ended at.
    expect(time - before).toBeLessThan(0.4);
    expect(mark!.shape).toBe('pin');
    expect(mark!.x).toBeCloseTo(0.25, 1);
    expect(mark!.y).toBeCloseTo(0.4, 1);

    const again = await spot();
    await page.touchscreen.tap(again.x, again.y + 60);
    await expect.poll(async () => (await facts()).paused).toBe(false);
    await expect(words(page)).toHaveCount(0);
    await context.close();
  });
}
