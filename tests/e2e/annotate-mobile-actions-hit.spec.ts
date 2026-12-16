/**
 * On a phone, the document's buttons (Global comment, Copy, Attachments) take
 * the taps (annotate, #5514).
 *
 * The buttons sit in a floated lane beside the title. The lane was
 * `position: static`, so its `z-30` did nothing, while the heading is
 * `position: relative` and spans the whole width of the page: it painted above
 * the float and took every tap, though its text ended well before the buttons.
 * `document.elementFromPoint` over the Global comment button returned the
 * `<h1>` at every point, and a tap opened nothing.
 *
 * A short `#` heading at 375 x 812 on a touch screen: each button is sampled on
 * a grid and must be the topmost element at every point, and a real tap on
 * Global comment opens the comment composer.
 *
 * Against the compiled binary under a temp HOME and PLANNOTATOR_DATA_DIR,
 * headless. Build the binary first (see inbox.spec.ts).
 */
import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

// Every first-run dialog already seen, so the page opens on the document.
const COOKIES: [string, string][] = [
  ['plannotator-plan-look-choice-resolved', 'true'],
  ['plannotator-plan-look-v2', 'resolved'],
  ['plannotator-grid-enabled', 'true'],
  ['plannotator-look-feel-announcement-seen', '2'],
  ['plannotator-announce-tui-herdr-seen', '1'],
  ['plannotator-announce-ask-session-seen', '1'],
  ['plannotator-announce-agent-tool-seen', '1'],
  ['plannotator-announce-inbox-seen', '1'],
  ['plannotator-vim-mode-announcement-seen', '2'],
  ['plannotator-plan-ai-announcement-seen', '1'],
  ['plannotator-permission-mode-configured', 'true'],
  ['plannotator-guide-intro-seen', '1'],
  ['plannotator-edit-mode-announcement-seen', '1'],
  ['plannotator-token-hover-announcement-seen', '1'],
];

test('annotate on a phone: the title does not cover the global comment, copy and attachments buttons', async ({ browser }) => {
  expect(existsSync(binary), 'build the scratch binary first').toBe(true);
  const root = inboxScratch('plannotator-mobile-actions-hit-e2e-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const file = join(root, 'notes.md');
  writeFileSync(file, '# Refund notes\n\nThe refund service retries a failed payout three times.\n');
  const ready = join(root, 'ready.jsonl');
  const child: ChildProcess = spawn(binary, ['annotate', file], {
    cwd: root,
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH ?? '', HOME: root,
      PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
      PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_READY_FILE: ready,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0', PLANNOTATOR_INBOX_CONNECT: '0',
    },
  });
  let url = '';
  try {
    await expect.poll(() => existsSync(ready) ? readFileSync(ready, 'utf8') : '', { timeout: 30_000 }).toContain('"url"');
    url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url;

    const context = await browser.newContext({
      viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, colorScheme: 'light',
    });
    await context.addCookies(COOKIES.map(([name, value]) => ({ name, value, url })));
    const page = await context.newPage();
    await page.goto(url);
    const article = page.locator('article[data-print-region="article"]');
    await expect(article.locator('h1')).toHaveText('Refund notes');

    const lane = article.locator('[data-sticky-actions]');
    await expect(lane.locator('button[title="Add global comment"]')).toBeVisible();

    // Every button in the lane is the topmost element across its whole box.
    const covered = await page.evaluate(() => {
      const lane = document.querySelector<HTMLElement>('article[data-print-region="article"] [data-sticky-actions]')!;
      const out: { button: string; hits: number; covered: number; by: string }[] = [];
      for (const button of Array.from(lane.querySelectorAll<HTMLElement>('button'))) {
        const r = button.getBoundingClientRect();
        let hits = 0;
        let covered = 0;
        let by = '';
        for (let i = 1; i <= 9; i++) {
          for (let j = 1; j <= 9; j++) {
            const el = document.elementFromPoint(r.left + (r.width * i) / 10, r.top + (r.height * j) / 10);
            hits++;
            if (!el || !button.contains(el)) { covered++; by ||= el ? el.tagName.toLowerCase() : 'nothing'; }
          }
        }
        out.push({ button: button.title || button.getAttribute('aria-label') || button.textContent?.trim() || '?', hits, covered, by });
      }
      return out;
    });
    expect(covered.length, 'the lane has its buttons').toBeGreaterThanOrEqual(2);
    for (const c of covered) {
      expect(c.covered, `"${c.button}" is covered at ${c.covered} of ${c.hits} points (by <${c.by}>)`).toBe(0);
    }

    // A real tap on Global comment opens the composer.
    const box = (await lane.locator('button[title="Add global comment"]').boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('[data-comment-popover] textarea')).toBeVisible();
    await context.close();
  } finally {
    await fetch(new URL('/api/exit', url || 'http://127.0.0.1:9'), { method: 'POST' }).catch(() => {});
    if (child.exitCode === null) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 5_000);
        child.once('exit', () => { clearTimeout(timer); done(); });
      });
      // inbox-guard: own child (the annotate CLI this test spawned, never an Inbox).
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await removeInboxScratch(root);
  }
});
