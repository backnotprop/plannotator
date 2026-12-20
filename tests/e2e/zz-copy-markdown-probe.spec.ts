// Probe only (branch probe/copy-markdown, never merged): what each copy path puts on the clipboard.
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const OUT = process.env.PROBE_OUT ?? join(repo, '.local/copy-probe.jsonl');

const DOC = [
  '# Release checklist',
  '',
  'Ship the **refund retry fix** today, with *care*, and run `bun test` first. See [the runbook](https://example.com/runbook).',
  '',
  '- First bullet item',
  '- Second bullet item',
  '',
  '1. Step one',
  '2. Step two',
  '',
  '- [ ] Open task',
  '- [x] Done task',
  '',
  '> Quoted line here.',
  '',
  '| Name | Owner |',
  '| --- | --- |',
  '| Retry | Ana |',
  '',
  '```ts',
  'const retries = 3;',
  '```',
].join('\n');

const QUESTION = [
  'One choice before I ship.',
  '',
  ':::question',
  'Which retry count should ship?',
  'The worker retries **every failed payout** and logs `retry_count`.',
  '',
  '- [ ] Three',
  '- [ ] Five',
  'Recommended: Three',
  ':::',
].join('\n');

const COOKIES: [string, string][] = [
  ['plannotator-plan-look-choice-resolved', 'true'], ['plannotator-plan-look-v2', 'resolved'], ['plannotator-grid-enabled', 'true'],
  ['plannotator-look-feel-announcement-seen', '2'], ['plannotator-announce-tui-herdr-seen', '1'], ['plannotator-announce-ask-session-seen', '1'],
  ['plannotator-announce-agent-tool-seen', '1'], ['plannotator-announce-inbox-seen', '1'], ['plannotator-vim-mode-announcement-seen', '2'],
  ['plannotator-plan-ai-announcement-seen', '1'], ['plannotator-permission-mode-configured', 'true'], ['plannotator-guide-intro-seen', '1'],
  ['plannotator-edit-mode-announcement-seen', '1'], ['plannotator-token-hover-announcement-seen', '1'],
];

const SENTINEL = '<<sentinel: nothing copied>>';

function record(row: Record<string, unknown>) {
  const line = JSON.stringify(row);
  writeFileSync(OUT, line + '\n', { flag: 'a' });
  console.log('RESULT ' + line);
}

async function seed(page: Page) {
  await page.evaluate((s) => navigator.clipboard.writeText(s), SENTINEL).catch(() => {});
}

async function readClip(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    try {
      const out: Record<string, string> = {};
      for (const item of await navigator.clipboard.read()) {
        for (const type of item.types) out[type] = await (await item.getType(type)).text();
      }
      return out;
    } catch (error) {
      return { error: String(error) };
    }
  });
}

/** Root: the nearest element holding both the heading and the code. */
async function markRoot(page: Page, scope: string, first: string, last: string) {
  await page.evaluate(({ scope, first, last }) => {
    document.querySelectorAll('[data-probe-root]').forEach((el) => el.removeAttribute('data-probe-root'));
    const within = document.querySelector(scope) ?? document.querySelector(scope.split(' ')[0]) ?? document.body;
    const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n as Text).data.includes(first)) continue;
      let el: Element | null = n.parentElement;
      while (el && !(el.textContent ?? '').includes(last)) el = el.parentElement;
      if (el) { el.setAttribute('data-probe-root', ''); return; }
    }
  }, { scope, first, last });
}

async function reset(page: Page) {
  const box = await page.locator('[data-probe-root]').boundingBox().catch(() => null);
  if (box) await page.mouse.click(box.x + 6, box.y + 6).catch(() => {});
  if (!inInbox) await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate(() => window.getSelection()?.removeAllRanges()).catch(() => {});
  await page.waitForTimeout(250);
}
let inInbox = false;

/** Drag from the first letter of `from` to the last letter of `to` (or of the last code text). */
async function drag(page: Page, from: string, to: string | 'LAST_CODE') {
  await reset(page);
  const pts = await page.evaluate(({ from, to }) => {
    const root = document.querySelector('[data-probe-root]');
    if (!root) return null;
    const texts: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.trim()) texts.push(n as Text);
    const rect = (t: Text, o: number) => { const r = document.createRange(); r.setStart(t, o); r.setEnd(t, o + 1); return r.getBoundingClientRect(); };
    const a = texts.find((t) => t.data.includes(from));
    if (!a) return null;
    let b: Text | undefined; let bo = 0;
    if (to === 'LAST_CODE') {
      const codes = texts.filter((t) => t.parentElement?.closest('pre'));
      b = codes[codes.length - 1];
      if (b) bo = b.data.trimEnd().length - 1;
    } else {
      b = [...texts].reverse().find((t) => t.data.includes(to));
      if (b) bo = b.data.lastIndexOf(to) + to.length - 1;
    }
    if (!b) return null;
    b.parentElement?.scrollIntoView({ block: 'nearest' });
    a.parentElement?.scrollIntoView({ block: 'nearest' });
    const s = rect(a, a.data.indexOf(from));
    const e = rect(b, bo);
    return { x1: s.left + 1, y1: s.top + s.height / 2, x2: e.right - 1, y2: e.top + e.height / 2 };
  }, { from, to });
  if (!pts) throw new Error(`no points for ${from} .. ${to}`);
  await page.mouse.move(pts.x1, pts.y1);
  await page.mouse.down();
  await page.mouse.move((pts.x1 + pts.x2) / 2, (pts.y1 + pts.y2) / 2, { steps: 6 });
  await page.mouse.move(pts.x2, pts.y2, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}

const SELECTIONS: { name: string; from: string; to: string | 'LAST_CODE' }[] = [
  { name: 'a: inside bold ("retry fix")', from: 'retry fix', to: 'retry fix' },
  { name: 'b: heading..paragraph..bullets', from: 'Release checklist', to: 'Second bullet item' },
  { name: 'b2: heading..lists..quote..table', from: 'Release checklist', to: 'Ana' },
  { name: 'c: whole document', from: 'Release checklist', to: 'LAST_CODE' },
];

async function selectionPaths(page: Page, surface: string, sels = SELECTIONS) {
  for (const sel of sels) {
    try {
      await drag(page, sel.from, sel.to);
      const live = await page.evaluate(() => window.getSelection()?.toString() ?? '');
      const toolbar = page.locator('.annotation-toolbar');
      const toolbarUp = await toolbar.isVisible().catch(() => false);
      await seed(page);
      await page.keyboard.press('ControlOrMeta+c');
      await page.waitForTimeout(300);
      record({ surface, path: 'Cmd/Ctrl+C', selection: sel.name, liveSelection: live, toolbarUp, clip: await readClip(page) });
      if (toolbarUp) {
        const copy = toolbar.getByRole('button', { name: 'Copy', exact: true }).first();
        if (await copy.isVisible().catch(() => false)) {
          await seed(page);
          await copy.click();
          await page.waitForTimeout(500);
          record({ surface, path: 'toolbar Copy', selection: sel.name, clip: await readClip(page) });
        } else {
          record({ surface, path: 'toolbar Copy', selection: sel.name, note: 'no Copy button', buttons: await toolbar.locator('button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent)) });
        }
      }
    } catch (error) {
      record({ surface, selection: sel.name, error: String(error).slice(0, 300) });
    }
    await nativeCopy(page, surface, sel);
  }
}

/** The browser's own copy: a selection made by script (no mouse, so no highlighter), then Cmd/Ctrl+C. */
async function nativeCopy(page: Page, surface: string, sel: { name: string; from: string; to: string | 'LAST_CODE' }) {
  try {
    await reset(page);
    const ok = await page.evaluate(({ from, to }) => {
      const root = document.querySelector('[data-probe-root]');
      if (!root) return false;
      const texts: Text[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.trim()) texts.push(n as Text);
      const a = texts.find((t) => t.data.includes(from));
      let b: Text | undefined; let bo = 0;
      if (to === 'LAST_CODE') { const c = texts.filter((t) => t.parentElement?.closest('pre')); b = c[c.length - 1]; if (b) bo = b.data.trimEnd().length; }
      else { b = [...texts].reverse().find((t) => t.data.includes(to)); if (b) bo = b.data.lastIndexOf(to) + to.length; }
      if (!a || !b) return false;
      const r = document.createRange(); r.setStart(a, a.data.indexOf(from)); r.setEnd(b, bo);
      const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r);
      return true;
    }, sel);
    if (!ok) throw new Error('no range');
    await seed(page);
    await page.keyboard.press('ControlOrMeta+c');
    await page.waitForTimeout(300);
    record({ surface, path: 'browser native copy (script selection)', selection: sel.name, clip: await readClip(page) });
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
  } catch (error) {
    record({ surface, path: 'browser native copy (script selection)', selection: sel.name, error: String(error).slice(0, 200) });
  }
}

async function button(page: Page, surface: string, path: string, act: () => Promise<void>) {
  try {
    await seed(page);
    await act();
    await page.waitForTimeout(500);
    record({ surface, path, selection: 'n/a', clip: await readClip(page) });
  } catch (error) {
    record({ surface, path, error: String(error).slice(0, 300) });
  }
}

async function blockButtons(page: Page, surface: string) {
  const root = page.locator('[data-probe-root]');
  await button(page, surface, 'code block Copy code', async () => {
    await root.locator('pre').first().hover({ timeout: 5000 });
    await root.locator('[data-code-copy]').first().click({ timeout: 5000, force: true });
  });
  await button(page, surface, 'table Copy as markdown', async () => {
    await root.locator('table').first().hover({ timeout: 5000 });
    await page.locator('button[title="Copy as markdown"]').first().click({ timeout: 5000, force: true });
  });
}

async function startCli(root: string, kind: 'plan' | 'annotate'): Promise<{ child: ChildProcess; url: string }> {
  const ready = join(root, `ready-${kind}.jsonl`);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_READY_FILE: ready, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0', PLANNOTATOR_INBOX_CONNECT: '0', NO_ANON_PING: '1',
  };
  let child: ChildProcess;
  if (kind === 'annotate') {
    const file = join(root, 'release.md');
    writeFileSync(file, DOC + '\n');
    child = spawn(binary, ['annotate', file], { cwd: root, stdio: 'ignore', env });
  } else {
    child = spawn(binary, [], { cwd: root, stdio: ['pipe', 'ignore', 'ignore'], env });
    child.stdin!.end(JSON.stringify({ session_id: 'e2e', transcript_path: join(root, 't.jsonl'), cwd: root, permission_mode: 'plan', hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan: DOC } }));
  }
  await expect.poll(() => (existsSync(ready) ? readFileSync(ready, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
  return { child, url: JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url };
}

async function cliSurface(browser: Browser, root: string, kind: 'plan' | 'annotate') {
  const surface = kind === 'plan' ? 'plan review' : 'annotate';
  const { child, url } = await startCli(root, kind);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
    await context.addCookies(COOKIES.map(([name, value]) => ({ name, value, url })));
    const page = await context.newPage();
    await page.goto(url);
    await expect(page.getByText('Second bullet item').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await markRoot(page, '[data-doc-text-root]', 'Release checklist', 'Quoted line here');
    await selectionPaths(page, surface);
    await blockButtons(page, surface);
    await button(page, surface, 'Copy plan / Copy file', async () => {
      await reset(page);
      await page.locator('button[title="Copy plan"], button[title="Copy file"]').first().click({ timeout: 5000 });
    });
    await context.close();
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

test('copy probe: plan review, annotate, Inbox', async ({ browser }) => {
  test.setTimeout(600_000);
  expect(existsSync(binary)).toBe(true);
  writeFileSync(OUT, '');
  const root = inboxScratch('plannotator-copy-probe-');
  mkdirSync(join(root, 'data'), { recursive: true });
  try {
    if (!process.env.PROBE_INBOX_ONLY) await cliSurface(browser, root, 'plan').catch((e) => record({ surface: 'plan review', error: String(e).slice(0, 300) }));
    if (!process.env.PROBE_INBOX_ONLY) await cliSurface(browser, root, 'annotate').catch((e) => record({ surface: 'annotate', error: String(e).slice(0, 300) }));

    const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', NO_ANON_PING: '1', PLANNOTATOR_INBOX_PORT: '47811' };
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const url = started.stdout.trim();
    const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    try {
      const project = scratchProject(join(root, 'src'), 'billing');
      writeFileSync(join(project, 'release.md'), DOC + '\n');
      const withFile = await claude.send({ project_path: project, subject: 'Release checklist', thread: 'probe', body: 'The checklist as a file.', attachments: ['release.md'] });
      const ask = await claude.send({ project_path: project, subject: 'Release checklist', thread: 'probe', body: QUESTION });
      const sent = await claude.send({ project_path: project, subject: 'Release checklist', thread: 'probe', body: DOC });
      const id = sent.message_id as string;
      const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, colorScheme: 'light' });
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
      const page = await context.newPage();
      await page.goto(`${url}#thread=${sent.thread_id}`);
      await expect(page.locator(`[data-message-id="${id}"]`)).toContainText('Second bullet item', { timeout: 30_000 });
      await page.waitForTimeout(800);
      inInbox = true;
      await markRoot(page, `[data-message-id="${id}"] [data-doc-text-root]`, 'Release checklist', 'Quoted line here');
      record({ surface: 'Inbox message', note: 'root', html: (await page.evaluate(() => document.querySelector('[data-probe-root]')?.outerHTML.slice(0, 400) ?? 'none')) });
      await selectionPaths(page, 'Inbox message');
      await blockButtons(page, 'Inbox message');
      await button(page, 'Inbox message', 'message ⋯ Copy message', async () => {
        await reset(page);
        await page.locator(`[data-message-article="${id}"] .ib-body`).first().hover({ position: { x: 200, y: 10 } });
        await page.locator(`[data-message-more="${id}"]`).click({ timeout: 5000 });
        await page.locator('[data-message-menu] [data-copy-item="message"]').click({ timeout: 5000 });
      });
      await button(page, 'Inbox thread', 'thread ⋯ Copy thread', async () => {
        await page.locator('[data-thread-more]').click({ timeout: 5000 });
        await page.locator('[data-thread-menu] [role="menuitem"]', { hasText: 'Copy thread' }).first().click({ timeout: 5000 });
      });

      // Question card context.
      try {
        const askId = ask.message_id as string;
        const folded = page.locator(`[data-message-article="${askId}"]`);
        if (!(await folded.getByText('failed payout').first().isVisible().catch(() => false))) await folded.click({ position: { x: 300, y: 12 }, timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(600);
        await markRoot(page, `[data-message-article="${askId}"]`, 'every failed payout', 'every failed payout');
        await selectionPaths(page, 'Inbox question card', [{ name: 'a: inside bold ("failed payout")', from: 'failed payout', to: 'failed payout' }, { name: 'context line', from: 'The worker retries', to: 'retry_count' }]);
      } catch (error) {
        record({ surface: 'Inbox question card', error: String(error).slice(0, 300) });
      }

      // Attachment document view.
      try {
        const model = (await (await fetch(new URL(`/api/inbox/threads/${sent.thread_id}/attachments`, url))).json()) as { attachments: { id: string; name: string; message_id?: string }[] };
        const file = model.attachments.find((a) => a.name.endsWith('release.md'));
        record({ surface: 'Inbox attachment', note: `attachment ${file?.id ?? 'missing'} (message ${withFile.message_id})` });
        if (file) {
          await page.goto(`${url}#thread=${sent.thread_id}&file=${file.id}&view=full`);
          const pane = page.locator(`[data-attachment-pane="${file.id}"]`);
          await expect(pane).toBeVisible({ timeout: 20_000 });
          await expect(pane.getByText('Second bullet item').first()).toBeVisible({ timeout: 20_000 });
          await page.waitForTimeout(800);
          await markRoot(page, `[data-attachment-pane="${file.id}"] [data-doc-text-root]`, 'Release checklist', 'Quoted line here');
          await selectionPaths(page, 'Inbox attachment');
          await blockButtons(page, 'Inbox attachment');
        }
      } catch (error) {
        record({ surface: 'Inbox attachment', error: String(error).slice(0, 300) });
      }
      await context.close();
    } finally {
      await claude.close().catch(() => {});
    }
  } finally {
    await removeInboxScratch();
  }
});
