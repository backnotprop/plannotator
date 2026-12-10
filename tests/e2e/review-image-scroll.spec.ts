/**
 * Image cards in code review's All changes list keep still under the reader.
 *
 * Scrolling up, a picture card first draws as it enters at the top of the list.
 * It used to enter as a bare file header and then grow to its picture's height,
 * so everything the reader was looking at dropped by up to 529 px. The card's
 * height is known from the image sizes that ride the diff, so every step of the
 * wheel must move the rows on screen by exactly the scroll, no more.
 *
 * And the wheel over a picture with nothing to scroll inside must scroll the
 * list: a contained picture box once kept the wheel in Chromium.
 *
 * Nothing is mocked: `plannotator review` runs in a scratch git repository
 * under a temp PLANNOTATOR_DATA_DIR and HOME, with a PATH of its own, and
 * opens no browser. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { NO_BROWSER } from '../helpers/no-browser';

const repoRoot = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repoRoot, '.local/plannotator'));

const FIRST_RUN: Record<string, string> = {
  'plannotator-announce-agent-tool-seen': '1',
  'plannotator-announce-ask-session-seen': '1',
  'plannotator-announce-inbox-seen': '1',
  'plannotator-announce-tui-herdr-seen': '1',
  'plannotator-auto-viewed-notice-seen': '1',
  'plannotator-edit-mode-announcement-seen': '3',
  'plannotator-guide-hint-acked': 'true',
  'plannotator-guide-intro-seen': '2',
  'plannotator-plan-look-choice-resolved': 'true',
  'plannotator-review-dest-spotlight-seen': '1',
  'plannotator-token-hover-announcement-seen': '1',
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A 640 px wide PNG in bands; `mark` adds a block so Before and After differ. */
function png(height: number, shade: number, mark: boolean): Buffer {
  const width = 640;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const block = mark && x > 360 && x < 540 && y > height * 0.2 && y < height * 0.6;
      const band = Math.floor(y / 40) % 2 === 0 ? shade : shade * 0.7;
      row[1 + x * 3] = block ? 250 : band;
      row[2 + x * 3] = block ? 200 : band;
      row[3 + x * 3] = block ? 20 : 160;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function source(n: number, after: boolean): string {
  const lines = [`// berth module ${n}`, `export const module${n} = {`];
  for (let i = 0; i < 90; i++) {
    lines.push(after && i >= 10 && i < 50 ? `  slot${i}: { berth: ${i + n}, crane: "updated-${n}-${i}" },` : `  slot${i}: { berth: ${i + n}, crane: "c-${n}-${i}" },`);
  }
  lines.push('};', '');
  return lines.join('\n');
}

function ownPath(root: string): string {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const found = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, 'git'))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
  if (found) symlinkSync(found, join(bin, 'git'));
  return [bin, '/usr/bin', '/bin'].join(delimiter);
}

function git(cwd: string, args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
}

/** Code files with tall changed pictures between them, and one added picture (a single pane). */
const ORDER = ['S', 'S', 'P900', 'S', 'S', 'P480', 'S', 'S', 'P300', 'S', 'A300', 'S', 'S', 'P200', 'S', 'S'];

function buildRepo(root: string): string {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'harbor'), { recursive: true });
  git(repo, ['init', '-q']);
  git(repo, ['branch', '-M', 'main']);
  git(repo, ['config', 'user.email', 'charlie@harbor.example']);
  git(repo, ['config', 'user.name', 'Charlie Dunn']);
  const name = (kind: string, i: number) => {
    const n = String(i + 1).padStart(2, '0');
    return kind === 'S' ? `harbor/f${n}-berth.ts` : `harbor/f${n}-chart-${kind.slice(1)}px.png`;
  };
  ORDER.forEach((kind, i) => {
    if (kind === 'S') writeFileSync(join(repo, name(kind, i)), source(i, false));
    else if (kind.startsWith('P')) writeFileSync(join(repo, name(kind, i)), png(Number(kind.slice(1)), 120 + i * 5, false));
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'Harbor berth planner']);
  ORDER.forEach((kind, i) => {
    if (kind === 'S') writeFileSync(join(repo, name(kind, i)), source(i, true));
    else writeFileSync(join(repo, name(kind, i)), png(Number(kind.slice(1)), 120 + i * 5, true));
  });
  git(repo, ['add', '-N', '.']);
  return repo;
}

async function withReview(browser: Browser, run: (page: Page) => Promise<void>) {
  test.skip(!existsSync(binary), `compile the binary first: ${binary}`);
  const root = mkdtempSync(join(tmpdir(), 'plannotator-image-scroll-'));
  const repo = buildRepo(root);
  const readyFile = join(root, 'ready.jsonl');
  let child: ChildProcess | undefined;
  try {
    child = spawn(binary, ['review'], {
      cwd: repo,
      stdio: 'ignore',
      env: {
        PATH: ownPath(root),
        HOME: root,
        PLANNOTATOR_TEST_SANDBOX: root,
        PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
        PLANNOTATOR_DATA_DIR: join(root, 'data'),
        PLANNOTATOR_READY_FILE: readyFile,
        PLANNOTATOR_BROWSER: NO_BROWSER,
        PLANNOTATOR_SKIP_BROWSER_OPEN: '1',
        NO_BROWSER,
        PLANNOTATOR_REMOTE: '0',
        PLANNOTATOR_UPDATE_CHECK: '0',
      },
    });
    await expect.poll(() => (existsSync(readyFile) ? readFileSync(readyFile, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
    const url = (JSON.parse(readFileSync(readyFile, 'utf8').trim().split('\n')[0]!) as { url: string }).url;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await context.addCookies(Object.entries(FIRST_RUN).map(([name, value]) => ({ name, value, url })));
    const page = await context.newPage();
    await page.goto(url);
    await expect.poll(() => page.evaluate(() => !!document.querySelector('diffs-container')?.shadowRoot?.querySelector('[data-line]')), { timeout: 30_000 }).toBe(true);
    await installListHelpers(page);
    await run(page);
    await context.close();
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((done) => child!.once('exit', () => done()));
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise((done) => setTimeout(done, 5_000))]);
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

type ListWindow = Window & {
  __list: {
    scroller(): HTMLElement;
    /** Pick the topmost row fully on screen as the marker; its top in px. */
    pick(): number | null;
    /** The marker's top now, and the list's scroll position. */
    read(): { y: number | null; scrollTop: number };
  };
};

/** The All changes list and a marker row on it, read through the cards' shadow roots. */
async function installListHelpers(page: Page) {
  await page.evaluate(() => {
    let marker: Element | null = null;
    const scroller = () =>
      [...document.querySelectorAll<HTMLElement>('div')].find((d) => d.scrollHeight > d.clientHeight + 1000 && /auto|scroll/.test(getComputedStyle(d).overflowY))!;
    (window as unknown as ListWindow).__list = {
      scroller,
      pick() {
        const box = scroller().getBoundingClientRect();
        let best: Element | null = null;
        let bestTop = Infinity;
        for (const card of document.querySelectorAll('diffs-container')) {
          for (const row of card.shadowRoot?.querySelectorAll('[data-line]') ?? []) {
            const r = row.getBoundingClientRect();
            if (r.height === 0 || r.top < box.top + 60 || r.bottom > box.bottom - 10) continue;
            if (r.top < bestTop) {
              bestTop = r.top;
              best = row;
            }
          }
        }
        marker = best;
        return best ? bestTop : null;
      },
      read() {
        return { y: marker?.isConnected ? marker.getBoundingClientRect().top : null, scrollTop: scroller().scrollTop };
      },
    };
  });
}

/** Wait until the list's scroll position holds over two frames. */
async function settle(page: Page) {
  let last = -1;
  for (let i = 0; i < 25; i++) {
    const now = await page.evaluate(() => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(Math.round((window as unknown as ListWindow).__list.scroller().scrollTop))))));
    if (now === last) return;
    last = now;
  }
}

test('scrolling up past picture cards moves the rows on screen by exactly the scroll', async ({ browser }) => {
  test.setTimeout(120_000);
  await withReview(browser, async (page) => {
    // From the very end, so every picture card is first drawn while scrolling up:
    // until the list rests at its foot and its height holds.
    let lastHeight = -1;
    for (let i = 0; i < 20; i++) {
      const end = await page.evaluate(() => {
        const list = (window as unknown as ListWindow).__list.scroller();
        list.scrollTop = list.scrollHeight;
        return list.scrollHeight;
      });
      await settle(page);
      const atFoot = await page.evaluate(() => {
        const list = (window as unknown as ListWindow).__list.scroller();
        return list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
      });
      if (atFoot && end === lastHeight) break;
      lastHeight = end;
    }
    // Over the diff on the list's left side, well clear of the minimap's margin at its right.
    const box = await page.evaluate(() => {
      const r = (window as unknown as ListWindow).__list.scroller().getBoundingClientRect();
      return { x: r.left + Math.min(240, r.width * 0.25), y: r.top + r.height / 2 };
    });
    await page.mouse.move(box.x, box.y);
    const shifts: string[] = [];
    let cardsPassed = 0;
    for (let step = 0; step < 80; step++) {
      await settle(page);
      const before = await page.evaluate(() => {
        const list = (window as unknown as ListWindow).__list;
        return { y: list.pick(), scrollTop: list.read().scrollTop };
      });
      if (before.scrollTop <= 0) break;
      const cardsBefore = await page.locator('[data-image-diff-preview]').count();
      await page.mouse.wheel(0, -300);
      // The step has landed once the list moved (a step that does not move it
      // is caught below as rows that stayed put), then it settles.
      await page
        .waitForFunction((top) => (window as unknown as ListWindow).__list.scroller().scrollTop !== top, before.scrollTop, { timeout: 1_000 })
        .catch(() => {});
      await settle(page);
      const after = await page.evaluate(() => (window as unknown as ListWindow).__list.read());
      if ((await page.locator('[data-image-diff-preview]').count()) !== cardsBefore) cardsPassed += 1;
      if (before.y == null || after.y == null) continue;
      // The row on screen moves down by the scroll and by nothing else. The scroll
      // is what the list really scrolled (an engine may scale a wheel step, and a
      // picture box that scrolls inside takes a step itself), or the wheel step
      // when the list corrected scrollTop to keep the rows still (invisible and
      // fine). A card growing above the reader matches neither. The real scroll
      // counts only when it is no more than one step up: a jump the list makes by
      // itself is a real scroll too, and must still be caught.
      const moved = after.y - before.y;
      const scrolled = before.scrollTop - after.scrollTop;
      const wheelStep = Math.min(300, before.scrollTop);
      const oneStepAtMost = scrolled >= 0 && scrolled <= wheelStep + 2;
      const shift = oneStepAtMost && Math.abs(moved - scrolled) <= Math.abs(moved - wheelStep) ? moved - scrolled : moved - wheelStep;
      if (Math.abs(shift) > 2) shifts.push(`step ${step} (wheel ${Math.round(wheelStep)} px): rows moved ${Math.round(shift)} px beyond the scroll`);
    }
    expect(cardsPassed, 'the walk up must pass picture cards to prove anything').toBeGreaterThan(0);
    expect(shifts).toEqual([]);
  });
});

test('the wheel over a picture with nothing to scroll inside scrolls the list', async ({ browser }) => {
  await withReview(browser, async (page) => {
    // The added picture: one pane, as wide as the list.
    const card = page.locator('diffs-container').filter({ hasText: 'f11-chart-300px.png' });
    for (let i = 0; i < 60 && (await card.locator('[data-image-viewport]').count()) === 0; i++) {
      await page.evaluate(() => {
        (window as unknown as ListWindow).__list.scroller().scrollTop += 600;
      });
      await page.waitForTimeout(150);
    }
    const viewport = card.locator('[data-image-viewport]').first();
    await viewport.scrollIntoViewIfNeeded();
    await expect(page.locator('[data-image-side="new"] img').first()).toBeVisible();
    const target = (await viewport.boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
    const start = await page.evaluate(() => (window as unknown as ListWindow).__list.scroller().scrollTop);
    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(80);
    }
    await expect.poll(() => page.evaluate(() => (window as unknown as ListWindow).__list.scroller().scrollTop)).toBeGreaterThan(start + 300);
  });
});
