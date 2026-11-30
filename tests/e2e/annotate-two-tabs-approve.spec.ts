/**
 * #4218: `plannotator annotate plan.md --gate --json` open in two tabs of one
 * browser, Approve pressed in the second. Each tab held three event streams
 * (external annotations, the file watch, the client lease), so two tabs took
 * all six HTTP/1.1 connections Chromium allows per host and the Approve POST
 * waited in the browser's queue: buttons stuck, nothing written, the agent
 * waiting forever. The tabs now share one connection per stream (the leading
 * tab passes frames on to the other), so the second tab's Approve goes through.
 *
 * Both pages are in ONE browser context: separate contexts have separate
 * connection pools and would not reproduce it. Against the compiled binary
 * (see inbox.spec.ts for the build), under a temp HOME and
 * PLANNOTATOR_DATA_DIR, headless.
 */
import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const SEEN_COOKIES = [
  ['plannotator-plan-look-choice-resolved', 'true'],
  ['plannotator-announce-tui-herdr-seen', '1'],
  ['plannotator-announce-inbox-seen', '1'],
  ['plannotator-announce-ask-session-seen', '1'],
  ['plannotator-announce-agent-tool-seen', '1'],
  ['plannotator-look-feel-announcement-seen', '2'],
  ['plannotator-vim-mode-announcement-seen', '2'],
  ['plannotator-plan-ai-announcement-seen', '1'],
  ['plannotator-permission-mode-configured', 'true'],
];

const STREAM_PATHS = ['/api/external-annotations/stream', '/api/reference/files/stream', '/api/annotate/client-lease'];

function childEnv(root: string, ready: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '', HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_READY_FILE: ready,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0', PLANNOTATOR_INBOX_CONNECT: '0',
  };
}

/** Event streams a page opened (EventSource requests), by path. */
function trackStreams(page: Page): string[] {
  const opened: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (STREAM_PATHS.includes(path)) opened.push(path);
  });
  return opened;
}

test('annotate gate open in two tabs: Approve in the second tab completes (#4218)', async ({ browser }) => {
  expect(existsSync(binary), 'build the scratch binary first').toBe(true);
  const root = inboxScratch('plannotator-annotate-two-tabs-e2e-');
  writeFileSync(join(root, 'plan.md'), '# Harbor release plan\n\n1. Move the berth schedule to the new table.\n2. Keep the old export for one release.\n');
  const ready = join(root, 'ready.jsonl');
  const resultFile = join(root, 'out.json');
  let child: ChildProcess | null = null;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    child = spawn(binary, ['annotate', 'plan.md', '--gate', '--json', '--result-file', resultFile], { cwd: root, stdio: 'ignore', env: childEnv(root, ready) });
    await expect.poll(() => existsSync(ready) ? readFileSync(ready, 'utf8') : '', { timeout: 20_000 }).toContain('"url"');
    const url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url as string;
    await context.addCookies(SEEN_COOKIES.map(([name, value]) => ({ name: name!, value: value!, url })));

    const first = await context.newPage();
    const firstStreams = trackStreams(first);
    await first.goto(url);
    await expect(first.locator('[data-decision-primary]')).toContainText('Approve');
    await expect.poll(() => new Set(firstStreams).size).toBe(STREAM_PATHS.length);

    const second = await context.newPage();
    const secondStreams = trackStreams(second);
    await second.goto(url);
    const approve = second.locator('[data-decision-primary]');
    await expect(approve).toContainText('Approve');
    // Settle the second tab's join before pressing.
    await second.waitForTimeout(1000);
    // The second tab rides the first tab's streams instead of opening its own.
    expect(secondStreams).toEqual([]);

    await approve.click();
    await expect(second.locator('[data-completion-state]')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => existsSync(resultFile) ? readFileSync(resultFile, 'utf8') : '', { timeout: 10_000 }).toContain('approved');
  } finally {
    await context.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      // inbox-guard: own child (only the annotate CLI this test spawned).
      child.kill('SIGKILL');
    }
    await removeInboxScratch(root);
  }
});

/**
 * The second tab reads the first tab's streams over a BroadcastChannel (real
 * Web Locks and channel here, not the unit test's fakes): an agent's note
 * posted before it opened (the first frames, after its join), one posted while
 * both are open, and one posted after the first tab closed (the stream moves
 * to the second tab) all reach its panel.
 */
test('annotate gate open in two tabs: the second tab gets every external note, before, during and after the first tab (#4218)', async ({ browser }) => {
  expect(existsSync(binary), 'build the scratch binary first').toBe(true);
  const root = inboxScratch('plannotator-annotate-two-tabs-notes-e2e-');
  writeFileSync(join(root, 'plan.md'), '# Harbor release plan\n\n1. Move the berth schedule to the new table.\n2. Keep the old export for one release.\n');
  const ready = join(root, 'ready.jsonl');
  let child: ChildProcess | null = null;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    child = spawn(binary, ['annotate', 'plan.md', '--gate', '--json'], { cwd: root, stdio: 'ignore', env: childEnv(root, ready) });
    await expect.poll(() => existsSync(ready) ? readFileSync(ready, 'utf8') : '', { timeout: 20_000 }).toContain('"url"');
    const url = JSON.parse(readFileSync(ready, 'utf8').trim().split('\n')[0]!).url as string;
    await context.addCookies(SEEN_COOKIES.map(([name, value]) => ({ name: name!, value: value!, url })));
    const note = async (text: string) => {
      const res = await fetch(`${url}/api/external-annotations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'harbor-bot', text }),
      });
      expect(res.status).toBe(201);
    };

    await note('Harbor note one, before tab two');
    const first = await context.newPage();
    const firstStreams = trackStreams(first);
    await first.goto(url);
    await expect(first.locator('[data-decision-primary]')).toBeVisible();
    await expect.poll(() => new Set(firstStreams).size).toBe(STREAM_PATHS.length);

    const second = await context.newPage();
    const secondStreams = trackStreams(second);
    await second.goto(url);
    // Each note once: a frame applied twice would show it twice.
    const once = (page: Page, text: string) => expect(page.locator('[data-annotation-panel]').getByText(text)).toHaveCount(1);
    await once(second, 'Harbor note one, before tab two');

    await note('Harbor note two, both tabs open');
    await once(second, 'Harbor note two, both tabs open');
    await once(first, 'Harbor note two, both tabs open');
    expect(secondStreams).toEqual([]);

    await first.close();
    // The second tab takes the streams over.
    await expect.poll(() => new Set(secondStreams).size).toBe(STREAM_PATHS.length);
    await note('Harbor note three, after tab one closed');
    await once(second, 'Harbor note three, after tab one closed');
    await once(second, 'Harbor note one, before tab two');
    await once(second, 'Harbor note two, both tabs open');
    await expect(second.locator('[data-annotation-panel] [data-annotation-id]')).toHaveCount(3);
  } finally {
    await context.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      // inbox-guard: own child (only the annotate CLI this test spawned).
      child.kill('SIGKILL');
    }
    await removeInboxScratch(root);
  }
});
