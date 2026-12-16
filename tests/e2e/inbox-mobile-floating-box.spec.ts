/**
 * The floating box over a file in full screen, on a phone (the owner's iPhone: "the floating box has mobile responsive
 * issues"), proved against the compiled binary on WebKit and Chromium, with a 1920 × 1080 image and an HTML page:
 *
 *  - The foot is one row at 360 and 390, the mic on: the "N comments" pill is one line inside its pill, the open
 *    questions chip beside it, nothing past the box. The mic used to take half the row's free room at every width,
 *    so this broke up to 430. At 320 round 3's row (Send's word, the 44 px clip) does not fit: the chips take their own
 *    row over the clip, the mic and the link, and every press stays 44 px (the owner's call, train C: tap size first).
 *  - What yields is decided: the questions' words, then the comment count's word (its name stays whole), then "Open in
 *    thread" becomes "Thread". Only at text sizes the row cannot hold, or under 360 px, do the chips take their own row.
 *    Round 3's row needs "Thread" at 360 (the full link is about 30 px short there), so the spec reads what the fitter
 *    drew (the foot's `data-fit`) and checks the words on screen match it and that one step less would not fit.
 *  - Every control in the box is 44 px to press, measured by hit test: the controls keep their size, an overlay
 *    takes the press.
 *  - A long agent's name is cut on one line, in the header and in "Sent to …".
 *  - The comments sheet covers the file: the box and its pill step aside from Write the reply. Write the reply closes
 *    the file and gives the thread's box focus, a comment being written kept for the file (back in its row when it
 *    opens again), never asked about.
 *  - A folded pill never lies under the toolbar: it shares the row when both fit, else it sits above (360 px overlapped by 24).
 *  - A desktop window's foot takes none of this. A window too narrow for a view beside the thread leaves the file as a
 *    phone does: R and Write the reply close it at once (an unsaved comment waits as the file's draft).
 *
 * Voice is on but not ready in this sandbox, so the box also carries its note: the mic shows, dimmed, as it does on a
 * phone that cannot record. Build the binary first (see inbox.spec.ts).
 */

import { chromium, devices, expect, test, webkit, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { png } from './phone-touch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const LONG_NAME = 'Codex (northwind-industries-holdings platform reviewer)';

const question = (i: number) => ['', ':::question', `Decision ${i}: which way?`, '', '- [ ] Left', '- [ ] Right', ':::'];
const body = ['Three decisions.', ...[1, 2, 3].flatMap(question)].join('\n');

interface Thread {
  thread: string;
  ids: Record<string, string>;
}

let url = '';
let project = '';
let short: SimAgent;
let long: SimAgent;
let serverSession = '';
let threads = 0;

async function seed(agent: SimAgent, comments: number, questions = true): Promise<Thread> {
  const n = ++threads;
  const sent = await agent.send({ project_path: project, subject: `Widget ${n}`, thread: `widget-${n}`, body: questions ? body : 'No decisions.', attachments: ['f/plan.md', 'f/shot.png', 'f/page.html'] });
  const thread = sent.thread_id as string;
  const model = (await (await fetch(new URL(`/api/inbox/threads/${thread}/attachments`, url))).json()) as { attachments: { id: string; name: string }[] };
  const ids = Object.fromEntries(model.attachments.map((a) => [a.name, a.id]));
  for (let i = 0; i < comments; i++) {
    const res = await fetch(new URL('/api/inbox/annotations', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attachment_id: ids['plan.md'], version: 'current', annotation: { id: `c-${n}-${i}`, type: 'COMMENT', text: `Thought ${i}`, originalText: 'some words', blockId: '', startOffset: 0, endOffset: 0, createdA: Date.now() } }),
    });
    expect(res.status).toBe(200);
  }
  return { thread, ids };
}

const fileUrl = (t: Thread, name: string) => `${url}#thread=${t.thread}&file=${t.ids[name]}&view=full`;
const card = (page: Page) => page.locator('[data-fcomp]');

/** What is wrong with the foot right now: a pill on two lines, its words past its box, a control past the box, two rows. */
async function footProblems(page: Page, oneRow = true): Promise<string[]> {
  return card(page).evaluate((root, oneRow) => {
    const out: string[] = [];
    const box = root.getBoundingClientRect();
    const foot = root.querySelector<HTMLElement>('[data-fcomp-foot]')!;
    // The words the eye sees: visually hidden text (clipped) is the name, not the row.
    const seen = (el: Element) => {
      const rects: DOMRect[] = [];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (!node.textContent!.trim() || getComputedStyle(node.parentElement!).clip !== 'auto') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...range.getClientRects());
      }
      return rects.filter((r) => r.width > 0);
    };
    const controls = ['.ib-fcomp-clip', '[data-fcomp-comments]', '[data-fcomp-questions]', '[data-voice-mic]', '[data-fcomp-open-thread]'];
    const middles: number[] = [];
    for (const selector of controls) {
      const el = foot.querySelector<HTMLElement>(selector);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      middles.push((b.top + b.bottom) / 2);
      if (b.left < box.left - 0.5 || b.right > box.right + 0.5) out.push(`${selector} sits past the box (${Math.round(b.left)}-${Math.round(b.right)} of ${Math.round(box.left)}-${Math.round(box.right)})`);
      const words = seen(el);
      if (new Set(words.map((r) => Math.round(r.top))).size > 1) out.push(`${selector} breaks onto two lines`);
      for (const r of words) if (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.left < b.left - 1 || r.right > b.right + 1) out.push(`${selector}: its words spill out of it`);
    }
    if (oneRow && Math.max(...middles) - Math.min(...middles) > 2) out.push(`the foot is not one row: ${middles.map(Math.round).join(', ')}`);
    if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways');
    return out;
  }, oneRow);
}

/** Controls whose press does not reach 44 px around their middle, by hit test (an overlay takes the press). */
async function shortTargets(page: Page, selectors: readonly string[]): Promise<string[]> {
  return card(page).evaluate((root, selectors) => {
    const out: string[] = [];
    for (const selector of selectors) {
      const el = root.querySelector<HTMLElement>(selector);
      if (!el) {
        out.push(`${selector} is missing`);
        continue;
      }
      const b = el.getBoundingClientRect();
      const x = (b.left + b.right) / 2;
      const y = (b.top + b.bottom) / 2;
      for (const [dx, dy] of [[0, -21.5], [0, 21.5], [-21.5, 0], [21.5, 0]] as const) {
        const hit = document.elementFromPoint(x + dx, y + dy);
        if (!hit || !(el === hit || el.contains(hit))) out.push(`${selector} at (${dx}, ${dy}) presses ${hit?.tagName}.${hit?.className}`);
      }
    }
    return out;
  }, selectors);
}

/** The step before each of the foot's fits (footFit.ts `cardFootFitCandidates`), with the open questions at their count. */
const FIT_BEFORE: Record<string, string> = { chips: '', 'chips link': 'chips', 'stack chips': 'stack', 'stack chips link wrap': 'stack chips' };
/** The one-row fits from 360 px up, in the order the row yields them. */
const ONE_ROW_FITS = ['', 'chips', 'chips link'];

/**
 * What the card's foot gave up: its `data-fit` (footFit.ts), the words on screen of the pill, the open questions and the
 * link, and whether the step before that fit would have held the row, asked as the fitter asks it (the chips one line,
 * nothing past the chips or the foot). Null where there is no step before (nothing yielded, or the first stacked fit).
 */
async function footYield(page: Page): Promise<{ fit: string; commentWord: boolean; questions: string; link: string; before: boolean | null }> {
  return card(page).evaluate((root, FIT_BEFORE) => {
    const foot = root.querySelector<HTMLElement>('[data-fcomp-foot]')!;
    const chips = foot.querySelector<HTMLElement>('.ib-fcomp-chips')!;
    const fit = (foot.getAttribute('data-fit') ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
    const shown = (el: Element | null) => !!el && getComputedStyle(el).clip === 'auto';
    const lt = foot.querySelector<HTMLElement>('[data-fcomp-open-thread] .ib-fcomp-lt')!;
    const link = shown(foot.querySelector('[data-fcomp-open-thread] .ib-fcomp-lo')) ? 'Open in thread' : getComputedStyle(lt).textTransform === 'capitalize' ? 'Thread' : (lt.textContent ?? '');
    let before: boolean | null = null;
    if (fit in FIT_BEFORE) {
      const was = foot.getAttribute('data-fit')!;
      foot.setAttribute('data-fit', FIT_BEFORE[fit]!);
      const tops = [...chips.children]
        .filter((el) => getComputedStyle(el).display !== 'none' && getComputedStyle(el).position !== 'absolute')
        .map((el) => el.getBoundingClientRect().top);
      before = tops.every((top) => Math.abs(top - tops[0]!) <= 1) && chips.scrollWidth <= chips.clientWidth + 1 && foot.scrollWidth <= foot.clientWidth + 1;
      foot.setAttribute('data-fit', was);
    }
    return {
      fit,
      commentWord: shown(foot.querySelector('[data-fcomp-comments] .ib-fcomp-w')),
      questions: foot.querySelector('[data-fcomp-questions] [data-oq-words]')?.textContent ?? '',
      link,
      before,
    };
  }, FIT_BEFORE);
}

/** The words on screen are the ones the fit leaves, and the row gave up no more than it had to. */
function expectYield(y: Awaited<ReturnType<typeof footYield>>, where: string): void {
  const tokens = y.fit.split(' ');
  expect(y.commentWord, `${where}: the comments' word (fit "${y.fit}")`).toBe(!tokens.includes('chips'));
  expect(y.link, `${where}: the link's words (fit "${y.fit}")`).toBe(tokens.includes('link') ? 'Thread' : 'Open in thread');
  if (tokens.includes('chips')) expect(y.questions, `${where}: the open questions at their count`).toBe('3');
  if (y.before !== null) expect(y.before, `${where}: the row gave up "${y.fit}" where "${FIT_BEFORE[y.fit]}" fits`).toBe(false);
}

const FOOT_TARGETS = ['.ib-fcomp-clip', '[data-fcomp-comments]', '[data-fcomp-questions]', '[data-voice-mic]', '[data-fcomp-open-thread]'];
const TOP_TARGETS = ['[data-fcomp-mode="comment"]', '[data-fcomp-mode="reply"]', '[data-fcomp-minimize]', '[data-fcomp-send]'];

test.describe.configure({ mode: 'serial' });

let seeded: { two: Thread; twelve: Thread; longName: Thread };

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-floating-box-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: '1', NO_ANON_PING: '1' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  project = scratchProject(join(root, 'src'), 'widgets');
  mkdirSync(join(project, 'f'));
  writeFileSync(join(project, 'f', 'plan.md'), '# Plan\n\nsome words\n');
  writeFileSync(join(project, 'f', 'shot.png'), png(1920, 1080, [70, 130, 240]));
  writeFileSync(join(project, 'f', 'page.html'), '<!doctype html><meta charset="utf-8"><title>Page</title><h1>A page</h1><p>Some words.</p>');
  short = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  long = await SimAgent.connect({ binary, env, name: LONG_NAME, host: 'codex' });
  seeded = { two: await seed(short, 2), twelve: await seed(short, 12), longName: await seed(long, 12) };
  serverSession = ((await (await fetch(new URL('/api/inbox/settings', url))).json()) as { serverSession: string }).serverSession;
  const on = await fetch(new URL('/api/inbox/settings', url), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin }, body: JSON.stringify({ serverSession, voice: { on: true } }) });
  expect(on.status).toBe(200);
});

test.afterAll(async () => {
  try {
    await short?.close().catch(() => {});
    await long?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const PHONES = [
  { name: 'WebKit', launch: () => webkit.launch({ args: [] }), device: devices['iPhone 15'] },
  { name: 'Chromium', launch: () => chromium.launch(), device: devices['Pixel 7'] },
];

for (const phone of PHONES) {
  test.describe(phone.name, () => {
    let browser: Browser;
    let page: Page;

    test.beforeAll(async () => {
      browser = await phone.launch();
      const { defaultBrowserType: _ignored, ...device } = phone.device;
      const context = await browser.newContext({ ...device, colorScheme: 'dark' });
      page = await context.newPage();
      await page.emulateMedia({ reducedMotion: 'reduce' });
    });

    test.afterEach(async () => {
      await expect(page.getByText('Tell your agents', { exact: false })).toHaveCount(0);
    });

    test.afterAll(async () => {
      await browser?.close().catch(() => {});
    });

    for (const [width, height] of [[320, 568], [360, 640], [390, 844]] as const) {
      const oneRow = width >= 360;
      test(`${width} px, an image and a page: the foot is ${oneRow ? 'one row' : 'the chips over the clip, the mic and the link'} with the questions chip, every press 44 px`, async () => {
        await page.setViewportSize({ width, height });
        for (const t of [seeded.two, seeded.twelve]) {
          for (const file of ['shot.png', 'page.html']) {
            await page.goto('about:blank');
            await page.goto(fileUrl(t, file));
            if (file === 'page.html') {
              await page.locator('.ib-htmlframe iframe').waitFor();
              await page.locator('[data-fcomp-pill]').tap();
            }
            await card(page).waitFor();
            // The card opens on Comment (no reply draft waits), an HTML page's as an image's: the foot is the Reply tab's.
            await page.locator('[data-fcomp-mode="reply"]').tap();
            const where = `${width} px, ${file}, ${t === seeded.two ? 2 : 12} comments`;
            await expect(card(page).locator('[data-fcomp-questions]'), where).toBeVisible();
            await expect(card(page).locator('[data-voice-mic]'), where).toBeVisible();
            await expect.poll(() => footProblems(page, oneRow), { message: where }).toEqual([]);
            if (!oneRow) {
              // Under 360 px the chips take a row of their own, above the clip and the link (footFit.ts `stack`).
              const [chip, clip, link] = await Promise.all(['[data-fcomp-comments]', '.ib-fcomp-clip', '[data-fcomp-open-thread]'].map(async (sel) => (await card(page).locator(sel).boundingBox())!));
              expect(chip!.y + chip!.height, where).toBeLessThanOrEqual(clip!.y + 1);
              expect(chip!.y + chip!.height, where).toBeLessThanOrEqual(link!.y + 1);
            }
            expect(await shortTargets(page, [...FOOT_TARGETS, '.ib-vnote .ib-dtlink']), where).toEqual([]);
            expect(await shortTargets(page, file === 'shot.png' ? TOP_TARGETS : ['[data-fcomp-minimize]', '[data-fcomp-send]']), where).toEqual([]);
            // The names are whole, however little of them shows. What shows is what the fit left (the comments' word goes
            // before the link's), one row from 360 px up, and the row gave up no more than it had to.
            await expect(card(page).locator('[data-fcomp-comments]'), where).toHaveAccessibleName(`${t === seeded.two ? 2 : 12} comments`);
            await expect(card(page).locator('[data-fcomp-open-thread]'), where).toHaveAccessibleName('Open in thread');
            // A fit drawn before the font loaded or the width changed is drawn again (a resize observer): wait for it.
            await expect.poll(async () => (await footYield(page)).before, { message: where }).not.toBe(true);
            const y = await footYield(page);
            if (oneRow) expect(ONE_ROW_FITS, `${where}: fit "${y.fit}"`).toContain(y.fit);
            else expect(y.fit, where).toMatch(/^stack\b/);
            expectYield(y, where);
          }
        }
      });
    }

    test('320 px, comments and no questions: the lone pill gives up its word rather than wrap', async () => {
      await page.setViewportSize({ width: 320, height: 568 });
      const t = await seed(short, 2, false);
      await page.goto('about:blank');
      await page.goto(fileUrl(t, 'shot.png'));
      await card(page).waitFor();
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await expect(card(page).locator('[data-voice-mic]')).toBeVisible();
      await expect.poll(() => footProblems(page)).toEqual([]);
      await expect(card(page).locator('[data-fcomp-comments] .ib-fcomp-w')).not.toHaveCSS('clip', 'auto');
    });

    test('360 px, questions that arrive with the card open: the row fits them', async () => {
      await page.setViewportSize({ width: 360, height: 640 });
      const t = await seed(short, 2, false);
      await page.goto('about:blank');
      await page.goto(fileUrl(t, 'shot.png'));
      await card(page).waitFor();
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await expect.poll(() => footProblems(page)).toEqual([]);
      await short.send({ project_path: project, subject: `Widget ${threads}`, thread: `widget-${threads}`, body });
      await expect(card(page).locator('[data-fcomp-questions]')).toBeVisible();
      await expect.poll(() => footProblems(page)).toEqual([]);
    });

    test('what yields: at 360 the pill is its icon and number; at 390 the row gives up no more than at 360, and only what it must', async () => {
      const open = async (t: Thread) => {
        await page.goto('about:blank');
        await page.goto(fileUrl(t, 'shot.png'));
        await card(page).waitFor();
        await page.locator('[data-fcomp-mode="reply"]').tap();
        await expect.poll(() => footProblems(page)).toEqual([]);
      };
      await page.setViewportSize({ width: 360, height: 640 });
      await open(seeded.twelve);
      const word = card(page).locator('[data-fcomp-comments] .ib-fcomp-w');
      await expect(word).not.toHaveCSS('clip', 'auto');
      await expect(card(page).locator('[data-fcomp-questions]')).toHaveText('3');
      await expect.poll(async () => (await footYield(page)).before).not.toBe(true);
      const at360 = await footYield(page);
      expectYield(at360, '360 px, 12 comments');
      expect(ONE_ROW_FITS, `360 px, 12 comments: fit "${at360.fit}"`).toContain(at360.fit);
      // Wider, the row gives words back in the order it gave them up, never more yielded than at 360. Which words come
      // back depends on the font (round 3's row, with Send's word and the 44 px clip, is tight at 390); the order does not.
      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(() => footProblems(page)).toEqual([]);
      await expect.poll(async () => (await footYield(page)).before).not.toBe(true);
      const twelve = await footYield(page);
      expectYield(twelve, '390 px, 12 comments');
      expect(ONE_ROW_FITS, `390 px, 12 comments: fit "${twelve.fit}"`).toContain(twelve.fit);
      expect(ONE_ROW_FITS.indexOf(twelve.fit), `390 px, 12 comments: fit "${twelve.fit}" against "${at360.fit}" at 360`).toBeLessThanOrEqual(ONE_ROW_FITS.indexOf(at360.fit));
      await expect(card(page).locator('[data-fcomp-questions]')).toHaveAccessibleName('3 open questions');
      await expect(card(page).locator('[data-fcomp-comments]')).toHaveAccessibleName('12 comments');
      await expect(card(page).locator('[data-fcomp-open-thread]')).toHaveAccessibleName('Open in thread');
      // With 2 comments at 390 the words shown are the fit's, and a shorter count never gives up more than a longer one.
      await open(seeded.two);
      await expect.poll(async () => (await footYield(page)).before).not.toBe(true);
      const two = await footYield(page);
      expectYield(two, '390 px, 2 comments');
      expect(ONE_ROW_FITS, `390 px, 2 comments: fit "${two.fit}"`).toContain(two.fit);
      expect(ONE_ROW_FITS.indexOf(two.fit), `390 px, 2 comments: fit "${two.fit}" against "${twelve.fit}" with 12`).toBeLessThanOrEqual(ONE_ROW_FITS.indexOf(twelve.fit));
      await expect(card(page).locator('[data-fcomp-comments]')).toHaveAccessibleName('2 comments');
      await expect(card(page).locator('[data-fcomp-open-thread]')).toHaveAccessibleName('Open in thread');
    });

    test('text at twice the size: the chips take a row of their own, and nothing leaves the box', async () => {
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto('about:blank');
      await page.goto(fileUrl(seeded.twelve, 'shot.png'));
      await card(page).waitFor();
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await page.evaluate(() => document.documentElement.style.setProperty('--inbox-text-size', '28'));
      await expect.poll(() => footProblems(page, false)).toEqual([]);
      const [chip, q, clip, link] = await Promise.all(['[data-fcomp-comments]', '[data-fcomp-questions]', '.ib-fcomp-clip', '[data-fcomp-open-thread]'].map(async (s) => (await card(page).locator(s).boundingBox())!));
      expect(Math.abs(chip!.y + chip!.height / 2 - (q!.y + q!.height / 2))).toBeLessThanOrEqual(1);
      expect(chip!.y + chip!.height).toBeLessThanOrEqual(clip!.y + 1);
      expect(chip!.y + chip!.height).toBeLessThanOrEqual(link!.y + 1);
    });

    test('a long agent: the empty field stays one line, as tall as a short name’s', async () => {
      await page.setViewportSize({ width: 320, height: 568 });
      const height = async (t: Thread) => {
        await page.goto('about:blank');
        await page.goto(fileUrl(t, 'shot.png'));
        await card(page).waitFor();
        await page.locator('[data-fcomp-mode="reply"]').tap();
        // The comment count comes with the file's model, after the card: at 320 px the "12" chip is what stacks the
        // chips (round 3), so both cards are measured once their chips are in, or the foot's rows differ, not the field.
        // Both threads were seeded alike (12 comments, 3 questions) and nothing sends on them.
        await expect(card(page).locator('[data-fcomp-comments]')).toHaveAccessibleName('12 comments');
        await expect(card(page).locator('[data-fcomp-questions]')).toBeVisible();
        await page.waitForTimeout(250);
        return (await card(page).boundingBox())!.height;
      };
      expect(await height(seeded.longName)).toBe(await height(seeded.twelve));
    });

    test('a long agent: its name is cut on one line, in the header and in “Sent to …”', async () => {
      await page.setViewportSize({ width: 320, height: 568 });
      // A thread of its own: the Send below takes the thread's comments with it, and the shared long-name thread must
      // keep its 12 for the other browser's pass ("the empty field stays one line" compares it with twelve's card).
      const t = await seed(long, 12);
      await page.goto('about:blank');
      await page.goto(fileUrl(t, 'page.html'));
      await page.locator('.ib-htmlframe iframe').waitFor();
      await page.locator('[data-fcomp-pill]').tap();
      await card(page).waitFor();
      await page.locator('[data-fcomp-mode="reply"]').tap();
      /** The text's lines: the middles of its words' boxes, apart by more than a line's slack, count as another line. */
      const lines = (selector: string) =>
        card(page).locator(selector).evaluate((el) => {
          const middles: number[] = [];
          const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const r of range.getClientRects()) if (r.width > 0) middles.push((r.top + r.bottom) / 2);
          }
          return 1 + Math.round((Math.max(...middles) - Math.min(...middles)) / 16);
        });
      // The page's card has Comment and Reply, as an image's (a phone's tabs read the words alone): one line, inside the card.
      expect(await lines('.ib-fcomp-tabs')).toBe(1);
      const tabs = (await card(page).locator('.ib-fcomp-tabs').boundingBox())!;
      const box = (await card(page).boundingBox())!;
      expect(tabs.x + tabs.width).toBeLessThanOrEqual(box.x + box.width);
      await card(page).locator('[data-fcomp-field] textarea').fill('Going left.');
      await card(page).locator('[data-fcomp-send]').tap();
      await expect(card(page).locator('[data-fcomp-sent]')).toBeVisible();
      expect(await lines('[data-fcomp-sent] .ib-fcomp-sentl')).toBe(1);
      const sent = (await card(page).locator('[data-fcomp-sent]').boundingBox())!;
      const link = (await card(page).locator('[data-fcomp-open-thread]').boundingBox())!;
      expect(sent.x + sent.width).toBeLessThanOrEqual(link.x);
      // The fit went with the chips: the link has its words.
      await expect(card(page).locator('[data-fcomp-foot]')).not.toHaveAttribute('data-fit', /.*/);
    });

    test('a folded pill and the toolbar never touch, from 320 to 430, with and without a draft', async () => {
      const t = await seed(short, 2);
      const clear = async (where: string, sharesRowAt: number | null, width: number) => {
        await page.setViewportSize({ width, height: 700 });
        await expect
          .poll(async () => {
            const [pill, bar] = await Promise.all([page.locator('[data-fcomp-pill]').boundingBox(), page.locator('[data-full-view-bar]').boundingBox()]);
            const apart = pill!.x + pill!.width <= bar!.x || pill!.y + pill!.height <= bar!.y;
            const onRow = Math.abs(pill!.y + pill!.height - (bar!.y + bar!.height)) <= 2;
            return apart && pill!.x >= 0 && pill!.y + pill!.height <= 700 && (sharesRowAt === null || width < sharesRowAt || onRow);
          }, { message: where })
          .toBe(true);
      };
      await page.goto('about:blank');
      await page.goto(fileUrl(t, 'page.html'));
      await page.locator('.ib-htmlframe iframe').waitFor();
      await page.locator('[data-fcomp-pill]').waitFor();
      for (const width of [320, 360, 375, 390, 430]) await clear(`${width} px, no draft`, 390, width);
      await page.setViewportSize({ width: 390, height: 700 });
      await page.locator('[data-fcomp-pill]').tap();
      await page.locator('[data-fcomp-mode="reply"]').tap();
      await card(page).locator('[data-fcomp-field] textarea').fill('Words wait here.');
      await card(page).locator('[data-fcomp-minimize]').tap();
      await page.locator('[data-full-view-handle]').tap();
      // The corner control brings the card back: this time the card's words fold into the pill of a fresh page.
      await page.goto('about:blank');
      await page.goto(fileUrl(t, 'page.html'));
      await page.locator('.ib-htmlframe iframe').waitFor();
      await expect(page.locator('[data-fcomp-pill]')).toContainText('Draft');
      for (const width of [320, 360, 390, 430]) await clear(`${width} px, a draft`, 430, width);
    });

    test('the comments sheet: the pill and the box step aside from Write the reply, and come back', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [file, standing] of [['page.html', '[data-fcomp-pill]'], ['shot.png', '[data-fcomp]']] as const) {
        await page.goto('about:blank');
        await page.goto(fileUrl(seeded.two, file));
        await page.locator(standing).waitFor();
        await page.locator('[data-full-view-bar] .ib-fvcount').tap();
        const write = page.locator('[data-full-view-foot]').getByRole('button', { name: 'Write the reply' });
        await write.waitFor();
        await expect(page.locator(standing)).toBeHidden();
        const free = await write.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return [[b.left + 6, b.top + b.height / 2], [b.left + b.width / 2, b.top + b.height / 2], [b.right - 6, b.top + b.height / 2]].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
        });
        expect(free, file).toBe(true);
        await page.locator('.ib-sheet-h button').last().tap();
        await expect(page.locator(standing)).toBeVisible();
      }
    });

    /** Writes in the card's Reply tab, when there are words to carry. */
    const openSheet = async (t: Thread, file: 'shot.png' | 'page.html', words: string | null) => {
      await page.goto('about:blank');
      await page.goto(fileUrl(t, file));
      if (file === 'page.html') {
        await page.locator('.ib-htmlframe iframe').waitFor();
        if (words !== null) await page.locator('[data-fcomp-pill]').tap();
      } else {
        await card(page).waitFor();
      }
      if (words !== null) await page.locator('[data-fcomp-mode="reply"]').tap();
      if (words !== null) await card(page).locator('[data-fcomp-field] textarea').fill(words);
      await page.locator('[data-full-view-bar] .ib-fvcount').tap();
      await page.locator('[data-full-view-foot]').waitFor();
    };

    for (const file of ['shot.png', 'page.html'] as const) {
      for (const words of [null, 'Going left.'] as const) {
        test(`Write the reply, ${file}, ${words ? 'with words' : 'with none'}: the file closes and the thread's box has focus, and takes typing`, async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          const t = await seed(short, 2);
          await openSheet(t, file, words);
          await page.locator('[data-full-view-foot]').getByRole('button', { name: 'Write the reply' }).tap();
          await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
          const box = page.locator('section.ib-pane textarea.ib-rtext');
          await expect(box).toBeVisible();
          await expect(box).toBeFocused();
          await expect(box).toHaveValue(words ?? '');
          await page.keyboard.type(' More.');
          await expect(box).toHaveValue(`${words ?? ''} More.`);
        });
      }
    }

    test('Write the reply with a long draft: the caret and the end of the words are in sight', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const t = await seed(short, 2);
      await openSheet(t, 'shot.png', Array.from({ length: 80 }, (_, i) => `Line ${i} of a long reply.`).join('\n'));
      await page.locator('[data-full-view-foot]').getByRole('button', { name: 'Write the reply' }).tap();
      const box = page.locator('section.ib-pane textarea.ib-rtext');
      await expect(box).toBeFocused();
      // The words scroll in the box's capped region (approval "inbox-reply-box", D1), not in the field: the region
      // scrolls, and the field's end (the caret's line) is inside what it shows.
      const region = page.locator('section.ib-pane [data-reply-scroll]');
      await expect.poll(() => region.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await expect
        .poll(() =>
          region.evaluate((el) => {
            const shown = el.getBoundingClientRect();
            const end = el.querySelector('textarea')!.getBoundingClientRect().bottom;
            return end <= shown.bottom + 2 && end > shown.top + 20;
          }),
        )
        .toBe(true);
    });

    test('from under the sheet, Write the reply closes the file at once with a comment being written in its row', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const t = await seed(short, 2);
      const words = 'Not saved yet.';
      const field = card(page).locator('[data-image-composer] textarea');
      await page.goto('about:blank');
      await page.goto(fileUrl(t, 'shot.png'));
      await card(page).waitFor();
      await page.locator('[data-fcomp-mode="comment"]').tap();
      await field.fill(words);
      await page.locator('[data-full-view-bar] .ib-fvcount').tap();
      await page.locator('[data-full-view-foot]').getByRole('button', { name: 'Write the reply' }).tap();
      await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
      await expect(page.locator('[data-step-guard]')).toHaveCount(0);
      await expect(page.locator('section.ib-pane textarea.ib-rtext')).toBeFocused();
    });

    test('with motion on: the pill holds the toolbar’s row through Hide tools and back, and moves if the width changed meanwhile', async () => {
      const t = await seed(short, 2);
      const away = async (width: number) => {
        await page.setViewportSize({ width, height: 700 });
        await page.goto('about:blank');
        await page.goto(fileUrl(t, 'page.html'));
        await page.locator('.ib-htmlframe iframe').waitFor();
        await page.locator('[data-fcomp-pill]').waitFor();
        await page.locator('[data-full-view-hide]').tap();
        await page.locator('[data-full-view-handle]').waitFor();
        // Past the flight out (340 ms).
        await page.waitForTimeout(600);
      };
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      try {
        for (const width of [390, 430]) {
          await away(width);
          await page.locator('[data-full-view-handle]').tap();
          // Every frame of the flight back (360 ms) and past it.
          const raisedBy = await page.evaluate(
            () =>
              new Promise<number>((done) => {
                const from = performance.now();
                let most = 0;
                const frame = () => {
                  const pill = document.querySelector('[data-fcomp-pill]')?.getBoundingClientRect();
                  if (pill) most = Math.max(most, innerHeight - pill.bottom);
                  if (performance.now() - from > 800) done(most);
                  else requestAnimationFrame(frame);
                };
                frame();
              }),
          );
          // 14 px off the window's foot, on the row; raised, 74.
          expect(raisedBy, `${width} px`).toBeLessThan(40);
        }
        // A phone turned while the tools were away: it lands above, not under the toolbar.
        await away(430);
        await page.setViewportSize({ width: 320, height: 700 });
        await page.locator('[data-full-view-handle]').tap();
        // The pill is placed once the flight back has landed (FullScreenComposer measures it at `transitionend`). The
        // flight is 360 ms of the browser's time: on a busy machine it ends late, so wait for it to end, then the pill
        // must be above within a moment.
        await expect
          .poll(() =>
            page.evaluate(() =>
              ['[data-full-view-bar]', '[data-fcomp-pillwrap]'].some((selector) => document.querySelector(selector)?.getAnimations().some((animation) => animation.playState === 'running')),
            ),
          )
          .toBe(false);
        await expect
          .poll(
            async () => {
              const [pill, bar] = await Promise.all([page.locator('[data-fcomp-pill]').boundingBox(), page.locator('[data-full-view-bar]').boundingBox()]);
              return pill!.y + pill!.height <= bar!.y;
            },
            { timeout: 1_000 },
          )
          .toBe(true);
      } finally {
        await page.emulateMedia({ reducedMotion: 'reduce' });
      }
    });
  });
}

for (const width of [500, 768, 900]) {
  test(`a window ${width} px wide with no room beside the thread: R and Write the reply close the file at once, an unsaved comment kept for it`, async ({ browser }: { browser: Browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    const box = page.locator('section.ib-pane textarea.ib-rtext');
    const field = card(page).locator('[data-image-composer] textarea');
    const thread = await seed(short, 2);
    const onCard = async () => {
      await page.goto('about:blank');
      await page.goto(fileUrl(thread, 'shot.png'));
      await card(page).waitFor();
    };
    const left = async () => {
      await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
      await expect(box).toBeFocused();
    };

    await onCard();
    await page.locator('[data-fcomp-mode="comment"]').click();
    await field.fill('Not saved yet.');
    await field.blur();
    await page.keyboard.press('r');
    await left();
    await expect(page.locator('[data-step-guard]')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // The address may say beside the thread; this window still shows the file alone, so R closes it all the same.
    await page.goto('about:blank');
    await page.goto(fileUrl(thread, 'shot.png').replace('view=full', 'view=side'));
    await card(page).waitFor();
    await page.locator('[data-fcomp-mode="comment"]').click();
    await field.fill('Not saved yet.');
    await field.blur();
    await page.keyboard.press('r');
    await left();
    await page.keyboard.press('Escape');

    await onCard();
    await page.locator('[data-fcomp-mode="reply"]').click();
    await card(page).locator('[data-fcomp-field] textarea').fill('Going left.');
    await page.locator('[data-full-view-bar] .ib-fvcount').click();
    await page.locator('[data-full-view-foot]').getByRole('button', { name: 'Write the reply' }).click();
    await left();
    await expect(box).toHaveValue('Going left.');
    await page.keyboard.type(' More.');
    await expect(box).toHaveValue('Going left. More.');
    await expect(page.getByText('Tell your agents', { exact: false })).toHaveCount(0);
    await context.close();
  });
}

test('a desktop window: the foot keeps its words and takes no phone fit', async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(fileUrl(seeded.twelve, 'shot.png'));
    await card(page).waitFor();
    await page.locator('[data-fcomp-mode="reply"]').click();
    await expect(card(page).locator('[data-fcomp-foot]')).not.toHaveAttribute('data-fit', /.*/);
    await expect(card(page).locator('[data-fcomp-comments]')).toHaveText('12 comments');
    await expect(card(page).locator('[data-fcomp-open-thread]')).toHaveText('Open in thread');
    const chip = (await card(page).locator('[data-fcomp-comments]').boundingBox())!;
    expect(chip.height).toBe(22);
  } finally {
    await context.close();
  }
});
