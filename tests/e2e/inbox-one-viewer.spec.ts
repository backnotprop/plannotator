/**
 * One viewer for every picture: a picture choice opened in Decide and on a passed-up card (a worker's question in its
 * coordinator's chat) opens the full screen viewer with the choice's name, Recommended, ‹ › and Pick; ×, Escape and
 * Back return to the card with its pick and note; a comment made there is the picture's own thread's, counted on that
 * card, listed, edited, found again on its picture (still named as its choice) and removed. Two linked Inboxes:
 * Laptop owns the threads, Studio shows them through the link.
 *
 * Pictures: PLANNOTATOR_ONE_VIEWER_SHOTS or .local/test-results/one-viewer/. Made-up data only.
 */
import { devices, expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { finger } from './phone-touch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_ONE_VIEWER_SHOTS ?? join(repo, '.local/test-results/one-viewer'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
let worker = { thread: '', message: '', key: '' };
let plain = { thread: '', message: '' };
let far = { thread: '', message: '' };
let pocket = { thread: '', message: '' };
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-one-viewer-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {}), theme: { mode: process.env.PLANNOTATOR_ONE_VIEWER_LIGHT === '1' ? 'light' : 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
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

const PROMPT = 'Which day should the harbor release go out?';
const BODY = [
  'The release notes are done.', '', '![Result](Finished.png)', '',
  ':::question', PROMPT, 'Shows: ![Finished notes](Finished.png) — what Bob Tully signed off', '',
  '- [ ] Tuesday — ![Tuesday](Tuesday.png) Early in the week.', '- [ ] Thursday — ![Thursday](Thursday.png) After the second test run.', 'Recommended: Thursday', ':::',
].join('\n');

test.setTimeout(600_000);
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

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
  for (const [file, title, hue] of [['Finished', 'Release notes · final', '#2f5d50'], ['Tuesday', 'Release on Tuesday', '#5b3a6b'], ['Thursday', 'Release on Thursday', '#6b4f2f']] as const) {
    await sample.setContent(`<body style="margin:0;font:600 34px system-ui;color:#f3f4f8;background:${hue};display:grid;place-items:center;height:100vh"><div>${title}<p style="font:400 20px system-ui;opacity:.8">harbor · fern-api · December 18</p></div></body>`);
    await sample.screenshot({ path: join(folder, `${file}.png`) });
  }
  await sample.close();
  const session = 'ses-harbor-lead';
  const root = await say(session, 'Harbor release', 'Two threads are moving: the notes and the signing fix.');
  chat = root.thread_id;
  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  await post(`${base(laptop)}/api/inbox/coordinators`, { serverSession, thread_id: chat, name: 'Harbor release' }, { Origin: base(laptop) });
  const asked = (await say('ses-harbor-notes', 'Release day', BODY)) as { thread_id: string; message_id: string; questions?: { key: string }[] };
  worker = { thread: asked.thread_id, message: asked.message_id, key: asked.questions![0]!.key };
  const verb = (body: Record<string, unknown>) => post(`${base(laptop)}/api/inbox/coordinator`, { by: { host: 'claude-code', session }, ...body });
  await verb({ verb: 'adopt', thread: worker.thread });
  await verb({ verb: 'pass-up', item: `${worker.message}/${worker.key}`, why: 'It changes what customers see.' });
  const other = await say('ses-quill-docs', 'Quill docs release day', BODY);
  plain = { thread: other.thread_id, message: other.message_id };
  const another = await say('ses-fern-api', 'Fern api release day', BODY);
  far = { thread: another.thread_id, message: another.message_id };
  const third = await say('ses-quill-site', 'Quill site release day', BODY);
  pocket = { thread: third.thread_id, message: third.message_id };
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const paneOf = (page: Page, thread: string) => page.locator(`section.ib-pane[data-thread-id="${thread}"]`);
const viewer = (page: Page) => page.locator('[data-attachment-pane].ib-full');
const caption = (page: Page) => page.locator('[data-option-caption]');
const choice = (q: Locator, label: string) => q.locator('label[data-question-option]', { hasText: label }).first();
const checked = (q: Locator, label: string) => choice(q, label).locator('input[data-question-control]');
const dialogOf = (page: Page) => page.locator('[data-decision-mode]');
const list = (page: Page) => page.locator('[data-comments-list]');

async function open(browser: Browser, phone = false, video?: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 13']!;
  const light = process.env.PLANNOTATOR_ONE_VIEWER_LIGHT === '1';
  const context = await browser.newContext({
    ...(phone ? { ...iphone, viewport: { width: 390, height: 844 } } : { viewport: { width: 1900, height: 1000 }, deviceScaleFactor: 2 }),
    colorScheme: light ? 'light' : 'dark', reducedMotion: 'reduce', ...(video ? { recordVideo: { dir: video, size: { width: 1900, height: 1000 } } } : {}),
  });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: laptop.url.split('#')[0]! }, { name: 'plannotator-inbox-sidebar-open', value: 'false', url: studio.url.split('#')[0]! }]);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, close: () => context.close() };
}
async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `${name}-${test.info().project.name}.png`) });
}
async function goto(page: Page, m: Machine, thread: string): Promise<void> {
  await page.goto(`${m.url.split('#')[0]}#thread=${thread}`);
  await expect(paneOf(page, thread)).toBeVisible({ timeout: 30_000 });
  await page.mouse.move(960, 500);
}
async function openDecide(page: Page, m: Machine, thread: string): Promise<Locator> {
  await goto(page, m, thread);
  const pane = paneOf(page, thread);
  await expect(pane.locator('[data-open-questions]')).toBeVisible();
  if (!(await page.locator('[data-open-questions-list]').isVisible())) await pane.locator('[data-open-questions]').click();
  await page.locator('[data-thread-decide]').click();
  await expect(dialogOf(page)).toBeVisible();
  const q = dialogOf(page).locator('[data-question-key]').filter({ hasText: PROMPT }).first();
  await expect(q).toBeVisible();
  return q;
}
/** A computer's click on a picture: the lightbox, then its Open in viewer. A phone opens the viewer at once. */
async function throughLightbox(page: Page, name?: RegExp): Promise<void> {
  if (page.viewportSize()!.width < 500) return;
  const box = page.locator('[data-image-lightbox]');
  if (name) await expect(box).toHaveAttribute('aria-label', name);
  await box.locator('[data-lightbox-more] > button').click();
  await box.locator('[data-lightbox-open-viewer]').click();
  await expect(box).toHaveCount(0);
}
/** The card's picture choice zoomed: on a computer the lightbox over its choices, then the viewer, on that choice, with Pick while the question waits. */
async function zoomTo(page: Page, q: Locator, nth: number, name: string): Promise<void> {
  await q.locator('[data-question-zoom]').nth(nth).click();
  await throughLightbox(page, new RegExp(`${name}.*, image ${nth + 1} of 2$`));
  await expect(viewer(page)).toBeVisible();
  await expect(caption(page)).toContainText(name);
  await expect(caption(page).locator('[data-option-pick]')).toBeVisible();
  await expect(page.locator('[data-lightbox-stage], [data-lightbox-track]')).toHaveCount(0);
}
/** The thread's waiting comments, from the Inbox that owns it. */
const waiting = async (thread: string) => (await read<{ annotations: { text?: string; annotation?: { text?: string } }[] }>(laptop, `/api/inbox/threads/${encodeURIComponent(thread)}/attachments`)).annotations.length;

for (const [where, side] of [['Decide on Laptop', 'laptop'], ['Decide on Studio (linked)', 'studio']] as const) {
  test(`${where}: a picture choice opens the lightbox, then the viewer with its name and Pick; ×, Escape and Back return to the card; its comment is the thread's`, async ({ browser }) => {
    const m = side === 'laptop' ? laptop : studio;
    // Each its own thread: a pick left in one is a draft the next sitting would open on.
    const decided = side === 'laptop' ? plain : far;
    const { page, close } = await open(browser);
    try {
      let q = await openDecide(page, m, decided.thread);
      // By keys: a click on a pick-one choice answers the card and the next one rises.
      await checked(q, 'Tuesday').focus();
      await page.keyboard.press('Space');
      await expect(checked(q, 'Tuesday')).toBeChecked();
      if (side === 'laptop') await shot(page, 'decide-01-card');
      for (const leave of ['Escape', 'Back', 'close'] as const) {
        await zoomTo(page, q, 1, 'Thursday');
        await expect(caption(page)).toContainText('Recommended');
        await expect(dialogOf(page)).toBeHidden();
        if (side === 'laptop' && leave === 'Escape') await shot(page, 'decide-02-viewer-on-a-choice');
        if (leave === 'Escape') await page.keyboard.press('Escape');
        else if (leave === 'Back') await page.goBack();
        else await page.locator('[data-full-view-close]').first().click();
        await expect(viewer(page), `leaves by ${leave}`).toHaveCount(0);
        await expect(dialogOf(page)).toBeVisible();
        q = dialogOf(page).locator('[data-question-key]').filter({ hasText: PROMPT }).first();
        await expect(checked(q, 'Tuesday'), `the pick is kept after ${leave}`).toBeChecked();
      }
      // A comment and a Pick in the viewer: the decided thread's, counted on the card and found again from there.
      await zoomTo(page, q, 0, 'Tuesday');
      await caption(page).locator('[data-option-step="next"]').click();
      await expect(caption(page)).toContainText('Thursday');
      await page.getByRole('textbox', { name: /^Comment on / }).first().fill('Thursday gives Bob Tully the second test run.');
      await page.locator('[data-image-comment-save]').first().click();
      await caption(page).locator('[data-option-pick]').click();
      await expect(caption(page).locator('[data-option-pick="picked"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect(dialogOf(page)).toBeVisible();
      await expect(checked(q, 'Thursday')).toBeChecked();
      await expect.poll(() => waiting(decided.thread)).toBe(1);
      const count = dialogOf(page).locator('[data-decision-comments] [data-draft-comments]');
      await expect(count).toHaveText(/1 comment/);
      if (side === 'laptop') await shot(page, 'decide-03-back-on-the-card');
      await count.click();
      await expect(list(page)).toContainText('second test run');
      await list(page).getByRole('button', { name: 'Edit', exact: true }).first().click();
      await list(page).getByRole('textbox', { name: 'Edit the comment' }).fill('Thursday gives Bob Tully a quiet Friday.');
      await list(page).getByRole('button', { name: 'Save', exact: true }).click();
      await expect(list(page)).toContainText('quiet Friday');
      await list(page).locator('.ib-af').first().click();
      await expect(viewer(page)).toBeVisible();
      await expect(viewer(page)).toContainText('quiet Friday');
      await expect(caption(page)).toContainText('Thursday');
      await page.keyboard.press('Escape');
      if (await viewer(page).isVisible()) await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect(dialogOf(page)).toBeVisible();
      if (!(await list(page).isVisible())) await count.click();
      await list(page).getByRole('button', { name: 'Remove', exact: true }).first().click();
      await expect.poll(() => waiting(decided.thread)).toBe(0);
      await expect(count).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

for (const [where, side] of [['passed-up card on Laptop', 'laptop'], ['passed-up card on Studio (linked)', 'studio']] as const) {
  test(`${where}: a picture choice opens the lightbox, then the worker's viewer with its name and Pick; Escape and Back return to the card; its comment is the worker's`, async ({ browser }) => {
    const m = side === 'laptop' ? laptop : studio;
    const { page, close } = await open(browser);
    try {
      await goto(page, m, chat);
      const card = page.locator(`[data-co-passed-up="${worker.message}/${worker.key}"]`).first();
      const q = card.locator('[data-question-key]').filter({ hasText: PROMPT }).first();
      await q.scrollIntoViewIfNeeded();
      await choice(q, 'Tuesday').click();
      await expect(checked(q, 'Tuesday')).toBeChecked();
      if (side === 'laptop') await shot(page, 'passed-up-01-card');
      for (const leave of ['Escape', 'Back'] as const) {
        await zoomTo(page, q, 1, 'Thursday');
        await expect(caption(page)).toContainText('Recommended');
        if (side === 'laptop' && leave === 'Escape') await shot(page, 'passed-up-02-viewer-on-a-choice');
        if (leave === 'Escape') await page.keyboard.press('Escape');
        else await page.goBack();
        await expect(viewer(page), `leaves by ${leave}`).toHaveCount(0);
        await expect(q).toBeInViewport();
        await expect(checked(q, 'Tuesday'), `the pick is kept after ${leave}`).toBeChecked();
      }
      await zoomTo(page, q, 1, 'Thursday');
      await page.getByRole('textbox', { name: /^Comment on / }).first().fill('Thursday gives Bob Tully the second test run.');
      await page.locator('[data-image-comment-save]').first().click();
      await page.keyboard.press('Escape');
      if (await viewer(page).isVisible()) await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect.poll(() => waiting(worker.thread)).toBe(1);
      expect(await waiting(chat)).toBe(0);
      const count = card.locator('[data-draft-comments]');
      await expect(count).toHaveText(/1 comment/);
      if (side === 'laptop') await shot(page, 'passed-up-03-back-on-the-card');
      await count.click();
      await expect(list(page)).toContainText('second test run');
      await list(page).getByRole('button', { name: 'Edit', exact: true }).first().click();
      await list(page).getByRole('textbox', { name: 'Edit the comment' }).fill('Thursday gives Bob Tully a quiet Friday.');
      await list(page).getByRole('button', { name: 'Save', exact: true }).click();
      await expect(list(page)).toContainText('quiet Friday');
      await list(page).locator('.ib-af').first().click();
      await expect(viewer(page)).toBeVisible();
      await expect(caption(page)).toContainText('Thursday');
      await page.keyboard.press('Escape');
      if (await viewer(page).isVisible()) await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      if (!(await list(page).isVisible())) await count.click();
      await list(page).getByRole('button', { name: 'Remove', exact: true }).first().click();
      await expect.poll(() => waiting(worker.thread)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

test('a phone: Decide\'s picture choice opens the viewer with its name and Pick; Back to the thread returns to the card', async ({ browser }) => {
  const { page, close } = await open(browser, true);
  try {
    await goto(page, laptop, pocket.thread);
    const pane = paneOf(page, pocket.thread);
    if (!(await page.locator('[data-open-questions-list]').isVisible())) await pane.locator('[data-open-questions]').first().tap();
    await page.locator('[data-thread-decide]').tap();
    await expect(dialogOf(page)).toBeVisible();
    const q = dialogOf(page).locator('[data-question-key]').filter({ hasText: PROMPT }).first();
    await q.locator('[data-question-zoom]').first().tap();
    await expect(viewer(page)).toBeVisible();
    await expect(caption(page)).toContainText('Tuesday');
    await expect(caption(page).locator('[data-option-pick]')).toBeVisible();
    await shot(page, 'phone-decide-viewer');
    await page.locator('[data-full-view-exit="back"]').tap();
    await expect(viewer(page)).toHaveCount(0);
    await expect(dialogOf(page)).toBeVisible();
  } finally {
    await close();
  }
});

test('a box on a picture in a linked computer\'s thread: drawn, commented, shown again on reopen and from the list, and the agent gets its place', async ({ browser }) => {
  const { page, close } = await open(browser);
  try {
    await goto(page, studio, plain.thread);
    const pane = paneOf(page, plain.thread);
    await pane.locator(`[data-message-id="${plain.message}"] img[alt="Result"]`).first().click();
    await throughLightbox(page);
    await expect(viewer(page)).toBeVisible();
    const tool = page.locator('[data-image-box]').first();
    await tool.click();
    await expect(tool).toHaveAttribute('aria-pressed', 'true');
    const stage = (await page.locator('[data-image-zoom-stage]').first().boundingBox())!;
    const at = (fx: number, fy: number) => [stage.x + stage.width * fx, stage.y + stage.height * fy] as const;
    await page.mouse.move(...at(0.38, 0.36));
    await page.mouse.down();
    await page.mouse.move(...at(0.5, 0.45), { steps: 6 });
    await page.mouse.move(...at(0.62, 0.55), { steps: 6 });
    await shot(page, 'box-01-being-drawn');
    await page.mouse.up();
    await expect(page.locator('[data-region-pending]')).toBeVisible();
    await page.getByRole('textbox', { name: /^Comment on / }).first().fill('The title sits too close to the date here.');
    await shot(page, 'box-02-being-commented');
    await page.locator('[data-image-comment-save]').first().click();
    await expect(page.locator('[data-region-box]')).toHaveCount(1);
    await shot(page, 'box-03-saved');
    for (let i = 0; i < 3 && (await viewer(page).isVisible()); i++) await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    // Opened again: the box is on the picture.
    await pane.locator(`[data-message-id="${plain.message}"] img[alt="Result"]`).first().click();
    await throughLightbox(page);
    await expect(viewer(page)).toBeVisible();
    await expect(page.locator('[data-region-box]')).toHaveCount(1);
    for (let i = 0; i < 3 && (await viewer(page).isVisible()); i++) await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    // From the thread's comments list: the picture, its box ringed.
    // The thread's foot counts it beside Send; its link opens the list.
    const link = pane.locator('[data-draft-comments]').first();
    await expect(link).toHaveText(/1 comment/);
    await link.click();
    await list(page).locator('.ib-af').first().click();
    await expect(viewer(page)).toBeVisible();
    await expect(page.locator('[data-region-box][data-region-selected]')).toHaveCount(1);
    await shot(page, 'box-04-from-the-list');
    for (let i = 0; i < 3 && (await viewer(page).isVisible()); i++) await page.keyboard.press('Escape');
    await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send' }).first().click();
    await expect.poll(async () => {
      const { thread } = await read<{ thread: { messages: { author: { kind: string }; body: string }[] } }>(laptop, `/api/inbox/threads/${plain.thread}`);
      return thread.messages.filter((m) => m.author.kind === 'person').map((m) => m.body).join('\n');
    }, { timeout: 30_000 }).toMatch(/Image: Finished\.png\nRegion: x=\d+ y=\d+ w=\d+ h=\d+ \(of 740×420\)[\s\S]*too close to the date/);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('a box starts only on the picture and stays inside it, with a mouse and a finger, in a linked computer\'s thread', async ({ browser }) => {
  for (const phone of [false, true]) {
    const { page, close } = await open(browser, phone);
    try {
      const { thread, message } = phone ? pocket : far;
      await goto(page, studio, thread);
      const press = (what: Locator) => (phone ? what.tap() : what.click());
      await press(paneOf(page, thread).locator(`[data-message-id="${message}"] img[alt="Result"]`).first());
      await throughLightbox(page);
      await expect(viewer(page)).toBeVisible();
      const tool = page.locator('[data-image-box]').first();
      await press(tool);
      await expect(tool).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(400);
      const img = (await page.locator('[data-image-zoom-stage] [data-lightbox-image]').first().boundingBox())!;
      const stage = (await page.locator('[data-image-zoom-stage]').first().boundingBox())!;
      const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        if (phone) {
          const touch = await finger(page, 'chromium');
          await touch.down(from.x, from.y, to.x - from.x, to.y - from.y, 10);
          await touch.up();
        } else {
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          await page.mouse.move(to.x, to.y, { steps: 10 });
          await page.mouse.up();
        }
      };
      // The empty room around the picture: above it on the phone, beside it on the computer.
      const beside = phone ? { x: img.x + img.width * 0.3, y: img.y - 24 } : { x: img.x - 60, y: img.y + img.height * 0.3 };
      expect(beside.x > stage.x && beside.y > stage.y).toBe(true);
      await drag(beside, { x: img.x + img.width * 0.6, y: img.y + img.height * 0.6 });
      await page.waitForTimeout(300);
      await expect(page.locator('[data-region-pending], [data-region-draft]')).toHaveCount(0);
      await expect(viewer(page)).toBeVisible();
      // From the picture out past its top left corner: the box ends at the picture's edges, drawn on it.
      await drag({ x: img.x + img.width * 0.4, y: img.y + img.height * 0.45 }, { x: stage.x + 2, y: stage.y + 2 });
      const pending = page.locator('[data-region-pending]');
      await expect(pending).toBeVisible();
      const drawn = (await pending.boundingBox())!;
      expect(Math.abs(drawn.x - img.x)).toBeLessThan(3);
      expect(Math.abs(drawn.y - img.y)).toBeLessThan(3);
      expect(drawn.x + drawn.width).toBeLessThan(img.x + img.width * 0.4 + 3);
      expect(drawn.y + drawn.height).toBeLessThan(img.y + img.height * 0.45 + 3);
      await shot(page, `box-05-clamped-${phone ? 'phone' : 'computer'}`);
      await page.getByRole('textbox', { name: /^Comment on / }).first().fill('Keep the corner clear of the date.');
      await press(page.locator('[data-image-comment-save]').first());
      await expect(page.locator('[data-region-box]')).toHaveCount(1);
      // What Laptop keeps, and the agent gets: a box from the picture's corner, inside its 740 × 420.
      const regions = async () => {
        const found: { box: { x: number; y: number; w: number; h: number }; naturalWidth: number; naturalHeight: number }[] = [];
        const walk = (v: unknown): void => {
          if (!v || typeof v !== 'object') return;
          const r = (v as { imageRegion?: (typeof found)[number] }).imageRegion;
          if (r) found.push(r);
          for (const child of Object.values(v)) walk(child);
        };
        walk(await read(laptop, `/api/inbox/threads/${encodeURIComponent(thread)}/attachments`));
        return found;
      };
      await expect.poll(async () => (await regions()).length, { timeout: 15_000 }).toBe(1);
      const [{ box, naturalWidth, naturalHeight }] = await regions();
      expect([box.x, box.y, naturalWidth, naturalHeight]).toEqual([0, 0, 740, 420]);
      expect(box.w).toBeGreaterThan(200);
      expect(box.w).toBeLessThanOrEqual(740 * 0.4 + 2);
      expect(box.h).toBeLessThanOrEqual(420 * 0.45 + 2);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }
});
