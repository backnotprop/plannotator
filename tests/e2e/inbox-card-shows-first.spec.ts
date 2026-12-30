/**
 * A question's `Shows:` pictures come first (the owner's pick "One large", 2026-12-18), proved in Chromium against the
 * compiled binary: a Claude Code agent asks through `plannotator inbox mcp` (scripts/inbox-sim.ts) a card of the
 * owner's shape (three pictures and a log, two paragraphs, Stakes, two choices).
 *
 * What regresses if this fails:
 * - the pictures leave their place under the first paragraph, above Stakes and the choices;
 * - at 1900 x 1000 or 1440 x 900 a choice or the card's foot falls off the screen;
 * - the frame changes size when a caption brings another picture up, or when the pictures arrive late;
 * - the pick or the typed note is lost by pressing a caption or opening the picture large and closing it;
 * - on a phone the picture stops taking the card's width with the captions under it.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-card-shows-first.spec.ts`.
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const OWNER = [':::question', 'Should radio call recordings open in this player?', '',
  'Today a recording attached to an incident downloads, and the dispatcher has to open it in another app. You asked to make it play right in the incident page, so a recording now opens in a player there.', '',
  'I tried it with six real calls of up to 40 minutes on Studio, and Bob Tully commented on two of them from Laptop. Not tried: .ogg files.', '',
  'Stakes: every dispatcher gets it at the next reload; one revert takes it back.', '',
  '- [ ] Yes, as shown — it goes into the app', '- [ ] Change it first — say what, and I show it again', '',
  'Recommended: Yes, as shown',
  'Shows: ![Playing](shots/playing.png) a call playing, the playhead in the middle',
  'Shows: ![Commenting on a stretch](shots/comment.png) a stretch dragged across, and a comment on it',
  'Shows: ![A file that will not load](shots/tall.png) the message and the Download link',
  'Shows: [player-tests.log](notes/player-tests.log) 14 tests, all passing', ':::'].join('\n');

let url: string;
let thread: string;
let claude: SimAgent;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-card-shows-first-e2e-');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/#.*$/, '');
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'shots'), { recursive: true });
  mkdirSync(join(project, 'notes'), { recursive: true });
  writeFileSync(join(project, 'shots', 'playing.png'), png(1600, 1000, [37, 99, 235]));
  writeFileSync(join(project, 'shots', 'comment.png'), png(2400, 600, [22, 163, 74]));
  writeFileSync(join(project, 'shots', 'tall.png'), png(390, 844, [217, 119, 6]));
  writeFileSync(join(project, 'notes', 'player-tests.log'), '14 pass\n0 fail\n');
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await claude.send({ project_path: project, subject: 'Radio call recordings: the player is built', thread: 'shows-first', body: `The player is built.\n\n${OWNER}` });
  thread = sent.thread_id as string;
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const card = (page: Page) => page.locator('section.ib-pane fieldset.question-block').last();
const frame = (page: Page) => card(page).locator('[data-question-seen-frame]');
const shownAlt = (page: Page) => frame(page).evaluate((f) => [...f.querySelectorAll('img')].filter((img) => img.parentElement!.style.opacity === '1' && img.complete && img.naturalWidth > 0).map((img) => img.alt));

async function open(browser: Browser, width: number, height: number): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
  const page = await context.newPage();
  await page.goto(`${url}#thread=${thread}`);
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
  if (width > 720) {
    await page.locator('.ib-listcol .ib-handle-hit').first().click();
    await expect(page.locator('.pn-inbox[data-thread-full]')).toHaveCount(1);
  }
  await expect.poll(() => shownAlt(page)).toEqual(['Playing']);
  return page;
}

for (const [width, height] of [[1900, 1000], [1440, 900]] as const) {
  test(`${width} x ${height}: the pictures under the first paragraph, above Stakes and the choices; every choice and the foot on screen`, async ({ browser }) => {
    const page = await open(browser, width, height);
    try {
      const m = await card(page).evaluate((c) => {
        const top = (s: string) => c.querySelector(s)!.getBoundingClientRect().top;
        const r = c.querySelector('[data-question-seen-frame]')!.getBoundingClientRect();
        const options = [...c.querySelectorAll('[data-question-option]')].map((o) => o.getBoundingClientRect());
        const foot = [...c.querySelectorAll('button')].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0).pop()!;
        return {
          first: top('[id^="q-context-"]:not([id$="-rest"])'), frameTop: r.top, frameBottom: r.bottom, w: r.width, h: r.height,
          rest: top('[id$="-rest"]'), stakes: top('[data-question-row]'), option: options[0]!.top,
          prompt: top('[data-question-part="prompt"]'), bottoms: [...options.map((o) => o.bottom), foot.bottom], screen: innerHeight,
          basedOn: [...c.querySelectorAll('[data-question-group="based-on"] [data-question-look]')].map((l) => l.getAttribute('data-question-look')),
        };
      });
      expect(m.first).toBeLessThan(m.frameTop);
      expect(m.frameBottom).toBeLessThanOrEqual(m.rest);
      expect(m.rest).toBeLessThan(m.stakes);
      expect(m.stakes).toBeLessThan(m.option);
      expect(m.basedOn).toEqual(['log']);
      expect(Math.abs(m.w / m.h - 1.6)).toBeLessThan(0.02);
      expect(m.w).toBeGreaterThanOrEqual(400);
      expect(m.prompt).toBeGreaterThanOrEqual(0);
      for (const bottom of m.bottoms) expect(bottom).toBeLessThanOrEqual(m.screen);
    } finally {
      await page.context().close();
    }
  });
}

test('a caption brings its picture up in the same frame; the pick and the note survive captions and the large picture', async ({ browser }) => {
  const page = await open(browser, 1900, 1000);
  try {
    const c = card(page);
    await c.locator('label[data-question-option]', { hasText: 'Yes, as shown' }).click();
    const add = c.getByRole('button', { name: 'Add note', exact: true });
    if (await add.isVisible()) await add.click();
    await c.locator('textarea').last().fill('Charlie Dunn wants .ogg too.');
    const box = await frame(page).boundingBox();
    for (const [name, alt] of [['Commenting on a stretch', 'Commenting on a stretch'], ['A file that will not load', 'A file that will not load'], ['Playing', 'Playing']] as const) {
      const caption = c.locator('[data-question-seen-pick]', { hasText: name });
      await caption.click();
      await expect(caption).toHaveAttribute('aria-current', 'true');
      await expect.poll(() => shownAlt(page)).toEqual([alt]);
      expect(await frame(page).boundingBox()).toEqual(box);
    }
    const large = frame(page).locator('[data-question-seen-open]:not(.pointer-events-none)');
    const lightbox = page.locator('[data-image-lightbox]');
    await large.click();
    await expect(lightbox).toBeVisible();
    await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(lightbox).toHaveAttribute('aria-label', 'Commenting on a stretch, image 2 of 3');
    await page.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);
    await large.click();
    await lightbox.locator('[data-lightbox-more] > button').click();
    await lightbox.locator('[data-lightbox-open-viewer]').click();
    await expect(lightbox).toHaveCount(0);
    await expect(page.locator('[data-attachment-pane].ib-full')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-attachment-pane].ib-full')).toHaveCount(0);
    await expect(c.locator('label[data-question-option]', { hasText: 'Yes, as shown' }).locator('input')).toBeChecked();
    await expect(c.locator('textarea').last()).toHaveValue('Charlie Dunn wants .ogg too.');
  } finally {
    await page.context().close();
  }
});

test('nothing moves when the pictures arrive late', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await context.newPage();
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route((u) => u.pathname.endsWith('/image'), async (route) => {
    await held;
    await route.continue();
  });
  try {
    await page.goto(`${url}#thread=${thread}`);
    const option = card(page).locator('[data-question-option]').first();
    await expect(option).toBeVisible({ timeout: 30_000 });
    const before = [await frame(page).boundingBox(), await option.boundingBox()];
    expect(await shownAlt(page)).toEqual([]);
    release();
    await expect.poll(() => shownAlt(page)).toEqual(['Playing']);
    expect([await frame(page).boundingBox(), await option.boundingBox()]).toEqual(before);
  } finally {
    release();
    await context.close();
  }
});

test('a phone: the picture takes the card width, the captions under it', async ({ browser }) => {
  const page = await open(browser, 390, 844);
  try {
    const m = await card(page).evaluate((c) => {
      const f = c.querySelector('[data-question-seen-frame]')!.getBoundingClientRect();
      const l = c.querySelector('[data-question-seen-list]')!.getBoundingClientRect();
      const seen = c.querySelector('[data-question-seen]')!.getBoundingClientRect();
      return { frame: f.width, room: seen.width, listTop: l.top, frameBottom: f.bottom };
    });
    expect(Math.abs(m.frame - m.room)).toBeLessThanOrEqual(1);
    expect(m.listTop).toBeGreaterThanOrEqual(m.frameBottom);
  } finally {
    await page.context().close();
  }
});
