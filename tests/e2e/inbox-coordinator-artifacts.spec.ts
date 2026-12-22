/**
 * The coordinator's Artifacts (the person, 2026-12-20: "bring that back to the coordinator where it'd be to the right of
 * questions ... that panel just becomes the artifact panel. And then I click on one and it opens on the right"), in a
 * real browser against two compiled Inboxes linked both ways. The coordinator lives on Laptop; Studio's window on it
 * does the same. The button after Questions swaps the chat for every artifact of the chat and its threads; a press opens
 * the chat's file beside it in the panel, a thread's in that thread's tab. A coordinator with none has no button.
 * PLANNOTATOR_COORDINATOR_ARTIFACTS_SHOTS (default .local/proof/coordinator-artifacts) takes the pictures; with
 * PLANNOTATOR_ARTIFACTS_TODAY=1 only the picture of today's header. Made-up projects and people only.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, E2E_GROUP_TIP_SEEN } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_ARTIFACTS_SHOTS ?? join(repo, '.local/proof/coordinator-artifacts'));
const todayOnly = process.env.PLANNOTATOR_ARTIFACTS_TODAY === '1';
const CHAT_SESSION = 'ses-laptop-desk';
const QUIET_SESSION = 'ses-laptop-quiet';
const LONG_NAME = 'harbor-landing-page-hero-variant-with-the-shorter-headline-and-three-cards-final-final.png';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
let quiet = '';
let landing = '';
let search = '';
let total = 0;

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-co-arts-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], inboxReveals: { ...E2E_GROUP_TIP_SEEN },
  }));
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
      PLANNOTATOR_UPDATE_API_URL: 'http://127.0.0.1:9/releases/latest', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return (run.stdout ?? '').trim();
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  m.url = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

async function say(session: string, args: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base(laptop)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result?: { structuredContent?: { thread_id: string } } };
  if (!json.result?.structuredContent) throw new Error(text.slice(0, 400));
  return json.result.structuredContent.thread_id;
}

async function adopt(session: string, thread: string): Promise<void> {
  const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session }, verb: 'adopt', thread }) });
  expect(res.status, await res.text()).toBe(200);
}

async function makeCoordinator(thread: string, name: string): Promise<void> {
  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  const made = await fetch(`${base(laptop)}/api/inbox/coordinators`, { method: 'POST', headers: { Origin: base(laptop), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, thread_id: thread, name }) });
  expect(made.status, await made.clone().text()).toBe(200);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', base(laptop), '--back', base(studio));
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');
  const files = join(folder, 'design');
  mkdirSync(join(files, 'screens'), { recursive: true });

  // Made-up pictures: a landing page, its parts, and many small screens.
  const draw = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  await draw.setContent(`<body style="margin:0;font:15px/1.5 system-ui;background:#f4f1ea;color:#1d1b16"><div style="display:flex;justify-content:space-between;padding:18px 28px;border-bottom:1px solid #ddd6c8"><b>Harbor</b><span>Docs · Pricing · Sign in</span></div><div style="padding:56px 28px;max-width:720px"><h1 style="font-size:40px;line-height:1.1;margin:0 0 14px">Ship your docs the day you ship the code.</h1><p>Harbor turns pull requests into release notes, guides and a changelog.</p><span style="display:inline-block;margin-top:18px;background:#1d1b16;color:#f4f1ea;padding:12px 18px;border-radius:10px">Start free</span></div></body>`);
  await draw.screenshot({ path: join(files, 'landing.png') });
  await draw.screenshot({ path: join(files, LONG_NAME), clip: { x: 0, y: 0, width: 1200, height: 420 } });
  const tones = ['#3b5bdb', '#c2255c', '#2b8a3e', '#e67700', '#0b7285', '#5f3dc4', '#862e9c', '#d9480f'];
  for (let i = 0; i < 160; i++) {
    await draw.setViewportSize({ width: 480, height: 300 });
    await draw.setContent(`<body style="margin:0;height:100vh;display:grid;place-content:center;background:${tones[i % tones.length]};color:#fff;font:44px system-ui">Screen ${i + 1}</body>`);
    await draw.screenshot({ path: join(files, 'screens', `screen-${String(i + 1).padStart(3, '0')}.png`) });
  }
  await draw.close();
  writeFileSync(join(files, 'editor.webm'), readFileSync(join(repo, 'packages/review-editor/assets/edit-mode-demo.webm')));
  writeFileSync(join(files, 'outline.md'), '# Release week\n\nOne headline and three cards.\n\n- Release notes\n- Guides\n- Changelog\n');
  writeFileSync(join(files, 'layout.ts'), 'export const columns = 3;\nexport const gap = 14;\n');
  writeFileSync(join(files, 'landing.html'), '<!doctype html><html><body style="margin:0;font:15px system-ui;background:#f4f1ea"><h1 style="padding:40px">Ship your docs the day you ship the code.</h1></body></html>');

  chat = await say(CHAT_SESSION, { subject: 'Release desk', body: 'I am keeping an eye on the landing page and the docs search.' });
  landing = await say('ses-landing', { subject: 'Landing page redesign', body: 'The new hero and the three cards are in.' });
  search = await say('ses-search', { subject: 'Docs search index is too large to load on a phone and times out on a slow connection', body: 'Halving the index now.' });
  await makeCoordinator(chat, 'Release desk');
  for (const thread of [landing, search]) await adopt(CHAT_SESSION, thread);
  quiet = await say(QUIET_SESSION, { subject: 'Quiet desk', body: 'Nothing sent yet.' });
  await makeCoordinator(quiet, 'Quiet desk');

  // Oldest first: the many screens, then the newest, a mix of kinds, at the top of the grid.
  const screens = Array.from({ length: 160 }, (_, i) => `design/screens/screen-${String(i + 1).padStart(3, '0')}.png`);
  for (let i = 0; i < screens.length; i += 40) await say('ses-search', { reply_to: search, body: `The search page on a phone, part ${i / 40 + 1}.`, attachments: screens.slice(i, i + 40) });
  await say('ses-landing', { reply_to: landing, body: 'The hero, the editor walkthrough and the page itself.', attachments: [`design/${LONG_NAME}`, 'design/editor.webm', 'design/landing.html', 'design/layout.ts'] });
  await say(CHAT_SESSION, { reply_to: chat, body: 'You asked what the new landing page looks like. Here it is, with the outline.', attachments: ['design/landing.png', 'design/outline.md'] });
  await say(CHAT_SESSION, { reply_to: chat, body: ':::question\nPublish the new landing page on Monday, or wait for the docs search?\n\n- [ ] Monday\n- [ ] Wait for search\n:::' });
  total = 2 + 4 + screens.length;
});

test.afterAll(async () => removeInboxScratch());

const chatPane = (page: Page, thread = chat) => page.locator(`section.ib-pane[data-thread-id="${thread}"]`).first();
const button = (page: Page, thread = chat) => chatPane(page, thread).locator('[data-artifacts-button]');
const view = (page: Page) => page.locator('[data-co-artifacts]');
const tile = (page: Page, name: string) => view(page).locator('button.ib-wall-tile', { has: page.locator(`[data-wall-name="${name}"]`) });
const dock = (page: Page) => page.locator('.ib-co-dock');

async function shot(page: Page, name: string, pointed = false): Promise<void> {
  if (!pointed) await page.mouse.move(960, 6);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The coordinator's chat with its panel, sidebar closed, as the person keeps it. */
async function openOn(browser: Browser, m: Machine, thread = chat, width = 1900): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 1100 }, colorScheme: 'dark' });
  const host = new URL(m.url).hostname;
  await context.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'plannotator'], ['plannotator-inbox-text-size', '14'], ['plannotator-inbox-sidebar-open', 'false']].map(([name, value]) => ({ name: name!, value: value!, domain: host, path: '/' })));
  await context.addInitScript(() => localStorage.setItem('plannotator-inbox-sidebar-open', 'false'));
  const page = await context.newPage();
  await page.goto(`${m.url}#thread=${thread}`);
  await expect(chatPane(page, thread)).toBeVisible({ timeout: 30_000 });
  await expect(dock(page)).toBeVisible({ timeout: 30_000 });
  return page;
}

test("today: the coordinator chat's header", async ({ browser }) => {
  test.skip(!todayOnly);
  const page = await openOn(browser, studio);
  await expect(page.locator('[data-co-strip] li').first()).toBeVisible({ timeout: 30_000 });
  await shot(page, '01-today');
  await page.context().close();
});

test('a computer: Artifacts after Questions holds every artifact of the chat and its threads, on either Inbox; one opens on the right', async ({ browser }) => {
  test.skip(todayOnly);
  test.setTimeout(240_000);
  for (const m of [studio, laptop]) {
    const page = await openOn(browser, m);
    await expect(button(page)).toBeVisible({ timeout: 30_000 });
    await expect(button(page)).toHaveAttribute('aria-label', `Artifacts, ${total}`, { timeout: 30_000 });
    // Right after Questions, in the header.
    const order = await chatPane(page).locator('.ib-phead').evaluate((head) => [...head.querySelectorAll('[data-questions-only-switch], [data-artifacts-button]')].map((el) => (el.matches('[data-artifacts-button]') ? 'artifacts' : 'questions')));
    expect(order).toEqual(['questions', 'artifacts']);
    if (m === studio) {
      await shot(page, '02-control');
      await button(page).hover();
      await shot(page, '02b-control-pointed', true);
    }

    await button(page).click();
    await expect(view(page)).toBeVisible();
    await expect(view(page).locator('button.ib-wall-tile').first()).toBeVisible({ timeout: 30_000 });
    await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(chatPane(page).locator('[data-artifacts-bar]')).toContainText(`Artifacts${total}`);
    for (const name of ['landing.png', 'outline.md', LONG_NAME, 'editor.webm', 'layout.ts']) await expect(tile(page, name)).toHaveCount(1, { timeout: 30_000 });
    // The panel on the right is as it was.
    await expect(dock(page)).toBeVisible();
    if (m === studio) await shot(page, '03-artifacts');

    // Hundreds: the rest come as the end nears, each once; the grid draws only what is near the screen.
    const body = chatPane(page).locator('.ib-artbody').last();
    await expect.poll(async () => {
      await body.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      return tile(page, 'screen-001.png').count();
    }, { timeout: 60_000 }).toBe(1);
    await expect.poll(async () => view(page).locator('button.ib-wall-tile[aria-label^="screen-0"]').evaluateAll((els) => new Set(els.map((el) => el.getAttribute('aria-label'))).size === els.length)).toBe(true);
    await body.evaluate((el) => el.scrollTo({ top: 0 }));
    await expect(tile(page, LONG_NAME)).toHaveCount(1, { timeout: 10_000 });

    // A thread's file opens in that thread's tab, on the right; the artifacts stay on the left.
    await tile(page, LONG_NAME).click();
    await expect(dock(page).locator(`[role="tab"][data-key="file:${landing}"]`)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    await expect(view(page)).toBeVisible();
    if (m === studio) await shot(page, '04-open-on-right');

    // The chat's own file opens beside it in the panel.
    await tile(page, 'landing.png').click();
    await expect(dock(page).locator('[role="tab"][data-key="file:chat"]')).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    await expect(view(page)).toBeVisible();
    if (m === studio) await shot(page, '05-chat-file-on-right');

    // The button again: back to the chat.
    await button(page).click();
    await expect(view(page)).toHaveCount(0);
    await expect(chatPane(page).locator('[data-artifacts-bar]')).toHaveCount(0);
    await page.context().close();
  }
});

test('a computer: a coordinator with no artifacts has no button; a small window keeps the grid inside the chat', async ({ browser }) => {
  test.skip(todayOnly);
  test.setTimeout(120_000);
  const empty = await openOn(browser, studio, quiet);
  await expect(chatPane(empty, quiet).locator('.ib-phead')).toBeVisible();
  await empty.waitForTimeout(2_000);
  await expect(button(empty, quiet)).toHaveCount(0);
  await empty.context().close();

  const small = await openOn(browser, studio, chat, 1100);
  await expect(button(small)).toBeVisible({ timeout: 30_000 });
  await button(small).click();
  await expect(view(small).locator('button.ib-wall-tile').first()).toBeVisible({ timeout: 30_000 });
  const grid = (await view(small).boundingBox())!;
  const pane = (await chatPane(small).boundingBox())!;
  expect(grid.x + grid.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
  await shot(small, '06-small-window');
  await small.context().close();
});
