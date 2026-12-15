/**
 * Ask AI's window (approval "inbox-ask-ai-flow", Header 2026-11-02), proved in a
 * real browser against the compiled binary (Ask has no switch). The agents are
 * scripted (tests/helpers/inbox-ask-agent.ts: a real connection and the real
 * pull client, never a real agent CLI). Chats from other agents and days are
 * saved conversations, in the format the Inbox writes.
 *
 * Proves: the icon opens a window 420 by 560 at 16 px from the corner, outside
 * the thread's section; a question gets its answer under the real agent's name
 * and icon; the dropdown's rows, states and grouping; a pick moves `#thread=`
 * and marks its answer seen; Mod+Enter and Escape in the window leave the reply
 * draft and the thread alone, from the transcript, the header and a press on
 * the header's plain surface, and bare keys stay out of the Inbox; the window
 * stands on a phone, where Enter is a new line and nothing is sent, and Reply
 * in the thread leaves the reply in sight; a minimized chat is the circle in
 * the window's corner (the owner, 2026-11-20): its 44 px target opens it again
 * and never takes a click meant for Send or the bin beside it; with floating
 * drafts on, a thread's Artifacts view shows the circle and the drafts' pile
 * just above it, spread inside the window at 1440 and 1024 px.
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-ask-window.spec.ts`.
 * 2x PNGs land in PLANNOTATOR_E2E_SHOTS_DIR (default .local/proof/ask-window).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { readInboxAsk, writeInboxAsk, type InboxAskConversation } from '../../packages/shared/inbox/ask';
import { scratchProject } from '../../scripts/inbox-sim';
import { startScriptedAskAgent, type ScriptedAskAgent } from '../helpers/inbox-ask-agent';
import { aiSession, postAsk, readAsk, runQuery, type AskAnswer } from '../helpers/inbox-ask-window';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_E2E_SHOTS_DIR ?? join(repo, '.local/proof/ask-window'));

const QUESTION = 'Why five attempts and not a time limit?';
const ANSWER = [
  "Five attempts with a 1, 2, 4, 8 and 16 second backoff keeps the worst case at about 31 seconds, under the relay's 60 second push timeout.",
  '',
  'A time limit is easier to explain, but a slow first attempt could use the whole budget and leave no retry at all.',
].join('\n');
const ANSWER_SHOWS = 'keeps the worst case at about 31 seconds';

interface World {
  root: string;
  dataDir: string;
  url: string;
  target: { port: number; serverSession: string };
  threads: Record<'push' | 'search' | 'invoice' | 'webhook' | 'migration' | 'keys', string>;
  projects: Record<'relay' | 'web' | 'billing', string>;
  /** The Inbox's token, which a scripted agent's connection reads. */
  token: string;
  send: (project: string, session: string, host: string, name: string, subject: string, body: string) => Promise<string>;
  agents: ScriptedAskAgent[];
  client: Client;
  context: BrowserContext;
  page: Page;
  errors: string[];
  held: AbortController;
}

let world: World;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const savedChat = (threadId: string, session: string, host: string, minutes: number, question: string, answer: string | null, seen: boolean): InboxAskConversation => {
  // One reading of the clock: an answer a millisecond after its seen_at is unread.
  const answeredAt = minutesAgo(minutes);
  return {
    v: 1,
    thread_id: threadId,
    seen_at: seen ? answeredAt : null,
    turns: [
      {
        id: `saved-${threadId.slice(-12)}`,
        at: minutesAgo(minutes + 1),
        session,
        host,
        question,
        ...(answer ? { answer, answered_at: answeredAt } : {}),
      },
    ],
  };
};

async function shot(page: Page, name: string, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shotsDir, `${name}.png`) });
}

/** The top bar's Ask icon, gone (the owner, 2026-11-09). */
const askIcon = (page = world.page) => page.locator('section.ib-pane [data-ask-open], section.ib-pane .ib-phead [aria-label="Ask AI about this thread"]');
const side = (page = world.page) => page.locator('.annotation-toolbar [data-annotation-side]');

/** Drag over `words` in the thread's messages with the real mouse: the selection bar opens over them. */
async function selectInThread(page: Page, words: string): Promise<void> {
  const box = await page.evaluate((needle) => {
    const root = document.querySelector('section.ib-pane .ib-body');
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(needle) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      const rects = [...range.getClientRects()];
      const first = rects[0]!;
      const last = rects[rects.length - 1]!;
      return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 };
    }
    return null;
  }, words);
  expect(box, `"${words}" is on screen`).not.toBeNull();
  await page.mouse.move(box!.x1, box!.y1);
  await page.mouse.down();
  await page.mouse.move((box!.x1 + box!.x2) / 2, (box!.y1 + box!.y2) / 2, { steps: 6 });
  await page.mouse.move(box!.x2, box!.y2, { steps: 6 });
  await page.mouse.up();
}

/** Side in the selection bar over `words` starts the thread's chat (no Ask icon in the top bar). */
async function sideOn(page: Page, words: string): Promise<void> {
  await expect(async () => {
    await selectInThread(page, words);
    await expect(side(page)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await side(page).click();
}

const frame = (page = world.page) => page.locator('[data-chat-window]');
const agentRow = (page = world.page) => frame(page).locator('[data-message-role="assistant"]:not([data-text-part])');
const chip = (page = world.page) => frame(page).locator('[data-ask-chip]');
const box = (page = world.page) => frame(page).locator('textarea');
const menu = (page = world.page) => page.locator('[data-ask-menu]');
const row = (id: string, page = world.page) => menu(page).locator(`[data-ask-chat="${id}"]`);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(builtBinary), `build the binary first: ${builtBinary}`).toBe(true);
  mkdirSync(shotsDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-ask-window-');
  const dataDir = join(root, 'data');
  const home = join(root, 'home');
  const trap = join(root, 'trap');
  mkdirSync(home);
  mkdirSync(trap);
  // Nothing here may reach the real tailscale CLI.
  writeFileSync(join(trap, 'tailscale'), '#!/bin/sh\necho "inbox-ask-window: tailscale must not run" >&2\nexit 97\n');
  chmodSync(join(trap, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  const env = {
    PATH: `${trap}:${process.env.PATH ?? ''}`,
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    OPENCODE_CONFIG_DIR: join(root, 'opencode'),
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
  };
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const registry = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string; serverSession: string };

  const projects = { relay: scratchProject(join(root, 'src'), 'relay'), web: scratchProject(join(root, 'src'), 'web'), billing: scratchProject(join(root, 'src'), 'billing') };
  const client = new Client({ name: 'inbox-ask-window', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${registry.port}/mcp`)));
  const send = async (project: string, session: string, host: string, name: string, subject: string, body: string) => {
    const result = await client.callTool({ name: 'send_message', arguments: { subject, body, project_path: project, agent_session: session, agent_host: host, agent_name: name } });
    return (result.structuredContent as { thread_id: string }).thread_id;
  };
  const threads = {
    migration: await send(projects.relay, 'ses-migration', 'pi', 'Pi', 'Migration order', 'The migrations can go in either order.'),
    webhook: await send(projects.billing, 'ses-webhook', 'claude-code', 'Claude Code', 'Webhook signature check', 'Signatures are checked before the body is parsed.'),
    invoice: await send(projects.billing, 'ses-invoice', 'codex', 'Codex', 'Invoice rounding rule', 'Rounding now happens per line, not on the total.'),
    keys: await send(projects.web, 'ses-keys', 'claude-code', 'Claude Code', 'Keyboard check', 'Tell me what you think.'),
    search: await send(projects.web, 'ses-search', 'pi', 'Pi', 'Search filter debounce', 'The filter fires on every key. I put a debounce on it.'),
    push: await send(
      projects.relay,
      'ses-push',
      'claude-code',
      'Claude Code',
      'Push retry budget',
      [
        'The push worker was sending the same notification twice when the relay answered slowly. I put a retry budget in front of it and re-ran the slow-relay test: 40 runs, no duplicates.',
        '',
        'The budget is five attempts with a 1, 2, 4, 8 and 16 second backoff. The fix is on `fix/push-retry-budget`, not merged.',
      ].join('\n'),
    ),
  };

  const inboxDir = join(dataDir, 'inbox');
  writeInboxAsk(inboxDir, savedChat(threads.invoice, 'ses-invoice', 'codex', 60, 'Does this change last month’s totals?', 'No. Only invoices issued from now on round per line.', false));
  writeInboxAsk(inboxDir, savedChat(threads.webhook, 'ses-webhook', 'claude-code', 2 * 24 * 60, 'Which header carries it?', 'The signature is in `X-Signature`.', true));
  writeInboxAsk(inboxDir, savedChat(threads.migration, 'ses-migration', 'pi', 8 * 24 * 60, 'Any lock on the table?', 'Only a brief one on the index build.', true));

  const start = (session: string, project: string, host: 'claude-code' | 'pi', reply: (text: string) => string | Promise<string>) =>
    startScriptedAskAgent({ port: registry.port, token: registry.token, session, project, host, reply });
  const held = new AbortController();
  const agents = [
    start('ses-push', projects.relay, 'claude-code', () => ANSWER),
    start('ses-keys', projects.web, 'claude-code', () => 'Scripted answer.'),
    // Answering for as long as the spec runs: the dropdown's spinner.
    start('ses-search', projects.web, 'pi', () => new Promise((done) => held.signal.addEventListener('abort', () => done('Done.'), { once: true }))),
  ];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  world = { root, dataDir, url, target: { port: registry.port, serverSession: registry.serverSession }, threads, projects, token: registry.token, send, agents, client, context, page, errors, held };

  // A window elsewhere is mid-answer on the Search chat.
  await expect(async () => {
    const posted = await postAsk(world.target, threads.search, 'held-question-1', 'Is 200 ms enough?');
    expect(posted.status).toBe(200);
    const answer = (await posted.json()) as AskAnswer;
    expect(answer.provider_id).not.toBeNull();
    void runQuery(world.target, await aiSession(world.target, answer.provider_id!, threads.search), 'Is 200 ms enough?');
  }).toPass({ timeout: 20_000 });
});

test.afterAll(async () => {
  try {
    world?.held.abort();
    for (const agent of world?.agents ?? []) agent.stop();
    await world?.client.close().catch(() => {});
    await world?.context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test('Side opens the thread’s chat (no Ask icon in the top bar), and a question gets its answer from the real agent', async () => {
  const { page, threads, url } = world;
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(`${url}#thread=${threads.push}`);
  await expect(page.locator('section.ib-pane .ib-phead')).toBeVisible();
  await expect(frame()).toHaveCount(0);
  await sideOn(page, 'retry budget');
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue('> retry budget\n\n');
  await expect(askIcon()).toHaveCount(0);
  await expect(frame().locator('xpath=ancestor::section')).toHaveCount(0);

  const rect = (await frame().boundingBox())!;
  expect({ width: rect.width, height: rect.height, right: 1440 - rect.x - rect.width, bottom: 900 - rect.y - rect.height }).toEqual({ width: 420, height: 560, right: 16, bottom: 16 });

  await expect(chip()).toContainText('Push retry budget');
  // Ask's sparkle and "Ask AI · <thread>" (approval "inbox-reply-floaters"), not the agent's mark.
  await expect(chip().locator('[data-ask-sparkle]')).toHaveCount(1);
  await expect(chip()).toContainText('Ask AI · ');

  await box().fill(QUESTION);
  await box().press('Enter');
  await expect(frame()).toContainText(ANSWER_SHOWS);
  await expect(box()).toHaveValue('');
  const answer = agentRow();
  await expect(answer).toContainText('Claude Code');
  await expect(answer.locator('.ib-mk svg')).toHaveCount(1);
  await shot(page, '1-open-light', 'light');
});

test('the dropdown lists the chats by the approved rows, states and groups', async () => {
  const { page, threads } = world;
  await chip().click();
  await expect(row(threads.invoice)).toBeVisible();
  const top = menu().locator(':scope > [data-ask-chat]');
  await expect(top).toHaveCount(3);
  await expect(top.nth(0)).toHaveAttribute('data-ask-chat', threads.push);
  await expect(top.nth(0)).toHaveAttribute('data-state', 'current');
  await expect(top.nth(1)).toHaveAttribute('data-ask-chat', threads.search);
  await expect(top.nth(1)).toHaveAttribute('data-state', 'answering');
  await expect(top.nth(1)).toContainText('web ·');
  await expect(top.nth(2)).toHaveAttribute('data-ask-chat', threads.invoice);
  await expect(top.nth(2)).toHaveAttribute('data-state', 'unread');
  await expect(top.nth(2)).toContainText('billing · 1 h ago');
  await expect(menu().getByText('Recent', { exact: true })).toBeVisible();
  await expect(row(threads.webhook)).toContainText('billing · 2 days ago');
  await expect(row(threads.migration)).toContainText('relay · last week');
  await expect(menu().locator('button')).toHaveCount(0);
  await shot(page, '2-menu-open-light', 'light');
});

test('picking a chat moves to its thread and shows that chat', async () => {
  const { page, threads } = world;
  await row(threads.invoice).click();
  await expect(page).toHaveURL(new RegExp(`#.*thread=${threads.invoice}`));
  await expect(chip()).toContainText('Invoice rounding rule');
  await expect(frame()).toContainText('Only invoices issued from now on round per line.');
  await expect(agentRow()).toContainText('Codex');
  await expect(box()).toBeFocused();
  await expect(page.locator('section.ib-pane')).toContainText('Rounding now happens per line');
  await shot(page, '3-after-switching-light', 'light');

  await expect(async () => {
    const read = await readAsk(world.target, threads.invoice);
    expect(read.conversation?.seen_at ?? null).not.toBeNull();
  }).toPass({ timeout: 5_000 });

  await chip().click();
  await row(threads.push).click();
  await expect(chip()).toContainText('Push retry budget');
  await expect(frame()).toContainText(ANSWER_SHOWS);
  await shot(page, '4-open-dark', 'dark');
  await chip().click();
  await expect(row(threads.invoice)).toBeVisible();
  await expect(row(threads.invoice)).not.toHaveAttribute('data-state', 'unread');
  await shot(page, '5-menu-open-dark', 'dark');
  await page.keyboard.press('Escape');
  await expect(menu()).toHaveCount(0);
  await expect(chip()).toBeFocused();
  await expect(frame()).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

test('Mod+Enter and Escape in the window leave the reply draft and the thread alone', async () => {
  const { page, threads, url } = world;
  await page.goto(`${url}#thread=${threads.keys}`);
  await expect(page.locator('section.ib-pane .ib-phead')).toBeVisible();
  await page.locator('section.ib-pane .ib-pfoot button', { hasText: 'Reply' }).click();
  const reply = page.locator('section.ib-pane textarea');
  await reply.fill('A reply that must stay a draft');
  await expect(page.locator('section.ib-pane .ib-pfoot button', { hasText: 'Send' })).toBeEnabled();
  await sideOn(page, 'what you think');
  await expect(box()).toBeFocused();
  await box().fill('Half a thought');

  const pressed = async () => {
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.keyboard.press('Escape');
    // No check on where this key came from: only the window's overlay mark keeps it from the Inbox.
    await page.keyboard.press('Shift+Slash');
    await page.waitForTimeout(200);
    await expect(page.locator('.ib-map')).toHaveCount(0);
    await expect(reply).toHaveValue('A reply that must stay a draft');
    expect(page.url()).toContain(threads.keys);
    await expect(frame()).toBeVisible();
  };

  await frame().locator('[tabindex="0"]').first().click();
  await pressed();
  await chip().focus();
  await pressed();
  // The header's plain surface: a press there must not drop focus to the page, where the thread's keys listen.
  const header = (await frame().locator('[data-chat-drag-handle]').boundingBox())!;
  await page.mouse.click(header.x + header.width - 110, header.y + header.height / 2);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-chat-window]') !== null)).toBe(true);
  await pressed();

  const thread = (await (await fetch(new URL(`/api/inbox/threads/${threads.keys}`, url))).json()) as { thread: { messages: unknown[] } };
  expect(thread.thread.messages.length).toBe(1);
  await expect(box()).toHaveValue('Half a thought');
});

test('no Ask on a phone for now; on the desktop, Side reopens a chat and Reply in the thread joins the draft', async ({ browser }: { browser: Browser }) => {
  const { threads, url } = world;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const phone = await context.newPage();
  try {
    // The first test's chat, on a phone: no top bar icon and no circle (Ask is off on phones); its selection bar has no Side (packages/inbox/ask/side.test.tsx).
    await phone.goto(`${url}#thread=${threads.push}`);
    await expect(phone.locator('section.ib-pane .ib-body').first()).toBeVisible();
    await phone.waitForTimeout(1_500);
    await expect(askIcon(phone)).toHaveCount(0);
    await expect(phone.locator('button[data-rf-corner], [data-rf-card="ask"], [data-side-chat-corner]')).toHaveCount(0);
    await phone.screenshot({ path: join(shotsDir, '6-phone-light.png') });
  } finally {
    await context.close();
  }

  // Its own session, so its own thread, with a live agent and an unanswered question.
  world.agents.push(startScriptedAskAgent({ port: world.target.port, token: world.token, session: 'ses-phone', project: world.projects.web, reply: () => 'Scripted answer.' }));
  const noted = await world.send(world.projects.web, 'ses-phone', 'claude-code', 'Claude Code', 'Unanswered on a phone', 'Ask me.');
  expect(Object.values(threads)).not.toContain(noted);
  writeInboxAsk(join(world.dataDir, 'inbox'), savedChat(noted, 'ses-phone', 'claude-code', 5, 'What was the plan?', null, false));
  // A draft first: Reply in the thread joins it, never replaces it. Side reopens the thread's chat.
  const { page } = world;
  await page.goto(`${url}#thread=${noted}`);
  await page.locator('section.ib-pane .ib-pfoot button', { hasText: 'Reply' }).click();
  const reply = page.locator('section.ib-pane textarea');
  await reply.fill('A draft first');
  await expect(page.locator('button[data-rf-corner], [data-rf-card="ask"]')).toHaveCount(0);
  await sideOn(page, 'Ask me');
  await expect(frame()).toContainText('What was the plan?');
  await frame().getByRole('button', { name: 'Reply in the thread' }).click();
  await expect(reply).toHaveValue('A draft first\n\nWhat was the plan?');
});

test('minimized, a chat is a circle in the window corner: a 44 px target that opens it again, and Send and the bin beside it keep their clicks', async () => {
  const { page, url } = world;
  await page.setViewportSize({ width: 1440, height: 900 });
  const corner = await world.send(world.projects.relay, 'ses-corner', 'claude-code', 'Claude Code', 'Corner circle', 'The retry budget is four calls.');
  writeInboxAsk(join(world.dataDir, 'inbox'), savedChat(corner, 'ses-corner', 'claude-code', 3, 'Does a 429 count?', 'Yes, every non-2xx answer counts.', true));
  await page.goto(`${url}#thread=${corner}`);
  await expect(page.locator('section.ib-pane .ib-phead')).toBeVisible();
  // A thread's chat starts minimized: the circle, named, with the agent's mark, in the window's very corner; the pane beside it is cut.
  const circle = page.locator('[data-side-chat-corner]');
  await expect(circle).toBeVisible();
  await expect(circle).toHaveAccessibleName('Side chat');
  await expect(circle.locator('.ib-mk svg')).toHaveCount(1);
  expect(await circle.boundingBox()).toEqual({ x: 1396, y: 856, width: 44, height: 44 });
  await expect(page.locator('section.ib-pane[data-side-scoop]')).toHaveCount(1);
  const hitAt = (x: number, y: number) => page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)?.closest('[data-side-chat-corner]') !== null, [x, y]);
  // The circle's centre, the window's corner, the cut along the bottom and the right edge (the pane runs flush to both,
  // so no ground lies along them), the pocket where it meets the right edge: the circle's.
  for (const [x, y] of [[1421, 881], [1439, 899], [1424, 899], [1439, 884], [1439, 879]] as const) expect(await hitAt(x, y), `${x},${y}`).toBe(true);
  // The pane outside the cut, inside the 44 px box, its right and bottom edges included: never the circle's.
  for (const [x, y] of [[1400, 860], [1400, 886], [1426, 860], [1438, 858], [1398, 898]] as const) expect(await hitAt(x, y), `${x},${y}`).toBe(false);

  // A press brings the chat back; its header has the chevron and no ×; the chevron puts it back, focus on the circle.
  await circle.click();
  await expect(frame()).toBeVisible();
  await expect(frame()).toContainText('every non-2xx answer counts');
  await expect(circle).toHaveCount(0);
  await expect(frame().getByRole('button', { name: 'Close' })).toHaveCount(0);
  await frame().getByRole('button', { name: 'Minimize' }).click();
  await expect(frame()).toHaveCount(0);
  await expect(circle).toBeFocused();

  // The reply box beside it: Send and the bin are where they always were, and keep every click.
  await page.locator('section.ib-pane .ib-pfoot button', { hasText: 'Reply' }).click();
  await page.locator('section.ib-pane textarea').fill('Count it once per Retry-After window.');
  const send = page.locator('section.ib-pane button', { hasText: 'Send' });
  await expect(send).toBeEnabled();
  const bin = page.locator('section.ib-pane [data-reply-discard]');
  for (const target of [send, bin]) {
    const b = (await target.boundingBox())!;
    // Its right edge and its bottom edge (the sides that face the circle), and its centre.
    for (const [x, y] of [[b.x + b.width - 2, b.y + b.height / 2], [b.x + b.width / 2, b.y + b.height - 2], [b.x + b.width / 2, b.y + b.height / 2]] as const) {
      expect(await target.evaluate((el, [px, py]) => el.contains(document.elementFromPoint(px!, py!)), [x, y])).toBe(true);
    }
  }
  await send.click();
  await expect.poll(async () => ((await (await fetch(new URL(`/api/inbox/threads/${corner}`, url))).json()) as { thread: { messages: unknown[] } }).thread.messages.length).toBe(2);
  await expect(circle).toBeVisible();
  await shot(page, '7-corner-circle-light', 'light');

  // A right-click on the circle: its menu, one item, and no chat; Close takes the circle and the cut away, the chat stays.
  await circle.click({ button: 'right' });
  const circleMenu = page.locator('[data-side-circle-menu]');
  await expect(circleMenu).toBeVisible();
  await expect(circleMenu.getByRole('menuitem')).toHaveText(['Close']);
  await expect(frame()).toHaveCount(0);
  await circleMenu.getByRole('menuitem', { name: 'Close' }).click();
  await expect(circle).toHaveCount(0);
  await expect(page.locator('section.ib-pane[data-side-scoop]')).toHaveCount(0);
  expect(readInboxAsk(join(world.dataDir, 'inbox'), corner)?.turns.length).toBe(1);
});

test("with Float reply drafts on, a thread's Artifacts view shows both: the circle in the corner and the drafts' pile just above it, spread inside the window", async () => {
  const { page, url } = world;
  await page.setViewportSize({ width: 1440, height: 900 });
  const floats = (on: boolean) =>
    page.evaluate(async (value) => (await fetch('/api/inbox/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ float_drafts: { on: value } }) })).ok, on);
  const withChat = await world.send(world.projects.relay, 'ses-pile', 'claude-code', 'Claude Code', 'Queue drain order', 'The queue drains in order.');
  writeInboxAsk(join(world.dataDir, 'inbox'), savedChat(withChat, 'ses-pile', 'claude-code', 3, 'Is the order kept on retry?', 'Yes, a retry goes to the back.', true));
  const drafted = [
    await world.send(world.projects.web, 'ses-banner', 'pi', 'Pi', 'Banner copy', 'Should the banner say "Saved" or "Done"?'),
    await world.send(world.projects.billing, 'ses-ledger', 'codex', 'Codex', 'Ledger export', 'CSV or JSON for the export?'),
  ];
  expect(await floats(true)).toBe(true);
  try {
    await page.goto(`${url}#thread=${drafted[0]}`);
    await page.reload();
    // Two drafts typed and left: they float.
    for (const [i, id] of drafted.entries()) {
      await page.goto(`${url}#thread=${id}`);
      await page.locator('section.ib-pane .ib-pfoot button', { hasText: 'Reply' }).click();
      const words = i === 0 ? 'Say "Saved", it names what happened.' : 'CSV first, JSON when someone asks.';
      await page.locator('section.ib-pane textarea').fill(words);
      await expect.poll(async () => ((await (await fetch(new URL(`/api/inbox/threads/${id}/draft`, url))).json()) as { draft: { body: string } | null }).draft?.body ?? '').toBe(words);
    }
    // The thread with a minimized chat, in its Artifacts view: no reply foot, so the pile rests in the window's corner.
    await page.goto(`${url}#thread=${withChat}&artifacts`);
    await expect(page.locator('section.ib-pane > .ib-pfoot')).toBeHidden();
    const circle = page.locator('[data-side-chat-corner]');
    const pile = page.locator('[data-rf-corner][data-rf-spot="corner"]');
    await expect(pile).toBeVisible();
    await expect(page.locator('[data-rf-corner] [data-rf-card]')).toHaveCount(2);
    // Both show: the circle and its cut as everywhere else, the pile straight above the circle, its right edge the circle's.
    await expect(circle).toBeVisible();
    expect(await circle.boundingBox()).toEqual({ x: 1396, y: 856, width: 44, height: 44 });
    await expect(page.locator('section.ib-pane[data-side-scoop]')).toHaveCount(1);
    const dot = (await circle.locator('.ib-sc-dot').boundingBox())!;
    await expect.poll(async () => (await pile.boundingBox())!.y).toBe(900 - 52 - 44);
    const rest = (await pile.boundingBox())!;
    expect(rest.x + rest.width).toBeCloseTo(dot.x + dot.width, 0);
    expect(Math.abs(rest.x + rest.width / 2 - (dot.x + dot.width / 2))).toBeLessThanOrEqual(8);
    expect(rest.y + rest.height).toBeLessThanOrEqual(856);
    // Each takes its own clicks: the circle's centre is the circle's, the pile's the pile's.
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-side-chat-corner]') !== null, [dot.x + dot.width / 2, dot.y + dot.height / 2])).toBe(true);
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-rf-corner]') !== null, [rest.x + rest.width / 2, rest.y + rest.height / 2])).toBe(true);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(700, 300);
    await shot(page, '8-pile-above-circle-light', 'light');
    await shot(page, '8-pile-above-circle-dark', 'dark');

    // Spread (hover), at 1440 and at 1024: every row inside the window and clear of the circle's 44 px box.
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(async () => (await circle.boundingBox())?.x).toBe(width - 44);
      await expect.poll(async () => { const b = (await pile.boundingBox())!; return b.x + b.width; }).toBe(width - 5);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await pile.hover();
      await expect(pile).toHaveAttribute('data-spread', '');
      const cards = page.locator('[data-rf-corner] [data-rf-card]');
      await expect.poll(async () => (await cards.first().boundingBox())?.width).toBe(288);
      await page.waitForTimeout(300);
      for (const b of await cards.evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }))) {
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.right).toBeLessThanOrEqual(width);
        expect(b.top).toBeGreaterThanOrEqual(0);
        expect(b.bottom).toBeLessThanOrEqual(856);
      }
      await expect(circle).toBeVisible();
      await shot(page, `8-pile-spread-${width}-light`, 'light');
      await shot(page, `8-pile-spread-${width}-dark`, 'dark');
      await page.mouse.move(300, 300);
      await expect(pile).not.toHaveAttribute('data-spread', '');
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Back to the thread: the pile is level with Send again, beside the circle, as before.
    await page.goto(`${url}#thread=${withChat}`);
    await expect(page.locator('[data-rf-corner][data-rf-spot="foot"]')).toBeVisible();
    await expect(circle).toBeVisible();
  } finally {
    expect(await floats(false)).toBe(true);
  }
  await page.reload();
  await expect(page.locator('section.ib-pane .ib-phead')).toBeVisible();
  await expect(page.locator('[data-rf-corner]')).toHaveCount(0);
});

test('/side in the reply asks in the side chat: the answer stays picked, nothing is posted, and a refused question waits in the chat box', async () => {
  const { page, url, projects, send } = world;
  const id = await send(projects.web, 'ses-keys', 'claude-code', 'Claude Code', 'Release order', ':::question\nShip it this week?\n- Yes\n- Next week\n:::');
  await page.goto(`${url}#thread=${id}`);
  await expect(page.locator('section.ib-pane .ib-phead')).toBeVisible();
  const yes = page.locator('section.ib-pane').getByRole('radio', { name: /^Yes/ });
  await yes.click();
  await expect(yes).toBeChecked();
  const reply = page.locator('section.ib-pane .ib-rbox:not(.ib-askbox) textarea');
  // With a pick in the draft the foot's button is Edit draft: the same button.
  await page.locator('section.ib-pane [data-reply-button]').click();
  await reply.fill('/side why?');
  await page.locator('section.ib-pane [data-reply-send]').click();
  await expect(frame()).toContainText('why?');
  await expect(reply).toHaveValue('');
  await expect(yes).toBeChecked();
  const messages = async () => ((await (await fetch(new URL(`/api/inbox/threads/${id}`, url))).json()) as { thread: { messages: unknown[] } }).thread.messages.length;
  expect(await messages()).toBe(1);

  // The Inbox refuses the next question; the chat closes before it is back: the words wait in its box.
  await page.route(`**/api/inbox/threads/${id}/ask`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await new Promise((done) => setTimeout(done, 400));
    await route.fulfill({ status: 500, json: { error: 'Refused for the test.' } });
  });
  await reply.fill('/side and why not next week?');
  await page.locator('section.ib-pane [data-reply-send]').click();
  await frame().getByRole('button', { name: /Minimize/ }).click();
  await page.waitForTimeout(800);
  await page.unroute(`**/api/inbox/threads/${id}/ask`);
  await page.reload();
  await expect(page.locator('section.ib-pane .ib-phead')).toBeVisible();
  // The thread's chat is the circle in the corner now (it has a question): it opens with the words in its box.
  await page.locator('[data-side-chat-corner]').click();
  await expect(box()).toHaveValue('and why not next week?');
  expect(await messages()).toBe(1);
});

test('no page error, and the agent got the surface from the thread', async () => {
  expect(world.errors).toEqual([]);
  const asked = world.agents[0]!.asked.join('\n');
  expect(asked).toContain('Inbox thread "Push retry budget"');
  expect(asked).toContain(QUESTION);
});
