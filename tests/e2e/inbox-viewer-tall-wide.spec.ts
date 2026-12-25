/**
 * A tall screenshot and a panorama in the large viewer open at a size that reads: the tall one from its top across its
 * width, the wide one from its left at its height (on a phone whole), as in the file viewer (ui imageZoom.ts
 * `imageFitAxis`). What regresses: a full-page screenshot opens as an unreadable strip; reading down it steps to the
 * next picture or closes the viewer; a pin after scrolling lands elsewhere; there is no way to see it whole.
 *
 * Build the binary first (see inbox.spec.ts). VIEWER_SHOTS: where to keep pictures.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Page } from './inbox-test';
import { finger } from './phone-touch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.VIEWER_SHOTS;
const TALL = { width: 1440, height: 5200 };
const WIDE = { width: 6000, height: 900 };

let world: { url: string; thread: string; agent: SimAgent };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-tall-wide-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const project = scratchProject(join(root, 'src'), 'orders');
  const draw = async (name: string, size: { width: number; height: number }, cards: number) => {
    const page = await browser.newPage({ viewport: size });
    await page.setContent(`<body style="margin:0;padding:56px;box-sizing:border-box;font:20px system-ui;background:#fff;color:#16181d"><h1 style="margin:0 0 32px">${name}</h1><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(400px,1fr));gap:24px">${Array.from({ length: cards }, (_, i) => `<div style="border:1px solid #d9dce3;border-radius:12px;padding:24px"><b>Order ${1001 + i}</b><p>Paid, waiting for the courier. Two items, delivered to the front desk.</p><span style="color:#2563eb">Open the order</span></div>`).join('')}</div>`);
    writeFileSync(join(project, `${name}.png`), await page.screenshot());
    await page.close();
  };
  await draw('orders-page', TALL, 72);
  await draw('orders-timeline', WIDE, 42);
  await draw('order-card', { width: 1200, height: 800 }, 4);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await agent.send({ project_path: project, subject: 'Orders, the whole page', thread: 'orders', body: 'The new orders page, top to bottom, and its timeline.', attachments: ['orders-page.png', 'orders-timeline.png', 'order-card.png'] });
  world = { url: started.stdout.trim(), thread: String(sent.thread_id), agent };
  if (shots) mkdirSync(shots, { recursive: true });
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');
const count = (page: Page) => viewer(page).locator('[data-lightbox-count]');
const zoom = (page: Page) => viewer(page).locator('[data-lightbox-zoom]');
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

async function picture(page: Page) {
  const image = viewer(page).locator('[data-lightbox-image]').first();
  let last = '';
  await expect.poll(async () => {
    const now = JSON.stringify(await image.boundingBox());
    const still = now !== 'null' && now === last;
    last = now;
    return still;
  }).toBe(true);
  return (await image.boundingBox())!;
}

async function openPicture(browser: Browser, name: string, phone = false) {
  const context = await browser.newContext({ colorScheme: 'dark', ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1900, height: 1000 } }) });
  const page = await context.newPage();
  await page.goto(`${world.url}#thread=${world.thread}`);
  if (!phone) await page.locator('[data-window-strip] .ib-sb-trigger, .ib-sb-trigger').first().click();
  await page.locator(`.ib-att-t[data-attachment-name="${name}"]`).click();
  await expect(viewer(page)).toBeVisible();
  return page;
}

test('a computer: a tall screenshot reads from its top, scrolls, takes a pin where it was pressed, and one press shows it whole', async ({ browser }) => {
  const page = await openPicture(browser, 'orders-page.png');
  const at = await picture(page);
  await shot(page, 'tall');
  expect(at.width).toBeGreaterThan(1400);
  expect(at.y).toBeGreaterThanOrEqual(0);
  expect(at.y).toBeLessThan(120);
  await expect(zoom(page)).toHaveText('100%');

  await page.mouse.move(950, 500);
  await page.mouse.wheel(0, 1500);
  const read = await picture(page);
  expect(read.y).toBeLessThan(at.y - 1000);
  await expect(count(page)).toHaveText('1 of 3');

  await viewer(page).getByRole('button', { name: 'Comment', exact: true }).click();
  await page.mouse.click(900, 600);
  await page.locator('[data-comment-popover] textarea').fill('This one is late.');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(viewer(page).locator('[data-region-box]')).toHaveCount(1);
  const box = async () => (await viewer(page).locator('[data-region-box]').first().boundingBox())!;
  const pin = await box();
  expect(Math.abs(pin.x + pin.width / 2 - 900)).toBeLessThan(20);
  expect(Math.abs(pin.y + pin.height / 2 - 600)).toBeLessThan(20);

  await page.keyboard.press('Escape');
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, -9000);
  expect((await picture(page)).y).toBeCloseTo(at.y, 0);
  // The panel takes room beside the picture: what is being read stays.
  await page.mouse.wheel(0, 1000);
  const reading = await picture(page);
  await viewer(page).locator('[data-region-count]').click();
  await expect(viewer(page).locator('[data-region-drawer]')).toBeVisible();
  expect((await picture(page)).y).toBeLessThan(reading.y / 2);
  await viewer(page).locator('[data-region-drawer] [data-annotation-id]').first().click();
  await picture(page);
  const shown = await box();
  expect(shown.y).toBeGreaterThan(0);
  expect(shown.y).toBeLessThan(1000);
  await viewer(page).locator('[data-region-drawer-close]').click();

  await zoom(page).click();
  const whole = await picture(page);
  expect(whole.height).toBeLessThan(1000);
  await expect(zoom(page)).toHaveText(`${Math.round((whole.height / TALL.height) * 100)}%`);
  await shot(page, 'tall-whole');
  await zoom(page).click();
  expect((await picture(page)).width).toBeGreaterThan(1400);
  await page.context().close();
});

test('a computer: a panorama reads from its left at its height, a drag moves along it, and one press shows it whole', async ({ browser }) => {
  const page = await openPicture(browser, 'orders-timeline.png');
  const at = await picture(page);
  await shot(page, 'wide');
  expect(at.height).toBeGreaterThan(700);
  expect(at.x).toBeCloseTo(0, 0);
  await page.mouse.move(1400, 500);
  await page.mouse.down();
  await page.mouse.move(500, 500, { steps: 8 });
  await page.mouse.up();
  expect((await picture(page)).x).toBeLessThan(-800);
  await expect(count(page)).toHaveText('2 of 3');
  await zoom(page).click();
  expect((await picture(page)).width).toBeLessThanOrEqual(1900);
  await viewer(page).locator('[data-lightbox-next]').click();
  await expect(count(page)).toHaveText('3 of 3');
  await picture(page);
  await expect(zoom(page)).toHaveCount(0);
  await page.context().close();
});

test('a phone: a tall screenshot fills the width; a finger reads it down and back up without a step or a close', async ({ browser }) => {
  const page = await openPicture(browser, 'orders-page.png', true);
  const at = await picture(page);
  await shot(page, 'phone-tall');
  expect(at.width).toBeGreaterThan(380);
  // The finger goes down on the comment left above (its pin): the picture still moves.
  await expect(viewer(page).locator('[data-region-pin]')).toHaveCount(1);
  const touch = await finger(page, 'chromium');
  await touch.down(200, 600, 6, -350);
  await touch.up();
  const down = await picture(page);
  expect(down.y).toBeLessThan(at.y - 200);
  await touch.down(200, 300, 6, 150);
  await touch.up();
  await expect(viewer(page)).toBeVisible();
  expect((await picture(page)).y).toBeGreaterThan(down.y);
  await expect(count(page)).toHaveText('1 of 3');
  // Sideways still steps; the panorama is whole here.
  await touch.down(330, 400, -260, 0);
  await touch.up();
  await expect(count(page)).toHaveText('2 of 3');
  expect((await picture(page)).width).toBeLessThanOrEqual(391);
  await page.context().close();
});
