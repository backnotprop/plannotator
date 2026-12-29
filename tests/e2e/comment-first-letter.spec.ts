/**
 * Type-to-comment: with words selected, typing opens the comment box, and every letter is in it once and in order.
 *
 *  - The first letter doubled ("HHold this") where the box's code loads apart from the page (the share portal, the
 *    Inbox): a hidden field took the focus inside the key press, so the browser typed the letter there too.
 *  - The next letters were lost ("Hld this"): the box took the focus a task or two after the first key, and a key
 *    pressed before that landed on the page.
 *  - A comment not sent yet on the same words lost the first letter ("it breaks" and "Hold" gave "it breaksold").
 *
 * Runs the compiled binary: the Inbox (a message, with the box's code in, and held back until the typing is done; and
 * an attached file), annotate (Markdown, and an HTML page, whose keys reach the page from its frame) and plan review.
 * Build the binary first (see inbox.spec.ts).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Frame, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const WORDS = 'Keep the ledger flag on';
const DOC = `# Cutover\n\nThe cutover is on Thursday.\n\n${WORDS} until then.\n\n\`\`\`sh\nledger set on\n\`\`\`\n\nTo undo it:\n\n\`\`\`sh\nledger set off\n\`\`\`\n`;
const DIFF_DOC = (step: string) => `# Rollout\n\nUpper step ${step}.\n\nThis stays.\n\nLower step ${step}.\n`;
const TYPED = 'Hold this';
const BOX_CHUNK = /\/CommentPopover-[^/]*\.js$/;

type Surface = 'message' | 'file' | 'annotate' | 'html' | 'plan';
const urls = {} as Record<Surface | 'diff', string>;
const ends: (() => Promise<unknown>)[] = [];

/** A one-off `plannotator` session in a scratch folder: its address. */
async function session(root: string, name: string, args: string[], stdin?: string, data = name): Promise<string> {
  const ready = join(root, `${name}.jsonl`);
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, `data-${data}`), PLANNOTATOR_READY_FILE: ready, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0', PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const child = spawn(binary, args, { cwd: root, env, stdio: ['pipe', 'ignore', 'ignore'] });
  const exited = new Promise((done) => child.once('exit', done));
  ends.push(() => {
    // inbox-guard: own child (the CLI this test spawned, never an Inbox)
    child.kill('SIGTERM');
    return exited;
  });
  child.stdin.end(stdin ?? '');
  await expect.poll(() => (existsSync(ready) ? readFileSync(ready, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
  return (JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!) as { url: string }).url;
}

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-first-letter-e2e-');
  const docs = join(root, 'docs');
  mkdirSync(docs);
  writeFileSync(join(docs, 'cutover.md'), DOC);
  writeFileSync(join(docs, 'cutover.html'), `<!doctype html><title>Cutover</title><h1>Cutover</h1><p>${WORDS} until then.</p>`);
  urls.annotate = await session(root, 'annotate', ['annotate', join(docs, 'cutover.md')]);
  urls.html = await session(root, 'html', ['annotate', join(docs, 'cutover.html')]);
  const planned = (plan: string) => JSON.stringify({ session_id: 'e2e', transcript_path: join(root, 't.jsonl'), cwd: root, permission_mode: 'plan', hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan } });
  urls.plan = await session(root, 'plan', [], planned(DOC));
  // The same plan twice: the second shows what changed.
  await session(root, 'diff-1', [], planned(DIFF_DOC('one')), 'diff');
  urls.diff = await session(root, 'diff-2', [], planned(DIFF_DOC('two')), 'diff');

  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  ends.push(() => claude.close());
  const project = scratchProject(join(root, 'src'), 'billing');
  writeFileSync(join(project, 'cutover.md'), DOC);
  const message = await claude.send({ project_path: project, subject: 'Cutover', thread: 'message', body: DOC });
  const file = await claude.send({ project_path: project, subject: 'The file', thread: 'file', body: 'It is attached.', attachments: ['cutover.md'] });
  urls.message = `${started.stdout.trim()}#thread=${message.thread_id}`;
  urls.file = `${started.stdout.trim()}#thread=${file.thread_id}`;
});

test.afterAll(async () => {
  for (const end of ends) await end().catch(() => {});
  await removeInboxScratch();
});

/** Drags across the words until the toolbar is there. */
async function select(page: Page, surface: Surface): Promise<void> {
  const within: Record<Surface, () => Page | Frame | ReturnType<Page['locator']> | ReturnType<Page['frameLocator']>> = {
    message: () => page.locator('[data-message-id]'),
    file: () => page.locator('[data-attachment-pane]'),
    annotate: () => page.locator('article'),
    plan: () => page.locator('article'),
    html: () => page.frameLocator('iframe').first(),
  };
  const words = within[surface]().getByText(WORDS).first();
  await expect(words).toBeVisible();
  // The page's own scripts may still be settling under a first drag.
  await expect(async () => {
    const rect = (await words.boundingBox())!;
    // The end is measured, and the drag keeps to the upper part of the line: a draft's badge is over the lower one.
    const width = await words.evaluate((el, upTo) => {
      const range = document.createRange();
      range.setStart(el, 0);
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let left = upTo; texts.nextNode(); left -= texts.currentNode.nodeValue!.length) {
        const text = texts.currentNode as Text;
        if (text.length < left) continue;
        range.setStart(text, left - 1);
        range.setEnd(text, left);
        break;
      }
      return range.getBoundingClientRect().right - el.getBoundingClientRect().left;
    }, 'Keep the ledger'.length);
    await page.mouse.move(rect.x + 2, rect.y + rect.height / 4);
    await page.mouse.down();
    await page.mouse.move(rect.x + width - 1, rect.y + rect.height / 4, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.annotation-toolbar')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

const box = (page: Page) => page.locator('[data-comment-popover] textarea');

/** No announcement or first choice lies over the page. */
async function nothingNew(page: Page, url: string): Promise<void> {
  const seen = ['announce-tui-herdr-seen', 'announce-inbox-seen', 'announce-ask-session-seen', 'announce-agent-tool-seen'].map((name) => [name, '1']);
  await page.context().addCookies([...seen, ['plan-look-choice-resolved', 'true'], ['permission-mode-configured', 'true']].map(([name, value]) => ({ name: `plannotator-${name}`, value: value!, url: new URL(url).origin })));
}

/** Opens the surface and drags across the words. `held`: the comment box's code waits for the returned function. */
async function selectWords(page: Page, surface: Surface, held: boolean): Promise<() => void> {
  let arrive = () => {};
  const arrived = new Promise<void>((done) => { arrive = done; });
  const inbox = surface === 'message' || surface === 'file';
  let asked = 0;
  if (inbox) {
    await page.route(BOX_CHUNK, async (route) => {
      asked += 1;
      if (held) await arrived;
      await route.continue();
    });
  }
  await nothingNew(page, urls[surface]);
  await page.goto(urls[surface]);
  if (surface === 'file') await page.locator('.ib-att-t').first().click();
  if (inbox) await expect.poll(() => asked, { message: "the comment box's code is asked for" }).toBeGreaterThan(0);
  if (inbox && !held) await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/CommentPopover-/.test(e.name) && (e as PerformanceResourceTiming).responseEnd > 0));
  await page.waitForTimeout(500);
  await select(page, surface);
  return arrive;
}

const SPEEDS = {
  '45 ms a key': (page: Page, text: string) => page.keyboard.type(text, { delay: 45 }),
  // Every press sent before the first has been answered.
  'no gap': async (page: Page, text: string) => { await Promise.all([...text].map((key) => page.keyboard.press(key === ' ' ? 'Space' : key))); },
};

const CASES: [Surface, boolean][] = [['message', false], ['message', true], ['file', false], ['annotate', false], ['html', false], ['plan', false]];

for (const [surface, held] of CASES) {
  for (const [speed, type] of Object.entries(SPEEDS)) {
    test(`${surface}${held ? ', the box\'s code still loading' : ''}: typed with ${speed}, every letter once and in order`, async ({ page }) => {
      const arrive = await selectWords(page, surface, held);
      await type(page, TYPED);
      if (held) await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
      arrive();
      await expect(box(page)).toBeFocused();
      await page.keyboard.type(' too');
      await expect(box(page)).toHaveValue(`${TYPED} too`);
    });
  }
}

// The draft starts with the letter typed: a box that looks for its first letters by their text finds the draft's.
const DRAFT = 'Hold it';
for (const surface of ['message', 'file', 'annotate', 'html', 'plan'] as const) {
  for (const [speed, type] of Object.entries(SPEEDS)) {
    test(`${surface}, a comment not sent yet on the same words: typed with ${speed}, every letter goes after it`, async ({ page }) => {
      await leaveDraft(page, surface, DRAFT);
      await type(page, TYPED);
      await expect(box(page)).toBeFocused();
      await expect(box(page)).toHaveValue(`${DRAFT}${TYPED}`);
    });
  }
}

/** Leaves `text` as the comment not sent yet on the words, and selects them again. */
async function leaveDraft(page: Page, surface: Surface, text: string): Promise<void> {
  await selectWords(page, surface, false);
  await page.keyboard.press('x');
  await box(page).fill(text);
  await closeAndSelect(page, surface);
}

async function closeAndSelect(page: Page, surface: Surface): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
  await select(page, surface);
}

test('html, a comment not sent yet: a letter the frame sends after the next one goes before it, after the draft', async ({ page }) => {
  await leaveDraft(page, 'html', 'it breaks');
  await page.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true })); });
  await page.frameLocator('iframe').first().locator('body').evaluate((body) => { body.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', bubbles: true, cancelable: true })); });
  await expect(box(page)).toHaveValue('it breaksHi');
});

test('html: a draft is saved when you type in its box', async ({ page }) => {
  await leaveDraft(page, 'html', 'it breaks');
  await page.keyboard.press('q');
  await expect(box(page)).toHaveValue('it breaksq');
  await closeAndSelect(page, 'html');
  await page.keyboard.type('Hi', { delay: 45 });
  await expect(box(page)).toHaveValue('it breaksHi');
  await closeAndSelect(page, 'html');
  await page.keyboard.press('s');
  await expect(box(page)).toHaveValue('it breaksHis');
});

test('html: letters that reached the page together are not saved before you type in the box', async ({ page }) => {
  await leaveDraft(page, 'html', 'it breaks');
  await page.frameLocator('iframe').first().locator('body').evaluate((body) => {
    for (const key of 'qwer') body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await expect(box(page)).toHaveValue('it breaksqwer');
  await closeAndSelect(page, 'html');
  await page.keyboard.press('s');
  await expect(box(page)).toHaveValue('it breakss');
});

/** Drags across the HTML page's heading: words the open box does not lie over. */
async function selectHeading(page: Page): Promise<void> {
  const heading = (await page.frameLocator('iframe').first().locator('h1').boundingBox())!;
  await page.mouse.move(heading.x + 2, heading.y + heading.height / 4);
  await page.mouse.down();
  await page.mouse.move(heading.x + 80, heading.y + heading.height / 4, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.annotation-toolbar')).toBeVisible();
}

const NEXT = 'New one';

for (const [speed, type] of Object.entries(SPEEDS)) {
  for (const old of ['', TYPED]) {
    test(`html, a box ${old ? 'with words' : 'left empty'} still open: other words typed over with ${speed} open their own`, async ({ page }) => {
      await selectWords(page, 'html', false);
      await page.keyboard.press('x');
      await box(page).fill(old);
      // Past the time a late letter of the first words may take.
      await page.waitForTimeout(400);
      await selectHeading(page);
      await type(page, NEXT);
      await expect(box(page)).toHaveCount(1);
      await expect(box(page)).toBeFocused();
      await expect(box(page)).toHaveValue(NEXT);
      await closeAndSelect(page, 'html');
      await page.keyboard.press('s');
      await expect(box(page)).toHaveValue(`${old}s`);
    });
  }

  test(`html, the box still open: the same words typed over with ${speed} go after what is there`, async ({ page }) => {
    await selectWords(page, 'html', false);
    await page.keyboard.press('Escape');
    await selectHeading(page);
    await page.keyboard.type(TYPED, { delay: 45 });
    await expect(box(page)).toHaveValue(TYPED);
    await page.waitForTimeout(400);
    // A press on words still selected would drag them: a click beside them first.
    await page.mouse.click(900, 500);
    await selectHeading(page);
    await type(page, NEXT);
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue(`${TYPED}${NEXT}`);
  });
}

const code = (page: Page, nth: number) => page.locator('article pre').nth(nth);

/** Points at a code block until its toolbar is there. */
async function hoverCode(page: Page, nth: number): Promise<void> {
  await page.locator('article h1').hover();
  await expect(page.locator('.annotation-toolbar')).toHaveCount(0);
  await code(page, nth).hover();
  await expect(page.locator('.annotation-toolbar')).toBeVisible();
}

for (const [speed, type] of Object.entries(SPEEDS)) {
  test(`annotate, the box on a code block still open: typing on the block again with ${speed} goes after what is there`, async ({ page }) => {
    await selectWords(page, 'annotate', false);
    await page.keyboard.press('Escape');
    await hoverCode(page, 0);
    await page.keyboard.type(TYPED, { delay: 45 });
    await expect(box(page)).toHaveValue(TYPED);
    await page.locator('article h1').click();
    await hoverCode(page, 0);
    await type(page, NEXT);
    await expect(box(page)).toHaveValue(`${TYPED}${NEXT}`);
    await expect(box(page)).toBeFocused();
  });

  test(`annotate, the box on a code block still open: another block typed on with ${speed} opens its own`, async ({ page }) => {
    await selectWords(page, 'annotate', false);
    await page.keyboard.press('Escape');
    // The lower one first: its box does not lie over the upper one.
    await hoverCode(page, 1);
    await page.keyboard.type(TYPED, { delay: 45 });
    await expect(box(page)).toHaveValue(TYPED);
    await page.locator('article h1').click();
    await hoverCode(page, 0);
    await type(page, NEXT);
    await expect(box(page)).toHaveCount(1);
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue(NEXT);
    await page.keyboard.press('Escape');
    await expect(box(page)).toHaveCount(0);
    await hoverCode(page, 1);
    await page.keyboard.press('s');
    await expect(box(page)).toHaveValue(`${TYPED}s`);
  });
}

for (const [speed, type] of Object.entries(SPEEDS)) {
  test(`plan diff, a block's box still open: another block pressed and typed on with ${speed} has its own`, async ({ page }) => {
    await nothingNew(page, urls.diff);
    await page.goto(urls.diff);
    await page.locator('article[data-print-region="article"]').getByRole('button', { name: /^\+\d+\s*\/\s*-\d+/ }).click();
    await expect(page.getByTitle('Back to plan view')).toBeVisible();
    const block = (which: string) => page.locator('article:visible').getByText(`${which} step`).first();
    // The lower one first: its box does not lie over the upper one.
    await block('Lower').click();
    await expect(box(page)).toBeFocused();
    await page.keyboard.type(TYPED, { delay: 45 });
    await block('Upper').click();
    await type(page, NEXT);
    await expect(box(page)).toHaveCount(1);
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue(NEXT);
    await page.keyboard.press('Escape');
    await expect(box(page)).toHaveCount(0);
    await block('Lower').click();
    await expect(box(page)).toHaveValue(TYPED);
  });
}

test('letters from an input method, a comment not sent yet on the same words: each once, after it', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test drive an input method');
  await leaveDraft(page, 'message', DRAFT);
  const cdp = await page.context().newCDPSession(page);
  await page.keyboard.press('H');
  await cdp.send('Input.insertText', { text: 'é' });
  await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '日本' });
  await expect(box(page)).toHaveValue(`${DRAFT}Hé日本`);
});

for (const held of [false, true]) {
  test(`letters from an input method${held ? ", the box's code arriving in the middle of one" : ''}: each once and in order`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium lets a test drive an input method');
    const arrive = await selectWords(page, 'message', held);
    const cdp = await page.context().newCDPSession(page);
    await page.keyboard.press('H');
    await cdp.send('Input.insertText', { text: 'é' });
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    arrive();
    await page.waitForTimeout(500);
    await cdp.send('Input.insertText', { text: '日本' });
    await expect(box(page)).toHaveValue('Hé日本');
    await expect(box(page)).toBeFocused();
  });
}
