/**
 * A saved comment on a few words inside a code block keeps its highlight when
 * the colours land after it was drawn, in Chromium and WebKit: on an Inbox
 * message, on an Inbox file, and in annotate after a reload and Restore. The
 * words occur twice in the block and the comment is on the second copy, with
 * another block before it. The colours' worker is held until the highlight is
 * drawn on the plain code, so the order is always the same.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Browser, type Page } from './inbox-test';
import { startWorld, stopWorld } from './inbox-comments-list-world';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const WORDS = 'retries: 3';
const CODE = ['const card = { retries: 3 };', 'const bank = { retries: 3 };', 'export { card, bank };'].join('\n');
const SECOND = CODE.lastIndexOf(WORDS);
const DOC = ['# Retry limits', '', '```ts', 'type Limit = { retries: number };', '```', '', 'Per method:', '', '```ts', CODE, '```', ''].join('\n');

/** A page whose workers answer only once `land()` is called. */
async function heldPage(browser: Browser, url: string): Promise<{ page: Page; land: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([
    ['plannotator-plan-look-choice-resolved', 'true'], ['plannotator-plan-look-v2', 'resolved'], ['plannotator-grid-enabled', 'true'],
    ['plannotator-look-feel-announcement-seen', '2'], ['plannotator-announce-tui-herdr-seen', '1'], ['plannotator-announce-ask-session-seen', '1'],
    ['plannotator-announce-agent-tool-seen', '1'], ['plannotator-announce-inbox-seen', '1'], ['plannotator-vim-mode-announcement-seen', '2'],
    ['plannotator-plan-ai-announcement-seen', '1'], ['plannotator-permission-mode-configured', 'true'], ['plannotator-guide-intro-seen', '1'],
    ['plannotator-edit-mode-announcement-seen', '1'], ['plannotator-token-hover-announcement-seen', '1'],
  ].map(([name, value]) => ({ name: name!, value: value!, url: new URL(url).origin })));
  await context.addInitScript(() => {
    const held: (() => void)[] = [];
    let open = false;
    const target = window as unknown as { Worker: typeof Worker; landColours: () => void };
    target.landColours = () => {
      open = true;
      for (const answer of held.splice(0)) answer();
    };
    target.Worker = class extends Worker {
      override addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void {
        if (type !== 'message' || typeof listener !== 'function') return super.addEventListener(type, listener, options);
        super.addEventListener(type, (event: Event) => (open ? listener(event) : void held.push(() => listener(event))), options);
      }
    };
  });
  const page = await context.newPage();
  return { page, land: () => page.evaluate(() => (window as unknown as { landColours: () => void }).landColours()) };
}

interface Drawn {
  coloured: boolean;
  text: string;
  start: number;
}

/** The highlight in the code block under `scope`: its words and where in the code they start. */
const drawn = (page: Page, scope: string): Promise<Drawn | null> =>
  page.evaluate(({ scope, first }) => {
    const code = [...document.querySelectorAll(`${scope} code.pn-code`)].find((el) => el.textContent!.startsWith(first));
    if (!code) return null;
    const marks = [...code.querySelectorAll('mark[data-highlight-id], mark[data-bind-id]')];
    const before = document.createRange();
    before.setStart(code, 0);
    if (marks[0]) before.setEndBefore(marks[0]);
    return { coloured: code.querySelector('span[style]') !== null, text: marks.map((mark) => mark.textContent).join(''), start: marks[0] ? before.toString().length : -1 };
  }, { scope, first: CODE.split('\n')[0]! });

async function commentOnSecondCopy(page: Page, scope: string): Promise<void> {
  await expect.poll(async () => (await drawn(page, scope))?.coloured).toBe(true);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const at = await page.evaluate(({ scope, first, start, length }) => {
    const code = [...document.querySelectorAll(`${scope} code.pn-code`)].find((el) => el.textContent!.startsWith(first))!;
    code.scrollIntoView({ block: 'center' });
    const boxOf = (offset: number) => {
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let left = offset;
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (left < node.length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          return range.getBoundingClientRect();
        }
        left -= node.length;
      }
      throw new Error(`no character at ${offset}`);
    };
    const from = boxOf(start);
    const to = boxOf(start + length - 1);
    return { x1: from.left + 1, y1: from.top + from.height / 2, x2: to.right - 1, y2: to.top + to.height / 2 };
  }, { scope, first: CODE.split('\n')[0]!, start: SECOND, length: WORDS.length });
  await page.mouse.move(at.x1, at.y1);
  await page.mouse.down();
  await page.mouse.move(at.x2, at.y2, { steps: 8 });
  await page.mouse.up();
  await page.locator('.annotation-toolbar').getByRole('button', { name: 'Comment' }).click();
  const box = page.locator('[data-comment-popover] textarea');
  await box.fill('Banks need five.');
  await box.press('ControlOrMeta+Enter');
  await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
  expect(await drawn(page, scope)).toEqual({ coloured: true, text: WORDS, start: SECOND });
}

/** The page's next write to `path`. */
const saved = (page: Page, path: string) =>
  page.waitForResponse((response) => response.url().includes(path) && response.request().method() === 'POST' && response.ok());

/** Drawn on the plain code, then still there, over the same words, once the colours are. */
async function keptAsColoursLand(page: Page, scope: string, land: () => Promise<void>): Promise<void> {
  await expect.poll(() => drawn(page, scope), { intervals: [20] }).toEqual({ coloured: false, text: WORDS, start: SECOND });
  await land();
  await expect.poll(async () => (await drawn(page, scope))?.coloured).toBe(true);
  expect(await drawn(page, scope)).toEqual({ coloured: true, text: WORDS, start: SECOND });
}

test('an Inbox message and an Inbox file', async ({ browser }) => {
  const world = await startWorld();
  try {
    writeFileSync(join(world.project, 'docs', 'limits.md'), DOC);
    const sent = await world.agent.send({ project_path: world.project, subject: 'Retry limits', thread: 'limits', body: DOC, attachments: ['docs/limits.md'] });
    const model = (await (await fetch(new URL(`/api/inbox/threads/${sent.thread_id}/attachments`, world.url))).json()) as { attachments: { id: string }[] };
    const thread = `${world.url}#thread=${sent.thread_id}`;
    for (const [url, scope] of [
      [thread, `[data-message-id="${sent.message_id}"]`],
      [`${thread}&file=${model.attachments[0]!.id}&view=full`, '[data-attachment-pane]'],
    ] as const) {
      const made = await heldPage(browser, world.url);
      await made.page.goto(url);
      await made.land();
      const kept = saved(made.page, 'annotations');
      await commentOnSecondCopy(made.page, scope);
      await kept;
      await made.page.context().close();

      const opened = await heldPage(browser, world.url);
      await opened.page.goto(url);
      await keptAsColoursLand(opened.page, scope, opened.land);
      await opened.page.context().close();
    }
  } finally {
    await stopWorld(world);
  }
});

test('annotate, reloaded and restored', async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-code-comment-restore-e2e-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const file = join(root, 'limits.md');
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
  try {
    await expect.poll(() => (existsSync(ready) ? readFileSync(ready, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
    const url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url as string;
    const { page, land } = await heldPage(browser, url);
    await page.goto(url);
    await land();
    const kept = saved(page, '/api/draft');
    await commentOnSecondCopy(page, 'article');
    await kept;
    await page.reload();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await keptAsColoursLand(page, 'article', land);
    await page.context().close();
  } finally {
    child.kill('SIGTERM');
    await removeInboxScratch();
  }
});
