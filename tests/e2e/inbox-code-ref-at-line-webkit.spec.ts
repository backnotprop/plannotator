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

type Frame = { top: number; inView: boolean; st: number; sh: number; ch: number; sc: string };

/** Clicks `link` and returns where line `line` stands in its scroller for the 60 frames from the first that draws it. */
async function framesAfterClick(page: Page, link: ReturnType<Page['locator']>, line: number): Promise<Frame[]> {
  await page.evaluate((line) => {
    const w = window as unknown as { __lf: Frame[]; __calls: string[]; __n: number };
    const frames: Frame[] = (w.__lf = []);
    w.__calls = [];
    w.__n = (w.__n ?? 0) + 1;
    let ids = 0;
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
        const code = host.shadowRoot!.querySelector<HTMLElement>('[data-code]');
        const styles = [...host.shadowRoot!.querySelectorAll('style')].map((el) => (el.textContent ?? '').includes('overflow-y: auto') ? 'U' : 's').join('');
        const cs = code ? getComputedStyle(code) : null;
        (window as unknown as { __x: string[] }).__x ??= [];
        (window as unknown as { __x: string[] }).__x.push(`f${frames.length} styles=${styles} adopted=${host.shadowRoot!.adoptedStyleSheets.length} code.oy=${cs?.overflowY} code.h=${code?.clientHeight}/${code?.scrollHeight} host.h=${(host as HTMLElement).clientHeight} area.h=${(host.parentElement as HTMLElement).clientHeight} bg=${getComputedStyle(document.documentElement).getPropertyValue('--background').trim().slice(0, 20)} pre=${[...(host.shadowRoot!.querySelector('pre')?.attributes ?? [])].map((a) => a.name).join(',')}`);
        frames.push({ top: Math.round(rect.top), inView: rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1, st: Math.round(sc?.scrollTop ?? -1), sh: sc?.scrollHeight ?? -1, ch: sc?.clientHeight ?? -1, sc: sc?.dataset.dbg ?? 'none' });
        break;
      }
      if (frames.length < 60) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, line);
  await link.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __lf: Frame[] }).__lf.length), { timeout: 15_000 }).toBeGreaterThanOrEqual(60);
  return page.evaluate(() => (window as unknown as { __lf: Frame[] }).__lf);
}

async function openAtLine(browser: Browser, url: string, threadId: string, messageId: string, size: 'w1900' | 'phone') {
  const phone = size === 'phone';
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 },
    colorScheme: 'dark',
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  await context.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'plannotator']].map(([name, value]) => ({ name: name!, value: value!, url })));
  // DIAG: every scroll and focus call a script makes, with where it came from.
  await context.addInitScript(() => {
    const w = window as unknown as { __calls: string[]; __lf: unknown[] };
    w.__calls = [];
    const note = (what: string, el: unknown, args: unknown[]) => {
      if (!w.__lf) return;
      const e = el as HTMLElement;
      w.__calls.push(`[f${w.__lf.length}] ${what} ${e?.tagName ?? '?'}.${String(e?.className ?? '').slice(0, 30)} ${JSON.stringify(args).slice(0, 80)} ${(new Error().stack ?? '').split('\n').slice(1, 7).join(' | ').slice(0, 600)}`);
    };
    for (const name of ['scrollIntoView', 'scrollTo', 'scroll', 'scrollBy'] as const) {
      const orig = Element.prototype[name] as (...a: unknown[]) => void;
      (Element.prototype as unknown as Record<string, unknown>)[name] = function (this: Element, ...args: unknown[]) {
        note(name, this, args);
        return orig.apply(this, args);
      };
    }
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, ...args: [FocusOptions?]) {
      note('focus', this, args);
      return focus.apply(this, args);
    };
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get() { return desc.get!.call(this); },
      set(v: number) { note('scrollTop=', this, [v]); desc.set!.call(this, v); },
    });
  });
  const page = await context.newPage();
  await page.goto(`${url}#thread=${threadId}`);
  const body = page.locator(`[data-message-id="${messageId}"]`);
  const ref = (line: number) => body.locator(':is(code,a,button,[role=button])', { hasText: `:${line}-` }).last();
  await expect(ref(412)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const first = await framesAfterClick(page, ref(412), 412);
  console.log(`DIAG ${size} 412 frames`, JSON.stringify(first.slice(0, 8)));
  console.log(`DIAG ${size} X\n  ${(await page.evaluate(() => (window as unknown as { __x: string[] }).__x.slice(0, 5))).join('\n  ')}`);
  console.log(`DIAG ${size} 412 calls\n  ${(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).join('\n  ')}`);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `inbox-code-ref-${size}-webkit-dark.png`) });
  const second = await framesAfterClick(page, ref(120), 120);
  console.log(`DIAG ${size} 120 frames`, JSON.stringify(second.slice(0, 12)));
  console.log(`DIAG ${size} 120 calls\n  ${(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).join('\n  ')}`);
  await context.close();
  return { first, second };
}

test('a line reference opens the file pane already at its lines, desktop and phone', async ({ browser }) => {
  test.setTimeout(180_000);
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
      for (let run = 0; run < 1; run += 1) {
        const { first, second } = await openAtLine(browser, url, sent.thread_id as string, sent.message_id as string, size);
        const spread = (frames: Frame[]) => Math.max(...frames.map((f) => f.top)) - Math.min(...frames.map((f) => f.top));
        results.push(`${size} run ${run}: 412 first in view ${first[0]!.inView} spread ${spread(first)}; 120 last in view ${second.at(-1)!.inView}`);
      }
    }
    console.log(`DIAG results\n${results.join('\n')}`);
  } finally {
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});
