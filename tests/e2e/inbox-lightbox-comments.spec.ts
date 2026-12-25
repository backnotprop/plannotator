/**
 * A picture in the Inbox's lightbox takes comments: the Comment tool on, a click pins a spot and a drag marks an area;
 * they are the thread's held comments (there after a reload, and in the file viewer), Escape leaves the comment, then
 * the tool, then the lightbox, words typed and left come back at the next pin, and Send gives the agent the exact pixel.
 * Proved on the computer that has the thread and on one linked to it. On a phone a tap pins in the file viewer.
 *
 * Pictures: PLANNOTATOR_LIGHTBOX_COMMENTS_SHOTS or .local/test-results/lightbox-comments/. Made-up data only.
 */
import { devices, expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, link, stopComputers, type Computer } from './linked-computers';

const shots = resolve(process.env.PLANNOTATOR_LIGHTBOX_COMMENTS_SHOTS ?? join(__dirname, '../../.local/test-results/lightbox-comments'));
const SIZE = { width: 1600, height: 1000 };
const PAGE = `<body style="margin:0;font:400 22px system-ui;background:#f6f7f9;color:#1c2030">
<div style="display:flex;height:1000px"><aside style="width:300px;background:#1f2a44;color:#dfe5f3;padding:36px;box-sizing:border-box;line-height:2.4"><b style="font-size:26px">Harbor</b><br>Orders<br>Customers<br>Payouts<br>Settings</aside>
<main style="flex:1;padding:48px"><h1 style="margin:0 0 28px;font-size:40px">Checkout</h1>
<div style="display:flex;gap:32px"><section style="flex:1.5;background:#fff;border-radius:16px;padding:32px;line-height:2.6">Email<div style="border:1px solid #d5d9e2;border-radius:10px;height:56px"></div>Card number<div style="border:1px solid #d5d9e2;border-radius:10px;height:56px"></div><div style="margin-top:40px;background:#2f6fed;color:#fff;border-radius:12px;text-align:center;font-weight:600">Pay $128.00</div></section>
<section style="flex:1;background:#fff;border-radius:16px;padding:32px;line-height:2.4"><b>Summary</b><br>Two tickets · $110.00<br>Fees · $18.00<br><b>Total · $128.00</b></section></div></main></div></body>`;

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(300_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  const drawn = await browser.newPage({ viewport: SIZE });
  await drawn.setContent(PAGE);
  await drawn.screenshot({ path: join(project, 'checkout.png') });
  await drawn.close();
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

const send = async (thread: string) =>
  claude.send({
    project_path: project, subject: 'The new checkout page', thread,
    body: 'The checkout page is ready to look at.\n\n![Checkout](checkout.png)\n\n:::question\nWhich page do we ship?\n- [ ] The new one — ![New](checkout.png) With the summary.\n- [ ] The old one\n:::',
  }) as Promise<{ thread_id: string; message_id: string }>;

async function open(browser: Browser, on: Computer, thread: string, phone = false): Promise<{ page: Page; errors: string[] }> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 13']!;
  const context = await browser.newContext({ ...(phone ? { ...iphone, viewport: { width: 390, height: 844 } } : { viewport: { width: 1900, height: 1000 } }), colorScheme: 'dark', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${on.url.split('#')[0]}#thread=${thread}`);
  await expect(picture(page)).toBeVisible({ timeout: 30_000 });
  return { page, errors };
}
async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const picture = (page: Page) => page.locator('section.ib-pane img[alt="Checkout"]').first();
const lightbox = (page: Page) => page.locator('[data-image-lightbox]');
const tool = (page: Page) => lightbox(page).getByRole('button', { name: 'Comment', exact: true });
const words = (page: Page) => page.locator('[data-comment-popover] textarea');
const pins = (scope: Locator) => scope.locator('[data-region-box][data-region-pin]');

/** Where a spot of the picture (its own pixels) is on the screen. */
async function at(scope: Locator, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await scope.locator('[data-lightbox-image]').first().boundingBox())!;
  return { x: box.x + (x / SIZE.width) * box.width, y: box.y + (y / SIZE.height) * box.height };
}
async function openLightbox(page: Page): Promise<void> {
  await picture(page).click();
  await expect(tool(page)).toBeVisible();
  await expect(lightbox(page).locator('[data-lightbox-image]')).toHaveCSS('opacity', '1');
}
async function pin(page: Page, x: number, y: number): Promise<void> {
  const spot = await at(lightbox(page), x, y);
  await page.mouse.click(spot.x, spot.y);
  await expect(lightbox(page).locator('[data-region-pending][data-region-pin]')).toBeVisible();
}
/** The pixel the agent is told, within the one the screen's rounding allows. */
function near(body: string, name: string, words: string, x: number, y: number): void {
  const found = [...body.matchAll(/(Pin \d+)\nImage: .*checkout\.png\nPoint: x=(\d+) y=(\d+) \(of 1600×1000\)\n> ([^\n]*)/g)].find((m) => m[4] === words);
  expect(found, `${words}\n${body}`).toBeTruthy();
  expect(found![1]).toBe(name);
  expect(Math.abs(Number(found![2]) - x)).toBeLessThanOrEqual(2);
  expect(Math.abs(Number(found![3]) - y)).toBeLessThanOrEqual(2);
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: pin, mark an area, leave and come back, reload, send`, async ({ browser }) => {
    const own = where === 'its own computer';
    const sent = await send(own ? 'own' : 'linked');
    const { page, errors } = await open(browser, own ? laptop : studio, sent.thread_id);
    await openLightbox(page);
    await expect(lightbox(page).locator('[data-region-count]')).toHaveCount(0);

    await tool(page).click();
    await expect(tool(page)).toHaveAttribute('aria-pressed', 'true');
    await pin(page, 765, 462);
    await words(page).fill('Say what the button does: “Pay for two tickets”.');
    if (own) await shot(page, '1-pin-and-comment-box');
    await words(page).press('ControlOrMeta+Enter');
    await expect(pins(lightbox(page))).toHaveCount(1);
    await pin(page, 1260, 296);
    await words(page).fill('Show the fee before the total.');
    await words(page).press('ControlOrMeta+Enter');
    await expect(pins(lightbox(page))).toHaveCount(2);
    await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
    await expect(lightbox(page).locator('[data-region-count]')).toHaveText('2');
    if (own) await shot(page, '2-two-pins');

    // A drag marks an area.
    const [from, to] = [await at(lightbox(page), 60, 100), await at(lightbox(page), 260, 300)];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await words(page).fill('Too dark.');
    await words(page).press('ControlOrMeta+Enter');
    await expect(lightbox(page).locator('[data-region-box]')).toHaveCount(3);

    // Escape leaves the comment, the tool, then the lightbox; the words wait for the next pin.
    await pin(page, 700, 200);
    await words(page).fill('Half a thought');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(tool(page)).toHaveAttribute('aria-pressed', 'false');
    await tool(page).click();
    await pin(page, 900, 260);
    await expect(words(page)).toHaveValue('Half a thought');
    await words(page).fill('');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
    await expect(lightbox(page)).toHaveCount(0);

    // The list names each comment as the picture does.
    await page.reload();
    const pane = page.locator('section.ib-pane');
    const link = pane.locator('[data-draft-comments]').first();
    const names = page.locator('[data-comments-list] [data-picture-mark]');
    await expect(link).toHaveText(/3 comments/);
    await link.click();
    await expect(names).toHaveText(['Pin 1', 'Pin 2', /^Region 3 · \d+ × \d+ px$/]);
    if (own) await shot(page, '3-reply-with-held-comments');
    await page.keyboard.press('Escape');

    // The first pin deleted on the picture: the others take its place there, in the list and in the agent's text.
    await openLightbox(page);
    await lightbox(page).locator('[data-region-count]').click();
    const card = lightbox(page).locator('[data-region-drawer] [data-annotation-id]').filter({ hasText: 'Say what the button does' });
    await card.hover();
    await card.getByRole('button', { name: /delete/i }).click();
    await expect(lightbox(page).locator('[data-region-box]')).toHaveCount(2);
    await lightbox(page).locator('[data-region-drawer-close]').click();

    await expect(lightbox(page).locator('[data-region-box]')).toHaveText([/^1/, /^2/]);
    await lightbox(page).locator('[data-lightbox-more] > button').click();
    await lightbox(page).locator('[data-lightbox-open-viewer]').click();
    const viewer = page.locator('[data-attachment-pane].ib-full');
    await expect(viewer.locator('[data-region-box]')).toHaveText([/^1/, /^2/]);
    await expect(pins(viewer)).toHaveCount(1);
    for (let i = 0; i < 3 && (await viewer.isVisible()); i++) await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);

    // A picture choice takes them too.
    await page.locator('[data-question-zoom]').first().click();
    await expect(tool(page)).toBeVisible();
    await page.keyboard.press('Escape');

    await link.click();
    await expect(names).toHaveText(['Pin 1', /^Region 2 · \d+ × \d+ px$/]);
    await page.keyboard.press('Escape');
    await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send' }).first().click();
    const body = (await claude.nextReply(sent.thread_id, 30)).body as string;
    near(body, 'Pin 1', 'Show the fee before the total.', 1260, 296);
    expect(body).toMatch(/Region 2 · \d+ × \d+ px\nImage: .*checkout\.png\nRegion: x=\d+ y=\d+ w=\d+ h=\d+ \(of 1600×1000\)\n> Too dark\./);
    expect(body).not.toContain('Say what the button does');

    // Sent, both keep their places on the picture.
    await expect(async () => {
      if (!(await lightbox(page).count())) await openLightbox(page);
      await expect(lightbox(page).locator('[data-region-sent]')).toHaveCount(2, { timeout: 8000 });
    }).toPass({ timeout: 40_000 });
    await expect(lightbox(page).locator('[data-region-box]:not([data-region-sent])')).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.context().close();
  });
}

test('a pin whose save fails stays on the picture and in the list, and the next Send takes it', async ({ browser }) => {
  const sent = await send('not-saved');
  const { page, errors } = await open(browser, laptop, sent.thread_id);
  await openLightbox(page);
  await tool(page).click();
  await pin(page, 765, 462);
  await words(page).fill('Say what the button does: “Pay for two tickets”.');
  await words(page).press('ControlOrMeta+Enter');
  await expect(pins(lightbox(page))).toHaveCount(1);
  const saves = (url: URL) => url.pathname.endsWith('/annotations');
  await page.route(saves, (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  await pin(page, 1260, 296);
  await words(page).fill('Show the fee before the total.');
  await words(page).press('ControlOrMeta+Enter');
  await lightbox(page).locator('[data-region-count]').click();
  await expect(lightbox(page).locator('[data-comment-not-saved]')).toHaveCount(1);
  await expect(pins(lightbox(page))).toHaveText(['1', '2']);
  await shot(page, '7-not-saved');
  for (let i = 0; i < 4 && (await lightbox(page).count()) > 0; i++) await page.keyboard.press('Escape');
  await expect(lightbox(page)).toHaveCount(0);

  const pane = page.locator('section.ib-pane');
  await pane.locator('[data-draft-comments]').first().click();
  await expect(page.locator('[data-comments-list] [data-comment-not-saved]')).toHaveCount(1);
  await shot(page, '8-not-saved-in-the-list');
  await page.keyboard.press('Escape');
  await page.unroute(saves);
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send' }).first().click();
  const body = (await claude.nextReply(sent.thread_id, 30)).body as string;
  near(body, 'Pin 1', 'Say what the button does: “Pay for two tickets”.', 765, 462);
  near(body, 'Pin 2', 'Show the fee before the total.', 1260, 296);
  await expect(pane.locator('[data-draft-comments]')).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.context().close();
});

test('a picture choice the Inbox did not keep has no Comment tool, the kept one beside it has', async ({ browser }) => {
  // The one outside place a window may load pictures from (WINDOW_CSP); this one is answered by the test.
  const remote = 'https://plannotator.ai/assets/hosted/checkout.png';
  const sent = (await claude.send({
    project_path: project, subject: 'From the web', thread: 'remote',
    body: `![Checkout](checkout.png)\n\n:::question\nWhich one?\n- [ ] Theirs — ![Theirs](${remote})\n- [ ] Ours — ![Ours](checkout.png)\n:::`,
  })) as { thread_id: string };
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.route(remote, (route) => route.fulfill({ path: join(project, 'checkout.png'), contentType: 'image/png' }));
  await page.goto(`${laptop.url.split('#')[0]}#thread=${sent.thread_id}`);
  await page.locator('[data-question-zoom]').first().click();
  await expect(lightbox(page).locator('[data-lightbox-image]').first()).toBeVisible();
  await expect(tool(page)).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(tool(page)).toBeVisible();
  await context.close();
});

test('a phone: a tap pins the spot in the file viewer, from the ⋯ of the lightbox', async ({ browser }) => {
  const sent = await send('phone');
  const { page, errors } = await open(browser, laptop, sent.thread_id, true);
  await picture(page).tap();
  await lightbox(page).locator('[data-lightbox-more] > button').tap();
  await lightbox(page).locator('[data-lightbox-open-viewer]').tap();
  const viewer = page.locator('[data-attachment-pane].ib-full');
  const spot = viewer.locator('[data-image-box]').first();
  await expect(spot).toBeEnabled();
  expect((await spot.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await spot.tap();
  await expect(spot).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(400);
  const place = await at(viewer, 1330, 330);
  await page.touchscreen.tap(place.x, place.y);
  await expect(viewer.locator('[data-region-pending][data-region-pin]')).toBeVisible();
  await viewer.getByRole('textbox', { name: /^Comment on / }).first().fill('Show the fee before the total.');
  await shot(page, '4-phone-pin-and-comment-box');
  await viewer.locator('[data-image-comment-save]').first().tap();
  await expect(pins(viewer)).toHaveCount(1);
  expect(errors).toEqual([]);
  await page.context().close();
});
