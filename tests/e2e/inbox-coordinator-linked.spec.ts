/**
 * A coordinator on a linked computer (mark `coordinators`; docs/agent-guides/inbox-coordinator.md, "The switch is per
 * computer; its coordinators show on every linked computer"), in a real browser against two compiled Inboxes on
 * loopback, linked both ways through the real CLI pairing. Studio is the window's computer; Laptop is the linked one,
 * where an agent's chat is made a coordinator holding two other agents' threads. The `coordinator` switch is on on
 * both. Agents speak through each Inbox's own MCP route. Only microphone readiness is stubbed.
 *
 *  1. Before: Laptop's chat and its workers are ordinary rows in Studio's plain list.
 *  2. Made a coordinator on Laptop: Studio's window shows its sidebar entry, its workers leave the list, and its chat
 *     stays an ordinary row there: nothing above the list, no count or badge, the place its latest message gives it.
 *     The coordinator writes: its row goes to the top, unread, on a desktop and a phone, as any thread's.
 *  3. From Studio's window, in Laptop's chat: the chat box puts the mic and Send on the right, and a reply sent
 *     there lands in Laptop's thread; Change Tot in its sidebar entry's "…" picks its Tot, kept on Laptop's record;
 *     Rename coordinator… in its chat's "…" names it on Laptop, shown in Studio's sidebar, header and reply box at once.
 *  4. Ended on Laptop: the workers are rows again by themselves (the change reaches it with no reload).
 *
 *  5. Laptop’s phone follows Tot changes in both directions and sends a reply to Studio.
 *
 *  6. Both directions at once, desktop and phone: only agents with personal work remain in the sidebar. Check
 *     alignment, folds, waiting count, an open agent filter, New message, releasing and stopping.
 *
 * Pictures: whole-window shots at 1440×900, light and dark, in PLANNOTATOR_COORDINATOR_LINKED_SHOTS or
 * .local/test-results/coordinator-linked/. Made-up projects and people only. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { coordinatorTyping } from './coordinator-typing';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_BRIDGE_POLL_PATH, inboxBlockedField } from '../../packages/shared/inbox/connection';
import { markTourDecided } from '../helpers/tour-decided';

import { backToCoordinator } from './coordinator-back';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_LINKED_SHOTS ?? join(repo, '.local/test-results/coordinator-linked'));
const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-laptop-release';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
let folder = '';
let chat = '';
let workers: string[] = [];
let other = '';
let coordinator = '';

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-coordinator-linked-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Never a real tailscale: one that only fails.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxVoice: { on: true } }));
  markTourDecided(dataDir);
  const forge = join(root, 'forge.json');
  writeFileSync(forge, JSON.stringify({ 'backnotprop/plannotator#42': { state: 'merged', base: 'main' } }));
  return {
    name,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_FORGE_STATES: forge,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator',
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`,
      PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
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

/** An agent on Laptop writes a new thread (its `send_message`). */
async function say(session: string, subject: string, body: string, replyTo?: string, machine = laptop, path = folder, attachments?: string[]): Promise<string> {
  const res = await fetch(`${base(machine)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: path, agent_host: 'claude-code', agent_session: session, ...(replyTo ? { reply_to: replyTo } : { subject }), body, ...(attachments ? { attachments } : {}) } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
}

/** A press on the owning machine (its Origin and page session). */
async function pressOn(path: string, body: Record<string, unknown>, machine = laptop): Promise<Record<string, any>> {
  const { serverSession } = await read<{ serverSession: string }>(machine, '/api/inbox/health');
  const res = await fetch(`${base(machine)}${path}`, { method: 'POST', headers: { Origin: base(machine), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Record<string, any>;
}

const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));
/** A whole-window shot, light and dark. */
async function shot(name: string): Promise<void> {
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await settled(page);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const row = (thread: string) => page.locator(`.ib-lbody [data-thread-id="${thread}"]`);
/** The list's threads as drawn, top to bottom. */
const drawn = (on: Page) => on.locator('.ib-lbody [data-thread-id]').evaluateAll((rows) => rows.map((el) => (el as HTMLElement).dataset.threadId));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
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
  expect(linked.out).toContain('both ways');
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  await readyVoice(page);
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("1. Before: Laptop's chat and its workers are ordinary rows in Studio's list", async () => {
  // A genuinely empty list takes its first linked row without a reload or a press of Show.
  await page.goto(studio.url);
  await expect(page.locator('[data-inbox-empty]:not([aria-busy])')).toBeVisible();
  chat = await say(CHAT_SESSION, 'Release week', 'Two threads are moving: the changelog and the signing fix. Alice Moreno reviews the changelog.');
  await expect(row(chat)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-inbox-notice]')).toHaveCount(0);

  workers = [
    await say('ses-laptop-changelog', 'Harbor changelog', 'The changelog for 4.2 is drafted; three entries wait on Bob Tully.'),
    await say('ses-laptop-signing', 'Signing fix', 'The signing fix is on a branch; the notarization step still fails on the CI runner.'),
  ];
  other = await say('ses-laptop-docs', 'Docs search', 'The docs search index is half the size now.');
  const notice = page.locator('[data-inbox-notice]');
  await expect(notice).toContainText(/^3 new threads/, { timeout: 30_000 });
  await notice.click();
  for (const thread of [chat, ...workers, other]) await expect(row(thread)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-co-inbox]')).toHaveCount(0);
  await shot('01-before-laptop-rows-in-studio');
});

test("2. Made a coordinator on Laptop: its workers leave Studio's list, and its chat stays an ordinary row, placed by its latest message", async () => {
  coordinator = (await pressOn('/api/inbox/coordinators', { thread_id: chat, name: 'Release week' })).coordinator.id;
  for (const thread of workers) {
    const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, verb: 'adopt', thread }) });
    expect(res.status, await res.clone().text()).toBe(200);
  }
  // Studio's own read names it as Laptop's.
  await expect
    .poll(async () => {
      const res = await fetch(`${base(studio)}/api/inbox/coordinators?machines=1`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
      return ((await res.json()) as { coordinators: { id: string; machine?: string; managed: unknown[] }[] }).coordinators.map((c) => [c.id, c.machine ?? null, c.managed.length]);
    }, { timeout: 20_000 })
    .toEqual([[coordinator, laptop.id, 2]]);
  // The open window follows with no reload: its sidebar entry, its workers gone from the list, its chat still a row.
  await expect(page.locator('[data-coordinator-nav]')).toContainText('Release week', { timeout: 20_000 });
  for (const thread of workers) await expect(row(thread)).toHaveCount(0, { timeout: 20_000 });
  await shot('02-after-laptop-coordinator-a-row-in-studio');
  // Below the thread that wrote after it, as any thread: being a coordinator moves nothing.
  await expect.poll(() => drawn(page)).toEqual([other, chat]);
  // Nothing above the first row but the list's own heading.
  await expect(page.locator('.ib-lbody')).not.toContainText(/\d threads|needs? you/);

  // The person read both; then the coordinator writes: its row goes to the top, unread.
  // Return in the same window. Reloading here races the reply against the first linked list read,
  // which adopts everything. A settled list holds new agent activity behind Show.
  for (const thread of [chat, other]) {
    await row(thread).click();
    await expect(page.locator(`section.ib-pane[data-thread-id="${thread}"]`).first()).toBeVisible();
    await page.goBack();
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toEqual([other, chat]);
  }
  await say(CHAT_SESSION, '', 'The signing fix passed. Alice Moreno still has the changelog.', chat);
  const notice = page.locator('[data-inbox-notice]');
  await expect(notice).toContainText('Release week', { timeout: 20_000 });
  expect(await drawn(page)).toEqual([other, chat]);
  await notice.click();
  await expect.poll(() => drawn(page), { timeout: 20_000 }).toEqual([chat, other]);
  await expect(row(chat)).toHaveClass(/\bib-u\b/);
  await expect(row(other)).not.toHaveClass(/\bib-u\b/);
  await shot('02b-the-coordinator-wrote');

  const phone = await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light' });
  try {
    const small = await phone.newPage();
    await small.goto(studio.url);
    await expect.poll(async () => (await drawn(small))[0], { timeout: 30_000 }).toBe(chat);
    await expect(small.locator(`.ib-lbody [data-thread-id="${chat}"]`)).toHaveClass(/\bib-u\b/);
    await settled(small);
    await small.screenshot({ path: join(shots, '02c-phone.png') });
    await small.locator(`.ib-lbody [data-thread-id="${chat}"]`).tap();
    await expect(small).toHaveURL(new RegExp(chat));
  } finally {
    await phone.close();
  }

  // Laptop's asks show in Studio's window as in Laptop's own, and the goal under the mouse changes alone.
  await pressOn(`/api/inbox/messages/${chat}/reply`, { idempotency_key: 'linked-ask', words: 'Finish the changelog first.' });
  const inChat = (await (await fetch(`${base(laptop)}/api/inbox/threads/${chat}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as { thread: { messages: { id: string; author: { kind: string } }[] } };
  const from = inChat.thread.messages.find((m) => m.author.kind === 'person')!.id;
  const asked = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, verb: 'ask', key: 'changelog', from, name: 'Finish the changelog first', state: 'in-progress', threads: [workers[0]] }) });
  expect(asked.status, await asked.clone().text()).toBe(200);
  // In a tab of its own, so the list above stays as it is.
  const linked = await context.newPage();
  await linked.goto(`${studio.url}#thread=${chat}`);
  const list = linked.locator('[data-coordinator-list]').first();
  await expect(list.locator('[data-co-ask="changelog"]')).toBeVisible({ timeout: 30_000 });
  await list.locator('[data-co-ask="changelog"]').hover({ position: { x: 40, y: 16 } });
  for (const worker of workers.slice(0, 2)) {
    await expect(list.locator(`[data-co-row="${worker}"]`)).toHaveCSS('opacity', '1');
    await expect(list.locator(`[data-co-row="${worker}"]`)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  await linked.screenshot({ path: join(shots, '02b-laptop-asks-linked-in-studio.png') });
  // Its details, written by Laptop's coordinator through the real CLI: Studio's list says only that it has them, and on
  // hover its window reads them from Laptop. Above or below the row, and long ones scroll under the pointer.
  const details = ['Wants: "finish the changelog first", before the announcement.', 'Decided: one line per merged pull request, no internal names.', ...Array.from({ length: 60 }, (_, i) => `Left ${i + 1}: check the entry for pull request ${i + 101}.`)].join('\n');
  const noted = cli(laptop, 'coordinator', 'ask', 'changelog', '--details', details, '--session', CHAT_SESSION);
  expect(noted.status, noted.err).toBe(0);
  expect(cli(laptop, 'coordinator', 'asks', 'changelog', '--session', CHAT_SESSION).out).toContain('Left 60: check the entry for pull request 160.');
  const merged = async () => (await fetch(`${base(studio)}/api/inbox/coordinators?machines=1`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).text();
  await expect.poll(merged, { timeout: 20_000 }).toContain('details_at');
  expect(await merged()).not.toContain('internal names');
  const row1 = list.locator('[data-co-ask="changelog"]');
  await expect(row1).toHaveAccessibleDescription(/^Wants: "finish the changelog first".*Left 60: check the entry for pull request 160\.$/s, { timeout: 20_000 });
  await linked.mouse.move(1, 1);
  await row1.hover({ position: { x: 40, y: 16 } });
  const tip = linked.locator('[data-co-asktip]');
  await expect(tip).toContainText('Decided: one line per merged pull request');
  await settled(linked);
  await linked.screenshot({ path: join(shots, '02f-ask-details-in-studio.png') });
  const [tipBox, rowBox] = [(await tip.boundingBox())!, (await row1.boundingBox())!];
  // Over or under the row as any tooltip, never on it nor past the window's edge.
  expect(tipBox.y + tipBox.height <= rowBox.y || tipBox.y >= rowBox.y + rowBox.height).toBe(true);
  expect(tipBox.y).toBeGreaterThanOrEqual(0);
  expect(tipBox.y + tipBox.height).toBeLessThanOrEqual(linked.viewportSize()!.height);
  expect(tipBox.height).toBeLessThanOrEqual(541);
  await linked.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + 40, { steps: 12 });
  await linked.mouse.wheel(0, 4000);
  await expect(tip.getByText('Left 60:')).toBeVisible();
  await expect.poll(() => tip.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  await linked.screenshot({ path: join(shots, '02g-ask-details-scrolled.png') });
  await linked.mouse.move(1, 1);
  await expect(tip).toHaveCount(0);
  // A question that got logged as an ask comes off the list with `ask --remove`, run by Laptop's coordinator through the
  // real CLI: Studio's window and Laptop's own drop that row by themselves (no reload); the real work stays.
  await pressOn(`/api/inbox/messages/${chat}/reply`, { idempotency_key: 'linked-question', words: 'How many agents run on Laptop right now?' });
  const later = (await (await fetch(`${base(laptop)}/api/inbox/threads/${chat}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as { thread: { messages: { id: string; author: { kind: string } }[] } };
  const question = later.thread.messages.filter((m) => m.author.kind === 'person').at(-1)!.id;
  const logged = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, verb: 'ask', key: 'count', from: question, name: 'How many agents run right now', state: 'complete' }) });
  expect(logged.status, await logged.clone().text()).toBe(200);
  const own = await context.newPage();
  await own.goto(`${laptop.url}#thread=${chat}`);
  const ownList = own.locator('[data-coordinator-list]').first();
  for (const where of [list, ownList]) await expect(where.locator('[data-co-ask="count"]')).toBeVisible({ timeout: 30_000 });
  await linked.mouse.move(1, 1);
  await linked.screenshot({ path: join(shots, '02c-question-logged-as-ask-in-studio.png') });
  // Answered in Laptop's chat: in Studio's window its row leads to the answer and back to where it was asked.
  await say(CHAT_SESSION, '', 'Two agents run on Laptop right now.', question);
  const counted = list.locator('li', { has: linked.locator('[data-co-ask="count"]') });
  await counted.hover();
  await counted.getByRole('button', { name: /^The answer:/ }).click({ timeout: 30_000 });
  await expect(linked.locator('[data-message-id]', { hasText: 'Two agents run on Laptop' }).last()).toBeInViewport();
  await counted.hover();
  await counted.getByRole('button', { name: /^Where you asked:/ }).click();
  await expect(linked.locator(`[data-message-id="${question}"]`)).toBeInViewport();
  await linked.mouse.move(1, 1);
  const removed = cli(laptop, 'coordinator', 'ask', 'count', '--remove', '--session', CHAT_SESSION);
  expect(removed.status, removed.err).toBe(0);
  expect(removed.out).toContain('Removed count');
  for (const where of [list, ownList]) {
    await expect(where.locator('[data-co-ask="count"]')).toHaveCount(0, { timeout: 20_000 });
    await expect(where.locator('[data-co-ask="changelog"]')).toBeVisible();
  }
  await linked.screenshot({ path: join(shots, '02d-question-removed-in-studio.png') });
  await own.screenshot({ path: join(shots, '02e-question-removed-in-laptop.png') });
  await own.close();
  await linked.close();
});

// The field mounts at navigation, so provide voice status before entering the chat.
const readyVoice = (on: Page) => on.route('**/voice/status*', (route) => route.fulfill({ json: { state: 'ready', plan: null } }));

/** Use the other computer's coordinator from the window, then check what the owner received. */
async function sendFromLinkedChat(pane: Locator, owner: Machine, threadId: string, words: string, phone: boolean) {
  const press = (button: Locator) => (phone ? button.tap() : button.click());
  const box = pane.locator('.ib-rbox');
  const field = box.getByRole('textbox');
  const mic = box.locator('[data-voice-mic]');
  const send = box.getByRole('button', { name: 'Send', exact: true });
  await expect(field).not.toBeFocused();
  await press(field);
  await expect(field).toBeFocused();
  await expect(mic).toBeVisible();
  // Closed, the box is one row. Words open it, the field over Add and the mic, which stay where they were.
  // The phone's hidden sidebar can keep paused Tot animations. Only the field needs to be still.
  await expect.poll(() => box.evaluate(el => el.getAnimations({ subtree: true }).some(
    a => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity,
  ))).toBe(false);
  const empty = (await box.boundingBox())!;
  const before = (await mic.boundingBox())!;
  const closed = (await field.boundingBox())!;
  expect(Math.abs(closed.y + closed.height / 2 - before.y - before.height / 2)).toBeLessThan(2);
  await field.fill('Y');
  await expect(send).toBeEnabled();
  const add = (await box.locator('[data-reply-plus]').boundingBox())!;
  const input = (await field.boundingBox())!;
  const dictate = (await mic.boundingBox())!;
  const arrow = (await send.boundingBox())!;
  expect((await box.boundingBox())!.height).toBeGreaterThan(empty.height);
  expect(dictate.x).toBeCloseTo(before.x, 0);
  expect(dictate.y).toBeCloseTo(before.y, 0);
  expect(add.y).toBeGreaterThanOrEqual(input.y + input.height - 1);
  expect(Math.abs(add.y + add.height / 2 - dictate.y - dictate.height / 2)).toBeLessThan(2);
  expect(dictate.x).toBeGreaterThan(empty.x + empty.width / 2);
  expect(arrow.x).toBeGreaterThanOrEqual(dictate.x + dictate.width);
  expect(arrow.x + arrow.width).toBeLessThanOrEqual(empty.x + empty.width);
  await field.fill(words);
  await expect(pane.locator('.ib-pfoot').getByRole('button', { name: /Discard/ })).toHaveCount(0);
  await press(send);
  await expect(field).toBeVisible();
  await expect(field).toHaveValue('');
  await expect.poll(async () => (await box.boundingBox())?.height).toBe(empty.height);
  await expect.poll(async () => {
    const { thread } = await read<{ thread: { messages: { author: { kind: string }; body: string }[] } }>(owner, `/api/inbox/threads/${threadId}`);
    const last = thread.messages.at(-1)!;
    return [last.author.kind, last.body];
  }, { timeout: 20_000 }).toEqual(['person', words]);
}

test("3. From Studio's window, Laptop's chat sends from the right, and its Tot is picked on Laptop's record", async () => {
  await page.locator(`[data-coordinator-nav="${coordinator}"]`).click();
  const chatPane = page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);
  await expect(chatPane.locator('[data-co-head]')).toBeVisible({ timeout: 20_000 });
  const remoteReply = chatPane.locator('article[data-author="agent"]').first();
  await expect(remoteReply).toHaveAccessibleName(/Release week/);
  await expect(remoteReply.locator('.ib-fl-nm, .ib-mk')).toHaveCount(0);
  await sendFromLinkedChat(chatPane, laptop, chat, 'Ship the changelog once Bob Tully signs off.', false);
  // Its Tot, from Studio's window, kept on Laptop's record.
  const more = page.locator(`[data-coordinator-more="${coordinator}"]`);
  await page.locator(`[data-coordinator-nav="${coordinator}"]`).hover();
  await more.click();
  await page.getByRole('menuitem', { name: 'Change Tot' }).click();
  const picker = page.locator(`[data-tot-picker="${coordinator}"]`);
  await expect(picker.locator('[data-tot]')).toHaveCount(35);
  await expect(picker.getByRole('radio', { checked: true })).toHaveAttribute('data-tot', 'claude-code');
  await picker.locator('[data-tot="codex"]').click();
  await expect(picker).toHaveCount(0);
  await expect(page.locator(`[data-coordinator-nav="${coordinator}"] .ib-co-face`)).toHaveAttribute('data-co-tot', 'codex');
  const kept = async () => {
    const res = await fetch(`${base(laptop)}/api/inbox/coordinators`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    return ((await res.json()) as { coordinators: { id: string; tot?: string }[] }).coordinators.find((c) => c.id === coordinator)?.tot;
  };
  await expect.poll(kept, { timeout: 20_000 }).toBe('codex');
  // Its agent's icons, from the same picker, though Laptop's list carries no agent for this chat: both saves go to
  // Laptop, and the icon shows in Studio's sidebar and header and in Laptop's own window, after a reload too.
  // An emoji from Studio's window is kept on Laptop's record too.
  await page.locator(`[data-coordinator-nav="${coordinator}"]`).hover();
  await more.click();
  await page.getByRole('menuitem', { name: 'Change Tot' }).click();
  await picker.getByRole('radio', { name: 'Emoji' }).click();
  await page.getByRole('combobox', { name: 'Search emoji' }).fill('rocket');
  await page.getByRole('option', { name: 'rocket', exact: true }).click();
  await expect.poll(kept, { timeout: 20_000 }).toBe('🚀');
  await expect(page.locator(`[data-coordinator-nav="${coordinator}"] [data-co-emoji="🚀"]`)).toBeVisible();
  await page.locator(`[data-coordinator-nav="${coordinator}"]`).hover();
  await more.click();
  await page.getByRole('menuitem', { name: 'Change Tot' }).click();
  await expect(picker.locator('[data-tot-group="Icons"]')).toBeVisible();
  await expect(picker.locator('[data-face-choice="own"]')).toHaveCount(0);
  await picker.locator('[data-face-choice="glass-teal"]').click();
  await expect.poll(kept, { timeout: 20_000 }).toBe('agent');
  await expect.poll(async () => {
    const res = await fetch(`${base(laptop)}/api/inbox/agent-faces`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    const faces = ((await res.json()) as { faces: Record<string, { face: string; sessions: string[] }> }).faces;
    return Object.entries(faces).find(([key, entry]) => key === CHAT_SESSION || entry.sessions.includes(CHAT_SESSION))?.[1].face;
  }, { timeout: 20_000 }).toBe('glass-teal');
  const teal = (on: Page) => [
    on.locator(`[data-coordinator-nav="${coordinator}"] .ib-co-face [data-agent-face="glass-teal"]`),
    on.locator(`section.ib-pane[data-thread-id="${chat}"] [data-co-head] .ib-co-face [data-agent-face="glass-teal"]`),
  ];
  const own = await context.newPage();
  try {
    await own.goto(`${laptop.url}#thread=${chat}`);
    for (const reload of [false, true]) {
      if (reload) await Promise.all([page.reload(), own.reload()]);
      for (const face of [...teal(page), ...teal(own)]) await expect(face).toBeVisible({ timeout: 20_000 });
    }
  } finally {
    await own.close();
  }
  await page.locator(`[data-coordinator-nav="${coordinator}"]`).hover();
  await more.click();
  await page.getByRole('menuitem', { name: 'Change Tot' }).click();
  await picker.locator('[data-tot="codex"]').click();
  await expect.poll(kept, { timeout: 20_000 }).toBe('codex');
  // Renamed from Studio's window (its chat's "…"): the thread's rename goes to Laptop, and its new name shows here at once,
  // over the name it was made with; the reply box says it too.
  await chatPane.locator('[data-thread-more]').first().click();
  await page.getByRole('menuitem', { name: 'Rename coordinator…' }).click();
  const field = chatPane.getByRole('textbox', { name: 'Thread name' });
  await expect(field).toBeFocused();
  await field.fill('Harbor desk');
  await field.press('Enter');
  await expect(page.locator(`[data-coordinator-nav="${coordinator}"]`)).toContainText('Harbor desk', { timeout: 20_000 });
  await expect(chatPane.locator('[data-co-head]')).toContainText('Harbor desk');
  // Its messages too, though its agent is not running.
  await expect(chatPane.locator('article[data-author="agent"]').first()).toHaveAccessibleName(/^Harbor desk/);
  await expect
    .poll(async () => {
      const res = await fetch(`${base(laptop)}/api/inbox/coordinators`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
      return ((await res.json()) as { coordinators: { id: string; name: string | null }[] }).coordinators.find((c) => c.id === coordinator)?.name;
    }, { timeout: 20_000 })
    .toBe('Harbor desk');
  const message = chatPane.locator('.ib-rbox').getByRole('textbox');
  await expect(message).toHaveAttribute('placeholder', 'Message Harbor desk');
  await expect(message).not.toBeFocused();
  await message.click();
  await message.press('Escape');
  await expect(message).not.toBeFocused();
  await expect(message).toBeVisible();
  await shot('03-laptop-chat-from-studio-reply-and-tot');
  await backToCoordinator(page);
  await backToCoordinator(page, workers[0]);
  await page.reload();
  await expect(page.locator(`[data-coordinator-nav="${coordinator}"] .ib-co-face`)).toHaveAttribute('data-co-tot', 'codex', { timeout: 20_000 });
  // Its words in a worker's thread carry the Tot too.
  const told = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, verb: 'tell', thread: workers[0], text: 'Ask Bob Tully about the three entries today.' }) });
  expect(told.status, await told.clone().text()).toBe(200);
  await page.goto(`${studio.url}#thread=${workers[0]}`);
  const words = page.locator(`section.ib-pane[data-thread-id="${workers[0]}"] .ib-message`).filter({ hasText: 'Ask Bob Tully about the three entries today.' });
  await expect(words.locator('[data-co-tot="codex"] img')).toBeVisible({ timeout: 20_000 });
  await expect(words.locator('[data-mood]')).toHaveCount(0);
  await shot('03b-its-tot-on-its-words-in-a-thread');
  await say(CHAT_SESSION, '', ':::question\nPublish the changelog?\n\n- [ ] Yes\n- [ ] No\n:::', chat);
  await expect(page.locator(`[data-coordinator-nav="${coordinator}"] [data-mood]`)).toHaveAttribute('data-mood', 'ask', { timeout: 20_000 });
});

test("4. Ended on Laptop: the workers are rows again by themselves", async () => {
  await pressOn(`/api/inbox/coordinators/${coordinator}/end`, {});
  await expect(page.locator('[data-coordinator-nav]')).toHaveCount(0);
  for (const thread of [chat, ...workers, other]) await expect(row(thread)).toBeVisible({ timeout: 20_000 });
  await shot('04-ended-on-laptop-rows-back-in-studio');
  // Close the test question before the later sidebar test counts waiting agents.
  await pressOn(`/api/inbox/threads/${chat}/read`, {});
  expect(errors).toEqual([]);
});

test('5. On a phone the remote author stays accessible while Tot changes and replies reach both windows', async ({ browser }) => {
  const project = scratchProject(join(studio.root, 'src'), 'docs');
  const thread = await say('ses-studio-docs', 'Docs', 'The index is ready.', undefined, studio, project);
  const made = await pressOn('/api/inbox/coordinators', { thread_id: thread, name: 'Docs desk' }, studio);
  const phone = await browser.newPage({ viewport: { width: 360, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(studio.url);
    await readyVoice(phone);
    await phone.goto(`${laptop.url}#thread=${thread}`);
    const pane = phone.locator(`[data-co-chat][data-thread-id="${thread}"]`);
    await expect(pane.locator('[data-co-head]')).toHaveText('Docs desk');
    const reply = pane.locator('article.ib-message').filter({ hasText: 'The index is ready.' });
    await expect(reply).toHaveAccessibleName(/Docs desk/);
    await expect(reply.locator('.ib-fl-nm, .ib-mk')).toHaveCount(0);

    // The phone on Laptop and the open window on Studio follow the same record, in both directions.
    const head = pane.locator('[data-co-head] .ib-co-face');
    const owner = page.locator(`[data-coordinator-nav="${made.coordinator.id}"] .ib-co-face`);
    await expect(head).toHaveAttribute('data-co-tot', 'claude-code');
    await expect(owner).toHaveAttribute('data-co-tot', 'claude-code');
    await pane.locator('[data-thread-more]').tap();
    await phone.getByRole('menuitem', { name: 'Change Tot' }).tap();
    await phone.getByRole('radio', { name: 'Kiro' }).tap();
    await expect(head).toHaveAttribute('data-co-tot', 'kiro');
    await expect(owner).toHaveAttribute('data-co-tot', 'kiro', { timeout: 20_000 });
    await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/tot`, { tot: 'night-owl' }, studio);
    await expect(head).toHaveAttribute('data-co-tot', 'night-owl', { timeout: 20_000 });
    await sendFromLinkedChat(pane, studio, thread, 'Yes, please publish the index.', true);
    await say('ses-studio-docs', '', ':::question\nPublish the index?\n\n- [ ] Yes\n- [ ] No\n:::', thread, studio, project);
    for (const face of [head, owner]) await expect(face.locator('[data-mood]')).toHaveAttribute('data-mood', 'ask', { timeout: 20_000 });
  } finally {
    await phone.close();
    // The later sidebar test counts both coordinators and agents waiting on a question.
    await pressOn(`/api/inbox/threads/${thread}/read`, {}, studio);
    await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, studio);
  }
});

test('Back restores a Studio chat on Laptop too', async () => {
  const reverse = await context.newPage();
  try {
    const project = scratchProject(join(studio.root, 'src'), 'island');
    const id = await say('ses-studio-build', 'Build desk', 'The staging build passed.', undefined, studio, project);
    const made = await pressOn('/api/inbox/coordinators', { thread_id: id, name: 'Build desk' }, studio);
    await expect.poll(async () => {
      const response = await fetch(`${base(laptop)}/api/inbox/coordinators?machines=1`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
      return (await response.json()).coordinators.some((c: { machine?: string }) => c.machine === studio.id);
    }, { timeout: 30_000 }).toBe(true);
    await reverse.goto(laptop.url);
    await reverse.locator(`[data-coordinator-nav="${made.coordinator.id}"]`).click({ timeout: 20_000 });
    // And its icons from Laptop's window: kept on Studio's record.
    await reverse.locator(`[data-coordinator-nav="${made.coordinator.id}"]`).hover();
    await reverse.locator(`[data-coordinator-more="${made.coordinator.id}"]`).click();
    await reverse.getByRole('menuitem', { name: 'Change Tot' }).click();
    await reverse.locator(`[data-tot-picker="${made.coordinator.id}"] [data-face-choice="glass-pink"]`).click();
    await expect.poll(async () => ((await (await fetch(`${base(studio)}/api/inbox/coordinators`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as { coordinators: { id: string; tot?: string }[] }).coordinators.find((c) => c.id === made.coordinator.id)?.tot, { timeout: 20_000 }).toBe('agent');
    await expect(reverse.locator(`[data-coordinator-nav="${made.coordinator.id}"] .ib-co-face [data-agent-face="glass-pink"]`)).toBeVisible({ timeout: 20_000 });
    await backToCoordinator(reverse);
    await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, studio);
  } finally {
    await reverse.close();
  }
});

/** A live bridge session, so the sidebar and New message both have a real agent to list. */
async function poll(machine: Machine, project_path: string, session: string, blocked: boolean, signal: AbortSignal) {
  const { token } = JSON.parse(readFileSync(join(machine.dataDir, 'inbox', 'inbox.json'), 'utf8'));
  const body = JSON.stringify({ host: 'claude-code', session, project_path, busy: blocked, waitMs: 1000, ...inboxBlockedField(blocked ? 'permission' : null, Date.now()) });
  while (!signal.aborted) {
    const res = await fetch(`${base(machine)}${INBOX_BRIDGE_POLL_PATH}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body, signal,
    }).catch(() => null);
    if (!res?.ok) break;
    await res.text().catch(() => {});
  }
}

async function checkAlignment(on: Page) {
  const edges = await on.evaluate(() => {
    const left = (row: Element, selector: string) => row.querySelector(selector)!.getBoundingClientRect().left;
    const project = document.querySelector('[data-coordinator-nav]')!;
    const icon = left(project, '.ib-co-face');
    const name = left(project, '.ib-co-navname');
    return [...document.querySelectorAll('[data-sidebar-agent]')].map((row) => [
      left(row, '.am-btn .am') - icon, left(row, '.ib-name') - name,
    ]);
  });
  expect(edges.length).toBeGreaterThan(0);
  for (const [icon, name] of edges) {
    expect(Math.abs(icon)).toBeLessThan(1);
    expect(Math.abs(name)).toBeLessThan(1);
  }
}

test('Sidebar agents on both computers and phone follow adoption, release and stop without losing a personal thread', async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const desktop = await context.newPage();
  const small = await phone.newPage();
  const stop = new AbortController();
  const polls: Promise<void>[] = [];
  const views = [desktop, small];
  const agent = (on: Page, session: string) => on.locator(`[data-sidebar-agent="${session}"]`);
  const heading = (on: Page) => on.locator('[data-sidebar-section="agents"]');
  try {
    const teams = [];
    for (const m of [studio, laptop]) {
      const project = scratchProject(join(m.root, 'src'), m === studio ? 'orchard' : 'coast');
      const lead = `lead-${m.name}`, worker = `worker-${m.name}`, shared = `shared-${m.name}`;
      const post = (session: string, title: string) => say(session, title, title, undefined, m, project);
      const root = await post(lead, m === studio ? 'Website launch' : 'Desktop release');
      const task = await post(worker, m === studio ? 'Check redirects' : 'Test installer');
      const personal = await post(shared, m === studio ? 'Design review' : 'Docs updates');
      const second = await post(shared, m === studio ? 'Update links' : 'Check examples');
      polls.push(poll(m, project, worker, true, stop.signal), poll(m, project, shared, false, stop.signal));
      const id = (await pressOn('/api/inbox/coordinators', { thread_id: root }, m)).coordinator.id;
      const change = async (verb: 'adopt' | 'release', thread: string) => {
        const res = await fetch(`${base(m)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: lead }, verb, thread }) });
        expect(res.status, await res.text()).toBe(200);
      };
      teams.push({ m, worker, shared, id, task, personal, second, change });
    }
    await desktop.goto(studio.url);
    await small.goto(laptop.url);
    await small.locator('[data-sidebar="trigger"]').first().tap();
    for (const on of views) {
      await expect(heading(on)).toBeVisible();
      if (await heading(on).getAttribute('aria-expanded') === 'false') await heading(on).click();
      for (const team of teams) {
        await expect(agent(on, team.worker)).toBeVisible({ timeout: 30_000 });
        await expect(agent(on, team.shared)).toBeVisible();
      }
    }
    await desktop.locator('[data-tidy-menu]').click();
    await desktop.locator('[data-tidy-menu-popup] [data-agent-status-option]').click();
    await desktop.keyboard.press('Escape');
    await expect(heading(desktop).locator('.ib-n')).toContainText('2');
    const filtered = await context.newPage();
    await filtered.goto(`${studio.url}#agent=${teams[1].worker}`);
    const target = filtered.locator(`.ib-lbody [data-thread-id="${teams[1].task}"]`);
    await expect(target).toBeVisible();
    for (const team of teams) {
      await team.change('adopt', team.task);
      await team.change('adopt', team.second);
      for (const thread of [team.task, team.second]) await expect(desktop.locator(`.ib-lbody [data-thread-id="${thread}"]`)).toHaveCount(0);
      await expect(desktop.locator(`.ib-lbody [data-thread-id="${team.personal}"]`)).toBeVisible();
    }
    for (const on of views) {
      await expect(on.locator('[data-coordinator-nav]')).toHaveCount(2);
      for (const team of teams) await expect(agent(on, team.worker)).toHaveCount(0);
      await settled(on);
      await on.screenshot({ path: join(shots, on === desktop ? 'agents-desktop.png' : 'agents-phone.png') });
    }
    for (const on of views) {
      await checkAlignment(on);
      for (const team of teams) {
        await expect(agent(on, team.shared)).toBeVisible();
        const fold = on.locator(`[data-agents-fold="${team.m.id}"]`);
        await fold.click();
        await expect(fold.locator('.ib-n')).toHaveText('1');
        await checkAlignment(on);
        await fold.click();
      }
    }
    await expect(heading(desktop).locator('.ib-n')).toHaveCount(0);
    await expect(target).toBeVisible();
    await target.click();
    await expect(filtered.locator(`section.ib-pane[data-thread-id="${teams[1].task}"]`).first()).toBeVisible();
    await filtered.close();
    await desktop.locator('.ib-side [data-open-compose]').click();
    await desktop.locator('dialog[data-compose] [data-compose-to]').first().click();
    await expect(desktop.locator(`[data-compose-session="${teams[0].worker}"]`)).toBeVisible();
    for (const team of teams) {
      await team.change('release', team.task);
      for (const on of views) await expect(agent(on, team.worker)).toBeVisible();
      await team.change('adopt', team.task);
      for (const on of views) await expect(agent(on, team.worker)).toHaveCount(0);
      await pressOn(`/api/inbox/coordinators/${team.id}/end`, {}, team.m);
      for (const on of views) await expect(agent(on, team.worker)).toBeVisible();
    }
  } finally {
    stop.abort();
    await Promise.all(polls);
    await desktop.close();
    await phone.close();
  }
});

test('thread mentions across two Inboxes open a worker tab only from its own chat', async ({ browser }) => {
  test.setTimeout(120_000);
  const proof = join(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof'), 'thread-mentions');
  mkdirSync(proof, { recursive: true });
  for (const [owner, viewer] of [[laptop, studio], [studio, laptop]] as const) {
    const project = scratchProject(join(owner.root, 'src'), 'fleet');
    const send = (session: string, title: string, body: string, reply?: string) => say(session, title, body, reply, owner, project);
    const lead = 'fleet-lead';
    writeFileSync(join(project, 'estimate.md'), '# Estimate\n\nThree months of clusters.\n');
    const task = await send('fleet-costs', 'Compute Ops', 'The estimate covers the next three months. The sheet is `estimate.md`.');
    await send('fleet-costs', '', Array.from({ length: 32 }, (_, i) => `Cluster ${i + 1} is included in the estimate.`).join('\n\n'), task);
    const personal = await send('fleet-docs', 'Release notes', `The docs shipped. See ${task} for the cost breakdown.`);
    const root = await send(lead, 'Release desk', `I checked [the estimate](#thread=${task}&msg=${task}). The [release notes](#thread=${personal}) are ready.`);
    const made = await pressOn('/api/inbox/coordinators', { thread_id: root }, owner);
    const adopt = await fetch(`${base(owner)}/api/inbox/coordinator`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: lead }, verb: 'adopt', thread: task }),
    });
    expect(adopt.status, await adopt.text()).toBe(200);
    const phone = owner === studio;
    const on = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', deviceScaleFactor: 2 });
    try {
      const address = `${viewer.url}#thread=${root}`;
      await on.goto(address);
      const chat = on.locator(`[data-co-chat][data-thread-id="${root}"]`);
      const worker = chat.locator(`[data-tref-chip="${task}"]`);
      await expect(worker).toHaveAttribute('data-tref-state', /^(?!looking|unlisted).+$/, { timeout: 30_000 });
      const capture = async (name: string, pane: typeof chat) => {
        if (phone) return;
        await on.mouse.move(1, 1);
        for (const colorScheme of ['light', 'dark'] as const) {
          await on.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          await on.waitForTimeout(300);
          await pane.locator('article.ib-message').first().screenshot({ path: join(proof, `${name}-${colorScheme}.png`), animations: 'disabled' });
        }
      };
      await capture('chat', chat);
      if (!phone) {
        const [tab] = await Promise.all([on.context().waitForEvent('page'), worker.click({ modifiers: ['ControlOrMeta'] })]);
        await expect(tab).toHaveURL(new RegExp(`#thread=${task}`));
        await tab.close();
        await expect(on.locator('.ib-co-worker:visible')).toHaveCount(0);
      }
      const before = await on.evaluate(() => history.length);
      if (phone) await worker.tap();
      else await worker.click();
      const dock = on.locator('.ib-co-dock');
      await expect(dock.locator(`[role="tab"][data-key="${task}"]`)).toHaveAttribute('aria-selected', 'true');
      await expect(dock.locator(`[data-message-id="${task}"]`)).toBeInViewport();
      // A file its message names, held on the other computer: its own tab in the dock, the window still on the chat.
      await dock.locator(`[data-message-article="${task}"] [data-file-ref="estimate.md"]`).click();
      await expect(dock.locator(`[role="tab"][data-key="file:${task}"]`)).toHaveAttribute('aria-selected', 'true');
      await expect(dock.locator('.ib-refview')).toContainText('Three months of clusters.', { timeout: 20_000 });
      await expect(on).toHaveURL(new RegExp(`#thread=${root}$`));
      // Behind the file the thread's tab is in the open-tabs menu on a phone, and on a computer when the strip has no room.
      if (!phone) {
        const tab = dock.locator(`[role="tab"][data-key="${task}"]`);
        if (await tab.isVisible()) await tab.click();
        else {
          await dock.locator('.ib-co-tabs [data-co-pick]').click();
          await on.locator(`[data-co-option="${task}"]`).click();
        }
      }
      if (phone) {
        expect((await dock.boundingBox())!.width).toBeGreaterThan(350);
        continue;
      }
      await expect(on).toHaveURL(address);
      expect(await on.evaluate(() => history.length)).toBe(before);
      await chat.locator(`[data-tref-chip="${personal}"]`).click();
      const ordinary = on.locator(`section.ib-pane[data-thread-id="${personal}"]`);
      const bare = ordinary.locator(`a[href="#thread=${task}"]`);
      await expect(bare).toContainText('Compute Ops');
      await capture('message', ordinary);
      await on.goBack();
      await expect(worker).toBeInViewport();
      await chat.locator(`[data-tref-chip="${personal}"]`).click();
      await bare.click();
      await expect(on).toHaveURL(new RegExp(`#thread=${task}`));
      await expect(on.locator(`section.ib-pane[data-thread-id="${task}"]:visible`)).toHaveCount(1);
    } finally {
      await on.close();
      await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner);
    }
  }
});

test('forty waiting workers leave room for a running personal agent and only visible threads count as new', async () => {
  test.setTimeout(120_000);
  const stop = new AbortController();
  const ordinary = 'ses-personal-live';
  const polling = poll(laptop, folder, ordinary, false, stop.signal);
  const lead = 'ses-large-release';
  const root = await say(lead, 'Large release', 'Keep the release on track.');
  const id = (await pressOn('/api/inbox/coordinators', { thread_id: root })).coordinator.id;
  const held = new Set<string>();
  const change = async (verb: 'adopt' | 'release', thread: string) => {
    const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: lead }, verb, thread }),
    });
    expect(res.status, await res.text()).toBe(200);
  };
  const views = [await context.newPage(), await context.newPage()];
  try {
    for (let i = 0; i < 41; i++) {
      const task = await say(`ses-check-${i}`, `Check ${i}`, ':::question\nShip this change?\n\n- [ ] Yes\n- [ ] No\n:::');
      await change('adopt', task);
      held.add(task);
    }
    const released = [...held][0]!;
    for (const [i, m] of [laptop, studio].entries()) {
      const on = views[i]!;
      await on.addInitScript(() => {
        Object.defineProperty(navigator, 'setAppBadge', { value: async (n: number) => { document.documentElement.dataset.badge = String(n); } });
      });
      await on.goto(m.url);
      await expect(on.locator(`[data-coordinator-nav="${id}"]`)).toBeVisible({ timeout: 30_000 });
      const heading = on.locator('[data-sidebar-section="agents"]');
      await expect(heading).toBeVisible();
      if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
      await expect(on.locator(`[data-sidebar-agent="${ordinary}"]`)).toBeVisible({ timeout: 20_000 });
      await expect(on.locator('[data-sidebar-agent^="ses-check-"]')).toHaveCount(0);
      await expect(on.locator(`.ib-lbody [data-thread-id="${released}"]`)).toHaveCount(0);
    }
    type Row = { thread_id: string; unseen: number; resolved_at: string | null; back_from_archive?: boolean };
    const checkCounts = async () => {
      for (const [i, m] of [laptop, studio].entries()) {
        const model = await read<{ sections: { threads: Row[] }[] }>(m, '/api/inbox/threads?machines=1&archived=exclude&snoozed=exclude');
        const rows = model.sections.flatMap((section) => section.threads);
        const count = new Set(rows.filter((r) => !held.has(r.thread_id) && r.unseen && (!r.resolved_at || r.back_from_archive)).map((r) => r.thread_id)).size;
        await expect(views[i]!).toHaveTitle(`(${count}) Plannotator Inbox`);
        await expect(views[i]!.locator('html')).toHaveAttribute('data-badge', String(count));
      }
    };
    await checkCounts();
    await change('release', released);
    held.delete(released);
    for (const on of views) await expect(on.locator(`.ib-lbody [data-thread-id="${released}"]`)).toBeVisible({ timeout: 20_000 });
    await checkCounts();
  } finally {
    stop.abort();
    await polling;
    for (const on of views) await on.close();
    await pressOn(`/api/inbox/coordinators/${id}/end`, {});
  }
});

// One conversation in each direction. The thread's routing address on every plain Send
// must not turn five messages in a row into five quotes of the same agent.
for (const phone of [false, true]) {
  test('coordinator reply previews on the other computer point to the right two of five messages ' + (phone ? 'on phone' : 'on desktop'), async ({ browser }) => {
    const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
    const session = 'ses-release-' + owner.name;
    const project = scratchProject(join(owner.root, 'src'), 'harbor-release');
    const write = (body: string, to?: string) => say(session, 'Release desk', body, to, owner, project);
    const thread = await write('The release candidate is ready.');
    const made = await pressOn('/api/inbox/coordinators', { thread_id: thread, name: 'Release desk' }, owner);
    const view = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1360, height: 850 },
      isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, reducedMotion: 'reduce',
    });
    try {
      const words = ['Is the Mac build signed?', 'Move the demo to Friday.', 'Did the import fix make it in?', 'Leave the pricing page alone.', 'Send me the notes when ready.'];
      for (const [i, text] of words.entries()) {
        await pressOn(`/api/inbox/messages/${thread}/reply`, { words: text, idempotency_key: `release-${i}` }, owner);
      }
      const res = await fetch(`${base(owner)}/api/inbox/threads/${thread}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
      const originals = (await res.json()).thread.messages as { id: string; body: string }[];
      const ids = words.map(text => originals.find(m => m.body.startsWith(text))!.id);
      await write('Yes. Apple signed it this morning.', ids[0]);
      await write('It’s in the build. I tested it with the sample file.', ids[2]);
      await view.goto(`${reader.url}#thread=${thread}`);
      const pane = view.locator(`[data-co-chat][data-thread-id="${thread}"]`);
      const quotes = pane.locator('[data-sent-quote]');
      await expect(pane.getByText('It’s in the build.', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
      await expect(quotes).toHaveText([words[0]!, words[2]!]);
      await expect(quotes.first()).toHaveAccessibleName(/your message.*Mac build/);
      expect(await pane.locator('.ib-pbody').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (phone) await quotes.last().tap();
      else await quotes.last().press('Enter');
      await expect(pane.locator(`[data-message-article="${ids[2]}"]`)).toBeFocused();
      // Put the reply far enough below its original to need Back.
      for (let i = 0; i < 32; i++) await write(`Check ${i + 1} passed.`, thread);
      await write('The signed build is now live.', ids[0]);
      // An agent's article: the message it answers carries its first words too, on the link down to it.
      const last = pane.locator('[data-message-article][data-author="agent"]').filter({ hasText: 'The signed build is now live.' });
      const link = last.locator('[data-sent-quote]');
      await link.scrollIntoViewIfNeeded({ timeout: 30_000 });
      await link.click();
      await expect(pane.locator(`[data-message-article="${ids[0]}"]`)).toBeFocused();
      await pane.getByRole('button', { name: 'Back to where you were' }).click({ timeout: 8_000 });
      await expect(link).toBeInViewport();
      await expect(link).toBeFocused();
      // The other way round: the message links down to its replies, the newest on the line.
      const original = pane.locator(`[data-message-article="${ids[0]}"]`);
      const down = original.locator('[data-reply-link]');
      await expect(down).toHaveCount(1);
      await expect(down).toHaveText(/The signed build is now live\./);
      await expect(original.getByRole('button', { name: 'Show 1 more reply' })).toBeVisible();
      await down.scrollIntoViewIfNeeded();
      if (phone) await down.tap();
      else await down.press('Enter');
      await expect(last).toBeFocused();
      await expect(last).toHaveClass(/ib-q-target/);
      await expect(last).toBeInViewport();
    } finally {
      await view.close();
      await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner);
    }
  });
}

for (const phone of [false, true]) {
  test('answers in a coordinator chat are always rows, one per question, never one text ' + (phone ? 'on a phone' : 'on a computer'), async ({ browser }) => {
    const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
    const project = scratchProject(join(owner.root, 'src'), 'pier-answers');
    const ask = (body: string, to?: string) => say('ses-pier-' + owner.name, 'Pier plan', body, to, owner, project);
    const question = (prompt: string) => `:::question-text\n${prompt}\n:::`;
    const thread = await ask(['Two things before I start.', question('When does the pier open?'), question('Who has the keys?')].join('\n\n'));
    const made = await pressOn('/api/inbox/coordinators', { thread_id: thread, name: 'Pier plan' }, owner);
    const messages = async () => (await read<{ thread: { messages: { id: string; questions?: { key: string; revision: number; kind: string; prompt: string; state: string }[] }[] } }>(owner, `/api/inbox/threads/${thread}`)).thread.messages;
    const pick = async (texts: string[]) => {
      const message = (await messages()).findLast(m => m.questions?.some(q => q.state === 'open'))!;
      await pressOn(`/api/inbox/messages/${message.id}/picks`, { questions: message.questions!.map((q, i) => (
        { key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [], text: texts[i] } })) }, owner);
    };
    const long = ['The pier opens on Monday at seven, once the harbor master has walked it with the crew and signed the sheet.',
      'The night guard has them. Ask at the gate before six, and leave a name, because the list changes every evening.'];
    const size = phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
    const view = await browser.newPage({ viewport: size, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: 'dark' });
    let release = () => {};
    try {
      await pick(long);
      if (!phone) {
        await view.goto(reader.url);
        await view.locator('[data-window-strip] .ib-sb-trigger').click();
      }
      await view.goto(`${reader.url}#thread=${thread}`);
      const pane = view.locator(`[data-co-chat][data-thread-id="${thread}"]`);
      const sent = pane.locator('article[data-author="person"]').last();
      const rows = sent.locator('[data-sent-row]:visible');
      const asRows = async () => {
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(0)).toContainText('When does the pier open? The pier opens on Monday');
        await expect(rows.nth(1)).toContainText('Who has the keys? The night guard has them');
      };
      const held = new Promise<void>(done => (release = done));
      await view.route(/\/reply(\?|$)/, async route => { await held; await route.continue(); });
      await pane.locator('[data-reply-send]').first().click();
      await expect(sent).toBeVisible();
      if (process.env.PN_SHOTS) await view.screenshot({ path: join(process.env.PN_SHOTS, `answers-sending-${phone ? 'phone' : 'computer'}.png`) });
      await asRows();
      release();
      await expect(pane.locator('[data-sending]')).toHaveCount(0);
      await asRows();
      await view.reload();
      await expect(sent).toBeVisible();
      if (process.env.PN_SHOTS) await view.screenshot({ path: join(process.env.PN_SHOTS, `answers-${phone ? 'phone' : 'computer'}.png`) });
      await asRows();
      await expect(sent.locator('.ib-co-person > summary')).toBeHidden();

      // Long words of the person's own fold. The answers under them do not.
      await ask([question('When does the pier open now?'), question('Who has the keys now?')].join('\n\n'), thread);
      await pick(long.map(text => text.replace('pier', 'new pier')));
      await view.reload();
      const words = Array.from({ length: 12 }, (_, i) => `Note ${i + 1} for the crew.`).join('\n\n');
      await pane.locator('.ib-rbox textarea').first().fill(words);
      await pane.locator('[data-reply-send]').first().click();
      await expect(sent).toContainText('Note 12');
      await expect(pane.locator('[data-sending]')).toHaveCount(0);
      await view.reload();
      await expect(sent.locator('.ib-co-person > summary')).toBeVisible();
      if (process.env.PN_SHOTS) await view.screenshot({ path: join(process.env.PN_SHOTS, `answers-words-${phone ? 'phone' : 'computer'}.png`) });
      await expect(sent.locator('.ib-co-person > summary')).not.toContainText('answer');
      await expect(sent.locator('.ib-co-excerpt')).not.toHaveAttribute('data-words', /night guard/);
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(1)).toContainText('Who has the keys now? The night guard');
      await sent.locator('.ib-co-person > summary').click();
      await expect(rows).toHaveCount(2);
    } finally {
      release();
      await view.close();
      await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner);
    }
  });
}

test('a linked coordinator shows the comments on a message together and opens the original from the reply arrow', async ({ browser }) => {
  const project = scratchProject(join(laptop.root, 'src'), 'berth-notes');
  const write = (body: string, to?: string) => say('ses-berth', 'Berth notes', body, to, laptop, project);
  const parts = ['Tide table', 'Crew list', 'Pilot schedule', 'Dock map', 'Arrival time', 'Vessel name'];
  const thread = await write(parts.join('\n\n'));
  const made = await pressOn('/api/inbox/coordinators', { thread_id: thread, name: 'Berth notes' });
  const view = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const ids = parts.map((_, i) => `berth-note-${i}`);
    for (const [i, originalText] of parts.entries()) {
      await pressOn(`/api/inbox/messages/${thread}/annotations`, { annotation: {
        id: ids[i], type: 'COMMENT', blockId: 'block-' + i, startOffset: 0, endOffset: originalText.length, originalText,
        text: i === 0 ? 'Which edition did you use?' : 'Check this with the port office.', createdA: Date.now(),
      } });
    }
    const { reply } = await pressOn(`/api/inbox/messages/${thread}/reply`, {
      words: '', feedback: '# Feedback on your messages\n\nNotes for the port office.', annotation_ids: ids, idempotency_key: 'berth-feedback',
    });
    await write('I have the list.', thread);
    await write('I used the December edition.', reply.id);
    await view.goto(`${studio.url}#thread=${thread}`);
    const pane = view.locator(`[data-co-chat][data-thread-id="${thread}"]`);
    const row = pane.locator(`[data-message-article="${reply.id}"]`);
    const summary = row.locator('.ib-co-person > summary');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('6 comments');
    await expect(summary).toHaveAccessibleName(/Which edition/);
    await expect(row.locator('[data-sent-row]').first()).toBeHidden();
    await pane.locator(`[data-sent-quote="${reply.id}"]`).tap();
    await expect(row.locator('[data-sent-row]').first()).toBeVisible();
    await expect(row.locator('[data-sent-row]').first()).toContainText('Tide table');
  } finally {
    await view.close();
    await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {});
  }
});

for (const phone of [false, true]) {
  test('goal tab follows its source across computers ' + (phone ? 'on phone' : 'beside chat'), async ({ browser }) => {
    const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
    const session = 'ses-goals-' + owner.name;
    const project = scratchProject(join(owner.root, 'src'), 'harbor-goals');
    const write = (body: string, to?: string) => say(session, 'Release notes', body, to, owner, project);
    const thread = await write('I have the first draft ready.');
    const made = await pressOn('/api/inbox/coordinators', { thread_id: thread, name: 'Release notes' }, owner);
    const view = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    });
    try {
      const words = 'Could you move the date next to the title and check the links?';
      await pressOn(`/api/inbox/messages/${thread}/reply`, { words, idempotency_key: 'notes-date' }, owner);
      const messages = async () => (await read<{ thread: { messages: { id: string; body: string }[] } }>(owner, `/api/inbox/threads/${thread}`)).thread.messages;
      const from = (await messages()).find(m => m.body.startsWith(words))!.id;
      await write('The build is green.', thread);
      const sample = await browser.newPage({ viewport: { width: 440, height: 108 } });
      for (const after of [false, true]) {
        await sample.setContent(`<style>body{font:16px system-ui;color:#222;padding:16px}strong{font-size:23px}time{display:${after ? 'inline' : 'block'};color:#666}</style>
          <strong>Release notes</strong> <time>December 15</time>`);
        await sample.screenshot({ path: join(project, after ? 'after.png' : 'before.png') });
      }
      await sample.close();
      await write('The date now appears beside the title.\n\n![Old](before.png)\n\n![New](after.png)', from);
      const proof = (await messages()).find(m => m.body.startsWith('The date now appears'))!.id;
      for (const [key, name] of [['date', 'Date beside the title'], ['links', 'Check the links']]) {
        const response = await fetch(`${base(owner)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ by: { host: 'claude-code', session }, verb: 'ask', key, from, name, state: key === 'date' ? 'complete' : 'open' }) });
        expect(response.status, await response.text()).toBe(200);
      }
      const worker = await say('ses-date-' + owner.name, 'Date layout', 'The date is in place.', undefined, owner, project);
      const adopted = cli(owner, 'coordinator', 'adopt', worker, '--session', session);
      expect(adopted.status, adopted.err).toBe(0);
      await pressOn(`/api/inbox/threads/${worker}/pulls`, { add: ['backnotprop/plannotator#42'] }, owner);
      await view.goto(`${reader.url}#thread=${thread}`);
      const chat = view.locator(`[data-co-chat][data-thread-id="${thread}"]`);
      if (phone) await chat.locator('[data-co-phone-toggle]').click({ timeout: 30_000 });
      await view.locator('[data-co-ask="date"]').click({ position: { x: 40, y: 16 }, timeout: 30_000 });
      const goal = view.locator('[data-goal="date"]');
      await expect(goal).toContainText(words);
      const strip = view.locator('.ib-co-tabs:visible');
      await expect(strip.locator('[role="tab"][data-key="goal:date"]')).toHaveAttribute('aria-selected', 'true');
      await expect(strip.locator('[data-worker-tools], [data-file-actions]')).toHaveCount(0);
      await view.screenshot({ path: join(shots, `uncurated-${owner.name}.png`) });
      writeFileSync(join(project, 'layout.html'), '<h1>Both layouts</h1>');
      await say('ses-date-' + owner.name, 'Date layout', 'Both layouts, to compare.', worker, owner, project, ['layout.html']);
      const layout = (await read<{ thread: { messages: { id: string; attachments?: unknown[] }[] } }>(owner, `/api/inbox/threads/${worker}`)).thread.messages.find(m => m.attachments?.length)!.id;
      const ask = (...flags: string[]) => {
        const done = cli(owner, 'coordinator', 'ask', 'date', ...flags, '--session', session);
        expect(done.status, done.err).toBe(0);
      };
      ask('--state', 'in-progress', '--now', 'Drawn both ways, and being built.', '--thread', worker);
      await expect(goal).toContainText('Drawn both ways, and being built.', { timeout: 30_000 });
      ask('--state', 'complete', '--result', 'The date and title share one line.', '--quote', 'move the date next to the title', '--show', `${proof}/1 Before, ${proof}/2 Now`,
        '--details', `You want the date next to the title. [${from}]\nBoth layouts were drawn, and one line reads best. [${proof}, ${layout}]`, '--link', `${layout}/1 Both layouts`);
      await expect(goal).toContainText('The date and title share one line.', { timeout: 30_000 });
      // The conversation is summed up and linked, never copied; nothing of how far it was. Their words are quoted, so the line saying them again is not.
      await expect(goal.locator('.ib-goal-talk .ib-goal-line')).toHaveText([/^Both layouts were drawn, and one line reads best\..*Release notes, .*Claude Code, /], { timeout: 30_000 });
      await expect(goal.getByRole('button', { name: 'Date layout' })).toContainText('Claude Code · ');
      for (const gone of ['msg_', 'The date now appears', 'being built', 'is on it', 'check the links']) await expect(goal).not.toContainText(gone);
      const shown = goal.locator('.ib-goal-media img');
      const width = () => shown.evaluate(i => (i as HTMLImageElement).naturalWidth);
      await expect(goal.getByRole('button', { name: 'Now', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(width).toBe(440);
      await goal.getByRole('button', { name: 'Before', exact: true }).click();
      await expect.poll(width).toBe(440);
      await shown.click();
      const picture = view.locator('[data-image-lightbox]');
      await expect(picture).toBeVisible();
      await view.keyboard.press('Escape');
      await expect(picture).toHaveCount(0);
      await expect(goal).toBeVisible();
      await expect(strip.locator('[data-key="goal:date"]')).toHaveAttribute('aria-selected', 'true');
      await expect(goal.getByRole('link', { name: /plannotator#42/ })).toHaveAttribute('href', 'https://github.com/backnotprop/plannotator/pull/42');
      await expect(goal).not.toContainText(/not known|unknown/i);
      // No sideways scroll, and on a phone nothing to press is smaller than a finger.
      expect(await goal.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      if (phone) for (const box of await goal.locator('button, a.ib-goal-link').evaluateAll(all => all.map(el => el.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(40);
      if (!phone) await expect(chat).toBeVisible();
      for (const colorScheme of ['light', 'dark'] as const) {
        await view.emulateMedia({ colorScheme });
        await view.screenshot({ path: join(shots, `goal-${phone ? 'phone' : 'desktop'}-${colorScheme}.png`) });
      }
      // Its page and its thread open here, from the computer they are on.
      const back = async () => {
        const tab = strip.locator('[role="tab"][data-key="goal:date"]');
        if (await tab.isVisible()) return tab.click();
        await strip.locator('[data-co-pick]').click();
        await view.locator('[data-co-option="goal:date"]').click();
      };
      await goal.getByRole('button', { name: 'Both layouts' }).click();
      const file = view.locator('.ib-co-dock iframe').first();
      await expect(file.contentFrame().getByRole('heading', { name: 'Both layouts' })).toBeVisible({ timeout: 30_000 });
      await back();
      await goal.getByRole('button', { name: 'Date layout' }).click();
      await expect(goal).toBeHidden();
      // Its files stay in the coordinator: the tab's Artifacts button and its ⋯ entry draw them there, from either computer.
      const grid = view.locator('.ib-co-worker:visible [data-artifacts-view]');
      const stays = async () => {
        await expect(grid).toContainText('layout.html');
        expect(decodeURIComponent(new URL(view.url()).hash)).toContain(`thread=${thread}`);
      };
      const tools = view.locator('.ib-co-tools-slot:visible');
      await tools.locator('[data-artifacts-button]').click();
      await stays();
      await view.screenshot({ path: join(shots, `worker-artifacts-${phone ? 'phone' : 'desktop'}.png`) });
      await tools.locator('[data-artifacts-button]').click();
      await expect(grid).toHaveCount(0);
      await tools.locator('[data-thread-more]').click();
      await view.getByRole('menuitem', { name: 'Artifacts, 1' }).click();
      await stays();
      await grid.locator('[data-artifact-kind="html"]').click();
      // The visible frame: the grid's own thumbnail stays mounted behind the file.
      await expect(view.locator('.ib-co-dock iframe:visible').first().contentFrame().getByRole('heading', { name: 'Both layouts' })).toBeVisible({ timeout: 30_000 });
      await back();
      // A message in a thread opens there, beside the chat; the person's own shows in the chat.
      await goal.locator(`[data-goal-from="${layout}"]`).click();
      await expect(view.locator(`.ib-co-dock [data-message-article="${layout}"]`)).toBeVisible({ timeout: 30_000 });
      await back();
      await goal.locator(`[data-goal-source="${from}"]`).click();
      await expect(chat.locator(`[data-message-article="${from}"]`)).toBeFocused();
      if (phone) await expect(goal).toBeHidden();
      else await expect(goal).toBeVisible();
    } catch (error) {
      await view.screenshot({ path: join(shots, `failure-${owner.name}.png`) }).catch(() => {});
      throw error;
    } finally {
      await view.close();
      await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner);
    }
  });
}

for (const phone of [false, true]) {
  test('Review keeps the source of a linked question ' + (phone ? 'reworded on phone' : 'passed up on desktop'), async ({ browser }) => {
    const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
    const session = 'ses-source-' + owner.name;
    const project = scratchProject(join(owner.root, 'src'), 'source');
    const chat = await say(session, 'Release desk', 'Preparing the release.', undefined, owner, project);
    await pressOn('/api/inbox/coordinators', { thread_id: chat, name: 'Release desk' }, owner);
    const name = 'Release notes in the download window';
    const worker = await say(session + '-notes', name, ':::question\nWhere should the date go?\n\n- [ ] Above\n- [ ] Below\n:::', undefined, owner, project);
    const adopt = cli(owner, 'coordinator', 'adopt', worker, '--session', session);
    expect(adopt.status, adopt.err).toBe(0);
    const context = 'In Downloads, release notes showed the date below the title. At 2:15 you wrote “Keep the date near the title.”';
    if (phone) {
      const record = await read<{thread: {messages: {questions: {key:string}[]}[]}}>(owner, '/api/inbox/threads/' + worker);
      const id = worker + '/' + record.thread.messages[0]!.questions[0]!.key;
      await say(session, '', context + '\n\n:::question\nWhere should the release date appear?\n\nFor: ' + id + '\n\n- [ ] Above\n- [ ] Below\n:::', chat, owner, project);
    } else {
      const pass = cli(owner, 'coordinator', 'pass-up', worker, '--why', context, '--session', session);
      expect(pass.status, pass.err).toBe(0);
    }
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1180 }, isMobile: phone, hasTouch: phone,
      colorScheme: phone ? 'light' : 'dark', reducedMotion: 'reduce' });
    try {
      await page.context().addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: reader.url }]);
      await page.goto(reader.url + '#thread=' + chat);
      const pane = page.locator('[data-co-chat]');
      // A passed-up card is its thread's own message (#5553, #5615): its head names the thread ("… in <thread>"), as in the thread.
      const from = pane.locator(phone ? 'fieldset .ib-review-thread' : '[data-co-passed-up] [data-open-head] .ib-fl-in bdi');
      await expect(from).toHaveText(name, { timeout: 15000 });
      await expect(from).toBeVisible();
      if (phone) await expect(from).toHaveAttribute('href', new RegExp('#thread=' + worker));
      await expect(pane).toContainText(context);
      await from.scrollIntoViewIfNeeded();
      await settled(page);
      await page.screenshot({path: join(shots, 'chat-source-' + reader.name + '.png')});
      await pane.locator('.ib-review-icon').click();
      const review = page.locator('.ib-review-window');
      const source = review.getByRole('link', { name, exact: true });
      await expect(source).toHaveAttribute('href', '#thread=' + worker + '&msg=' + worker);
      await expect(review).toContainText(context);
      await settled(page);
      await page.screenshot({path: join(shots, 'source-' + reader.name + '.png')});
      await source.click();
      await expect(page.locator('.ib-co-worker:visible')).toContainText('Where should the date go?');
      await page.locator('.ib-co-tabs').getByRole('button', { name: 'Review', exact: true }).click();
      await expect(source).toBeVisible();
    } finally { await page.close(); }
  });

  // A page too large to keep has no frame that loads.
  for (const large of [false, true]) {
    test('Review counts a page ' + (large ? 'too large to show ' : '') + 'as seen once it was on screen, on the other computer too ' + (phone ? 'on phone' : 'on desktop'), async ({ browser }) => {
      const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
      const session = 'ses-review-page-' + (large ? 'large-' : '') + owner.name;
      const project = scratchProject(join(owner.root, 'src'), large ? 'review-page-large' : 'review-page');
      for (const name of ['before', 'after']) writeFileSync(join(project, name + '.html'), `<!doctype html><title>Notes</title><h1>Release notes, ${name}</h1>${large ? `<!--${'x'.repeat(8_500_000)}-->` : ''}`);
      const root = await say(session, 'Coordinator of pages', 'The notes are a page now.', undefined, owner, project);
      const made = await pressOn('/api/inbox/coordinators', { thread_id: root, name: 'Coordinator of pages' }, owner);
      const finished = await say(session + '-notes', 'Notes as a page', 'Here is the page.', undefined, owner, project, ['before.html', 'after.html']);
      for (const args of [['adopt', finished], ['review', 'add', finished, '--why', 'You asked for a page.']]) {
        const done = cli(owner, 'coordinator', ...args, '--session', session);
        expect(done.status, done.err).toBe(0);
      }
      const seen = async () => (await read<{ items: { id: string; seen_at?: string | null }[] }>(owner, '/api/inbox/looks')).items.find(i => i.id === finished)?.seen_at;
      const view = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1180 }, isMobile: phone, hasTouch: phone });
      try {
        await view.goto(`${reader.url}#thread=${root}`);
        const toggle = view.locator('[data-co-chat] .ib-review-icon');
        await expect(toggle).toHaveAccessibleName('Review, 1', { timeout: 30000 });
        expect(await seen()).toBeNull();
        await toggle.click();
        const window = view.locator('.ib-review-window');
        await expect(large ? window.locator('[data-look-too-large]') : window.frameLocator('iframe').getByRole('heading', { name: 'Release notes, after' })).toBeVisible();
        await expect.poll(async () => !!(await seen())).toBe(true);
        await expect(window.locator('.ib-review-icon')).toHaveAccessibleName('Review');
      } finally { await view.close(); await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner); }
    });
  }

  test('Review flips to a linked coordinator’s work and replies to its owner ' + (phone ? 'on phone' : 'on desktop'), async ({ browser }) => {
    const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
    const session = 'ses-review-' + owner.name;
    const project = scratchProject(join(owner.root, 'src'), 'review');
    const sample = await browser.newPage({ viewport: { width: 740, height: 360 } });
    for (const title of ['Before', 'After', 'Finished', 'Old']) {
      await sample.setContent(`<style>body{font:24px system-ui;color:#252337;padding:40px;background:#f5f6fa}</style>
        <h1>Release notes</h1><p>${title} · December 15</p>`);
      await sample.screenshot({ path: join(project, title + '.png') });
    }
    await sample.setViewportSize({ width: 390, height: 844 });
    for (const day of ['Tuesday', 'Thursday']) {
      await sample.setContent(`<h1>Release on ${day}</h1>`);
      await sample.screenshot({ path: join(project, day + '.png') });
    }
    await sample.close();
    const write = (agent: string, name: string, body: string, replyTo?: string) => say(agent, name, body, replyTo, owner, project);
    const root = await write(session, 'Coordinator', 'The date is beside the heading.\n\n![Result](After.png)');
    await pressOn('/api/inbox/coordinators', { thread_id: root, name: 'Coordinator' }, owner);
    const worker = await write(session + '-date', 'Date beside the heading', 'The date moved.\n\n![Before](Old.png)\n\n![After](Before.png)');
    const finished = await write(session + '-notes', 'Release notes', 'Notes updated.\n\n![Before](Old.png)\n\n![After](Finished.png)');
    for (const id of [worker, finished]) {
      const adopted = cli(owner, 'coordinator', 'adopt', id, '--session', session);
      expect(adopted.status, adopted.err).toBe(0);
    }
    // A newly discovered result is not a request to review it.
    const raw = (await read<{ items: {id:string}[] }>(owner, '/api/inbox/looks')).items;
    expect(raw.some(item => item.id === finished)).toBe(true);
    const add = cli(owner, 'coordinator', 'review', 'add', worker, finished, '--why', 'The position changed after the drawing.', '--session', session);
    expect(add.status, add.err).toBe(0);
    const words = 'Keep the title on one line.';
    await pressOn(`/api/inbox/messages/${worker}/reply`, { words, idempotency_key: 'one-line' }, owner);
    await write(session + '-date', '', 'The title fits on one line.\n\n![Before](Before.png)\n\n![After](After.png)', worker);
    await write(session, '', [
      ':::question', 'Which day for release?', '',
      '- [ ] Tuesday — ![Tuesday](Tuesday.png) Early in the week.',
      '- [ ] Thursday — ![Thursday](Thursday.png) After testing.',
      '', 'Recommended: Thursday', ':::',
    ].join('\n'), root);
    // The next agent message releases the recommended question into Decide.
    await write(session, '', Array.from({ length: 6 }, () => 'I’ve updated the release preview.\n\n![Notes](Finished.png)').join('\n\n'), root);
    const view = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1180 },
      isMobile: phone, hasTouch: phone, colorScheme: phone ? 'light' : 'dark', reducedMotion: 'reduce' });
    try {
      view.setDefaultTimeout(8000);
      await view.goto(`${reader.url}#thread=${root}`);
      const chat = view.locator('[data-co-chat]');
      const review = view.locator('.ib-review-window');
      const toggle = chat.locator('.ib-review-icon');
      await expect(toggle).toHaveAccessibleName('Review, 3', { timeout: 30000 });
      const draft = chat.locator('.ib-rbox').getByRole('textbox').first();
      await draft.fill('Back to this');
      const saved = async () => (await read<{draft: {body:string} | null}>(owner, `/api/inbox/threads/${root}/draft`)).draft?.body;
      await expect.poll(saved).toBe('Back to this');
      await toggle.click();
      await expect(review.locator('[data-decision-close]')).toHaveCount(0);
      // Where the person is and what is done, on either computer; an answered question stays in the count, done.
      const where = review.locator('[data-review-where]');
      await expect(where).toHaveAccessibleName(/^1 of \d+, 0 done$/);
      const total = (await where.getAttribute('aria-label'))!.split(' of ')[1]!.split(',')[0];
      await expect(review.locator('[data-decision-send]')).toHaveText('Accept recommended');
      await expect(review.getByRole('button', { name: 'Accept recommended', exact: true })).toHaveCount(1);
      await expect(review.getByText('Tuesday', { exact: true }).first()).toBeVisible();
      await expect(review.getByText('Open', { exact: true })).toHaveCount(0);
      const pair = review.locator('[data-question-tile]');
      await expect(pair).toHaveCount(2);
      if (!phone) {
        await expect.poll(() => pair.evaluateAll(tiles => {
          const [left, right] = tiles.map(tile => tile.getBoundingClientRect());
          const grid = tiles[0].closest('[data-question-tiles]')!.getBoundingClientRect();
          return left.width > 320 && Math.abs((left.left - grid.left) - (grid.right - right.right)) < 2;
        })).toBe(true);
      }
      await view.screenshot({ path: join(shots, 'question-' + reader.name + '.png') });
      if (!phone) {
        await review.getByText('Tuesday', { exact: true }).first().click();
        await review.getByRole('textbox', { name: 'Feedback' }).fill('The earlier day works.');
        await expect(review.locator('[data-decision-send]')).toHaveText('Send');
      }
      await review.locator('[data-decision-send]').click();
      await expect(review.locator('.ib-look-words')).toContainText(words);
      await expect(where).toHaveAccessibleName(`2 of ${total}, 1 done`);
      await where.click();
      await expect(view.locator('[data-review-list] [data-done][aria-disabled="true"]')).toContainText('Which day for release?');
      await view.keyboard.press('Escape');
      await expect(view.locator('[data-review-list]')).toHaveCount(0);
      await expect(review).toBeVisible();
      const answered = await read<{ thread: { messages: { body: string }[] } }>(owner, `/api/inbox/threads/${root}`);
      const answer = answered.thread.messages.at(-1)!.body;
      expect(answer).toContain(phone ? 'Thursday' : 'Tuesday');
      if (!phone) expect(answer).toContain('The earlier day works.');
      await expect(review.locator('.ib-look-media img')).toHaveJSProperty('complete', true);
      await review.getByRole('button', { name: 'What you sent back', exact: true }).click();
      const source = review.getByRole('link', { name: 'Date beside the heading' });
      await expect(source).toHaveAttribute('href', new RegExp('#thread=' + worker));
      await source.click();
      await expect(view.locator('.ib-co-worker:visible')).toContainText('The title fits');
      await view.locator('.ib-co-tabs').getByRole('button', { name: 'Review', exact: true }).click();
      await expect(review.getByRole('button', { name: 'What you sent back', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await review.locator('.ib-review-icon').click();
      await expect(draft).toHaveValue('Back to this');
      expect(await saved()).toBe('Back to this');
      await expect(chat.locator('[data-review-caption="Redone with your words"]').first()).toBeVisible();
      // A picture Review also holds opens the lightbox on a computer, then the viewer, never Review: only its button does.
      await chat.locator('img[alt="Result"]').first().click();
      {
        await expect(view.locator('[data-image-lightbox]')).toHaveAttribute('aria-label', 'Result');
        await expect(review).toHaveCount(0);
        await view.locator('[data-lightbox-more] > button').click();
        await view.locator('[data-lightbox-open-viewer]').click();
      }
      await expect(view.locator('[data-attachment-pane].ib-full')).toBeVisible();
      await expect(review).toHaveCount(0);
      if (phone) await view.goBack();
      else await view.locator('[data-full-view-close]').first().click();
      await expect(view.locator('[data-attachment-pane]')).toHaveCount(0);
      await toggle.click();
      await review.getByRole('button', { name: 'Wall' }).click();
      await review.locator('[data-review-tile]').filter({ hasText: 'Date beside the heading' }).click();
      await review.getByRole('button', { name: 'After', exact: true }).click();
      const scroll = chat.locator('.ib-pbody').first();
      await review.locator('.ib-review-icon').click();
      await scroll.evaluate(node => { node.scrollTop = 120; });
      await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(120);
      await toggle.click();
      await review.locator('.ib-review-icon').click();
      await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(120);
      await toggle.click();
      await expect(review.locator('.ib-look-foot')).toHaveCount(0);
      const seen = async () => (await read<{ items: {id:string; seen_at?:string | null}[] }>(owner, '/api/inbox/looks')).items;
      await expect.poll(async () => (await seen()).find(i => i.id === finished)?.seen_at).toBeNull();
      await expect(review.locator('.ib-look-why')).toHaveText('The position changed after the drawing.');
      await expect(review.locator('.ib-review-icon')).toHaveAccessibleName('Review, 1');
      await review.getByRole('button', { name: 'Wall' }).click();
      await review.getByRole('button', { name: 'Mark all as seen' }).click();
      await expect.poll(async () => !!(await seen()).find(i => i.id === finished)?.seen_at).toBe(true);
      await review.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(async () => (await seen()).find(i => i.id === finished)?.seen_at).toBeNull();
      await review.locator('[data-review-tile]').filter({ hasText: 'Date beside the heading' }).click();
      if (phone) {
        const media = review.locator('.ib-look-media');
        const finger = { identifier: 3, clientX: 310, clientY: 362 };
        await media.dispatchEvent('touchstart', { touches: [finger] });
        await media.dispatchEvent('touchend', { changedTouches: [{ ...finger, clientX: 85 }] });
      } else await review.getByRole('button', { name: 'Next item' }).click();
      await expect(review.locator('.ib-look-copy')).toContainText('Release notes');
      await expect.poll(async () => !!(await seen()).find(i => i.id === finished)?.seen_at).toBe(true);
      await expect(review.locator('.ib-review-icon')).toHaveAccessibleName('Review');
      await review.getByRole('button', { name: 'Previous item' }).click();
      await expect(review.locator('.ib-look-copy')).toContainText(words);
      await review.getByRole('button', { name: 'Comment on After', exact: true }).click();
      await expect(review.locator('.ib-look-pin')).toBeVisible();
      await expect(review.getByRole('textbox', { name: 'Feedback' })).toBeVisible();
      await review.getByRole('button', { name: 'Cancel' }).click();
      await expect(review.locator('.ib-look-pin')).toHaveCount(0);
      await expect(review.locator('.ib-look-foot')).toHaveCount(0);
      await review.getByRole('button', { name: 'Enlarge After' }).click();
      await review.getByPlaceholder('Comment on this image…').fill('Move this date up.');
      await review.getByRole('button', { name: 'Comment', exact: true }).click();
      await review.getByRole('button', { name: 'Close picture' }).click();
      await expect(review.locator('.ib-look-go')).toHaveText('Send');
      const note = 'Use a shorter month name.';
      await review.getByRole('textbox', { name: 'Feedback' }).fill(note);
      await review.locator('.ib-look-go').click();
      await expect(review.locator('[data-review-tile]')).toHaveCount(1);
      const messages = async () => (await read<{ thread: { messages: { body: string }[] } }>(owner, `/api/inbox/threads/${worker}`)).thread.messages;
      const reply = (await messages()).at(-1)?.body;
      expect(reply).toContain(note);
      expect(reply).toContain('Move this date up.');
      await review.locator('[data-review-tile]').click();
      await expect(review.locator('.ib-look-copy')).toContainText('Release notes');
      await expect(review.locator('.ib-look-foot')).toHaveCount(0);
      expect((await read<{items: {id:string}[]}>(owner, '/api/inbox/looks')).items.some(i => i.id === finished)).toBe(true);
    } finally { await view.close(); }
  });
}

for (const direction of ['laptop', 'studio']) {
  test('agent opens keep typing with the coordinator on ' + direction, async ({ browser }) => {
    const [owner, reader] = direction === 'laptop' ? [laptop, studio] : [studio, laptop];
    const project = scratchProject(join(owner.root, 'src'), 'typing');
    const path = join(project, 'typing.md');
    writeFileSync(path, 'A file by path');
    const session = 'ses-typing-' + direction;
    const start = (id: string, name: string) => say(id, name, 'Review the release.', undefined, owner, project);
    const lead = await start(session, 'Typing checks');
    const made = await pressOn('/api/inbox/coordinators', { thread_id: lead, name: 'Typing checks' }, owner);
    const view = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    try {
      const first = await start(session + '-first', 'Release notes');
      const second = await start(session + '-second', 'Docs search index');
      for (const id of [first, second]) {
        const adopted = cli(owner, 'coordinator', 'adopt', id, '--session', session);
        expect(adopted.status, adopted.err).toBe(0);
      }
      await coordinatorTyping(view, reader.url, lead, first, second, path, async what => {
        const response = await fetch(base(owner) + '/api/inbox/coordinator', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ by: { host: 'claude-code', session }, verb: 'open', ...what }) });
        expect(response.status, await response.text()).toBe(200);
      });
    } finally {
      await view.close();
      await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner);
    }
  });
}

for (const direction of ['laptop', 'studio']) {
  test('cold setup on ' + direction + ' keeps the first message in place as the welcome and history arrive', async ({ browser }) => {
    const [owner, reader] = direction === 'laptop' ? [laptop, studio] : [studio, laptop];
    const project = scratchProject(join(owner.root, 'src'), 'first-chat');
    const session = 'ses-setup-' + direction;
    const report = (i: number) => 'Report ' + i + '. ' + 'Checked the preview against the latest build. '.repeat(50);
    const lead = await say(session, 'First chat', report(1), undefined, owner, project);
    for (let i = 2; i <= 20; i++) await say(session, 'First chat', report(i), lead, owner, project);
    const made = await pressOn('/api/inbox/coordinators', { thread_id: lead, name: 'First chat' }, owner);
    const view = await browser.newPage({ viewport: { width: 1900, height: 1040 } });
    try {
      await view.addInitScript(() => {
        const sample = () => {
          const rows = document.querySelectorAll('[data-co-chat] .ib-message:not([data-co-first])');
          if (!rows.length) return void requestAnimationFrame(sample);
          const state = document.documentElement.dataset;
          const y = rows[0]!.getBoundingClientRect().top;
          state.setupStart ??= String(y);
          state.setupShift = String(Math.max(Number(state.setupShift ?? 0), Math.abs(y - Number(state.setupStart))));
          if (rows.length < 20 || !document.querySelector('[data-co-chat] [data-co-welcome]')) requestAnimationFrame(sample);
          else state.setupDone = 'true';
        };
        requestAnimationFrame(sample);
      });
      await view.goto(reader.url + '#thread=' + lead);
      await view.locator('[data-co-chat] .ib-rbox textarea').first().fill('Keep this draft');
      await expect(view.locator('[data-co-chat] .ib-message:not([data-co-first])')).toHaveCount(20);
      await expect(view.locator('[data-co-chat] [data-co-welcome]')).toBeVisible();
      await view.waitForFunction(() => document.documentElement.dataset.setupDone === 'true');
      expect(Number(await view.locator('html').getAttribute('data-setup-shift'))).toBeLessThan(2);
    } finally {
      await view.close();
      await pressOn('/api/inbox/coordinators/' + made.coordinator.id + '/end', {}, owner);
    }
  });

  test('a long coordinator chat on ' + direction + ' keeps the unread landing, a scroll to the end and the draft while history fills in', async ({ browser }) => {
    const [owner, reader] = direction === 'laptop' ? [laptop, studio] : [studio, laptop];
    const project = scratchProject(join(owner.root, 'src'), 'history');
    const session = 'ses-history-' + direction;
    const report = (i: number) => 'Report ' + i + '. ' + 'Checked the preview against the latest build. '.repeat(i === 20 ? 2 : 50);
    const lead = await say(session, 'History', report(1), undefined, owner, project);
    for (let i = 2; i <= 20; i++) await say(session, 'History', report(i), lead, owner, project);
    const made = await pressOn('/api/inbox/coordinators', { thread_id: lead, name: 'History', welcome: {} }, owner);
    const view = await browser.newPage({ viewport: { width: 1900, height: 1040 } });
    try {
      await view.addInitScript(() => {
        const sample = () => {
          const rows = document.querySelectorAll('[data-co-chat] .ib-message:not([data-co-first])');
          if (!rows.length) return void requestAnimationFrame(sample);
          document.documentElement.dataset.openingRows = String(rows.length);
          // The linked header and dock can finish loading independently. Observe
          // the first unread row immediately before and after each history batch.
          let y = rows[0]!.getBoundingClientRect().top;
          let count = rows.length;
          let shift = 0;
          let atBottom = false;
          const track = () => {
            const visible = document.querySelectorAll('[data-co-chat] .ib-message:not([data-co-first])');
            const top = visible[atBottom ? visible.length - 1 : 0]!.getBoundingClientRect().top;
            if (visible.length > count) shift = Math.max(shift, Math.abs(top - y));
            y = top;
            count = visible.length;
            if (!atBottom && count >= 7 && count < 20) {
              // Jump to the short final report before all earlier messages are
              // ready. The last report should stay in reach as they appear.
              const body = document.querySelector('[data-co-chat] .ib-pbody')!;
              body.scrollTop = body.scrollHeight;
              atBottom = true;
              y = visible[count - 1]!.getBoundingClientRect().top;
            }
            if (count < 20) requestAnimationFrame(track);
            else document.documentElement.dataset.historyShift = String(shift);
          };
          requestAnimationFrame(track);
          document.documentElement.dataset.tailReady = String(rows[rows.length - 1]?.textContent?.includes('Report 20.'));
        };
        requestAnimationFrame(sample);
      });
      await view.goto(reader.url);
      await view.locator(`[data-coordinator-nav="${made.coordinator.id}"]`).click();
      const rows = view.locator('[data-co-chat] .ib-message:not([data-co-first])');
      const box = view.locator('[data-co-chat] .ib-rbox textarea').first();
      await box.fill('Keep this draft');
      await expect(rows).toHaveCount(20);
      await view.waitForFunction(() => document.documentElement.dataset.historyShift !== undefined);
      const opening = await view.locator('html').evaluate(el => ({ ...el.dataset }));
      expect(Number(opening.openingRows)).toBeLessThan(20);
      expect(opening.tailReady).toBe('true');
      await expect(rows.first()).toContainText('Report 1.');
      expect(Number(opening.historyShift)).toBeLessThan(2);
      await expect(box).toHaveValue('Keep this draft');
      await expect(rows.last()).toBeInViewport();
    } finally {
      await view.close();
      await pressOn('/api/inbox/coordinators/' + made.coordinator.id + '/end', {}, owner);
    }
  });
}

for (const direction of ['laptop', 'studio']) {
  test('caught-up coordinator on ' + direction + ' reads only the root and newest messages until history is needed', async ({ browser }) => {
    const [owner, reader] = direction === 'laptop' ? [laptop, studio] : [studio, laptop];
    const project = scratchProject(join(owner.root, 'src'), 'window');
    const session = 'ses-window-' + direction;
    const report = (i: number) => 'Update ' + i + '. ' + 'Checked the preview against the latest build. '.repeat(24);
    const lead = await say(session, 'History', report(1), undefined, owner, project);
    for (let i = 2; i <= 48; i++) await say(session, 'History', report(i), lead, owner, project);
    const made = await pressOn('/api/inbox/coordinators', { thread_id: lead, name: 'History', welcome: {} }, owner);
    await pressOn('/api/inbox/threads/' + lead + '/seen', {}, owner);
    const view = await browser.newPage({ viewport: { width: 1900, height: 1040 } });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      await view.goto(reader.url);
      const requests: string[] = [];
      // Read here: the browser drops an answer's body once the page took it.
      const refreshed: number[] = [];
      await view.route(url => url.pathname.endsWith('/threads/' + lead), async route => {
        const query = new URL(route.request().url()).searchParams;
        const kind = query.get('newest') ?? (query.has('known_gap') ? 'refresh' : 'all');
        requests.push(kind);
        if (kind === 'all') await held;
        if (kind !== 'refresh') return route.continue();
        const response = await route.fetch();
        refreshed.push((await response.json()).thread.messages.length);
        await route.fulfill({ response });
      });
      await view.locator(`[data-coordinator-nav="${made.coordinator.id}"]`).click();
      const chat = view.locator('[data-co-chat]');
      const rows = chat.locator('.ib-message:not([data-co-first])');
      const box = chat.locator('.ib-rbox textarea').first();
      const earlier = chat.locator('[data-fold-step]').first();
      await expect(rows.last()).toContainText('Update 48.');
      await expect(rows.first()).toContainText('Update 1.');
      await expect(earlier).toContainText('44 hidden');
      await expect(chat.locator('[data-thread-meta-rest]')).toContainText('48 messages');
      // Delivery of the linked look refreshes the thread even with no arrivals.
      await expect.poll(() => refreshed[0]).toBe(25);
      expect(requests[0]).toBe('24');
      expect(requests.slice(1).every(kind => kind === 'refresh')).toBe(true);
      await box.fill('Draft during history');
      await earlier.click();
      await expect(rows).toHaveCount(24);
      await expect(earlier).toContainText('24 hidden');
      const next = rows.nth(1);
      await expect(next).toContainText('Update 26.');
      // One direction presses twice on the stalled link. The other waits
      // for the full history and checks that its arrival did not move a row.
      const early = direction === 'studio';
      if (early) await earlier.click();
      const before = (await next.boundingBox())!.y;
      release();
      if (!early) {
        // Folded, the history changes nothing on screen: it is there once the page has read all of it.
        await view.waitForFunction(end => performance.getEntriesByType('resource').some(entry => entry.name.endsWith(end)), '/threads/' + lead);
        await view.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await expect(earlier).toContainText('24 hidden');
        expect(Math.abs((await next.boundingBox())!.y - before)).toBeLessThan(2);
        await earlier.click();
      }
      await expect(rows).toHaveCount(44);
      await expect(rows.nth(1)).toContainText('Update 6.');
      await expect(chat.locator('[data-new-divider]')).toHaveCount(0);
      await expect(box).toHaveValue('Draft during history');
    } finally {
      release();
      await view.close();
      await pressOn('/api/inbox/coordinators/' + made.coordinator.id + '/end', {}, owner);
    }
  });
}
