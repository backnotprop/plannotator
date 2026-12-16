/**
 * A phone's thread header stays on one line with nothing cut (the owner,
 * 2026-10-29: "Mobile thread header needs to be better responsive"; his
 * iPhone read "‹ I…", Mark read, a stray glyph, then the icons). Since the
 * approval "inbox-thread-header" (2026-11-02) the bar is ‹ Inbox, its title,
 * Artifacts, Expand, ⋯ (the read actions and Snooze lead the ⋯ sheet), with
 * the room the read button left. The title is the thread's name with its
 * subject after it (this thread is named; with no name, the subject), cut with
 * "…" when it has no room; a tap on a cut title opens it whole, wrapped, and a
 * second tap closes it. headFit.ts gives way so the title has room to be read:
 * tighter padding, the Artifacts count, and last the way back's label; the
 * title is never a sliver (the stray glyph was a few pixels of it). A thread
 * that offers Work and decisions has its button left of Artifacts; short of
 * room it goes to the ⋯ sheet after the count and before the way back's label.
 *
 * Proved against the compiled binary at 320, 360, 375, 390 and 430 px, at the
 * smallest text size (12), the default and the largest (15), on a thread with 11 artifacts and a
 * waiting question, opened from the whole list ("‹ Inbox") and from a project
 * with a long name. Build the binary first (see inbox.spec.ts). PNGs land in
 * .local/proof/phone-thread-header/.
 */

import { devices, expect, test, type Browser, type BrowserContext } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'phone-thread-header');

/** headFit.ts's floors, as the person sees them. */
const BACK_LABEL_FLOOR = 56;
const SUBJECT_FLOOR = 88;

interface World {
  url: string;
  claude: SimAgent;
  thread: string;
  project: string;
}

let world: World;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-phone-head-e2e-');
  const dataDir = join(root, 'data');
  // Work and decisions (experimental, off by default) on: its button is one of the bar's.
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_EXPERIMENTAL: 'thread-pane' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  // A long project name: the way back reads it when the thread is opened from the project's list.
  const project = scratchProject(join(root, 'src'), 'checkout-redesign-storefront');
  mkdirSync(join(project, 'notes'), { recursive: true });
  const files = Array.from({ length: 11 }, (_, i) => {
    const name = `notes/part-${i + 1}.md`;
    writeFileSync(join(project, name), `# Part ${i + 1}\n\nNotes.\n`);
    return name;
  });
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const long = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: the drawer keeps the summary pinned while the line items scroll.`).join('\n\n');
  // The subject starts with a V: a few pixels of it were the stray "\" on the owner's phone.
  const first = await claude.send({ project_path: project, subject: 'Visual QA for the checkout drawer redesign', thread: 'qa', body: `Starting.\n\n${long}`, attachments: files.slice(0, 4) });
  await claude.send({ project_path: project, thread: 'qa', body: `Second pass.\n\n${long}`, attachments: files.slice(4, 8) });
  await claude.send({ project_path: project, thread: 'qa', body: ['Last pass.', '', ':::question', 'Ship the drawer this week?', '', '- [ ] Yes', '- [ ] Wait', ':::', '', long].join('\n'), attachments: files.slice(8) });
  const listed = (await (await fetch(new URL('/api/inbox/projects', url))).json()) as { projects?: { id: string }[] } | { id: string }[];
  const projectId = (Array.isArray(listed) ? listed : listed.projects ?? [])[0]?.id;
  expect(projectId).toBeTruthy();
  world = { url, claude, thread: first.thread_id as string, project: projectId! };
});

test.afterAll(async () => {
  try {
    await world?.claude.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

async function textSize(size: number): Promise<void> {
  const res = await fetch(new URL('/api/inbox/settings', world.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text_size: size }) });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function phone(browser: Browser, width: number, colorScheme: 'light' | 'dark'): Promise<BrowserContext> {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'] as (typeof devices)['Pixel 7'] & { defaultBrowserType?: string };
  return browser.newContext({ ...pixel, viewport: { width, height: 760 }, colorScheme, reducedMotion: 'reduce' });
}

for (const size of [12, 14, 15]) {
  for (const width of [320, 360, 375, 390, 430]) {
    for (const from of ['inbox', 'project'] as const) {
      test(`${width} px, text ${size}, from ${from === 'inbox' ? 'the whole list' : 'a project'}: one line, nothing cut, no key hints`, async ({ browser }) => {
        await textSize(size);
        const context = await phone(browser, width, size === 15 ? 'dark' : 'light');
        try {
          const page = await context.newPage();
          await page.goto(`${world.url}${from === 'project' ? `#project=${world.project}&thread=${world.thread}` : `#thread=${world.thread}`}`);
          const pane = page.locator(`section.ib-pane[data-thread-id="${world.thread}"]`);
          const head = pane.locator('.ib-phead');
          await expect(pane.locator('[data-phone-back]')).toBeVisible();
          await expect(pane.locator('[data-artifacts-button]')).toBeVisible();
          await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--inbox-text-size').trim())).toBe(size === 14 ? '' : String(size));
          // A named thread's title is in the header from the start, scrolled or not.
          await expect(pane.locator('.ib-phead [data-header-subject]')).toHaveCount(1);
          await pane.locator('.ib-pbody').evaluate((body) => body.scrollBy(0, 900));
          await page.waitForTimeout(200);
          await page.screenshot({ path: join(proofDir, `${width}-text${size}-${from}.png`), clip: { x: 0, y: 0, width, height: 140 } });

          const m = await head.evaluate((el) => {
            const h = el.getBoundingClientRect();
            const end = h.right - parseFloat(getComputedStyle(el).paddingRight);
            // The controls, the title too when cut (a button: a tap opens it whole).
            const buttons = [...el.querySelectorAll('button')]
              .map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '', r: b.getBoundingClientRect() }))
              .filter((b) => b.r.width > 0)
              .sort((a, b) => a.r.x - b.r.x)
              .map((b) => ({ name: b.name, left: b.r.left, right: b.r.right, w: b.r.width, h: b.r.height }));
            const label = el.querySelector<HTMLElement>('.ib-pback-l');
            const labelDrawn = label !== null && label.getBoundingClientRect().width > 1;
            const subject = el.querySelector<HTMLElement>('[data-header-subject]');
            const subjectDrawn = subject !== null && getComputedStyle(subject).visibility !== 'hidden';
            const kbds = [...el.querySelectorAll('kbd')].filter((k) => k.getBoundingClientRect().width > 0).length;
            return {
              end,
              top: h.top,
              buttons,
              label: labelDrawn ? { shown: label!.clientWidth, whole: label!.scrollWidth } : null,
              subject: subjectDrawn ? subject!.getBoundingClientRect().width : null,
              kbds,
            };
          });
          // Every control is on the header's one line, inside its edge, none over another, each a 44 px target.
          for (const b of m.buttons) {
            expect(b.h, `${b.name} is ${Math.round(b.w)}x${Math.round(b.h)}`).toBeGreaterThanOrEqual(43.9);
            expect(b.w, `${b.name} is ${Math.round(b.w)}x${Math.round(b.h)}`).toBeGreaterThanOrEqual(43.9);
          }
          for (let i = 1; i < m.buttons.length; i++) expect(m.buttons[i].left, `${m.buttons[i - 1].name} overlaps ${m.buttons[i].name}`).toBeGreaterThanOrEqual(m.buttons[i - 1].right - 0.5);
          expect(m.buttons.at(-1)!.right).toBeLessThanOrEqual(m.end + 0.5);
          expect(m.buttons.at(-1)!.name).toBe('More');
          // The way back: "Inbox" whole; a long project name at least its floor; or the chevron alone.
          if (m.label) expect(m.label.shown, `the way back reads ${m.label.shown} of ${m.label.whole} px`).toBeGreaterThanOrEqual(Math.min(m.label.whole, BACK_LABEL_FLOOR) - 0.5);
          if (from === 'inbox') expect(m.label, '"Inbox" is drawn').not.toBeNull();
          if (from === 'inbox') expect(m.label!.shown).toBeGreaterThanOrEqual(m.label!.whole - 0.5);
          await expect(pane.locator('[data-phone-back]')).toHaveAccessibleName(from === 'inbox' ? 'Back to Inbox' : /^Back to checkout-redesign-storefront/);
          // The title: drawn at every phone width, with room to read it (never a sliver).
          expect(m.subject, 'the title is drawn').not.toBeNull();
          expect(m.subject!).toBeGreaterThanOrEqual(SUBJECT_FLOOR - 0.5);
          // No keyboard hints on a phone.
          expect(m.kbds).toBe(0);
          // The read action and Snooze are in the ⋯ sheet, not the bar.
          await expect(head.locator('[data-mark-read], [data-mark-unread], [data-thread-snooze]')).toHaveCount(0);
          // Whatever gave way keeps its name.
          await expect(pane.locator('[data-artifacts-button]')).toHaveAccessibleName('Artifacts, 11');
          // The thread offers Work and decisions (a question waits): its button is in the bar (a 44 px target, above),
          // or, short of room, the bar gave it to the ⋯ sheet before it gave up "Inbox" (headFit.ts `pane`).
          const given = ((await head.getAttribute('data-fit')) ?? '').split(' ').includes('pane');
          if (given) await expect(head.locator('[data-thread-pane-button]')).toBeHidden();
          else expect(m.buttons.map((b) => b.name)).toContain('Work and decisions, 1 waiting on you');
          // The questions view's switch (a question waits): in the bar, or given to the ⋯ sheet after Work and
          // decisions and before "Inbox" (headFit.ts `questions`); "Inbox" whole and the title's floor are checked above.
          const questionsGiven = ((await head.getAttribute('data-fit')) ?? '').split(' ').includes('questions');
          if (questionsGiven) await expect(head.locator('[data-questions-only-switch]')).toBeHidden();
          else expect(m.buttons.some((b) => b.name.startsWith('Only questions'))).toBe(true);
          if (questionsGiven) expect(given, 'the pane button goes before the questions switch').toBe(true);
        } finally {
          await context.close();
        }
      });
    }
  }
}

test('320 px from the whole list: the bar gives Work and decisions to the ⋯ sheet, not "Inbox", and the sheet opens the pane', async ({ browser }) => {
  await textSize(14);
  const context = await phone(browser, 320, 'light');
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const pane = page.locator(`section.ib-pane[data-thread-id="${world.thread}"]`);
    const head = pane.locator('.ib-phead');
    await expect(pane.locator('[data-phone-back] .ib-pback-l')).toBeVisible();
    await expect(head).toHaveAttribute('data-fit', /(^| )pane( |$)/);
    await expect(head.locator('[data-thread-pane-button]')).toBeHidden();
    await head.locator('[data-thread-more]').tap();
    const item = page.locator('[data-thread-menu] [data-thread-pane-menu-item]');
    await expect(item).toHaveText('Work and decisions');
    await expect(item).toHaveAccessibleName('Work and decisions, 1 waiting on you');
    await item.tap();
    // The phone's sheet, on Waiting on you (something waits), focus on that tab, as from the bar's button.
    const sheet = page.locator('[data-thread-pane].ib-phone');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-thread-pane-tab="waiting"]')).toHaveAttribute('aria-selected', 'true');
    await expect(sheet.locator('[data-thread-pane-tab="waiting"]')).toBeFocused();
    await page.screenshot({ path: join(proofDir, '320-pane-from-sheet.png') });
  } finally {
    await context.close();
  }
});

// The owner's phone (2026-12-07: "Mobile fix work and waiting on you tabs css bad"): the chosen "Waiting on you 1" ran
// past its pill's edges, the tabs squeezed between each other. Each tab now holds its words with the same room on
// either side, choosing another never moves a tab, and each is a 44 px target.
for (const width of [320, 390]) {
  test(`${width} px: Work and decisions' tabs keep their words inside their pills, with equal room, and never move`, async ({ browser }) => {
    await textSize(14);
    const context = await phone(browser, width, 'light');
    try {
      const page = await context.newPage();
      await page.goto(`${world.url}#thread=${world.thread}`);
      const pane = page.locator(`section.ib-pane[data-thread-id="${world.thread}"]`);
      const head = pane.locator('.ib-phead');
      await expect(pane.locator('[data-phone-back]')).toBeVisible();
      if (await head.locator('[data-thread-pane-button]').isVisible()) await head.locator('[data-thread-pane-button]').tap();
      else {
        await head.locator('[data-thread-more]').tap();
        await page.locator('[data-thread-menu] [data-thread-pane-menu-item]').tap();
      }
      const sheet = page.locator('[data-thread-pane].ib-phone');
      await expect(sheet.locator('[data-thread-pane-tab="waiting"]')).toHaveAttribute('aria-selected', 'true');
      const measure = () =>
        sheet.locator('[role="tablist"]').evaluate((list) => {
          const box = list.getBoundingClientRect();
          const inner = { left: box.left + list.clientLeft, right: box.left + list.clientLeft + list.clientWidth };
          return [...list.querySelectorAll<HTMLElement>('[data-thread-pane-tab]')].map((tab) => {
            const r = tab.getBoundingClientRect();
            const words = document.createRange();
            words.selectNodeContents(tab);
            const w = words.getBoundingClientRect();
            const hitTop = document.elementFromPoint(r.left + r.width / 2, r.top - 1.9)?.closest('[data-thread-pane-tab]') === tab;
            const hitBottom = document.elementFromPoint(r.left + r.width / 2, r.bottom + 1.9)?.closest('[data-thread-pane-tab]') === tab;
            const labelEl = tab.querySelector<HTMLElement>('.ib-tp-l')!;
            const label = labelEl.getBoundingClientRect().width;
            const lw = document.createRange();
            lw.selectNodeContents(labelEl);
            const drawn = `${getComputedStyle(labelEl).fontWeight}/${getComputedStyle(labelEl, '::after').fontWeight} ${getComputedStyle(labelEl).fontFamily.slice(0, 40)} words ${lw.getBoundingClientRect().width}`;
            return { tab: tab.dataset.threadPaneTab!, label, drawn, left: r.left, right: r.right, width: r.width, height: r.height, padL: w.left - r.left, padR: r.right - w.right, top: r.top, inside: r.left >= inner.left - 0.5 && r.right <= inner.right + 0.5, hit: hitTop && hitBottom };
          });
        });
      await page.evaluate(() => document.fonts.ready);
      const first = await measure();
      const ids = first.map((t) => t.tab);
      expect(ids).toEqual(['working', 'waiting', 'decided']);
      // One line, inside the track, none over another.
      for (const t of first) expect(t.top, `${t.tab} is on the tabs' one line`).toBeCloseTo(first[0]!.top, 0);
      for (const t of first) expect(t.inside, `${t.tab} is inside the track`).toBe(true);
      for (let i = 1; i < first.length; i++) expect(first[i]!.left).toBeGreaterThanOrEqual(first[i - 1]!.right - 0.5);
      // Each label (and its count) has real room on both sides, the same for every tab.
      for (const t of first) {
        expect(t.padL, `${t.tab}'s words start ${t.padL.toFixed(1)} px in`).toBeGreaterThanOrEqual(6);
        expect(t.padR, `${t.tab}'s words end ${t.padR.toFixed(1)} px short`).toBeGreaterThanOrEqual(6);
        expect(Math.abs(t.padL - first[0]!.padL), `${t.tab}'s room matches Working on's`).toBeLessThanOrEqual(0.75);
      }
      // A 44 px target (drawn at 40, hit out to the track's edge).
      for (const t of first) {
        expect(t.height).toBeGreaterThanOrEqual(39.5);
        expect(t.hit, `${t.tab} takes a tap 2 px above and below it`).toBe(true);
      }
      // Choosing another tab (its label drawn heavier) moves no tab: each label keeps its width (it reserves its heavier
      // width), and no pill moves by a pixel a person could see. The pills get 1 px, not less: the Linux runner once
      // put 0.67 px between two of these layouts that macOS Chrome draws identical to 1/64 px; a label that stopped
      // reserving its width is caught by the label check (it grows 1.3 px or more when chosen; and on Linux without
      // Inter the plain words are the wider ones, 71 px against 70, so both drawings are reserved).
      for (const id of [...ids.filter((other) => other !== 'waiting'), 'waiting']) {
        await sheet.locator(`[data-thread-pane-tab="${id}"]`).tap();
        await expect(sheet.locator(`[data-thread-pane-tab="${id}"]`)).toHaveAttribute('aria-selected', 'true');
        const now = await measure();
        for (const [i, t] of now.entries()) {
          expect(Math.abs(t.width - first[i]!.width), `${t.tab} with ${id} chosen`).toBeLessThanOrEqual(1);
          expect(Math.abs(t.label - first[i]!.label), `${t.tab}'s label with ${id} chosen: ${first[i]!.label} (${first[i]!.drawn}) then ${t.label} (${t.drawn})`).toBeLessThanOrEqual(0.25);
        }
      }
      await page.screenshot({ path: join(proofDir, `${width}-pane-tabs.png`) });
    } finally {
      await context.close();
    }
  });
}

// The agent's face beside the title (thread/TitleFace.tsx) waits until the bar's buttons stop coming, then stays: a
// button that comes a moment after the first paint never takes a face away, and the face never takes a button away.
// Every frame from the first load is read. HEAD_FLASH_LOADS sets how many loads (proof runs use 20).
test('390 px with Work and decisions: frame by frame, neither the face nor a button leaves once drawn', async ({ browser }) => {
  await textSize(14);
  const loads = Number(process.env.HEAD_FLASH_LOADS ?? 3);
  test.setTimeout(30_000 + loads * 8_000);
  for (let load = 0; load < loads; load++) {
    const context = await phone(browser, 390, 'light');
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        const frames: string[] = [];
        (window as unknown as { __frames: string[] }).__frames = frames;
        const shown = (el: Element | null) => !!el && (el as HTMLElement).getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
        const tick = () => {
          const head = document.querySelector('.ib-phead');
          if (head) frames.push(`${shown(head.querySelector(':scope > [data-title-face]')) ? 'F' : '-'}${shown(head.querySelector('[data-thread-pane-button]')) ? 'P' : '-'}`);
          if (frames.length < 240) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page.goto(`${world.url}#thread=${world.thread}`);
      await expect(page.locator('[data-phone-back]')).toBeVisible();
      await expect.poll(() => page.evaluate(() => (window as unknown as { __frames: string[] }).__frames.length), { timeout: 10_000 }).toBeGreaterThanOrEqual(120);
      const frames = await page.evaluate(() => (window as unknown as { __frames: string[] }).__frames);
      const said = frames.join(' ');
      for (const [i, mark] of [[0, 'F'], [1, 'P']] as const) {
        const first = frames.findIndex((f) => f[i] === mark);
        if (first >= 0) expect(frames.slice(first).every((f) => f[i] === mark), `load ${load}: ${mark === 'F' ? 'the face' : 'Work and decisions'} left after it was drawn: ${said}`).toBe(true);
      }
      if (process.env.HEAD_FLASH_LOADS) console.log(`load ${load}: ${frames.length} frames, last ${frames.at(-1)}, changes ${frames.filter((f, i) => i > 0 && f !== frames[i - 1]).length}`);
    } finally {
      await context.close();
    }
  }
});

test('the widest phone keeps every word: "‹ Inbox", the title and the count', async ({ browser }) => {
  await textSize(14);
  const context = await phone(browser, 430, 'light');
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const pane = page.locator(`section.ib-pane[data-thread-id="${world.thread}"]`);
    await expect(pane.locator('[data-artifacts-button]')).toBeVisible();
    await expect(pane.locator('[data-phone-back] .ib-pback-l')).toBeVisible();
    // A named thread: the bar shows its name (the list's rule) with the subject after it, the thread's only heading.
    const title = pane.locator('.ib-phead [data-header-subject]');
    await expect(title).toHaveAttribute('data-header-name', '');
    await expect(title.locator('[data-header-name-words]')).toHaveText('qa');
    await expect(title.locator('[data-header-after]')).toHaveText('Visual QA for the checkout drawer redesign');
    await expect(title.locator('[data-header-after]')).toBeVisible();
    // Cut here (a tap opens it whole), the heading takes its name, said once, from the title's button.
    await expect(title).toHaveAccessibleName('qa: Visual QA for the checkout drawer redesign');
    await expect(pane.locator('.ib-pbody h2')).toHaveCount(0);
    // Nothing given way but the back's end padding (`tight`), the agent's face beside the title kept.
    await expect(pane.locator('.ib-phead')).not.toHaveAttribute('data-fit', /count|pane|questions|face|back/);
    await expect(pane.locator('.ib-phead > [data-title-face]')).toBeVisible();
    await expect(pane.locator('[data-artifacts-button] .ib-artbtn-n')).toBeVisible();
    // Work and decisions in the bar with its count.
    await expect(pane.locator('.ib-phead [data-thread-pane-button] [data-thread-pane-count]')).toHaveText('1');
  } finally {
    await context.close();
  }
});

test('a cut title opens whole on a tap, wrapped in a taller bar, and a second tap closes it', async ({ browser }) => {
  await textSize(14);
  const context = await phone(browser, 360, 'light');
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const pane = page.locator(`section.ib-pane[data-thread-id="${world.thread}"]`);
    const head = pane.locator('.ib-phead');
    const title = head.locator('[data-header-subject]');
    const words = title.locator('[data-header-title]');
    await expect(pane.locator('[data-artifacts-button]')).toBeVisible();
    // "qa Visual QA for the checkout drawer redesign" has no room on one line at 360: cut, the title is a button.
    await expect(words).toHaveAttribute('aria-expanded', 'false');
    await expect(title).not.toHaveAttribute('data-open');
    const closed = await title.evaluate((h) => h.getBoundingClientRect().height);
    expect((await head.boundingBox())!.height).toBeLessThanOrEqual(48.5);
    // A 44 px target, its words still in the middle of the bar.
    expect((await words.boundingBox())!.height, 'the cut title is a 44 px target').toBeGreaterThanOrEqual(43.9);
    const middle = await head.evaluate((h) => {
      const r = h.getBoundingClientRect();
      const top = r.top + parseFloat(getComputedStyle(h).paddingTop);
      const a = h.querySelector('[data-header-after]')!.getBoundingClientRect();
      return Math.abs((a.top + a.bottom) / 2 - (top + r.bottom) / 2);
    });
    expect(middle, 'the words sit in the middle of the bar').toBeLessThanOrEqual(3);

    await words.tap();
    await expect(title).toHaveAttribute('data-open', '');
    await expect(words).toHaveAttribute('aria-expanded', 'true');
    // Open: the whole subject wraps onto more lines, inside the title, nothing cut or scrolled away; the bar grows.
    const open = await title.evaluate((h) => {
      const box = h.getBoundingClientRect();
      const after = h.querySelector<HTMLElement>('[data-header-after]')!;
      const lines = [...after.getClientRects()];
      const t = h.querySelector<HTMLElement>('[data-header-title]')!;
      return {
        height: box.height,
        lines: new Set(lines.map((r) => Math.round(r.top))).size,
        inside: lines.every((r) => r.right <= box.right + 0.5 && r.bottom <= box.bottom + 0.5 && r.left >= box.left - 0.5 && r.top >= box.top - 0.5),
        clipped: t.scrollWidth > t.clientWidth + 1 || h.scrollHeight > h.clientHeight + 1,
      };
    });
    expect(open.lines, 'the subject wraps beyond one line').toBeGreaterThanOrEqual(2);
    expect(open.height).toBeGreaterThan(closed);
    expect(open.inside, 'every line of the subject is inside the title').toBe(true);
    expect(open.clipped, 'nothing of the title is cut').toBe(false);
    await expect(title.locator('[data-header-after]')).toBeVisible();
    expect((await head.boundingBox())!.height).toBeGreaterThan(48);
    // The bar's controls are still there beside it.
    await expect(pane.locator('[data-phone-back]')).toBeInViewport();
    await expect(head.locator('[data-thread-more]')).toBeInViewport();
    await page.screenshot({ path: join(proofDir, '360-title-open.png'), clip: { x: 0, y: 0, width: 360, height: 160 } });

    await words.tap();
    await expect(title).not.toHaveAttribute('data-open');
    await expect(words).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => (await head.boundingBox())!.height).toBeLessThanOrEqual(48.5);
  } finally {
    await context.close();
  }
});

test('a desktop header is untouched: nothing gives way', async ({ browser }) => {
  await textSize(14);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.thread}`);
    const head = page.locator(`section.ib-pane[data-thread-id="${world.thread}"] .ib-phead`);
    await expect(head.locator('[data-artifacts-button]')).toBeVisible();
    await expect(head).not.toHaveAttribute('data-fit', /./);
    await expect(head).not.toHaveAttribute('data-subject-off', /.*/);
  } finally {
    await context.close();
  }
});
