/**
 * A selection of rendered Markdown copies as Markdown (text/plain) with the
 * rendered HTML beside it, by Cmd/Ctrl+C and by the toolbar's Copy: plan
 * review, annotate and an Inbox message. Cmd/Ctrl+C in the Inbox reply box
 * and in a code review diff keep their own copy.
 *
 * Against the compiled binary under a temp HOME and PLANNOTATOR_DATA_DIR,
 * headless Chromium with clipboard permission. Build the binary first.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const DOC = [
  '# Release checklist',
  '',
  'Ship the **refund retry fix** today, with *care*, and run `bun test` first. See [the runbook](https://example.com/runbook).',
  '',
  '- [ ] Open task',
  '- [x] Done task',
  '',
  '| Name | Owner |',
  '| --- | --- |',
  '| Retry | Ana |',
].join('\n');

const COOKIES: [string, string][] = [
  ['plannotator-plan-look-choice-resolved', 'true'], ['plannotator-plan-look-v2', 'resolved'], ['plannotator-grid-enabled', 'true'],
  ['plannotator-look-feel-announcement-seen', '2'], ['plannotator-announce-tui-herdr-seen', '1'], ['plannotator-announce-ask-session-seen', '1'],
  ['plannotator-announce-agent-tool-seen', '1'], ['plannotator-announce-inbox-seen', '1'], ['plannotator-vim-mode-announcement-seen', '2'],
  ['plannotator-plan-ai-announcement-seen', '1'], ['plannotator-permission-mode-configured', 'true'], ['plannotator-guide-intro-seen', '1'],
  ['plannotator-edit-mode-announcement-seen', '1'], ['plannotator-token-hover-announcement-seen', '1'],
];

const SENTINEL = 'clipboard before the copy';

async function readClip(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        const out: Record<string, string> = {};
        for (const item of await navigator.clipboard.read()) {
          for (const type of item.types) out[type] = await (await item.getType(type)).text();
        }
        return out;
      } catch (error) {
        if (attempt >= 10) throw error;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  });
}

async function pressCopy(page: Page): Promise<Record<string, string>> {
  await page.evaluate((s) => navigator.clipboard.writeText(s), SENTINEL);
  await page.keyboard.press('ControlOrMeta+c');
  await page.waitForTimeout(300);
  return readClip(page);
}

/** A real mouse drag from the first letter of `from` to the last letter of `to`, inside `scope`. */
async function drag(page: Page, scope: string, from: string, to: string) {
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const pts = await page.evaluate(({ scope, from, to }) => {
    const root = document.querySelector(scope);
    if (!root) return null;
    const texts: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.trim()) texts.push(n as Text);
    const a = texts.find((t) => t.data.includes(from));
    const b = [...texts].reverse().find((t) => t.data.includes(to));
    if (!a || !b) return null;
    a.parentElement?.scrollIntoView({ block: 'center' });
    const rect = (t: Text, o: number) => { const r = document.createRange(); r.setStart(t, o); r.setEnd(t, o + 1); return r.getBoundingClientRect(); };
    const s = rect(a, a.data.indexOf(from));
    const e = rect(b, b.data.lastIndexOf(to) + to.length - 1);
    return { x1: s.left + 1, y1: s.top + s.height / 2, x2: e.right - 1, y2: e.top + e.height / 2 };
  }, { scope, from, to });
  if (!pts) throw new Error(`no points for ${from} .. ${to}`);
  await page.mouse.move(pts.x1, pts.y1);
  await page.mouse.down();
  await page.mouse.move((pts.x1 + pts.x2) / 2, (pts.y1 + pts.y2) / 2, { steps: 6 });
  await page.mouse.move(pts.x2, pts.y2, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}

async function expectMarkdownCopies(page: Page, scope: string) {
  await drag(page, scope, 'Release checklist', 'Ana');
  await expect(page.locator('.annotation-toolbar')).toBeVisible();
  const key = await pressCopy(page);
  expect(key['text/plain']).toBe(DOC);
  expect(key['text/html']).toContain('<strong>refund retry fix</strong>');

  await page.evaluate((s) => navigator.clipboard.writeText(s), SENTINEL);
  await page.locator('.annotation-toolbar').getByRole('button', { name: 'Copy', exact: true }).first().click({ timeout: 15_000 });
  await expect.poll(async () => (await readClip(page))['text/plain']).toBe(DOC);
  expect((await readClip(page))['text/html']).toContain('<table>');

  await clickAside(page, scope);
  await drag(page, scope, 'retry fix', 'retry fix');
  const cut = await pressCopy(page);
  expect(cut['text/plain']).toBe('**retry fix**');
  expect(cut['text/html']).toContain('retry fix');
  await clickAside(page, scope);
}

async function clickAside(page: Page, scope: string) {
  const box = await page.locator(scope).first().boundingBox();
  if (box) await page.mouse.click(box.x + 4, box.y + 4);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.waitForTimeout(250);
}

function cliEnv(root: string, ready: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_READY_FILE: ready, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0', PLANNOTATOR_INBOX_CONNECT: '0', NO_ANON_PING: '1',
    PLANNOTATOR_AI: 'disabled', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_GIT_REMOTE_CHECK: '0',
  };
}

async function openCli(browser: Browser, root: string, kind: 'plan' | 'annotate' | 'review', doc = DOC, holdIdle = false) {
  const ready = join(root, `ready-${kind}.jsonl`);
  const env = cliEnv(root, ready);
  let child: ChildProcess;
  if (kind === 'annotate') {
    writeFileSync(join(root, 'release.md'), doc + '\n');
    child = spawn(binary, ['annotate', join(root, 'release.md')], { cwd: root, stdio: 'ignore', env });
  } else if (kind === 'review') {
    const dir = join(root, 'repo');
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'e2e@example.com');
    git('config', 'user.name', 'e2e');
    writeFileSync(join(dir, 'value.ts'), 'export const value = 1;\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    writeFileSync(join(dir, 'value.ts'), 'export const value = 2;\n');
    child = spawn(binary, ['review', '--diff-type', 'uncommitted'], { cwd: dir, stdio: 'ignore', env });
  } else {
    child = spawn(binary, [], { cwd: root, stdio: ['pipe', 'ignore', 'ignore'], env });
    child.stdin!.end(JSON.stringify({ session_id: 'e2e', transcript_path: join(root, 't.jsonl'), cwd: root, permission_mode: 'plan', hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan: DOC } }));
  }
  await expect.poll(() => (existsSync(ready) ? readFileSync(ready, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
  const url = (JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!) as { url: string }).url;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  await context.addCookies(COOKIES.map(([name, value]) => ({ name, value, url })));
  if (holdIdle) await context.addInitScript(() => { window.requestIdleCallback = () => 0; });
  const page = await context.newPage();
  await page.goto(url);
  const close = async () => {
    await context.close();
    // inbox-guard: own child (the CLI this test spawned, never an Inbox).
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  return { page, close };
}

for (const kind of ['plan', 'annotate'] as const) {
  test(`${kind}: Cmd+C and the toolbar's Copy give Markdown with rich text beside it`, async ({ browser }) => {
    expect(existsSync(binary), 'build the binary first').toBe(true);
    const root = inboxScratch(`plannotator-copy-md-${kind}-`);
    mkdirSync(join(root, 'data'), { recursive: true });
    const { page, close } = await openCli(browser, root, kind);
    try {
      await expect(page.getByText('Done task').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(600);
      await expectMarkdownCopies(page, '[data-doc-text-root]');
    } finally {
      await close();
      await removeInboxScratch(root);
    }
  });
}

test('plan: before the idle preload, Cmd+C copies the words and the toolbar Copy still gives Markdown', async ({ browser }) => {
  const root = inboxScratch('plannotator-copy-md-early-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const { page, close } = await openCli(browser, root, 'plan', DOC, true);
  try {
    await expect(page.getByText('Done task').first()).toBeVisible({ timeout: 30_000 });
    await drag(page, '[data-doc-text-root]', 'Release checklist', 'Ana');
    await expect(page.locator('.annotation-toolbar')).toBeVisible();
    const early = (await pressCopy(page))['text/plain'];
    expect(early).toContain('refund retry fix');
    expect(early).not.toContain('**');

    await page.evaluate((s) => navigator.clipboard.writeText(s), SENTINEL);
    await page.locator('.annotation-toolbar').getByRole('button', { name: 'Copy', exact: true }).first().click({ timeout: 15_000 });
    await expect.poll(async () => (await readClip(page))['text/plain']).toBe(DOC);
    expect((await pressCopy(page))['text/plain']).toBe(DOC);
  } finally {
    await close();
    await removeInboxScratch(root);
  }
});

test('annotate: Cmd+C of a 2,000-line selection takes under 50 ms', async ({ browser }) => {
  const root = inboxScratch('plannotator-copy-md-perf-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const sections = Array.from({ length: 182 }, (_, i) => DOC.replace('Release checklist', `Release checklist ${i}`));
  const big = sections.join('\n\n');
  const { page, close } = await openCli(browser, root, 'annotate', big);
  try {
    await expect(page.getByText('Release checklist 181').first()).toBeAttached({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    const runs: number[] = [];
    let text = '';
    for (let i = 0; i < 7; i++) {
      await page.evaluate(() => {
        const root = document.querySelector('[data-doc-text-root]')!;
        const blocks = root.querySelectorAll('[data-block-id]');
        const textIn = (el: Element, last: boolean) => {
          const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const all: Text[] = [];
          for (let n = w.nextNode(); n; n = w.nextNode()) if ((n as Text).data.trim()) all.push(n as Text);
          return last ? all[all.length - 1] : all[0];
        };
        const a = textIn(blocks[0], false);
        const b = textIn(blocks[blocks.length - 1], true);
        const range = document.createRange();
        range.setStart(a, 3);
        range.setEnd(b, 2);
        const w = window as unknown as { copyMs?: number };
        let t0 = 0;
        window.addEventListener('copy', () => { t0 = performance.now(); }, { capture: true, once: true });
        window.addEventListener('copy', () => { w.copyMs = performance.now() - t0; }, { once: true });
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
      });
      text = (await pressCopy(page))['text/plain'];
      runs.push(await page.evaluate(() => (window as unknown as { copyMs: number }).copyMs));
    }
    expect(text.split('\n').length).toBeGreaterThan(1900);
    expect(text).toContain('| Retry | Ana |');
    runs.sort((x, y) => x - y);
    const line = `copy of a ${big.split('\n').length}-line selection (Cmd+C, Chromium headless): median ${runs[3].toFixed(1)} ms, max ${runs[6].toFixed(1)} ms over 7`;
    console.log(`PERF ${line}`);
    writeFileSync(join(repo, '.local/copy-perf.txt'), line + '\n');
    expect(runs[3]).toBeLessThan(50);
  } finally {
    await close();
    await removeInboxScratch(root);
  }
});

test('code review: Cmd+C in a diff keeps its own copy', async ({ browser }) => {
  const root = inboxScratch('plannotator-copy-md-review-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const { page, close } = await openCli(browser, root, 'review');
  try {
    const line = page.getByText('export const value = 2;').first();
    await expect(line).toBeVisible({ timeout: 30_000 });
    const box = (await line.boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    const clip = await pressCopy(page);
    expect(clip['text/plain']).toContain('value = 2');
    expect(clip['text/plain']).not.toContain('```');
  } finally {
    await close();
    await removeInboxScratch(root);
  }
});

test('Inbox message: Markdown copies; the reply box keeps its own copy', async ({ browser }) => {
  const root = inboxScratch('plannotator-copy-md-inbox-');
  mkdirSync(join(root, 'data'), { recursive: true });
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', NO_ANON_PING: '1', PLANNOTATOR_INBOX_PORT: '47813' };
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const url = started.stdout.trim();
    const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    try {
      const project = scratchProject(join(root, 'src'), 'billing');
      const sent = await claude.send({ project_path: project, subject: 'Release checklist', thread: 'copy', body: DOC });
      const id = sent.message_id as string;
      const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, colorScheme: 'light' });
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
      const page = await context.newPage();
      await page.goto(`${url}#thread=${sent.thread_id}`);
      const scope = `[data-message-id="${id}"] [data-doc-text-root]`;
      await expect(page.locator(scope)).toContainText('Done task', { timeout: 30_000 });
      await page.waitForTimeout(600);
      console.log('STEP Inbox message shown');
      await expectMarkdownCopies(page, scope);
      console.log('STEP Inbox message copies checked');

      const pane = page.locator('section.ib-pane');
      const reply = pane.locator('.ib-rbox:not(.ib-askbox) textarea').first();
      if (!(await reply.isVisible())) await pane.locator('[data-reply-button]').first().click({ timeout: 15_000 });
      await reply.click({ timeout: 15_000 });
      await reply.fill('plain **words** typed here', { timeout: 15_000 });
      await page.keyboard.press('ControlOrMeta+a');
      expect((await pressCopy(page))['text/plain']).toBe('plain **words** typed here');
      await context.close();
    } finally {
      await claude.close().catch(() => {});
    }
  } finally {
    await removeInboxScratch();
  }
});
