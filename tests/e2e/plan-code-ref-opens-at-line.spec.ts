/**
 * Plan review: a `path/File.java:412-421` reference opens the code viewer
 * already at those lines (#5689). Every frame from the first one that draws
 * line 412 must show it inside the viewer, at the same place: before the fix
 * the viewer opened at the top of the file and glided down to the line.
 *
 * Runs against the compiled binary under a temp PLANNOTATOR_DATA_DIR and HOME,
 * opening no browser. Build the binary first (see inbox.spec.ts).
 */
import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const FILE = 'src/main/java/com/harbor/DockScheduler.java';

function longJavaFile(): string {
  const lines = ['package com.harbor;', '', 'public final class DockScheduler {'];
  for (let n = lines.length + 1; n <= 900; n += 1) {
    lines.push(n % 10 === 0 ? '' : `    private static final int SLOT_${n} = ${n}; // berth ${n % 37}, tide window ${n % 12}`);
  }
  lines.push('}');
  return lines.join('\n');
}

test('a line reference opens the code viewer already at its lines, with no glide', async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-code-ref-line-e2e-');
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'src/main/java/com/harbor'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(root, FILE), longJavaFile());
  const readyFile = join(root, 'ready.jsonl');
  const plan = `# Rework berth slots\n\nThe slot table lives in \`${FILE}:412-421\`; move it to config.\n`;
  const child: ChildProcess = spawn(binary, [], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: root,
      PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_READY_FILE: readyFile,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_SKIP_BROWSER_OPEN: '1',
      PLANNOTATOR_REMOTE: '0',
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
    },
    cwd: root,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin!.end(JSON.stringify({
    session_id: 'e2e', transcript_path: join(root, 'transcript.jsonl'), cwd: root, permission_mode: 'plan',
    hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan },
  }));
  try {
    await expect.poll(() => (existsSync(readyFile) ? readFileSync(readyFile, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
    const url = (JSON.parse(readFileSync(readyFile, 'utf8').trim().split('\n')[0]!) as { url: string }).url;
    const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
    await context.addCookies([
      ['plannotator-theme', 'dark'],
      ['plannotator-plan-look-choice-resolved', 'true'],
      ['plannotator-announce-tui-herdr-seen', '1'],
      ['plannotator-announce-inbox-seen', '1'],
      ['plannotator-announce-ask-session-seen', '1'],
      ['plannotator-announce-agent-tool-seen', '1'],
      ['plannotator-permission-mode-configured', 'true'],
    ].map(([name, value]) => ({ name: name!, value: value!, url })));
    const page = await context.newPage();
    await page.goto(url);
    const link = page.locator('article code[role="button"]', { hasText: `${FILE}:412-421` });
    await expect(link).toBeVisible({ timeout: 15_000 });

    // Each frame: where line 412 stands in the viewer's scroller, once it exists.
    await page.evaluate(() => {
      const frames: { top: number; inView: boolean }[] = [];
      (window as unknown as { __lineFrames: typeof frames }).__lineFrames = frames;
      const sample = () => {
        for (const host of document.querySelectorAll('[role="dialog"] diffs-container')) {
          const row = host.shadowRoot?.querySelector<HTMLElement>('[data-line="412"]');
          if (!row) continue;
          let scroller: HTMLElement | null = row.parentElement;
          while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) {
            scroller = scroller.parentElement;
          }
          const box = (scroller ?? document.documentElement).getBoundingClientRect();
          const rect = row.getBoundingClientRect();
          frames.push({ top: Math.round(rect.top), inView: rect.top >= box.top && rect.bottom <= box.bottom });
        }
        if (frames.length < 90) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await link.focus();
    await page.keyboard.press('Enter');
    const frames = await expect
      .poll(() => page.evaluate(() => (window as unknown as { __lineFrames: { top: number; inView: boolean }[] }).__lineFrames.length), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(90)
      .then(() => page.evaluate(() => (window as unknown as { __lineFrames: { top: number; inView: boolean }[] }).__lineFrames));

    expect(frames[0]!.inView, 'the first frame that draws line 412 shows it').toBe(true);
    const tops = frames.map((frame) => frame.top);
    expect(Math.max(...tops) - Math.min(...tops), `line 412 never moves once drawn: ${tops.join(',')}`).toBeLessThanOrEqual(1);

    if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, 'code-ref-opens-at-line-1900-dark.png') });
    await context.close();
  } finally {
    if (existsSync(readyFile)) {
      const url = (JSON.parse(readFileSync(readyFile, 'utf8').trim().split('\n')[0]!) as { url: string }).url;
      await fetch(new URL('/api/deny', url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedback: 'e2e teardown', planSave: { enabled: false } }),
      }).catch(() => {});
    }
    await new Promise((done) => {
      const timer = setTimeout(done, 5_000);
      child.once('exit', () => { clearTimeout(timer); done(undefined); });
      if (child.exitCode !== null) { clearTimeout(timer); done(undefined); }
    });
    // inbox-guard: own child (the CLI this test spawned, never an Inbox)
    if (child.exitCode === null) child.kill('SIGTERM');
    await removeInboxScratch(root);
  }
});
