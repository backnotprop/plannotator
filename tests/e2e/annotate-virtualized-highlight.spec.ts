/**
 * Annotating an HTML page that builds only the part near the screen (a virtualized list: rows far from the
 * viewport are removed from the DOM and built again, with new nodes, when scrolled back).
 *
 * A comment's highlight and numbered badge used to be lost for good once its row scrolled away: scrolling back
 * showed the words with no highlight, and a reload with the saved draft did not bring it back. Failures to catch:
 * the highlight missing after scrolling back by hand, or after a reload with the restored draft once the row is
 * built; and anything scrolling the page by itself when the comment's row is not built.
 *
 * Against the compiled binary under a temp HOME and PLANNOTATOR_DATA_DIR, headless. Build the binary first (see
 * inbox.spec.ts).
 */
import { expect, test, type Frame, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

// Every first-run dialog already seen, so the page opens on the session.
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

const ROW = 200;
const COMMENT = 'Bob Tully owns the fern-api rollout here.';

/** 60 sections of 200px; only the ones on screen (plus two either side) exist in the page. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Harbor handbook</title><style>
html, body { margin: 0; height: 100%; font-family: sans-serif; }
#scroller { position: absolute; inset: 0; overflow-y: auto; }
#spacer { position: relative; max-width: 760px; margin: 0 auto; }
.row { position: absolute; left: 0; right: 0; height: ${ROW}px; box-sizing: border-box; padding: 18px 24px; }
.row p { margin: 0; line-height: 1.55; font-size: 15px; }
</style></head><body><div id="scroller"><div id="spacer"></div></div><script>
(function () {
  var N = 60, ROW = ${ROW}, OVERSCAN = 2, rows = {};
  var scroller = document.getElementById('scroller'), spacer = document.getElementById('spacer');
  spacer.style.height = (N * ROW) + 'px';
  function render() {
    var first = Math.max(1, Math.floor(scroller.scrollTop / ROW) + 1 - OVERSCAN);
    var last = Math.min(N, Math.ceil((scroller.scrollTop + scroller.clientHeight) / ROW) + OVERSCAN);
    for (var k in rows) { if (+k < first || +k > last) { spacer.removeChild(rows[k]); delete rows[k]; } }
    for (var i = first; i <= last; i++) {
      if (rows[i]) continue;
      var row = document.createElement('section');
      row.className = 'row'; row.id = 's' + i; row.style.top = ((i - 1) * ROW) + 'px';
      var p = document.createElement('p');
      p.textContent = 'Checkpoint ' + i + ' of the handbook. Marker phrase number ' + i + ' is here so every section has its own words.';
      row.appendChild(p); spacer.appendChild(row); rows[i] = row;
    }
  }
  scroller.addEventListener('scroll', render, { passive: true });
  render();
})();
</script></body></html>`;

async function pageFrame(page: Page): Promise<Frame> {
  await expect.poll(() => page.frames().some((f) => f.url() === 'about:srcdoc'), { timeout: 15_000 }).toBe(true);
  return page.frames().find((f) => f.url() === 'about:srcdoc')!;
}

/** Puts section n at the top of the page's own scroller. */
async function scrollToSection(frame: Frame, n: number) {
  await frame.evaluate(([n, row]) => { document.getElementById('scroller')!.scrollTop = (n - 1) * row; }, [n, ROW]);
}

/** The comment highlights and badges the viewer's overlay paints right now. */
async function painted(frame: Frame): Promise<{ highlights: number; badges: number }> {
  return frame.evaluate(() => {
    const host = document.querySelector('[data-plannotator-overlay-host]');
    const root = host && (host.shadowRoot ?? host);
    if (!root) return { highlights: 0, badges: 0 };
    const shown = (e: Element) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
    };
    return {
      highlights: Array.from(root.querySelectorAll('[data-pn-highlights] > .pn-hl-comment')).filter(shown).length,
      badges: Array.from(root.querySelectorAll('[data-pn-markers] > *')).filter(shown).length,
    };
  });
}

/** Drags across `phrase` in section n with the mouse. */
async function dragSelect(page: Page, frame: Frame, n: number, phrase: string) {
  const box = await frame.evaluate(([n, phrase]) => {
    const t = document.querySelector('#s' + n + ' p')!.firstChild as Text;
    const i = t.data.indexOf(phrase as string);
    const r = document.createRange();
    r.setStart(t, i);
    r.setEnd(t, i + (phrase as string).length);
    const rects = r.getClientRects();
    const a = rects[0]!, b = rects[rects.length - 1]!;
    return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
  }, [n, phrase] as const);
  const o = (await page.locator('iframe').first().boundingBox())!;
  await page.mouse.move(o.x + box.x1, o.y + box.y1);
  await page.mouse.down();
  await page.mouse.move(o.x + (box.x1 + box.x2) / 2, o.y + box.y1, { steps: 5 });
  await page.mouse.move(o.x + box.x2, o.y + box.y2, { steps: 5 });
  await page.mouse.up();
}

test('annotate: a comment highlight on a virtualized page comes back when its row is built again', async ({ browser }) => {
  expect(existsSync(binary), 'build the scratch binary first').toBe(true);
  const root = inboxScratch('plannotator-virtualized-highlight-e2e-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const file = join(root, 'handbook.html');
  writeFileSync(file, PAGE);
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
  let url: string | null = null;
  try {
    await expect.poll(() => existsSync(ready) ? readFileSync(ready, 'utf8') : '', { timeout: 30_000 }).toContain('"url"');
    url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url as string;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies(COOKIES.map(([name, value]) => ({ name, value, url: url! })));
    const page = await context.newPage();
    await page.goto(url, { timeout: 30_000 });
    const frame = await pageFrame(page);

    // A comment on section 40. The composer's textarea renders after it is placed and takes focus a tick
    // later, so the words go in with fill() on the textarea itself, not typed at whatever has focus: typed
    // too early they are lost, Save stays disabled, and the click on it would wait out the whole test.
    await scrollToSection(frame, 39);
    await expect.poll(() => frame.evaluate(() => !!document.getElementById('s40')), { message: 'section 40 built', timeout: 5_000 }).toBe(true);
    await dragSelect(page, frame, 40, 'Marker phrase number 40');
    await page.locator('button[title="Comment"]').click({ timeout: 10_000 });
    const composer = page.locator('[data-comment-popover]');
    await composer.getByPlaceholder('Add a comment...').fill(COMMENT, { timeout: 10_000 });
    await composer.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 10_000 });
    await expect(composer, 'composer closed after Save').toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => painted(frame), { message: 'highlight and badge after Save', timeout: 10_000 }).toEqual({ highlights: 1, badges: 1 });

    // Scrolled to the top: section 40 is thrown away, and its highlight with it.
    await scrollToSection(frame, 1);
    await expect.poll(() => frame.evaluate(() => !!document.getElementById('s40')), { message: 'section 40 removed', timeout: 5_000 }).toBe(false);
    await expect.poll(() => painted(frame), { message: 'nothing painted with section 40 away', timeout: 5_000 }).toEqual({ highlights: 0, badges: 0 });

    // From the top, a click on the comment in the list scrolls nothing: its row is not built.
    await page.mouse.move(700, 20);
    if (!(await page.locator('[data-annotation-panel]').isVisible().catch(() => false))) {
      await page.locator('button[title="Show annotations"]').click({ timeout: 10_000 });
    }
    await page.locator('[data-annotation-id][role=button]').filter({ hasText: COMMENT }).click({ timeout: 10_000 });
    await page.waitForTimeout(1_000);
    expect(await frame.evaluate(() => document.getElementById('scroller')!.scrollTop), 'the list click scrolled nothing').toBe(0);

    // Scrolled back: a new section 40 is built, and the highlight and its badge are back on it.
    await scrollToSection(frame, 39);
    await expect.poll(() => painted(frame), { message: 'highlight back on the rebuilt section 40', timeout: 3_000 }).toEqual({ highlights: 1, badges: 1 });

    // A reload with the saved draft, then scrolled to section 40: the highlight is back there too.
    await expect.poll(async () => (await fetch(new URL('/api/draft', url!))).text(), { message: 'draft saved', timeout: 15_000 }).toContain(COMMENT);
    await page.close();
    const again = await context.newPage();
    await again.goto(url, { timeout: 30_000 });
    await again.getByRole('button', { name: 'Restore', exact: true }).click({ timeout: 15_000 });
    const reloaded = await pageFrame(again);
    await expect.poll(() => reloaded.evaluate(() => !!document.getElementById('s1')), { message: 'reloaded page built', timeout: 5_000 }).toBe(true);
    expect(await painted(reloaded), 'nothing painted at the top after the reload').toEqual({ highlights: 0, badges: 0 });
    await scrollToSection(reloaded, 39);
    await expect.poll(() => painted(reloaded), { message: 'restored highlight on section 40', timeout: 3_000 }).toEqual({ highlights: 1, badges: 1 });
    await context.close();
  } finally {
    if (url) await fetch(new URL('/api/exit', url), { method: 'POST' }).catch(() => {});
    if (child.exitCode === null) {
      await new Promise((done) => { const timer = setTimeout(done, 5_000); child.once('exit', () => { clearTimeout(timer); done(undefined); }); });
      // inbox-guard: own child (the annotate CLI this test spawned, never an Inbox).
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await removeInboxScratch(root);
  }
});
