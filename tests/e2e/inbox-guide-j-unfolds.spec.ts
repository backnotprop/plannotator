/**
 * J and K reach a folded chapter of a guided review in the Inbox (guide/ReviewKeys.tsx), at a normal window (1440×900)
 * against the compiled binary: four chapters of two files each, the last two folded. Past the last open file J unfolds
 * the next folded chapter and lands on its first file; K walks back. What would regress, and a DOM test cannot see it
 * (happy-dom lays nothing out): the last open file is short, so at the end of the scroll it still sits below the top
 * quarter of the view, where a file counts as the one being read. Read off the scroll alone, the file before it stayed
 * the current one, J aimed at the last file again and again and the folded chapters never opened.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from './inbox-test';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';
import { markTourDecided } from '../helpers/tour-decided';
import { clearSidebarPeek } from './sidebar-peek';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

const lines = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join('\n') + '\n';
/** Each file before and after the change. The second chapter's last file is short: it never reaches the top. */
const FILES: Record<string, [string, string]> = {
  'src/dock.ts': [lines(30, (i) => `export const berth${i} = ${i};`), lines(30, (i) => `export const berth${i} = ${i % 3 === 1 ? `await wait(${i})` : i};`)],
  'src/berths.ts': [lines(20, (i) => `export const open${i} = '0${i % 9}:00';`), lines(20, (i) => `export const open${i} = '${i % 2 ? '1' : '0'}${i % 9}:30';`)],
  'src/rates.ts': [lines(18, (i) => `export const limit${i} = ${30 + i};`), lines(18, (i) => `export const limit${i} = ${20 + (i % 4)};`)],
  'src/burst.ts': [lines(6, (i) => `export const burst${i} = ${i};`), lines(6, (i) => `export const burst${i} = ${i % 5 === 0 ? 5 : i};`)],
  'build.just': ['default: test\n\ntest:\n    bun test src\n', 'default: test\n\n# Run the tests, then lint\ntest: lint\n    bun test src\n\nlint:\n    echo lint\n'],
  'src/lint.ts': [lines(14, (i) => `// rule ${i}: off`), lines(14, (i) => `// rule ${i}: ${i % 2 ? 'warn' : 'error'}`)],
  'notes/cafe.md': ['# Cafe notes\n\nBerth 4 opens at nine.\n', '# Cafe notes\n\nBerth 4 opens at nine.\nBerth 5 opens at ten.\n'],
  'notes/hours.md': [lines(12, (i) => `- Day ${i}: 09:00-17:00`), lines(12, (i) => `- Day ${i}: ${i % 3 ? '08:00' : '09:00'}-17:00`)],
};
const ORDER = Object.keys(FILES);
const GUIDE = {
  title: 'Dock sync',
  intent: 'Berths wait before syncing, the rate limit drops, the task file gains lint, and the notes add berths.',
  sections: [
    { title: 'Berths wait', overview: 'Every third berth waits.', diffs: [{ file: 'src/dock.ts', summary: 'Waits.' }, { file: 'src/berths.ts', summary: 'Opening times.' }] },
    { title: 'A lower rate limit', overview: 'A slower rollout.', diffs: [{ file: 'src/rates.ts', summary: 'Limits.' }, { file: 'src/burst.ts', summary: 'Burst.' }] },
    { title: 'Lint first', overview: 'test depends on lint.', diffs: [{ file: 'build.just', summary: 'A lint recipe.' }, { file: 'src/lint.ts', summary: 'Rules.' }] },
    { title: 'Notes', overview: 'Berth 5; earlier hours.', diffs: [{ file: 'notes/cafe.md', summary: 'A line.' }, { file: 'notes/hours.md', summary: 'Earlier starts.' }] },
  ],
};

let url = '';
let thread = '';
let agent: SimAgent;

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-guide-j-unfolds-e2e-');
  const env: Record<string, string> = { ...scratchEnv(root) };
  markTourDecided(env.PLANNOTATOR_DATA_DIR!);
  // No real forge CLI: stand-ins that know nobody.
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['gh', 'glab']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, name), 0o755);
  }
  for (const dir of ['claude', 'codex', 'xdg']) mkdirSync(join(root, dir), { recursive: true });
  Object.assign(env, {
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
  });
  const project = scratchProject(join(root, 'src'), 'harbor');
  const git = (...args: string[]) => {
    const run = spawnSync('git', args, {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' },
    });
    if (run.status !== 0) throw new Error(run.stderr);
    return run.stdout;
  };
  for (const dir of ['src', 'notes']) mkdirSync(join(project, dir), { recursive: true });
  for (const [path, [before]] of Object.entries(FILES)) writeFileSync(join(project, path), before);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  for (const [path, [, after]] of Object.entries(FILES)) writeFileSync(join(project, path), after);
  const patch = git('diff');
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(env.PLANNOTATOR_DATA_DIR!);
  url = started.stdout.trim();
  const context = await browser.newContext();
  const on = await context.request.post(`${url}api/inbox/settings`, { data: { code_review: { on: true } } });
  expect(on.status()).toBe(200);
  await context.close();
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const review = await agent.submitGuide({ project_path: project, subject: 'Dock sync', guide: GUIDE, patch, body: 'Four chapters to read.', review: true } as never);
  thread = String(review.thread_id);
});

test.afterAll(async () => {
  try {
    await agent?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

/** The open files, in the order drawn. */
const openFiles = (page: Page) =>
  page.locator('[data-guide-file-shell]').evaluateAll((shells) => shells.filter((s) => !s.closest('[hidden]')).map((s) => (s as HTMLElement).dataset.guideFileShell ?? ''));
/**
 * The file J or K is on: its header in view, at the top of the view or as near as the scroll goes. `belowQuarter`:
 * the view is at the end of its scroll and the file still below its top quarter (where, read off the scroll alone,
 * the file before it would still count as the current one).
 */
const where = (page: Page, path: string) =>
  page.locator(`[data-guide-file-shell="${path}"]`).evaluate((shell) => {
    let scroller = shell.parentElement;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const box = scroller!.getBoundingClientRect();
    const top = shell.getBoundingClientRect().top - box.top;
    const atEnd = scroller!.scrollTop + scroller!.clientHeight >= scroller!.scrollHeight - 2;
    const header = shell.querySelector('[data-file-header-path]')!.getBoundingClientRect();
    return {
      on: (top > -40 && top < 120) || (atEnd && top >= 0),
      headerInView: header.top >= box.top && header.bottom <= box.bottom,
      belowQuarter: atEnd && top > scroller!.clientHeight / 4,
    };
  });
/** The review's scroller back at its start, as a person reading from the top (a click on a fold scrolls to it). */
const toTheTop = (page: Page) =>
  page.locator('[data-guide-file-shell="src/dock.ts"]').evaluate((shell) => {
    let scroller = shell.parentElement;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    scroller!.scrollTop = 0;
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
const fold = (page: Page, chapter: number) => page.locator(`[data-guide-section="${chapter}"] button[aria-label="Collapse section"]`).first().click();
const folded = (page: Page, chapter: number) => page.locator(`[data-guide-section="${chapter}"][data-guide-section-folded]`);

async function openReview(page: Page): Promise<void> {
  await page.goto(`${url}#thread=${thread}`);
  await clearSidebarPeek(page);
  await page.locator('[data-review-card]').getByRole('button', { name: /review/i }).first().click();
  await expect(page.locator('[data-review-message]')).toBeVisible();
  await expect(page.locator('[data-guide-file-shell="src/dock.ts"]')).toBeVisible({ timeout: 30_000 });
}

async function landsOn(page: Page, path: string): Promise<void> {
  await expect.poll(async () => {
    const at = await where(page, path);
    return at.on && at.headerInView;
  }).toBe(true);
}

test('at 1440×900 J past the last open file unfolds each folded chapter in turn; K walks back; J at the very end stays', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  // A slow runner's pace on every machine: the unfolded chapter's files draw after the landing (main's CI, 2026-12-20).
  await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await openReview(page);
    await fold(page, 2);
    await fold(page, 3);
    await expect(folded(page, 3)).toHaveCount(1);
    expect(await openFiles(page)).toEqual(ORDER.slice(0, 4));
    await toTheTop(page);

    for (const path of ORDER.slice(1, 4)) {
      await page.keyboard.press('j');
      await landsOn(page, path);
    }
    // The case a short window hides: the last open file is as far up as the view goes, and still below its top quarter.
    expect((await where(page, 'src/burst.ts')).belowQuarter).toBe(true);

    // On past it: chapter 3 unfolds and J lands on its first file, then its second; chapter 4 the same.
    for (const path of ORDER.slice(4)) {
      await page.keyboard.press('j');
      await landsOn(page, path);
    }
    await expect(folded(page, 2)).toHaveCount(0);
    await expect(folded(page, 3)).toHaveCount(0);
    expect(await openFiles(page)).toEqual(ORDER);

    // Nothing after the last file: J stays, the view too.
    const scroll = () => page.locator('[data-guide-file-shell="notes/hours.md"]').evaluate((shell) => Math.round(shell.getBoundingClientRect().top));
    const before = await scroll();
    await page.keyboard.press('j');
    await page.waitForTimeout(300);
    expect(await scroll()).toBe(before);
    await landsOn(page, 'notes/hours.md');

    // K walks back, one file at a time, to the first.
    for (const path of ORDER.slice(0, -1).reverse()) {
      await page.keyboard.press('k');
      await landsOn(page, path);
    }
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
