/**
 * The copy shimmer in a real engine (annotate; Chromium, and WebKit from the config's webkit list).
 *
 * Failures to catch: the light's layer or the marks' restyle written to the page while the copy event runs (in
 * Safari, markup added then can land in the copied rich text); no light over a native selection, or over a pending
 * highlight on a code block of more than 20 lines (one mark per syntax token); a light left behind; a light with
 * reduced motion, or with Settings' Copy shimmer off; the copy's text changed (Chromium, which can read it back).
 *
 * Against the compiled binary under a temp HOME and PLANNOTATOR_DATA_DIR, headless. Build the binary first (see
 * inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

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
  ['plannotator-theme', 'dark'],
];

const CODE = Array.from({ length: 30 }, (_, i) => `const step${i} = await payouts.retry({ attempt: ${i}, reason: "timeout" });`).join('\n');
const DOC = `# Refund flow notes\n\nThe refund service retries a failed payout three times before it gives up.\n\n\`\`\`ts\n${CODE}\n\`\`\`\n`;

type Seen = { during: { layer: boolean; styled: boolean }[]; seen: string[]; lines: string[] };

async function open(browser: Browser, extraCookies: [string, string][] = []): Promise<{ page: Page; done: () => Promise<void> }> {
  expect(existsSync(binary), 'build the scratch binary first').toBe(true);
  const root = inboxScratch('plannotator-copy-shimmer-e2e-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const file = join(root, 'notes.md');
  writeFileSync(file, DOC);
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
  await expect.poll(() => (existsSync(ready) ? readFileSync(ready, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
  const url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url as string;
  // No preference stated: a headless WebKit on Linux otherwise reports reduced motion.
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'no-preference' });
  if (browser.browserType().name() === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  await context.addCookies([...COOKIES, ...extraCookies].map(([name, value]) => ({ name, value, url })));
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.getByText('The refund service retries', { exact: false }).first()).toBeVisible();
  return {
    page,
    done: async () => {
      await context.close();
      await fetch(new URL('/api/exit', url), { method: 'POST' }).catch(() => {});
      if (child.exitCode === null) {
        await new Promise((d) => { const timer = setTimeout(d, 5_000); child.once('exit', () => { clearTimeout(timer); d(undefined); }); });
        // inbox-guard: own child (the annotate CLI this test spawned, never an Inbox).
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      await removeInboxScratch(root);
    },
  };
}

/**
 * Watches the next copy: what the page holds when the copy event has run every listener (a window listener added
 * after the shimmer's runs after it), and every light that comes after (the attribute on the layer or the marks).
 */
async function watch(page: Page): Promise<void> {
  // Frames at their steady pace first: a page still busy from loading (headless WebKit's first frames come a second
  // apart) draws a copy's frame too late, and a light that late is not played.
  await page.evaluate(async () => {
    let last = performance.now();
    for (let quick = 0, i = 0; quick < 3 && i < 600; i++) {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      const t = performance.now();
      quick = t - last < 50 ? quick + 1 : 0;
      last = t;
    }
  });
  await page.evaluate(() => {
    const w = window as unknown as { __shimmer: { during: { layer: boolean; styled: boolean }[]; seen: string[]; lines: string[] } };
    w.__shimmer = { during: [], seen: [], lines: [] };
    window.addEventListener('copy', () => {
      w.__shimmer.during.push({
        layer: document.querySelector('[data-pn-copy-shimmer]') !== null,
        styled: Array.from(document.querySelectorAll<HTMLElement>('mark, [data-highlight-id]')).some((m) => m.style.backgroundImage !== ''),
      });
    });
    new MutationObserver((records) => {
      for (const r of records) {
        const els = r.type === 'attributes' ? [r.target as Element] : Array.from(r.addedNodes).filter((n): n is Element => n instanceof Element);
        for (const el of els) {
          const value = el.getAttribute('data-pn-copy-shimmer');
          if (value) { w.__shimmer.seen.push(value); w.__shimmer.lines.push(el.getAttribute('data-lines') ?? ''); }
        }
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-pn-copy-shimmer'] });
  });
}

async function copyNow(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+c');
  // An engine whose headless build maps no copy key still runs the copy command.
  await page.waitForTimeout(100);
  const fired = await page.evaluate(() => (window as unknown as { __shimmer: Seen }).__shimmer.during.length);
  if (fired === 0) await page.evaluate(() => document.execCommand('copy'));
}

async function result(page: Page): Promise<Seen & { left: boolean }> {
  await page.waitForTimeout(900);
  return page.evaluate(() => ({
    ...(window as unknown as { __shimmer: Seen }).__shimmer,
    left: document.querySelector('[data-pn-copy-shimmer]') !== null
      || Array.from(document.querySelectorAll<HTMLElement>('mark, [data-highlight-id]')).some((m) => m.style.backgroundImage !== ''),
  }));
}

/** Selects the first paragraph's text the way a script does (no drag, so the Viewer makes no pending highlight). */
async function selectParagraph(page: Page): Promise<string> {
  return page.evaluate(() => {
    const p = Array.from(document.querySelectorAll('p')).find((el) => el.textContent?.includes('The refund service retries'))!;
    const range = document.createRange();
    range.selectNodeContents(p);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
}

test('a native selection: no light during the copy event, one after it, gone once it has passed; the copy is untouched', async ({ browser, browserName }) => {
  const { page, done } = await open(browser);
  try {
    await watch(page);
    const text = await selectParagraph(page);
    await copyNow(page);
    const r = await result(page);
    expect(r.during, 'the copy event ran').not.toHaveLength(0);
    expect(r.during[0], 'nothing written while the copy event runs').toEqual({ layer: false, styled: false });
    expect(r.seen, 'one light after the copy').toEqual(['sweep']);
    expect(r.left, 'nothing left behind').toBe(false);
    if (browserName === 'chromium') {
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
      const html = await page.evaluate(async () => {
        const items = await navigator.clipboard.read();
        const item = items.find((i) => i.types.includes('text/html'));
        return item ? (await item.getType('text/html')).text() : '';
      });
      expect(html).not.toContain('data-pn-copy-shimmer');
    }
  } finally {
    await done();
  }
});

test('a pending highlight over more than 20 lines of code plays under its marks, and gives them their style back', async ({ browser }) => {
  const { page, done } = await open(browser);
  try {
    // Where the code's first word starts and its last line ends (the text is split into syntax tokens).
    const ends = await page.evaluate(() => {
      const code = document.querySelector('pre code')!;
      code.scrollIntoView({ block: 'start' });
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      while (walker.nextNode()) if ((walker.currentNode as Text).data.trim()) texts.push(walker.currentNode as Text);
      const box = (node: Text, start: number, end: number) => {
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, end);
        return range.getBoundingClientRect();
      };
      const firstText = texts[0]!;
      const lastText = texts[texts.length - 1]!;
      const a = box(firstText, 0, 1);
      const b = box(lastText, lastText.data.trimEnd().length - 1, lastText.data.trimEnd().length);
      return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right, y2: b.top + b.height / 2 };
    });
    await page.mouse.move(ends.x1, ends.y1);
    await page.mouse.down();
    await page.mouse.move(ends.x2, ends.y2, { steps: 20 });
    await page.mouse.up();
    await expect(page.locator('.annotation-toolbar')).toBeVisible();
    await watch(page);
    await copyNow(page);
    const r = await result(page);
    expect(r.during, 'the copy event ran').not.toHaveLength(0);
    expect(r.during[0], 'nothing restyled while the copy event runs').toEqual({ layer: false, styled: false });
    expect(r.seen, 'the light under the marks').toEqual(['marks']);
    expect(Number(r.lines[0]), 'over every highlighted line').toBeGreaterThan(20);
    expect(r.left, 'the marks have their own style back').toBe(false);
  } finally {
    await done();
  }
});

test('reduced motion plays no light', async ({ browser }) => {
  const { page, done } = await open(browser);
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await watch(page);
    await selectParagraph(page);
    await copyNow(page);
    const r = await result(page);
    expect(r.during, 'the copy event ran').not.toHaveLength(0);
    expect(r.seen).toEqual([]);
  } finally {
    await done();
  }
});

test('Settings → Display → Copy shimmer off plays no light', async ({ browser }) => {
  const { page, done } = await open(browser, [['plannotator-copy-shimmer', 'false']]);
  try {
    await watch(page);
    await selectParagraph(page);
    await copyNow(page);
    const r = await result(page);
    expect(r.during, 'the copy event ran').not.toHaveLength(0);
    expect(r.seen).toEqual([]);
  } finally {
    await done();
  }
});
