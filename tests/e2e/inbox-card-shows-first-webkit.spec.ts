/**
 * A question's `Shows:` pictures above its choices on an iPhone in WebKit (the owner's pick "One large", 2026-12-18).
 *
 * What regresses if this fails: the first screen loses the question or the picture, or ends on the pictures with
 * nothing that says the card goes on (a dead end); a tapped caption stops bringing its picture up; the card's foot
 * (Accept recommended) cannot be reached above the window's bottom bar.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { devices, expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const CARD = [':::question', 'Should radio call recordings open in this player?', '',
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
  const root = inboxScratch('plannotator-inbox-card-shows-first-webkit-e2e-');
  const env = {
    PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, NO_ANON_PING: '1', PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: '1',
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
  const sent = await claude.send({ project_path: project, subject: 'Radio call recordings: the player is built', thread: 'shows-first-phone', body: `The player is built.\n\n${CARD}` });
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
const shownAlt = (page: Page) => frame(page).evaluate((f) => [...f.querySelectorAll('img')].filter((img) => (img.parentElement as HTMLElement).style.opacity === '1' && img.complete && img.naturalWidth > 0).map((img) => img.alt));
/** The lowest point the person sees: the window's edge, or the top of the bar at its foot. */
const seenBottom = (page: Page) => page.evaluate(() => Math.min(innerHeight, ...[...document.querySelectorAll('.ib-pfoot')].map((f) => f.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top)));

test('iPhone: the first screen has the question, the picture and the card going on; a caption swaps it; Accept recommended is in reach', async ({ browser }) => {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 15'];
  const context = await browser.newContext({ ...iphone, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}#thread=${thread}`);
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    await card(page).scrollIntoViewIfNeeded();
    await expect.poll(() => shownAlt(page)).toEqual(['Playing']);
    const bottom = await seenBottom(page);
    const m = await card(page).evaluate((c) => {
      const seen = c.querySelector('[data-question-seen]')!;
      return {
        prompt: c.querySelector('[data-question-part="prompt"]')!.getBoundingClientRect().top,
        frame: c.querySelector('[data-question-seen-frame]')!.getBoundingClientRect(),
        width: seen.getBoundingClientRect().width,
        after: (seen.nextElementSibling ?? seen.parentElement!.nextElementSibling)!.getBoundingClientRect().top,
      };
    });
    expect(m.prompt).toBeGreaterThanOrEqual(0);
    expect(m.frame.bottom).toBeLessThanOrEqual(bottom);
    expect(Math.abs(m.frame.width - m.width)).toBeLessThanOrEqual(1);
    expect(m.after).toBeLessThan(bottom - 8);

    const caption = card(page).locator('[data-question-seen-pick]', { hasText: 'Commenting on a stretch' });
    await caption.tap();
    await expect(caption).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => shownAlt(page)).toEqual(['Commenting on a stretch']);

    const accept = card(page).getByRole('button', { name: 'Accept recommended', exact: true });
    await accept.scrollIntoViewIfNeeded();
    const box = (await accept.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(await seenBottom(page));
    expect(await accept.evaluate((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
