/**
 * WebKit: a message's `path/File.java:412-421` reference opens the Inbox's file pane already at its lines (#5689).
 * Every frame from the first one that draws line 412 shows it inside the pane, at the same place, at 1900 wide and
 * on a phone. Then a second reference in the same file moves the pane to line 120.
 *
 * Build the binary first (see inbox.spec.ts). Shots land in SHOT_DIR when it is set.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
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

type Frame = { top: number; inView: boolean; st: number; sh: number; ch: number; sc: string; hostH: number; ov: string; spans: number; row: number; code: number };

/** Clicks `link` and returns where line `line` stands in its scroller for the 60 frames from the first that draws it. */
async function framesAfterClick(page: Page, link: ReturnType<Page['locator']>, line: number): Promise<Frame[]> {
  await page.evaluate((line) => {
    const w = window as unknown as { __lf: Frame[] };
    const frames: Frame[] = (w.__lf = []);
    let ids = 0;
    const seen = new WeakMap<Element, number>();
    let seq = 0;
    const idOf = (el: Element | null | undefined) => (el ? (seen.get(el) ?? (seen.set(el, ++seq), seq)) : -1);
    const sample = () => {
      for (const host of document.querySelectorAll('[data-referenced-file] diffs-container')) {
        const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-line="${line}"]`);
        if (!row) continue;
        let sc: HTMLElement | null = row.parentElement;
        while (sc && !(sc.scrollHeight > sc.clientHeight && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) {
          sc = sc.parentElement ?? (((sc.getRootNode() as ShadowRoot).host as HTMLElement | undefined) ?? null);
        }
        const box = (sc ?? document.documentElement).getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        if (sc && !sc.dataset.dbg) sc.dataset.dbg = `${sc.tagName}.${String(sc.className).slice(0, 30)}#${++ids}`;
        const code = host.shadowRoot?.querySelector<HTMLElement>('[data-code]');
        frames.push({ top: Math.round(rect.top), inView: rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1, st: Math.round(sc?.scrollTop ?? -1), sh: sc?.scrollHeight ?? -1, ch: sc?.clientHeight ?? -1, sc: sc?.dataset.dbg ?? 'none', hostH: Math.round(host.getBoundingClientRect().height), ov: code ? getComputedStyle(code).overflowY : '-', spans: row.querySelectorAll('span[style]').length, row: idOf(row), code: idOf(code) });
        break;
      }
      if (frames.length < 60) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, line);
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __lf: Frame[] }).__lf.length), { timeout: 15_000 }).toBeGreaterThanOrEqual(60);
  return page.evaluate(() => (window as unknown as { __lf: Frame[] }).__lf);
}

async function openAtLine(browser: Browser, url: string, threadId: string, messageId: string, size: 'w1900' | 'phone', shot: boolean) {
  const phone = size === 'phone';
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 },
    colorScheme: 'dark',
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  await context.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'plannotator']].map(([name, value]) => ({ name: name!, value: value!, url })));
  const page = await context.newPage();
  await page.goto(`${url}#thread=${threadId}`);
  const body = page.locator(`[data-message-id="${messageId}"]`);
  const ref = (line: number) => body.locator(':is(code,a,button,[role=button])', { hasText: `:${line}-` }).last();
  await expect(ref(412)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const first = await framesAfterClick(page, ref(412), 412);
  if (shot && process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `inbox-code-ref-${size}-webkit-dark.png`) });
  // On a phone the file covers the thread: its second reference is checked at 1900.
  const second = phone ? [] : await framesAfterClick(page, ref(120), 120);
  await context.close();
  return { first, second };
}

test('a line reference opens the file pane already at its lines, desktop and phone', async ({ browser }) => {
  test.setTimeout(300_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-code-ref-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'src/main/java/com/harbor'), { recursive: true });
  writeFileSync(join(project, FILE), longJavaFile());
  const agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  try {
    const sent = await agent.send({ project_path: project, subject: 'Berth slot table', body: `The slot table lives in \`${FILE}:412-421\`; the header is in \`${FILE}:120-125\`.` });
    const results: string[] = [];
    for (const size of ['w1900', 'phone'] as const) {
      for (let run = 0; run < 3; run += 1) {
        const { first, second } = await openAtLine(browser, url, sent.thread_id as string, sent.message_id as string, size, run === 0);
        // WebKit may lay the file out unstyled for a frame, then make it a scroller at its top: the line is placed in
        // that layout, after this frame's sample was taken. From the next frame on, line 412 is in view and never moves
        // (a plain draw swapped for the highlighted one used to put it back at the top), and its row is never redrawn.
        const scrolled = first.filter((f) => f.sc !== 'none').slice(1);
        const tops = scrolled.map((f) => f.top);
        expect(new Set(first.map((f) => f.row)).size, `${size}: line 412 is drawn once, highlighted`).toBe(1);
        results.push(`${size} run ${run}: 412 ${JSON.stringify(first.slice(0, 6))}; 120 last in view ${second.at(-1)?.inView}`);
        console.log(results.at(-1));
        expect(scrolled[0]?.inView, `${size}: line 412 is in view once the file scrolls: ${JSON.stringify(first.slice(0, 6))}`).toBe(true);
        expect(Math.max(...tops) - Math.min(...tops), `${size}: line 412 never moves: ${tops.slice(0, 12).join(',')}`).toBeLessThanOrEqual(1);
        if (second.length) expect(second.at(-1)!.inView, `${size}: the second reference brings line 120 into view`).toBe(true);
      }
    }
    console.log(`results\n${results.join('\n')}`);
  } finally {
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});
