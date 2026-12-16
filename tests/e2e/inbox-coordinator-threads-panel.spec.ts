/**
 * The coordinator's Threads panel (docs/agent-guides/inbox-coordinator.md, "Threads"), in a real browser against two
 * compiled Inboxes on loopback, linked both ways through the real CLI pairing. The coordinator and its threads live on
 * Laptop; Laptop's own window and Studio's (the linked one) must draw the same. The person's three asks, 2026-12-14:
 *
 *  1. The panel has the Inbox sidebar's drag edge: a drag resizes it and is remembered, a click closes nothing, and it
 *     opens wider than before so titles show.
 *  2. A row's drop-down shows only its checklist, its open questions and Open thread: no answered or replaced question,
 *     nothing that happened, no proposed next step.
 *  3. Done reads as Working and In review: no line above it, no chevron before it, folded at first; a press opens it and
 *     a chevron after the count shows while pointed at.
 *  4. Asks read as the worker rows, on their column grid: one line cut with an ellipsis, no state words, a heading like
 *     the others, newest first.
 *
 *  5. The thread header's counts (open questions, Artifacts) stay inside their button at two and three digits, pressed or not.
 *
 *  7. A waiting action item's words in an opened row open Decide on that item alone, and after Send the list is back.
 *
 *  6. A phone's coordinator header is one row of 44 px icon buttons (Recap, Threads, the open questions, More) from 360 px.
 *
 * On a phone the panel is full width. The tabs and the close button each have a 44 px touch target.
 *
 * THREADS_PANEL_BEFORE=1 only takes the pictures (for a build from before these changes). Pictures go to
 * PLANNOTATOR_THREADS_PANEL_SHOTS (default .local/proof/coordinator-threads-panel). Made-up projects and people only.
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, devices, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_THREADS_PANEL_SHOTS ?? join(repo, '.local/proof/coordinator-threads-panel'));
const before = process.env.THREADS_PANEL_BEFORE === '1';
const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-laptop-desk';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
let busy = '';
let desktop = '';
const done: string[] = [];
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-threads-panel-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** An agent writes on the owning machine. */
async function say(session: string, args: Record<string, unknown>, owner = laptop): Promise<{ thread_id: string; message_id: string }> {
  const res = await fetch(`${base(owner)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result?: { structuredContent?: { thread_id: string; message_id: string } } };
  if (!json.result?.structuredContent) throw new Error(text.slice(0, 400));
  return json.result.structuredContent;
}

/** The coordinator's own command (its session's `plannotator inbox coordinator …`). */
async function coordinatorSays(body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
}

/** A thread's newest message. */
const newest = async (thread: string) => (await read<{ thread: { messages: { id: string }[] } }>(laptop, `/api/inbox/threads/${thread}`)).thread.messages.at(-1)!.id;

async function questionsOf(thread: string): Promise<{ id: string; prompt: string }[]> {
  const got = await read<{ thread: { messages: { questions?: { message_id: string; key: string; prompt: string }[] }[] } }>(laptop, `/api/inbox/threads/${thread}`);
  return got.thread.messages.flatMap((m) => m.questions ?? []).map((q) => ({ id: `${q.message_id}/${q.key}`, prompt: q.prompt }));
}

const question = (prompt: string, ...choices: string[]) => `:::question\n${prompt}\n\n${choices.map((c) => `- [ ] ${c}`).join('\n')}\n:::`;
const ASKS: [string, string, string][] = [
  ['reply-box', "Coordinator chat uses the threads' reply box, so a tap on a phone opens the editor (phone tap bug)", 'in-progress'],
  ['dropdown', 'Threads panel drop-down: checklist and open question only', 'in-progress'],
  ['icon', "Choose the coordinator's icon", 'open'],
  ['tabs', 'Artifacts in tabs in 0.29.32', 'complete'],
];
/** From the person's second, later message: above the first one's among the unfinished, and among the done. */
const LATER_ASKS: typeof ASKS = [
  ['asks-order', 'Newest asks at the top', 'in-progress'],
  ['chevrons', 'No arrows on the left', 'complete'],
];
const LONG_ANSWER = 'Keep it in this repo under apps/desktop, as a small shell that copies the good parts. It must never slow the CI down: big desktop builds run only when the desktop folder changes, and on the larger runners only.';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');

  chat = (await say(CHAT_SESSION, { subject: 'Release desk', body: 'I am keeping an eye on the desktop app, the reply box and two finished threads.' })).thread_id;
  // A thread still working: its checklist, a question answered long ago and one open now.
  const first = await say('ses-laptop-reply', {
    subject: "Coordinator chat: threads' reply box and Threads tab",
    body: `The reply box is wired.\n\n${question('Should the reply box name who it writes to?', 'Yes, always', 'Only with two or more threads')}`,
    steps: [{ step: 'Read the chat pane', status: 'done' }, { step: 'Wire the reply box', status: 'doing' }, { step: 'Threads tab counts', status: 'todo' }, { step: 'Phone layout', status: 'todo' }, { step: 'Browser check', status: 'todo' }],
  });
  busy = first.thread_id;
  // A long-running thread with answered and replaced questions and nothing open.
  const d1 = await say('ses-laptop-desktop', {
    subject: 'Plannotator Desktop (Electron): Spaces first',
    body: `Two choices before I start.\n\n${question("Where should Plannotator Desktop's code live?", 'This repo, apps/desktop', 'A new repo')}\n\n${question('Where do the traffic lights sit with the sidebar open?', 'Over the sidebar', 'Over the content')}`,
    steps: [...Array.from({ length: 9 }, (_, i) => ({ step: `Step ${i + 1}`, status: 'done' })), { step: 'Sign the Windows build', status: 'doing' }, { step: 'Release notes', status: 'todo' }],
  });
  desktop = d1.thread_id;
  for (const [subject, session] of [['OpenCode file attachments', 'ses-laptop-opencode'], ['Multi-turn runs in Codex', 'ses-laptop-codex']] as const) {
    done.push((await say(session, { subject, body: 'Merged and released.', steps: [{ step: 'Ship it', status: 'done' }] })).thread_id);
  }

  const made = await fetch(`${base(laptop)}/api/inbox/coordinators`, {
    method: 'POST',
    headers: { Origin: base(laptop), 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession: (await read<{ serverSession: string }>(laptop, '/api/inbox/health')).serverSession, thread_id: chat, name: 'Release desk' }),
  });
  expect(made.status, await made.clone().text()).toBe(200);
  for (const thread of [busy, desktop, ...done]) await coordinatorSays({ verb: 'adopt', thread });
  // The coordinator answers the reply box's first question, and the desktop's first question at length.
  const [replyQ] = await questionsOf(busy);
  await coordinatorSays({ verb: 'answer', question: replyQ!.id, pick: ['Yes, always'] });
  const [where, lights] = await questionsOf(desktop);
  await coordinatorSays({ verb: 'answer', question: where!.id, words: LONG_ANSWER });
  // The desktop agent replaces its other question; the reply-box agent asks a new one, still open.
  await say('ses-laptop-desktop', { reply_to: d1.message_id, body: 'The traffic lights follow the sidebar now; no need to choose.', supersedes: [lights!.id] });
  await say('ses-laptop-reply', { reply_to: first.message_id, body: question('Should Send keep the reply box open?', 'Keep it open', 'Close it') });
  for (const thread of done) await coordinatorSays({ verb: 'done', thread });
  // The person's requests in the chat, logged as asks: long names too, as agents write them today.
  const chatFirst = (await read<{ thread: { messages: { id: string }[] } }>(laptop, `/api/inbox/threads/${chat}`)).thread.messages[0]!.id;
  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  for (const [words, asks] of [['A few things for this week.', ASKS], ['Two more for the panel.', LATER_ASKS]] as const) {
    const wrote = await fetch(`${base(laptop)}/api/inbox/messages/${chatFirst}/reply`, {
      method: 'POST',
      headers: { Origin: base(laptop), 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession, idempotency_key: words, words }),
    });
    expect(wrote.status, await wrote.clone().text()).toBe(200);
    const from = ((await wrote.json()) as { reply: { id: string } }).reply.id;
    for (const [key, name, state] of asks) await coordinatorSays({ verb: 'ask', key, from, name, state });
  }
});

test.afterAll(async () => removeInboxScratch());

const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((m) => m.effect?.getTiming().iterations !== Infinity).map((m) => m.finished.catch(() => {}))));
async function shot(page: Page, name: string, clip?: 'dock'): Promise<void> {
  await page.waitForTimeout(250);
  await settled(page);
  const box = clip ? await page.locator('.ib-co-dock').boundingBox() : null;
  await page.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-${name}.png`), ...(box ? { clip: box } : {}) });
}

const dock = (page: Page) => page.locator('.ib-co-dock');
const row = (page: Page, thread: string) => page.locator(`[data-co-row="${thread}"]`);
const peek = (page: Page, thread: string) => page.locator(`[data-co-peek="${thread}"]`);
const doneFold = (page: Page) => page.locator('[data-co-group-of="done"] .ib-co-fold');

async function openChat(context: BrowserContext, m: Machine, phone = false): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  if (phone) await page.goto(`${m.url}#thread=${chat}`);
  else {
    // From its sidebar entry, as the person opens it (on Studio, Laptop's coordinator).
    await page.goto(m.url);
    await page.locator('[data-coordinator-nav]').getByText('Release desk').first().click({ timeout: 30_000 });
  }
  await expect(page.locator(`section.ib-pane[data-thread-id="${chat}"]`).first()).toBeVisible({ timeout: 30_000 });
  return page;
}

/** The drop-down's checks, the same in every window. */
async function dropDownShowsOnlyWhatIsOpen(page: Page): Promise<void> {
  await row(page, busy).click();
  const p = peek(page, busy);
  await expect(p.locator('.ib-co-question')).toHaveCount(1, { timeout: 15_000 });
  await expect(p.locator('.ib-co-question').first()).toContainText('Should Send keep the reply box open?');
  await expect(p).not.toContainText('Should the reply box name who it writes to?');
  await expect(p).not.toContainText('Answered');
  await expect(p.locator('[data-co-step]')).toHaveText([/Wire the reply box/, /Threads tab counts/, /Phone layout/, /Browser check/]);
  await expect(p.locator('[data-co-event]')).toHaveCount(0);
  await expect(p.locator('.ib-co-open-thread')).toHaveCount(1);
  await row(page, desktop).click();
  const d = peek(page, desktop);
  await expect(d.locator('.ib-co-open-thread')).toBeVisible({ timeout: 15_000 });
  await expect(d.locator('[data-co-step]').first()).toContainText('Sign the Windows build');
  await expect(d.locator('.ib-co-question')).toHaveCount(0);
  await expect(d).not.toContainText("Where should Plannotator Desktop's code live?");
  await expect(d).not.toContainText('No questions yet');
  await expect(d).not.toContainText('Took it on');
}

async function asksReadAsRows(page: Page): Promise<void> {
  const asks = page.locator('[data-co-ask]');
  // Unfinished on top, then done; in each, the later message's requests before the earlier one's.
  const newest = [...LATER_ASKS, ...ASKS];
  const listed = [...newest.filter(([, , state]) => state !== 'complete'), ...newest.filter(([, , state]) => state === 'complete')];
  await expect(asks).toHaveCount(listed.length);
  expect(await asks.evaluateAll((all) => all.map((el) => el.getAttribute('data-co-ask')))).toEqual(listed.map(([key]) => key));
  // A one-line worker row's height (Done's rows have no second line).
  const fold = doneFold(page);
  const wasOpen = (await fold.getAttribute('aria-expanded')) === 'true';
  if (!wasOpen) await fold.click();
  const rowHeight = Math.round((await row(page, done[0]!).boundingBox())!.height);
  if (!wasOpen) await fold.click();
  const hovers = await page.evaluate(() => matchMedia('(hover: hover)').matches);
  for (const [key, name] of listed) {
    const ask = page.locator(`[data-co-ask="${key}"]`);
    // A name that is cut shows whole in the product's tooltip, over or under its row and no native one; one that fits has
    // none saying the same again (the person, 2026-12-15); none opens on a touch screen.
    await expect(ask).not.toHaveAttribute('title');
    if (hovers) {
      const cut = await ask.locator('.ib-co-askrow-name').evaluate((el) => el.scrollWidth > el.clientWidth);
      await page.mouse.move(1, 1);
      await expect(page.locator('[data-co-asktip]')).toHaveCount(0);
      await ask.hover();
      if (cut) {
        const tip = page.locator('[data-co-asktip]').filter({ hasText: name });
        await expect(tip).toBeVisible();
        const [t, r] = [(await tip.boundingBox())!, (await ask.boundingBox())!];
        expect(t.y + t.height <= r.y || t.y >= r.y + r.height).toBe(true);
        await page.screenshot({ path: join(shots, `ask-tip-${key}.png`) });
      } else {
        await page.waitForTimeout(400);
        await expect(page.locator('[data-co-asktip]')).toHaveCount(0);
      }
    }
    expect(Math.round((await ask.boundingBox())!.height)).toBe(rowHeight);
    // No state word on screen (a screen reader still hears it, in `.ib-sr`).
    expect(await ask.evaluate((el) => [...el.children].filter((c) => !c.classList.contains('ib-sr')).map((c) => c.textContent).join(''))).toBe(name);
  }
  if (hovers) await page.mouse.move(1, 1);
  await expect(page.locator('[data-co-asktip]')).toHaveCount(0);
  // Every row's agent mark in one column, "9/11" beside "1/5" or no count (the person, 2026-12-15).
  const ends = await page.locator('.ib-co-l1 > .ib-co-agent').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().left)).filter((x) => x > 0));
  expect(ends.length).toBeGreaterThan(1);
  expect(new Set(ends).size).toBe(1);
  await page.screenshot({ path: join(shots, `rows-${page.viewportSize()!.width}.png`) });
  // The long one is cut on its line, not wrapped.
  const name = page.locator('[data-co-ask="reply-box"] .ib-co-askrow-name');
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const look = (sel: string) => page.locator(sel).first().evaluate((el) => { const st = getComputedStyle(el); return { size: st.fontSize, weight: st.fontWeight, color: st.color }; });
  expect(await look('.ib-co-asks .ib-co-fold')).toEqual(await look('[data-co-group-of] .ib-co-gh'));
  // One column grid (the person: "aligned fully vertically"): each ask's icon where a worker's mark is, its name where a
  // worker's title starts, and every heading's words on one left edge.
  const grid = await page.evaluate(() => {
    const left = (el: Element | null) => (el ? Math.round(el.getBoundingClientRect().left) : null);
    const width = (el: Element | null) => (el ? Math.round(el.getBoundingClientRect().width) : null);
    const words = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getClientRects()[0]!.left); };
    const mark = document.querySelector('.ib-co-row .ib-co-mark');
    const heads = [...document.querySelectorAll('.ib-co-side [data-co-group-of], .ib-co-asks')].map((g) => g.querySelector('.ib-co-fold') ?? g.querySelector('.ib-co-gh')!);
    return {
      marks: [...document.querySelectorAll('[data-co-ask] > svg')].map((icon) => [left(icon), width(icon)]),
      mark: [left(mark), width(mark)],
      names: [...document.querySelectorAll('.ib-co-askrow-name')].map(left),
      title: left(document.querySelector('.ib-co-row .ib-co-name')),
      heads: heads.map(words),
    };
  });
  for (const icon of grid.marks) expect(icon).toEqual(grid.mark);
  for (const at of grid.names) expect(at).toBe(grid.title);
  // The marks start under their heading's words (the person's pick, "B · Threads move out").
  expect(new Set([...grid.heads, grid.mark[0]]).size).toBe(1);
}

/** One tall picture of the whole panel (every group open but Done's rows shown too), light and dark, with guide lines on
 *  the worker marks' and titles' left edges and the headings' left edge. */
async function guidedShot(page: Page, name: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fold = doneFold(page);
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await page.evaluate(() => {
    const left = (el: Element | null) => (el ? el.getBoundingClientRect().left : null);
    const words = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getClientRects()[0]!.left; };
    const head = document.querySelector('.ib-co-side .ib-co-gh');
    const xs = [head && words(head), left(document.querySelector('.ib-co-row .ib-co-mark')), left(document.querySelector('.ib-co-row .ib-co-name'))];
    for (const x of xs) {
      if (x == null) continue;
      const line = document.createElement('div');
      line.setAttribute('data-guide', '');
      line.style.cssText = `position:fixed;top:0;bottom:0;left:${x}px;width:1px;background:rgba(255,0,128,.75);z-index:99999;pointer-events:none`;
      document.body.append(line);
    }
  });
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await shot(page, `${name}-${scheme}`, 'dock');
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.evaluate(() => document.querySelectorAll('[data-guide]').forEach((g) => g.remove()));
  await fold.click();
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('one picture with a menu, Markdown Recap and aligned worker details here, on a linked computer and on a phone', async ({ browser }) => {
  test.skip(before, 'only on the updated window');
  test.setTimeout(180_000);
  const sample = await browser.newPage({ viewport: { width: 520, height: 260 } });
  await sample.setContent('<body style="display:grid;place-content:center;background:#eff5fc;color:#153454;font:16px system-ui"><div style="padding:20px;border-radius:12px;background:white"><b>Harbor 2.4</b><p>Desktop and mobile builds are ready.</p><span style="color:#166641">✓ All downloads verified</span></div></body>');
  const png = await sample.screenshot();
  await sample.close();
  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  const uploaded = await fetch(base(laptop) + '/api/inbox/uploads?name=release.png&serverSession=' + serverSession, { method: 'POST', body: new Uint8Array(png) });
  expect(uploaded.ok).toBe(true);
  const { upload } = await uploaded.json() as { upload: { upload_id: string } };
  const reply = await fetch(base(laptop) + '/api/inbox/messages/' + chat + '/reply', {
    method: 'POST', headers: { Origin: base(laptop), 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession, idempotency_key: 'picture', words: 'Here’s the new download card.', uploads: [upload.upload_id] }),
  });
  expect(reply.status, await reply.clone().text()).toBe(200);
  await coordinatorSays({ verb: 'summary', text: '**Harbor 2.4** is ready.\nThe phone layout passed.\n- Check the `desktop` build\n- Publish the release notes' });
  for (const kind of ['linked', 'phone', 'desktop']) {
    const phone = kind === 'phone';
    const context = await browser.newContext({ ...(phone ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } }), reducedMotion: 'reduce' });
    try {
      const page = await openChat(context, kind === 'linked' ? studio : laptop, phone);
      const chatPane = page.locator('section.ib-pane[data-co-chat]').first();
      // A picture in the person's message starts behind its preview on a fresh visit.
      await chatPane.locator('summary').filter({ hasText: '1 picture' }).click({ timeout: 30_000 });
      const picture = chatPane.locator('.ib-gal-item').last();
      await expect(picture).toBeVisible({ timeout: 30_000 });
      await picture.scrollIntoViewIfNeeded();
      const capture = async (state: string) => {
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme });
          await shot(page, kind + '-' + state + '-' + colorScheme);
        }
      };
      await capture('chat');
      const files = chatPane.locator('.ib-attachments').last();
      await expect(files.locator('.ib-att-t, .ib-attach-h')).toHaveCount(0);
      await expect(files.getByRole('button', { name: 'More: release.png' })).toBeVisible();
      const border = (el: Element) => ({ bottom: el.getBoundingClientRect().bottom, rule: getComputedStyle(el).borderBottom });
      const title = await chatPane.locator('.ib-phead').evaluate(border);
      expect(title.rule).toContain('1px solid');
      await chatPane.getByRole('button', { name: 'Recap', exact: true }).click();
      const recap = page.locator('dialog[data-dialog="coordinator-recap"]');
      await expect(recap).toContainText('Harbor 2.4', { timeout: 30_000 });
      await capture('recap');
      await expect(recap.locator('.ib-co-since-t strong')).toContainText('Harbor 2.4');
      await expect(recap.locator('[data-rich-list-level]')).toHaveCount(2);
      await expect(recap.locator('.ib-co-since-t code')).toContainText('desktop');
      await recap.getByRole('button', { name: 'Close recap' }).click();
      if (phone) await page.locator('[data-co-phone-toggle]').first().click();
      await row(page, desktop).click();
      const details = peek(page, desktop);
      await expect(details.locator('[data-co-step]').first()).toBeVisible({ timeout: 15_000 });
      await capture('details');
      expect(await dock(page).locator('.ib-co-tabs').evaluate(border)).toEqual(title);
      if (kind === 'linked') await expect(details.locator('.ib-co-runs')).toContainText('Laptop');
      const rows = await dock(page).locator('[data-co-row]').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
      expect(new Set(rows).size).toBe(1);
      const layout = await details.evaluate((el) => {
        const open = el.querySelector('.ib-co-open-thread svg')!.getBoundingClientRect();
        const step = el.querySelector('.ib-co-pk-gl')!.getBoundingClientRect();
        const glyph = el.querySelector('[data-step-mark]')!;
        return { offset: step.left - open.left, width: glyph.clientWidth };
      });
      expect(Math.abs(layout.offset)).toBeLessThan(1);
      expect(layout.width).toBeGreaterThan(0);
      expect(layout.width).toBeLessThanOrEqual(11);
    } finally { await context.close(); }
  }
});

for (const where of ['Laptop', 'Studio'] as const) {
  test(`desktop, ${where}'s window${where === 'Studio' ? ' (the coordinator on a linked computer)' : ''}: the drag edge, the drop-down and Done`, async ({ browser }: { browser: Browser }) => {
    test.setTimeout(180_000);
    const m = where === 'Laptop' ? laptop : studio;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      const page = await openChat(context, m);
      await expect(dock(page)).toBeVisible({ timeout: 30_000 });
      await expect(row(page, busy)).toBeVisible({ timeout: 30_000 });
      const tag = where.toLowerCase();
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-desktop-panel`);
      // The drop-down of the thread with a question, as the person sees it.
      if (before) {
        await row(page, desktop).click();
        await expect(peek(page, desktop).locator('.ib-co-open-thread')).toBeVisible({ timeout: 15_000 });
        await shot(page, `${tag}-desktop-dropdown`, 'dock');
        await row(page, busy).click();
        await expect(peek(page, busy).locator('.ib-co-question').first()).toBeVisible({ timeout: 15_000 });
        await shot(page, `${tag}-desktop-dropdown-question`, 'dock');
        await row(page, busy).click();
        await shot(page, `${tag}-done-closed`, 'dock');
        await doneFold(page).hover();
        await shot(page, `${tag}-done-hover`, 'dock');
        await doneFold(page).click();
        await shot(page, `${tag}-done-open`, 'dock');
        await doneFold(page).click();
        await page.locator('.ib-co-asks').scrollIntoViewIfNeeded();
        await page.mouse.move(1, 1);
        await shot(page, `${tag}-asks`, 'dock');
        if (where === 'Laptop') await guidedShot(page, `${tag}-whole-panel-guides`);
        return;
      }

      // 1. The edge: wider by default, a drag resizes and is remembered, a click closes nothing.
      const separator = page.getByRole('separator', { name: 'Threads width' });
      await expect(separator).toHaveAttribute('aria-valuenow', '480');
      expect(Math.round((await dock(page).boundingBox())!.width)).toBe(480);
      const box = (await dock(page).boundingBox())!;
      await page.mouse.move(box.x + 3, box.y + 300);
      await page.mouse.down();
      await page.mouse.up();
      await expect(dock(page)).toBeVisible();
      expect(Math.round((await dock(page).boundingBox())!.width)).toBe(480);
      await page.mouse.move(box.x + 3, box.y + 300);
      await page.mouse.down();
      await page.mouse.move(box.x - 60, box.y + 300, { steps: 6 });
      await page.mouse.move(box.x - 117, box.y + 300, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => Math.round((await dock(page).boundingBox())!.width)).toBe(600);
      await page.reload();
      await expect(dock(page)).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => Math.round((await dock(page).boundingBox())!.width), { timeout: 15_000 }).toBe(600);
      // The chat always keeps 480 px beside it.
      await separator.focus();
      await page.keyboard.press('End');
      const main = (await page.locator('.ib-main').boundingBox())!;
      expect(Math.round(main.width - (await dock(page).boundingBox())!.width)).toBeGreaterThanOrEqual(480);
      // The chat itself, without the panes' gutter; and the edge announces the width that is drawn.
      expect(Math.round((await page.locator('[data-co-chat]').boundingBox())!.width)).toBeGreaterThanOrEqual(480);
      expect(Number(await separator.getAttribute('aria-valuenow'))).toBe(Math.round((await dock(page).boundingBox())!.width));
      await page.keyboard.press('Home');
      await expect.poll(async () => Math.round((await dock(page).boundingBox())!.width)).toBe(360);
      // Back to the default width for the pictures: a right panel widens with ArrowLeft.
      for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
      await expect.poll(async () => Math.round((await dock(page).boundingBox())!.width)).toBe(480);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-desktop-panel`);

      // 2. The drop-down.
      await dropDownShowsOnlyWhatIsOpen(page);
      await row(page, busy).click();
      await expect(peek(page, busy).locator('.ib-co-question')).toHaveCount(1, { timeout: 15_000 });
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-desktop-dropdown-question`, 'dock');
      await row(page, desktop).click();
      await expect(peek(page, desktop).locator('.ib-co-open-thread')).toBeVisible();
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-desktop-dropdown`, 'dock');
      await row(page, desktop).click();

      // 3. Done: the same heading as the others, no line above, folded, a chevron after the count only when pointed at.
      const fold = doneFold(page);
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      await expect(fold).toHaveText(/^Done\s*2$/);
      const look = (sel: string) => page.locator(sel).first().evaluate((el) => { const s = getComputedStyle(el); return { size: s.fontSize, weight: s.fontWeight, color: s.color }; });
      expect(await look('[data-co-group-of="done"] .ib-co-fold')).toEqual(await look('[data-co-group-of="working"] .ib-co-gh, [data-co-group-of="needs_you"] .ib-co-gh'));
      const lefts = await page.evaluate(() => {
        const text = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getClientRects()[0]!.left); };
        const heads = [...document.querySelectorAll('.ib-co-side [data-co-group-of]')].map((g) => g.querySelector('.ib-co-fold') ?? g.querySelector('.ib-co-gh')!);
        return heads.map(text);
      });
      expect(new Set(lefts).size).toBe(1);
      expect(await page.locator('[data-co-group-of="done"]').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
      const chevron = fold.locator('.ib-co-fold-ic');
      expect(await fold.evaluate((el) => el.firstChild?.nodeType)).toBe(3);
      await expect(chevron).toHaveCSS('opacity', '0');
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-done-closed`, 'dock');
      await fold.hover();
      await expect(chevron).toHaveCSS('opacity', '1');
      await shot(page, `${tag}-done-hover`, 'dock');
      await fold.click();
      await expect(fold).toHaveAttribute('aria-expanded', 'true');
      for (const thread of done) await expect(row(page, thread)).toBeVisible();
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-done-open`, 'dock');
      await fold.click();
      await expect(row(page, done[0]!)).toHaveCount(0);

      // 4. Asks: one line each at a worker row's height, no state words, a heading like the others.
      await asksReadAsRows(page);
      await page.locator('.ib-co-asks').scrollIntoViewIfNeeded();
      await page.mouse.move(1, 1);
      await shot(page, `${tag}-asks`, 'dock');
      if (where === 'Laptop') await guidedShot(page, `${tag}-whole-panel-guides`);
    } finally {
      await context.close();
    }
  });
}

test('phone: the panel is full width with no edge; the drop-down and Done are the same', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ ...devices['Pixel 7'], colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    const page = await openChat(context, laptop, true);
    await page.locator('[data-co-phone-toggle]').first().click();
    await expect(row(page, busy)).toBeVisible({ timeout: 30_000 });
    await shot(page, 'phone-panel');
    if (!before) {
      await expect(page.getByRole('separator', { name: 'Threads width' })).toHaveCount(0);
      await dropDownShowsOnlyWhatIsOpen(page);
      await row(page, desktop).click();
    }
    await row(page, busy).click();
    await expect(peek(page, busy).locator('.ib-co-question').first()).toBeVisible({ timeout: 15_000 });
    await shot(page, 'phone-dropdown-question');
    await row(page, busy).click();
    await doneFold(page).scrollIntoViewIfNeeded();
    if (!before) await expect(doneFold(page).locator('.ib-co-fold-ic')).toHaveCSS('opacity', '0');
    await shot(page, 'phone-done-closed');
    await doneFold(page).click();
    if (!before) {
      await expect(doneFold(page).locator('.ib-co-fold-ic')).toHaveCSS('opacity', '1');
      expect((await doneFold(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await shot(page, 'phone-done-open');
    if (!before) await asksReadAsRows(page);
    await page.locator('.ib-co-asks').scrollIntoViewIfNeeded();
    await shot(page, 'phone-asks');
    if (!before) {
      await row(page, busy).tap();
      await peek(page, busy).locator('.ib-co-open-thread').tap();
      const tabs = page.locator('.ib-co-tabs');
      await expect(tabs.locator('[role="tab"]')).toHaveCount(2);
      await shot(page, 'phone-worker-tab');
      await page.setViewportSize({ width: 360, height: 800 });
      // Even a long worker title leaves Threads and the full close target in view.
      await expect.poll(() => tabs.getByRole('tablist').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      for (const button of await tabs.locator('button:visible').all()) {
        const box = (await button.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      }
      // A tap near the edge of the larger target closes the tab and returns to Threads.
      await tabs.locator('.pn-space-tab-close').tap({ position: { x: 4, y: 4 } });
      await expect(row(page, busy)).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

/** One header button and its count: the button's box, where the number ends in it, and where the next control starts. */
const countBoxes = (page: Page, thread: string) =>
  page.locator(`section.ib-pane[data-thread-id="${thread}"] .ib-phead`).first().evaluate((bar) => {
    const buttons = [...bar.querySelectorAll<HTMLElement>('button')].filter((b) => b.getClientRects().length > 0);
    return [...bar.querySelectorAll<HTMLElement>('.ib-artbtn')].filter((b) => b.getClientRects().length > 0).map((button) => {
      const box = button.getBoundingClientRect();
      const n = button.querySelector('.ib-artbtn-n')?.getBoundingClientRect() ?? null;
      const next = buttons[buttons.indexOf(button) + 1]?.getBoundingClientRect().left ?? Infinity;
      return { name: button.getAttribute('aria-label'), width: Math.round(box.width * 10) / 10, height: Math.round(box.height), room: n ? box.right - n.right : null, lead: n ? n.left - box.left : null, toNext: next - box.right };
    });
  });

test('the header counts: two and three digits stay inside their button, pressed or not, light and dark', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(180_000);
  // Ten open questions and 120 files, as a long coordinator chat has.
  const files = join(folder, 'notes');
  mkdirSync(files, { recursive: true });
  const paths = Array.from({ length: 120 }, (_, i) => {
    const path = join(files, `note-${i + 1}.md`);
    writeFileSync(path, `# Note ${i + 1}\n`);
    return path;
  });
  const asked = (from: number) => Array.from({ length: 5 }, (_, i) => question(`Ship part ${from + i}?`, 'Yes', 'Not yet')).join('\n\n');
  const first = await say('ses-laptop-counts', { subject: 'Release notes for every part', body: asked(1) });
  await say('ses-laptop-counts', { reply_to: first.message_id, body: asked(6) });
  for (let i = 0; i < paths.length; i += 20) await say('ses-laptop-counts', { reply_to: first.message_id, body: `Notes ${i + 1} to ${i + 20}.`, attachments: paths.slice(i, i + 20) });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3, colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await page.goto(`${laptop.url}#thread=${first.thread_id}`);
    const pane = page.locator(`section.ib-pane[data-thread-id="${first.thread_id}"]`).first();
    const questions = pane.locator('[data-questions-only-switch]');
    const artifacts = pane.locator('[data-artifacts-button]');
    await expect(questions.locator('.ib-artbtn-n')).toHaveText('10', { timeout: 30_000 });
    await expect(artifacts.locator('.ib-artbtn-n')).toHaveText('120');
    const picture = async (name: string) => {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await page.waitForTimeout(250);
        await settled(page);
        const bar = (await pane.locator('.ib-phead').first().boundingBox())!;
        await page.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-header-counts-${name}-${scheme}.png`), clip: { x: bar.x + bar.width - 330, y: bar.y, width: 330, height: bar.height } });
      }
    };
    const inside = async () => {
      if (before) return [];
      const boxes = await countBoxes(page, first.thread_id);
      for (const b of boxes) {
        expect(b.height, `${b.name}`).toBe(30);
        expect(b.toNext, `${b.name} keeps off the next button`).toBeGreaterThanOrEqual(0);
        if (b.room === null) continue;
        expect(b.room, `${b.name} holds its number`).toBeGreaterThanOrEqual(2);
        expect(b.lead, `${b.name} holds its number`).toBeGreaterThanOrEqual(0);
      }
      return boxes.map((b) => [b.name, b.width]);
    };
    await page.mouse.move(1, 1);
    const rest = await inside();
    await picture('rest');
    await artifacts.hover();
    await inside();
    await picture('hover-artifacts');
    await questions.click();
    await expect(questions).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(1, 1);
    // Pressing moves nothing: every button is as wide as it was.
    expect(await inside()).toEqual(rest);
    await picture('questions-on');
    await questions.click();
    await artifacts.click();
    await expect(artifacts).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(1, 1);
    const open = await inside();
    if (!before) expect(open.find(([name]) => String(name).startsWith('Artifacts'))).toEqual(rest.find(([name]) => String(name).startsWith('Artifacts')));
    await picture('artifacts-on');
  } finally {
    await context.close();
  }
});

test("the coordinator's header: its counts on a desktop, and one row of 44 px icon buttons on a phone from 360 px", async ({ browser }: { browser: Browser }) => {
  test.setTimeout(180_000);
  // Ten open questions in the coordinator's own chat, as in the person's screenshot.
  const root = (await read<{ thread: { messages: { id: string }[] } }>(laptop, `/api/inbox/threads/${chat}`)).thread.messages[0]!.id;
  for (const from of [1, 6]) await say(CHAT_SESSION, { reply_to: root, body: Array.from({ length: 5 }, (_, i) => question(`Release part ${from + i} today?`, 'Yes', 'Not yet')).join('\n\n') });
  const picture = async (page: Page, name: string, wide: boolean) => {
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.waitForTimeout(250);
      await settled(page);
      const bar = (await page.locator(`section.ib-pane[data-thread-id="${chat}"] .ib-phead`).first().boundingBox())!;
      const clip = wide ? { x: bar.x + bar.width - 360, y: bar.y, width: 360, height: bar.height } : { x: 0, y: 0, width: bar.width, height: bar.y + bar.height + 90 };
      await page.screenshot({ path: join(shots, `${before ? 'before' : 'after'}-coordinator-header-${name}-${scheme}.png`), clip });
    }
  };
  // The reply-box agent's open question counts once the coordinator brings it up: eleven in all, and one thread that needs the person.
  const asked = (await questionsOf(busy)).find((q) => q.prompt === 'Should Send keep the reply box open?')!;
  await coordinatorSays({ verb: 'pass-up', item: asked.id, why: 'It changes how every reply ends.' });
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3, colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    const page = await openChat(desk, laptop);
    const questions = page.locator(`section.ib-pane[data-thread-id="${chat}"] [data-questions-only-switch]`).first();
    await expect(questions.locator('.ib-artbtn-n')).toHaveText('11', { timeout: 30_000 });
    await page.mouse.move(1, 1);
    await picture(page, 'desktop-rest', true);
    await questions.click();
    await page.mouse.move(1, 1);
    await picture(page, 'desktop-questions-on', true);
    if (!before) for (const b of await countBoxes(page, chat)) if (b.room !== null) expect(b.room, `${b.name}`).toBeGreaterThanOrEqual(2);
  } finally {
    await desk.close();
  }
  const context = await browser.newContext({ ...devices['Pixel 7'], colorScheme: 'light', reducedMotion: 'reduce' });
  try {
    const page = await openChat(context, laptop, true);
    const bar = page.locator(`section.ib-pane[data-thread-id="${chat}"] .ib-phead`).first();
    const questions = bar.locator('[data-questions-only-switch]');
    for (const width of [360, 390, 412, 430]) {
      await page.setViewportSize({ width, height: 839 });
      await page.waitForTimeout(200);
      if (!before) {
        await expect(questions.locator('.ib-artbtn-n')).toBeVisible({ timeout: 30_000 });
        const drawn = await bar.evaluate((head) => {
          const box = head.getBoundingClientRect();
          const flip = [...head.querySelectorAll('.ib-flip button')].map((b) => b.getBoundingClientRect());
          const buttons = [...head.querySelectorAll<HTMLElement>('button:not(.ib-flip button)')].filter((b) => b.getBoundingClientRect().width > 1);
          return {
            over: head.scrollWidth - head.clientWidth,
            right: box.right,
            flip: flip.map((r) => ({ tall: r.height >= 36, inside: r.left >= box.left && r.right <= box.right })),
            buttons: buttons.map((b) => {
              const r = b.getBoundingClientRect();
              const n = b.querySelector('.ib-artbtn-n')?.getBoundingClientRect();
              return { label: b.getAttribute('aria-label') ?? '', words: [...b.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(''), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), left: r.left, right: r.right, inside: !n || (n.left >= r.left && n.right <= r.right) };
            }),
          };
        });
        expect(drawn.over, `${width}`).toBeLessThanOrEqual(0);
        // Chat and Review stand where the name was.
        expect(drawn.flip, `${width}`).toEqual([{ tall: true, inside: true }, { tall: true, inside: true }]);
        for (const want of [/^Back to/, /^Recap$/, /^Threads, 1 needs you$/, /^Only questions, 11 open$/]) expect(drawn.buttons.some((b) => want.test(b.label)), `${width}: ${want}`).toBe(true);
        for (const [i, b] of drawn.buttons.entries()) {
          expect({ label: b.label, w: b.w, h: b.h, top: b.top, words: b.words, inside: b.inside }).toEqual({ label: expect.stringMatching(/\S/), w: 44, h: 44, top: drawn.buttons[0]!.top, words: '', inside: true });
          expect(b.right).toBeLessThanOrEqual(drawn.right + 0.5);
          if (i > 0) expect(b.left).toBeGreaterThanOrEqual(drawn.buttons[i - 1]!.right - 0.5);
        }
      }
      if (width !== 412) await picture(page, `phone-${width}`, false);
    }
    if (!before) {
      await questions.click();
      await expect(questions).toHaveAttribute('aria-pressed', 'true');
      await picture(page, 'phone-questions-on', false);
      await questions.click();
      await bar.getByRole('button', { name: 'Recap' }).click();
      await expect(page.getByRole('dialog', { name: 'Recap' })).toBeVisible();
      await page.getByRole('button', { name: 'Close recap' }).click();
      await bar.getByRole('button', { name: /^Threads/ }).click();
      await expect(row(page, busy)).toBeVisible();
    }
  } finally {
    await context.close();
  }
});

test('a linked file fits the same resizable tab in both directions', async ({ browser }) => {
  for (const [owner, reader] of [[laptop, studio], [studio, laptop]] as const) {
    const name = `Preview from ${owner.name}`;
    const project = scratchProject(join(owner.root, 'src'), 'preview');
    writeFileSync(join(project, 'summary.md'), `# Draft from ${owner.name}\n\nCheck the title.`);
    const { thread_id, message_id } = await say('preview', { project_path: project, subject: 'Preview', body: 'Read the draft.', attachments: ['summary.md'] }, owner);
    const { attachments } = await read<{ attachments: { id: string }[] }>(owner, `/api/inbox/threads/${thread_id}/attachments`);
    const post = async (path: string, body: object) => {
      const response = await fetch(`${base(owner)}/api/inbox/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      expect(response.status, path).toBe(200);
    };
    for (const id of ['sent', 'draft']) {
      await post('annotations', { attachment_id: attachments[0]!.id, version: 'current', annotation: { id, type: 'COMMENT', text: id, originalText: 'Check the title.', blockId: '', startOffset: 0, endOffset: 0, createdA: Date.now() } });
      if (id === 'sent') await post(`messages/${message_id}/reply`, { idempotency_key: 'preview-reply', words: 'Notes.', feedback: 'Notes.', annotation_ids: [id] });
    }
    writeFileSync(join(project, 'summary.md'), `# Draft from ${owner.name}\n\nCheck the title.\n\nLatest revision.`);
    const made = await fetch(`${base(owner)}/api/inbox/coordinators`, {
      method: 'POST', headers: { Origin: base(owner), 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession: (await read<{ serverSession: string }>(owner, '/api/inbox/health')).serverSession, thread_id, name }),
    });
    expect(made.status, await made.clone().text()).toBe(200);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(reader.url);
      await page.locator('[data-coordinator-nav]').getByText(name, { exact: true }).click({ timeout: 30_000 });
      await dock(page).getByRole('separator', { name: 'Threads width' }).press('Home');
      await page.locator('[data-co-chat] [data-attachment-name="summary.md"]').first().click();
      const viewer = dock(page).locator('[data-attachment-pane]');
      await expect(viewer).toContainText(`Draft from ${owner.name}`);
      expect((await dock(page).boundingBox())!.width).toBe(360);
      await expect(viewer.locator('.ib-apanel')).toBeHidden();
      const comments = dock(page).locator('.ib-co-tabs [data-annotations-sheet]');
      await expect(comments).toBeInViewport();
      await expect(comments).toHaveText('1· 1');
      await expect(comments).toHaveAccessibleName('Comments, 1, 1 earlier');
      await comments.click();
      await expect(viewer.locator('.ib-apanel')).toBeVisible();
      await viewer.getByRole('button', { name: 'Close the comments' }).click();
      await dock(page).locator('.ib-co-tabs [data-full-view-more]').click();
      await expect(page.getByRole('menuitem', { name: /Download/ }).first()).toBeVisible();
      await expect(viewer.locator('[data-changed-line]')).toHaveCount(0);
      await expect(viewer.locator('.ib-docscroll')).toContainText('Latest revision.');
      await expect(page.getByRole('menuitem', { name: /Current file .*2 comments/ })).toBeVisible();
      await page.locator('[data-full-view-version]').click();
      await expect(viewer).toHaveAttribute('data-version', 'sent');
      await expect(viewer.locator('.ib-docscroll')).toContainText('Check the title.');
      await expect(viewer.locator('.ib-docscroll')).not.toContainText('Latest revision.');
      await viewer.getByRole('button', { name: 'View current file' }).click();
      await expect(viewer.locator('.ib-docscroll')).toContainText('Latest revision.');
      await expect(comments).toHaveAccessibleName('Comments, 1, 1 earlier');
    } finally {
      await page.close();
    }
  }
});

for (const kind of ['desktop', 'linked', 'phone'] as const) {
  test(`${kind}: a waiting action item's words open Decide on it, and Send brings the list back`, async ({ browser }) => {
    const words = `Sit at the ${kind} browser with your spare login`;
    const { thread_id: worker } = await say(`ses-laptop-account-${kind}`, {
      subject: `Second account ${kind}`,
      body: `One thing only you can do.\n\n:::action\n${words}\n\nThen press Done here.\n:::\n\n:::action\nAnother one that stays, ${kind}\n:::`,
      steps: [{ step: 'Read the usage page', status: 'done' }, { step: 'Your test with a second account', status: 'waiting' }],
    });
    await coordinatorSays({ verb: 'adopt', thread: worker });
    const phone = kind === 'phone';
    const context = await browser.newContext({ ...(phone ? devices['Pixel 7'] : { viewport: { width: 1900, height: 1040 } }), reducedMotion: 'reduce' });
    try {
      const page = await openChat(context, kind === 'linked' ? studio : laptop, phone);
      if (phone) await page.locator('[data-co-phone-toggle]').first().click();
      await expect(row(page, worker)).toBeVisible({ timeout: 30_000 });
      await expect(row(page, worker).locator('[data-co-mark="action"]')).toBeVisible();
      await row(page, worker).click();
      const button = peek(page, worker).getByRole('button', { name: words });
      await expect(button).toBeVisible({ timeout: 15_000 });
      // Once, and as easy to tap as the rows around it.
      await expect(peek(page, worker).getByText(words).filter({ visible: true })).toHaveCount(1);
      if (phone) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shot(page, `${kind}-action-row`);
      await button.click();
      const mode = page.locator('[data-decision-mode]');
      await expect(mode.locator('[data-decision-prompt]')).toContainText(words);
      await expect(mode).not.toContainText('Another one that stays');
      await shot(page, `${kind}-action-decide`);
      await mode.locator('[data-decision-done]').click();
      await mode.locator('[data-decision-send]').click();
      await expect(mode).toHaveCount(0, { timeout: 30_000 });
      const actions = async () => (await read<{ thread: { messages: { questions?: { kind: string; state: string }[] }[] } }>(laptop, `/api/inbox/threads/${worker}`)).thread.messages.flatMap((m) => m.questions ?? []).filter((q) => q.kind === 'action').map((q) => q.state);
      await expect.poll(actions, { timeout: 30_000 }).toEqual(['sent', 'open']);
      // Back in the list, in the coordinator's chat: the row now says the one that is left.
      await expect(row(page, worker)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(chat));
      await expect(peek(page, worker).getByRole('button', { name: `Another one that stays, ${kind}` })).toBeVisible({ timeout: 30_000 });
    } finally {
      await context.close();
    }
    expect(errors).toEqual([]);
  });
}
