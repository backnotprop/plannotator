/**
 * Review in a coordinator's chat opens only from its button, and a picture opens the full screen viewer, end to end on
 * two linked Inboxes (Laptop owns the coordinator; Studio shows it through the link). The person, 2026-12-18: "Options
 * and decision cards should not open up review mode" and "I just wanna click on the image, see it, annotate it".
 *
 * In the chat and in an ordinary thread: a text choice, a picture choice (its tile and its zoom), a `Shows:` picture,
 * a `Shows:` document and a picture in the message's text (one Review also holds) each leave the mode as it was; a
 * picture opens the viewer over the window (comments, its choice named, Pick), never Review and never a new tab;
 * Escape and Back return to the card with its pick and note. From Review, Escape, Back and its button all leave it.
 *
 * Pictures: PLANNOTATOR_REVIEW_BUTTON_SHOTS or .local/test-results/review-only-by-its-button/. Made-up data only.
 */
import { devices, expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_REVIEW_BUTTON_SHOTS ?? join(repo, '.local/test-results/review-only-by-its-button'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
let ask = { message: '', pictures: '', words: '' };
let plain = { thread: '', message: '' };
const errors: string[] = [];
const table: Record<string, unknown>[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-review-button-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {}), theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  return {
    name, root, dataDir, url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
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
async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  expect(res.ok, `${url}: ${text}`).toBe(true);
  return text;
}
async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id, { timeout: 15_000 }).not.toBe('');
  await post(`${base(m)}/api/inbox/settings`, { notifications: { dismissed: true } });
}
async function say(session: string, subject: string | null, body: string, reply_to?: string, attachments?: string[]): Promise<{ thread_id: string; message_id: string }> {
  const text = await post(`${base(laptop)}/mcp`, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, body, ...(subject ? { subject } : {}), ...(reply_to ? { reply_to } : {}), ...(attachments ? { attachments } : {}) } },
  });
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: never } }).result.structuredContent;
}

const QUESTION = (prompt: string, lines: string[], choices: string[]) => [':::question', prompt, ...lines, '', ...choices.map((c) => `- [ ] ${c}`), ':::'].join('\n');
const BODY = [
  'The release notes are done.', '', '![Result](Finished.png)', '',
  QUESTION('Which day should the harbor release go out?', ['Shows: ![Finished notes](Finished.png) — what Bob Tully signed off', 'Shows: [Dock notes](dock-notes.md) — what Charlie Dunn asked for'],
    ['Tuesday — ![Tuesday](Tuesday.png) Early in the week.', 'Thursday — ![Thursday](Thursday.png) After the second test run.']).replace(/\n:::$/, '\nRecommended: Thursday\n:::'),
  '',
  QUESTION('Which file type does finance want?', [], ['CSV', 'JSON']),
].join('\n');

test.setTimeout(600_000);
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  await expect.poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.some((m) => m.marks?.includes('coordinators')), { timeout: 30_000 }).toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');
  const sample = await browser.newPage({ viewport: { width: 740, height: 420 } });
  for (const [file, title, hue] of [['Old', 'Release notes · draft', '#3a4a6b'], ['Finished', 'Release notes · final', '#2f5d50'], ['Tuesday', 'Release on Tuesday', '#5b3a6b'], ['Thursday', 'Release on Thursday', '#6b4f2f']] as const) {
    await sample.setContent(`<body style="margin:0;font:600 34px system-ui;color:#f3f4f8;background:${hue};display:grid;place-items:center;height:100vh"><div>${title}<p style="font:400 20px system-ui;opacity:.8">harbor · fern-api · December 18</p></div></body>`);
    await sample.screenshot({ path: join(folder, `${file}.png`) });
  }
  await sample.close();
  writeFileSync(join(folder, 'dock-notes.md'), '# Dock notes\n\nCharlie Dunn wants the header row kept.\n');
  const session = 'ses-harbor-lead';
  const root = await say(session, 'Harbor release', 'Two threads are moving: the notes and the signing fix.');
  chat = root.thread_id;
  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  await post(`${base(laptop)}/api/inbox/coordinators`, { serverSession, thread_id: chat, name: 'Harbor release' }, { Origin: base(laptop) });
  const worker = await say('ses-harbor-notes', 'Release notes', 'Notes updated.\n\n![Before](Old.png)\n\n![After](Finished.png)');
  for (const args of [['adopt', worker.thread_id], ['review', 'add', worker.thread_id, '--why', 'Bob Tully asked for the final notes.']]) {
    const run = cli(laptop, 'coordinator', ...args, '--session', session);
    expect(run.status, run.err).toBe(0);
  }
  const m = await say(session, null, BODY, chat, [join(folder, 'dock-notes.md')]);
  ask = { message: m.message_id, pictures: 'Which day should the', words: 'Which file type does finance want?' };
  const other = await say('ses-fern-docs', 'Fern docs', BODY.replace('harbor release', 'fern-api docs'), undefined, [join(folder, 'dock-notes.md')]);
  plain = { thread: other.thread_id, message: other.message_id };
});

test.afterAll(async () => {
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, `table-${test.info().project.name}.json`), JSON.stringify(table, null, 1));
  await removeInboxScratch();
});

const paneOf = (page: Page, thread: string) => page.locator(`section.ib-pane[data-thread-id="${thread}"]`);
const message = (page: Page, thread: string, id: string) => paneOf(page, thread).locator(`[data-message-id="${id}"]`).first();
const question = (page: Page, thread: string, id: string, prompt: string) => message(page, thread, id).locator('[data-question-key]').filter({ hasText: prompt }).first();
const choice = (q: Locator, label: string) => q.locator('label[data-question-option]', { hasText: label }).first();
const checked = (q: Locator, label: string) => choice(q, label).locator('input[data-question-control]');
const review = (page: Page) => page.locator('.ib-review-window');
const viewer = (page: Page) => page.locator('[data-attachment-pane].ib-full');

async function open(browser: Browser, phone = false, video?: string): Promise<{ page: Page; tabs: () => number; close: () => Promise<void> }> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 13']!;
  const context = await browser.newContext({
    ...(phone ? { ...iphone, viewport: { width: 390, height: 844 } } : { viewport: { width: 1900, height: 1000 }, deviceScaleFactor: 2 }),
    colorScheme: 'dark', reducedMotion: 'reduce', ...(video ? { recordVideo: { dir: video, size: { width: 1900, height: 1000 } } } : {}),
  });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: laptop.url.split('#')[0]! }, { name: 'plannotator-inbox-sidebar-open', value: 'false', url: studio.url.split('#')[0]! }]);
  let tabs = 0;
  context.on('page', () => void tabs++);
  const page = await context.newPage();
  tabs = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, tabs: () => tabs, close: () => context.close() };
}
async function goto(page: Page, m: Machine, thread: string): Promise<void> {
  await page.goto(`${m.url.split('#')[0]}#thread=${thread}`);
  await expect(paneOf(page, thread)).toBeVisible({ timeout: 30_000 });
  await page.mouse.move(960, 500);
}
const probe = (page: Page) => page.evaluate(() => {
  const pane = document.querySelector('[data-attachment-pane]');
  return {
    hash: location.hash,
    review: !!document.querySelector('.ib-review-window'),
    viewer: pane ? (pane.classList.contains('ib-full') ? 'full screen viewer' : 'side tab') : null,
    lightbox: !!document.querySelector('[data-lightbox-stage], [data-lightbox-track]'),
    caption: document.querySelector('[data-option-caption] .ib-optcap-main')?.textContent ?? null,
  };
});
async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shots, `${name}-${test.info().project.name}.png`) });
}

/** Click `target` and record where the person ends up; then Escape (or Back) and check they are back where they were. */
async function press(page: Page, tabs: () => number, where: string, what: string, target: Locator, expectPicture: boolean, leave: 'Escape' | 'Back' = 'Escape') {
  const before = await probe(page);
  const opened = tabs();
  await target.click({ timeout: 15_000 });
  await page.waitForTimeout(700);
  const after = await probe(page);
  if (where.includes('Laptop') && !test.info().project.name.includes('webkit')) await shot(page, `click-${what.replace(/\W+/g, '-')}`);
  table.push({ project: test.info().project.name, where, what, before: before.hash, after: after.hash, review: after.review, viewer: after.viewer, lightbox: after.lightbox, caption: after.caption, newTab: tabs() > opened });
  expect.soft(after.review, `${where}: ${what} must not open Review`).toBe(false);
  expect.soft(tabs(), `${where}: ${what} must not open a tab`).toBe(opened);
  if (expectPicture) expect.soft(after.viewer, `${where}: ${what} opens the full screen viewer`).toBe('full screen viewer');
  if (after.review) await review(page).locator('.ib-review-icon').click();
  if (after.viewer || after.lightbox) {
    if (leave === 'Back') await page.goBack();
    else await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    await expect(page.locator('[data-lightbox-stage]')).toHaveCount(0);
  }
  expect.soft((await probe(page)).hash, `${where}: back where the person was after ${what}`).toBe(before.hash);
}

for (const [where, side] of [['coordinator chat on Laptop', 'laptop'], ['coordinator chat on Studio (linked)', 'studio'], ['ordinary thread', 'laptop']] as const) {
  test(`${where}: choices only pick, pictures open the viewer, never Review or a tab; the pick and note survive`, async ({ browser }) => {
    const m = side === 'laptop' ? laptop : studio;
    const thread = where === 'ordinary thread' ? plain.thread : chat;
    const id = where === 'ordinary thread' ? plain.message : ask.message;
    const { page, tabs, close } = await open(browser);
    try {
      await goto(page, m, thread);
      const pics = question(page, thread, id, ask.pictures);
      const words = question(page, thread, id, ask.words);
      await pics.scrollIntoViewIfNeeded();
      if (thread === chat) await expect(paneOf(page, chat).locator('.ib-review-icon')).toHaveAccessibleName(/^Review/);
      // No Review caption squeezed in beside the card's "Based on" picture (it read "Finis…").
      await expect(pics.locator('[data-review-caption]')).toHaveCount(0);
      await press(page, tabs, where, 'text choice', choice(words, 'CSV'), false);
      await expect(checked(words, 'CSV')).toBeChecked();
      const add = words.getByRole('button', { name: 'Add note', exact: true });
      if (await add.isVisible()) await add.click();
      await words.locator('textarea').last().fill('Charlie Dunn reads it in a spreadsheet.');
      await press(page, tabs, where, 'picture choice tile', choice(pics, 'Tuesday'), false);
      await expect(checked(pics, 'Tuesday')).toBeChecked();
      await press(page, tabs, where, 'picture choice zoom', pics.locator('[data-question-zoom]').nth(1), true);
      await press(page, tabs, where, 'Shows picture', pics.locator('[data-question-looks] button', { hasText: 'Finished notes' }).first(), true, 'Back');
      await press(page, tabs, where, 'picture in the message', message(page, thread, id).locator('img[alt="Result"]').first(), true);
      await expect(checked(pics, 'Tuesday')).toBeChecked();
      await expect(checked(words, 'CSV')).toBeChecked();
      await expect(words.locator('textarea').last()).toHaveValue('Charlie Dunn reads it in a spreadsheet.');
      await expect(review(page)).toHaveCount(0);
      await press(page, tabs, where, 'Shows document', pics.locator('[data-question-looks] button', { hasText: 'Dock notes' }).first(), false, 'Back');
      await expect(pics).toBeInViewport();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

test('a picture choice in the viewer: its name, the next choice, a comment, Pick, and back on the card with the pick', async ({ browser }) => {
  const dir = join(shots, 'video');
  const { page, close } = await open(browser, false, dir);
  try {
    await goto(page, laptop, chat);
    const pics = question(page, chat, ask.message, ask.pictures);
    await pics.scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await shot(page, '01-chat-card');
    await pics.locator('[data-question-zoom]').first().click();
    await expect(viewer(page)).toBeVisible();
    const caption = page.locator('[data-option-caption]');
    await expect(caption).toContainText('Tuesday');
    await page.waitForTimeout(700);
    await shot(page, '02-viewer-on-a-choice');
    await caption.locator('[data-option-step="next"]').click();
    await expect(caption).toContainText('Thursday');
    await expect(caption).toContainText('Recommended');
    await page.waitForTimeout(700);
    await page.getByRole('textbox', { name: /^Comment on / }).first().fill('Thursday gives Bob Tully the second test run.');
    await page.waitForTimeout(500);
    await shot(page, '03-comment-being-written');
    await page.locator('[data-image-comment-save]').first().click();
    await page.waitForTimeout(500);
    await caption.locator('[data-option-pick]').click();
    await expect(caption.locator('[data-option-pick="picked"]')).toBeVisible();
    await page.waitForTimeout(800);
    await shot(page, '04-picked-in-the-viewer');
    await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    await expect(checked(pics, 'Thursday')).toBeChecked();
    await expect(review(page)).toHaveCount(0);
    await page.waitForTimeout(900);
    await shot(page, '05-back-on-the-card');
    // The comment is kept where the person can see it: the chat's box counts it, its list jumps to it, edits and removes it.
    const summary = paneOf(page, chat).locator('[data-reply-summary]');
    await expect(summary).toContainText(/1 comment/);
    const list = page.locator('[data-comments-list]');
    const openList = async () => {
      await summary.locator('[data-foot-summary]').first().click();
      const row = page.locator('[data-foot-sheet-row="comments"] button').first();
      if (!(await list.isVisible()) && (await row.isVisible())) await row.click();
      await expect(list).toBeVisible();
    };
    await openList();
    await expect(list).toContainText('second test run');
    await shot(page, '05b-comment-list');
    await list.getByRole('button', { name: 'Edit', exact: true }).first().click();
    await list.getByRole('textbox', { name: 'Edit the comment' }).fill('Thursday gives Bob Tully the second test run and a quiet Friday.');
    await list.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(list).toContainText('quiet Friday');
    await list.locator('.ib-af').first().click();
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page)).toContainText('quiet Friday');
    await page.waitForTimeout(700);
    await shot(page, '05c-comment-again-on-its-picture');
    // The jump opens the picture with its comments beside it: Escape closes them first; × closes the viewer.
    await page.evaluate(() => {
      const w = window as unknown as { __esc: unknown[] };
      w.__esc = [];
      const d = (e: KeyboardEvent, late: boolean) => e.key === 'Escape' && w.__esc.push({ late, t: (e.target as Element)?.outerHTML?.slice(0, 160), a: document.activeElement?.outerHTML?.slice(0, 160), pre: e.defaultPrevented, drawer: document.querySelectorAll('.ib-apanel').length, list: document.querySelectorAll('[data-comments-list]').length, dlg: [...document.querySelectorAll('dialog[open], [role=dialog], [data-popover-layer]')].map((x) => x.outerHTML.slice(0, 120)) });
      window.addEventListener('keydown', (e) => d(e, false), true);
      window.addEventListener('keydown', (e) => d(e, true));
    });
    await page.keyboard.press('Escape');
    await expect(viewer(page)).toBeVisible();
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    console.log('ESCDIAG', JSON.stringify(await page.evaluate(() => (window as unknown as { __esc: unknown[] }).__esc)), await viewer(page).count(), await page.locator('[data-attachment-pane]').count());
    await expect(viewer(page)).toHaveCount(0);
    await expect(pics).toBeInViewport();
    await openList();
    await list.getByRole('button', { name: 'Remove', exact: true }).first().click();
    await expect(summary.filter({ hasText: /comment/ })).toHaveCount(0);
    await expect(review(page)).toHaveCount(0);
  } finally {
    await close();
  }
});

test('Review opens only from its button, and Escape, Back and its button each leave it', async ({ browser }) => {
  const { page, close } = await open(browser);
  try {
    await goto(page, laptop, chat);
    const toggle = paneOf(page, chat).locator('.ib-review-icon');
    for (const leave of ['button', 'Escape', 'Back'] as const) {
      await toggle.click();
      await expect(review(page)).toBeVisible();
      if (leave === 'button') { await shot(page, '06-review-open'); await review(page).locator('.ib-review-icon').click(); }
      else if (leave === 'Escape') await page.keyboard.press('Escape');
      else await page.goBack();
      await expect(review(page), `leaves Review by ${leave}`).toHaveCount(0);
    }
    await page.goForward().catch(() => {});
    await page.waitForTimeout(800);
    await expect(review(page), 'coming back never reopens Review').toHaveCount(0);
  } finally {
    await close();
  }
});

test('a phone: a tap on a picture choice opens the viewer with its name and Pick; Close returns to the card', async ({ browser }) => {
  const { page, close } = await open(browser, true);
  try {
    await goto(page, laptop, plain.thread);
    const pics = question(page, plain.thread, plain.message, ask.pictures);
    await pics.scrollIntoViewIfNeeded();
    await pics.locator('[data-question-zoom]').first().tap();
    await expect(viewer(page)).toBeVisible();
    await expect(page.locator('[data-option-caption]')).toContainText('Tuesday');
    await page.waitForTimeout(700);
    await shot(page, '07-phone-viewer');
    // A phone's way out is the bar's first control, Back to the thread, in thumb reach (approvals "inbox-fullscreen-close", "inbox-image-swipe").
    const out = page.locator('[data-full-view-exit="back"]');
    await expect(out).toHaveAccessibleName('Back to the thread');
    const box = (await out.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await out.tap();
    await expect(viewer(page)).toHaveCount(0);
    await expect(pics).toBeInViewport();
  } finally {
    await close();
  }
});
