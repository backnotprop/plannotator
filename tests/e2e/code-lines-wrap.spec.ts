/**
 * Long lines wrap by themselves, and a grid's rows (a diagram, aligned columns) never do (#6138): in the file window a
 * plan opens and in an annotated data file. The window opens at its line without sliding sideways, and on wrapped
 * lines the numbers stay beside their lines and a comment lands on the line that was pressed.
 * On a touch screen no code is drawn under the copy button, which always shows there.
 *
 * Runs against the compiled binary under a temp PLANNOTATOR_DATA_DIR and HOME, opening no browser. Build the binary
 * first (see inbox.spec.ts).
 */
import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const WELCOME = 'Thank you for registering with the Harbour Volunteer Programme. Before your first shift, please read the safety guide and confirm your emergency contact. '.repeat(3).trim();
const CELLS = ['pier', 'crew', 'boat', 'tide window', 'duty officer', 'radio', 'fuel', 'notes'];
const TABLE = [0, 1, 2, 3].map((n) => `  # ${CELLS.map((cell, at) => `${cell}${n === 0 ? '' : ` ${n * (at + 3)}`}`.padEnd(26)).join('  ')}|`);
const DIAGRAM = ['  # ┌──────────┐        ┌──────────┐', '  # │ sign-up  │ ─────> │ rota     │', '  # └──────────┘        └──────────┘'];
const FILLER = Array.from({ length: 60 }, (_, n) => `  slot_${n}: ${n}`);
const YAML = ['form:', ...FILLER, `  welcome: "${WELCOME}"`, '  retries: 3      # times', '  timeout: 30     # seconds', ...DIAGRAM, ...TABLE, `  closing: "${WELCOME}"`, ...FILLER.map((line) => line.replace('slot', 'late')), ''];
const lineOf = (start: string) => YAML.findIndex((line) => line.startsWith(start)) + 1;
const WELCOME_LINE = lineOf('  welcome');
const CLOSING_LINE = lineOf('  closing');

let root = '';
let child: ChildProcess | null = null;

test.beforeEach(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  root = inboxScratch('plannotator-code-wrap-e2e-');
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config/form.yaml'), YAML.join('\n'));
});

test.afterEach(async () => {
  // inbox-guard: own child (the CLI this test spawned, never an Inbox)
  if (child && child.exitCode === null) {
    const gone = new Promise((done) => child!.once('exit', done));
    child.kill('SIGTERM');
    await gone;
  }
  child = null;
  await removeInboxScratch(root);
});

async function open(page: Page, args: string[], stdin = ''): Promise<void> {
  const readyFile = join(root, 'ready.jsonl');
  child = spawn(binary, args, {
    env: {
      PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_READY_FILE: readyFile,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0',
      PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    },
    cwd: root,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin!.end(stdin);
  await expect.poll(() => (existsSync(readyFile) ? readFileSync(readyFile, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
  const { url } = JSON.parse(readFileSync(readyFile, 'utf8').trim().split('\n')[0]!) as { url: string };
  await page.context().addCookies([
    ['plannotator-theme', 'dark'], ['plannotator-plan-look-choice-resolved', 'true'], ['plannotator-permission-mode-configured', 'true'],
    ['plannotator-look-feel-announcement-seen', '2'], ['plannotator-vim-mode-announcement-seen', '2'], ['plannotator-edit-mode-announcement-seen', '3'],
    ...['tui-herdr', 'inbox', 'ask-session', 'agent-tool'].map((name) => [`plannotator-announce-${name}-seen`, '1']), ['plannotator-plan-ai-announcement-seen', '1'],
  ].map(([name, value]) => ({ name: name!, value: value!, url })));
  await page.goto(url);
}

async function openWindow(page: Page, ref: string): Promise<void> {
  await open(page, [], JSON.stringify({
    session_id: 'e2e', transcript_path: join(root, 'transcript.jsonl'), cwd: root, permission_mode: 'plan',
    hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan: `# Move the texts\n\nThey live in \`${ref}\`.\n` },
  }));
  const link = page.locator('article code[role="button"]', { hasText: ref });
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(`[role="dialog"] [data-line="${WELCOME_LINE}"]`)).toBeVisible();
}

/** The window's scroller, and each line's box beside its number's. */
const windowBoxes = (page: Page) => page.evaluate(() => {
  const shadow = document.querySelector('[role="dialog"] diffs-container')!.shadowRoot!;
  const code = shadow.querySelector<HTMLElement>('[data-code]')!;
  const view = code.getBoundingClientRect();
  return {
    left: code.scrollLeft,
    sideways: code.scrollWidth - code.clientWidth,
    view: { top: view.top, bottom: view.bottom, right: view.right },
    lines: [...shadow.querySelectorAll<HTMLElement>('[data-line]')].map((row) => {
      const box = row.getBoundingClientRect();
      const gutter = shadow.querySelector(`[data-column-number="${row.dataset.line}"]`)!.getBoundingClientRect();
      return { line: Number(row.dataset.line), top: box.top, height: box.height, right: box.right, textFits: row.scrollWidth <= row.clientWidth, gutterTop: gutter.top, gutterHeight: gutter.height };
    }),
  };
});

for (const [device, viewport] of [['computer', { width: 1900, height: 1000 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`the file window on a ${device}`, async ({ browser }) => {
    const page = await (await browser.newContext({ viewport })).newPage();
    await openWindow(page, `config/form.yaml:${WELCOME_LINE}`);
    const at = (boxes: Awaited<ReturnType<typeof windowBoxes>>, line: number) => boxes.lines.find((row) => row.line === line)!;
    await expect.poll(async () => { const b = await windowBoxes(page); const row = at(b, WELCOME_LINE); return row.top >= b.view.top && row.top < b.view.bottom; }).toBe(true);

    const boxes = await windowBoxes(page);
    const one = at(boxes, 1).height;
    expect(boxes.left, 'opens at the first letters').toBe(0);
    expect(at(boxes, WELCOME_LINE).height, 'the long line wraps').toBeGreaterThan(one * 1.5);
    for (let n = 0; n < DIAGRAM.length + TABLE.length; n += 1) expect(at(boxes, lineOf(DIAGRAM[0]!) + n).height, 'a grid row stays whole').toBe(one);
    if (device === 'phone') expect(boxes.sideways, 'the grid is reached by scrolling').toBeGreaterThan(0);
    for (const row of boxes.lines) {
      expect(row.textFits, `line ${row.line} is all in its row`).toBe(true);
      expect([Math.abs(row.top - row.gutterTop) < 1, Math.abs(row.height - row.gutterHeight) < 1], `number ${row.line} is beside its line`).toEqual([true, true]);
    }

    // The second row of the last long line, under every wrapped one above it.
    const closing = page.locator(`[role="dialog"] [data-line="${CLOSING_LINE}"]`);
    await closing.scrollIntoViewIfNeeded();
    await closing.click({ position: { x: 60, y: one * 1.5 } });
    const box = page.locator('[data-comment-popover] textarea');
    await box.fill('Shorten this text.');
    await box.press('ControlOrMeta+Enter');
    const card = page.locator('[role="dialog"] [data-code-annotation-id]');
    await expect(card).toContainText('Shorten this text.');
    const cardBox = (await card.boundingBox())!;
    const after = await windowBoxes(page);
    expect(cardBox.y).toBeGreaterThanOrEqual(at(after, CLOSING_LINE).top + at(after, CLOSING_LINE).height - 1);
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(at(after, CLOSING_LINE + 1).top + 1);
    expect(cardBox.x + cardBox.width, 'the card is in the view').toBeLessThanOrEqual(after.view.right);
  });
}

test('an annotated data file wraps its long lines and keeps its grid rows whole', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 900 } })).newPage();
  await open(page, ['annotate', join(root, 'config/form.yaml')]);
  const code = page.locator('[data-block-id] pre code');
  await expect(code).toContainText('welcome');
  // Rows a stretch of the text takes on screen.
  const rows = (start: string) => code.evaluate((el, text) => {
    const at = el.textContent!.indexOf(text);
    const end = el.textContent!.indexOf('\n', at);
    const range = document.createRange();
    let seen = 0;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent!.length;
      if (at >= seen && at <= seen + length && range.startOffset === 0 && range.startContainer !== node) range.setStart(node, at - seen);
      if (end >= seen && end <= seen + length) { range.setEnd(node, end - seen); break; }
      seen += length;
    }
    return Math.round(range.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
  }, start);
  expect(await rows('  welcome')).toBeGreaterThan(1);
  for (const line of [...DIAGRAM, ...TABLE]) expect(await rows(line), line).toBe(1);
  expect(await code.evaluate((el) => el.parentElement!.scrollWidth > el.parentElement!.clientWidth)).toBe(true);
});

test('on a touch screen no code is drawn under the copy button', async ({ browser }) => {
  const row = (n: number) => `${`berth ${n}`.padEnd(14)}${`skipper ${n}`.padEnd(18)}${`tide 0${n}:40`.padEnd(18)}harbour office ${n}`;
  const blocks = [
    'git fetch origin main && git worktree add -b fix/harbour-lights ../harbour origin/main && bun install',
    `https://harbour.example.com/${'a1b2c3d4e5f6'.repeat(9)}`,
    [1, 2, 3, 4].map(row).join('\n'),
  ];
  writeFileSync(join(root, 'code.md'), `# Code\n\n${blocks.map((text) => `\`\`\`\n${text}\n\`\`\`\n`).join('\n')}`);
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  await open(page, ['annotate', join(root, 'code.md')]);
  await expect(page.locator('[data-code-copy] + pre')).toHaveCount(blocks.length);
  const seen = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-code-copy] + pre')].map((pre) => {
    const button = pre.previousElementSibling!.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(pre.querySelector('code')!);
    const covered = [0, 60, pre.scrollWidth].some((left) => {
      pre.scrollLeft = left;
      return [...text.getClientRects()].some((line) => line.right > button.left && line.left < button.right && line.top < button.bottom && line.bottom > button.top);
    });
    return { covered, sideways: pre.scrollWidth > pre.clientWidth };
  }));
  expect(seen).toEqual([{ covered: false, sideways: false }, { covered: false, sideways: false }, { covered: false, sideways: true }]);
});
