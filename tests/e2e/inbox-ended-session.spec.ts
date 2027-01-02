/**
 * Replying when the session that asked has ended (design record "replying
 * when the asking agent's session has ended", not in this repo), proved in a
 * real browser against the compiled binary. Nothing is mocked: the binary
 * runs `plannotator inbox --background` under a temp PLANNOTATOR_DATA_DIR and
 * HOME, a Pi agent asks through `plannotator inbox mcp` (scripts/inbox-sim.ts),
 * and the agent connections are the bridge's real doors driven as a
 * connection drives them (inbox-new-message.spec.ts has the same harness).
 *
 * Two sessions: the one that asked polls once and stops; a second one keeps
 * polling. The person replies; Send opens the recipient pill's list once
 * (approval "inbox-reply-recipient"), the person picks the second session,
 * and the reply reaches it with the line saying the asker ended. Then the second one
 * stops too, and a reply with nothing live is saved for the next agent.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * PNGs, light and dark at 1440 and 390, land in .local/proof/ended-session/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_PATH,
  INBOX_WAKE_INSTRUCTION,
  inboxRedirectedLine,
  inboxWakeText,
  parseInboxBridgeCommands,
  type InboxReplyCommand,
} from '../../packages/shared/inbox/connection';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { cutInHeadRow } from './head-row';
import { schemeShown } from './shot-settle';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'ended-session');
const QUESTION = [
  "I'm stopped on the retry policy for `ledger-sync`. About 2% of nights it fails on a lock timeout against the export job.",
  '',
  ':::question',
  'How should the nightly sync retry?',
  '',
  'Stopped: the sync cannot ship without this.',
  '',
  '- [ ] Retry 3 times with backoff',
  '- [ ] Retry once, then page on-call',
  "- [ ] Don't retry; alert only",
  ':::',
].join('\n');

interface World {
  root: string;
  dataDir: string;
  url: string;
  ledger: string;
  pi: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  threadId: string;
  asker: string;
  connections: Connection[];
}

let world: World;

function registry(): { pid: number; port: number; token: string } {
  return JSON.parse(readFileSync(join(world.dataDir, 'inbox', 'inbox.json'), 'utf8'));
}

/** One agent session's connection: long-polls for what the person sent it, and acknowledges a delivery. */
class Connection {
  readonly commands: InboxReplyCommand[] = [];
  private stopped = false;
  private loop: Promise<void>;
  constructor(
    readonly session: string,
    readonly startedAt: number,
    readonly label?: string,
  ) {
    this.loop = this.run();
  }

  private bridge(path: string, body: Record<string, unknown>): Promise<Response> {
    const { port, token } = registry();
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ session: this.session, host: 'pi', ...body }),
    });
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      const response = await this.bridge(INBOX_BRIDGE_POLL_PATH, {
        waitMs: 1_000,
        tags: true,
        project_path: world.ledger,
        started_at: this.startedAt,
        busy: false,
        idle_since: this.startedAt,
        ...(this.label ? { label: this.label } : {}),
      }).catch(() => null);
      if (!response) continue;
      for (const command of parseInboxBridgeCommands(await response.text())) {
        if (!this.commands.some((known) => known.id === command.id)) this.commands.push(command);
      }
    }
  }

  async deliver(id: string): Promise<void> {
    expect((await this.bridge(INBOX_BRIDGE_EVENT_PATH, { type: 'delivered', id })).status).toBe(200);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }
}

async function shot(name: string): Promise<void> {
  const page = world.page;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    // A resize moves the thread's scroll: its end is where the note, the form or the latest reply is.
    await page.locator('section.ib-pane').evaluate((pane) => {
      for (const el of [pane, ...pane.querySelectorAll('*')]) if (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible') el.scrollTop = el.scrollHeight;
    });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await schemeShown(page);
      await page.screenshot({ path: join(proofDir, `${name}-${width}-${scheme}.png`) });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

/** The list a first Send opens, in a wide dark window with the sidebar closed. */
async function wideShot(name: string, words: string): Promise<void> {
  const page = await world.context.newPage();
  await page.addInitScript(() => {
    document.cookie = 'plannotator-inbox-sidebar-open=false; path=/';
    localStorage.setItem('plannotator-inbox-sidebar-open', 'false');
  });
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto(`${world.url}#thread=${world.threadId}`);
  const foot = page.locator('section.ib-pane .ib-pfoot');
  // The box opens by itself with the saved words.
  await expect(page.locator('section.ib-pane').getByRole('textbox', { name: 'Reply to Pi' })).toHaveValue(words);
  await foot.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('[data-recipient-list]')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(proofDir, `${name}-1900-dark.png`) });
  await page.close();
}

async function waitFor<T>(what: string, check: () => T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function threadMessages(): Promise<{ id: string; author: { kind: string; session?: string }; to?: { host: string; session: string } | null }[]> {
  const response = await fetch(`http://127.0.0.1:${registry().port}/api/inbox/threads/${world.threadId}`);
  return ((await response.json()) as { thread: { messages: never[] } }).thread.messages;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-ended-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const ledger = scratchProject(join(root, 'src'), 'ledger');
  const pi = await SimAgent.connect({ binary, env, name: 'Pi', host: 'pi' });
  // Sent as a waking connection sends (the Inbox records `wakes`): only such a session is ever called ended.
  const sent = await pi.send({ project_path: ledger, subject: 'Retry policy for the nightly ledger sync', body: QUESTION }, { wakes: true });
  world = { root, dataDir, url, ledger, pi, context, page, errors, threadId: sent.thread_id as string, asker: '', connections: [] };
  const [first] = await threadMessages();
  world.asker = first!.author.session!;
  expect(world.asker).toMatch(/^ses_/);
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await Promise.all(world.connections.map((c) => c.stop()));
    await world.pi.close().catch(() => {});
    await world.context.close();
  } finally {
    // Every Inbox this spec started, then its folders (inbox-scratch.ts).
    await removeInboxScratch();
  }
});

test('the asking session stopped and another is live: the thread says so, Send asks where the reply goes, and the picked session is woken with the line saying the asker ended', async () => {
  const { page } = world;
  // The asking session polls once, then stops (it ended); a second Pi session keeps polling.
  const asker = new Connection(world.asker, Date.now() - 60 * 60_000);
  await page.waitForTimeout(1_500);
  await asker.stop();
  const taker = new Connection('pi-session-taker', Date.now() - 20 * 60_000);
  world.connections.push(taker);

  await page.goto(`${world.url}#thread=${world.threadId}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.getByRole('heading', { name: 'Retry policy for the nightly ledger sync' })).toBeVisible();
  // Ended means 60 s with no poll (the grace), read on the window's 10 s refresh.
  const note = pane.locator('[data-asker-ended="live"]');
  await expect(note).toBeVisible({ timeout: 100_000 });
  await expect(note).toHaveText("This Pi session has ended. Send your reply to another session, or move it to Done.");
  const foot = pane.locator('[data-foot-buttons]');
  await expect(foot.getByRole('button', { name: 'Reply', exact: true })).toBeVisible();
  await expect(foot.getByRole('button', { name: 'Send to another session' })).toBeVisible();
  await expect(foot.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
  // The list says so too, without being told again: the row reads the same session's state.
  await expect(page.locator(`[data-row-ended]`).first()).toHaveText('Session ended');
  // A phone keeps one row of buttons (thread/phoneFootFit.ts): Send to another session sits beside Reply, and the
  // row gives way (the open questions' words, Done to the ⋯ sheet, "Send to…") instead of a second row.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(foot.getByRole('button', { name: 'Send to another session' })).toBeVisible();
  await expect
    .poll(() => foot.evaluate((row) => new Set([...row.querySelectorAll('button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => Math.round(r.top + r.height / 2))).size))
    .toBe(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(pane.locator('article.ib-message[data-author="agent"] .ib-to').first()).toHaveText('to you · session ended');
  // "session ended" is drawn whole in the head row in a narrow thread too (inbox-polish, item 5): a thread of
  // about 568 px (a 1180 px window beside the list) and one of 440 px (the width beside an open file).
  const ended = pane.locator('article.ib-message[data-author="agent"] [data-session-ended]').first();
  expect(await cutInHeadRow(ended)).toBeNull();
  await page.setViewportSize({ width: 1180, height: 900 });
  const narrow = await page.addStyleTag({ content: '/* a 440 px thread, below */' });
  try {
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBeLessThan(600);
    expect(await cutInHeadRow(ended)).toBeNull();
    await narrow.evaluate((style) => {
      style.textContent = 'section.ib-pane { flex: none !important; width: 440px !important; }';
    });
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(440);
    expect(await cutInHeadRow(ended)).toBeNull();
  } finally {
    await narrow.evaluate((style) => style.remove());
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  await pane.getByText('Retry 3 times with backoff').click();
  await expect(pane.locator('[data-question-status-line]').filter({ hasText: /^Picked\s*\d{1,2}:\d{2} [AP]M/ })).toBeVisible();
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Edit draft' }).click();
  const box = pane.getByRole('textbox', { name: 'Reply to Pi' });
  const words = 'Go with backoff, but cap the total wait at 10 minutes so it finishes before the 2 AM export.';
  await box.fill(words);
  // The box open: the recipient chip at the start of the words names the asker, ended, in the note's place (approval
  // "inbox-reply-recipient", placed by "inbox-reply-target-chip"); the note's always-mounted status region stays.
  const pill = pane.locator('[data-recipient]');
  await expect(pill).toHaveAttribute('aria-label', 'To Pi, ended. Change who gets this reply');
  await expect(pane.locator('[data-asker-note]')).toHaveAttribute('role', 'status');
  await expect(pane.locator('[data-asker-ended]')).toHaveCount(0);
  await shot('1-ended');

  // Send does not send: the pill's list opens once, the live session first and the asker, ended, last.
  // "Where should this reply go?" is gone.
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  // The list is drawn at the Inbox's root, outside the pane (#3427).
  const list = page.locator('[data-recipient-list]');
  await expect(list).toBeVisible();
  await expect(list.locator('[data-recipient-row]:not([data-recipient-add])')).toHaveText([/^Pi 2/, /^Pi\s*ended$/]);
  await expect(list.locator('[data-recipient-held]')).toHaveText("Send anyway: Pi gets this only if it's resumed.");
  await expect(pane.locator('[data-route-choice]')).toHaveCount(0);
  await expect(box).toHaveValue(words);
  await shot('2-choose');
  await wideShot('2-choose', words);
  expect((await threadMessages()).filter((m) => m.author.kind === 'person')).toHaveLength(0);

  // Esc closes the list; the thread stays open with the words.
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(pane.getByRole('heading', { name: 'Retry policy for the nightly ledger sync' })).toBeVisible();
  await expect(box).toHaveValue(words);

  // The live session picked by name: the pill names it, and Mod+Enter sends to it.
  await pill.click();
  await list.locator('[data-recipient-row="pi-session-taker"] .ib-rpick-name').click();
  await expect(list).toHaveCount(0);
  await expect(pill).toHaveAttribute('aria-label', 'To Pi 2. Change who gets this reply');
  await box.focus();
  await page.keyboard.press('ControlOrMeta+Enter');

  // The reply, addressed to the picked session, and its wake.
  const command = await waitFor('the redirected reply handed to the second session', () => taker.commands[0]);
  expect(command).toMatchObject({ type: 'reply', thread_id: world.threadId, redirected_from: 'Pi' });
  const lines = inboxWakeText(command).split('\n');
  expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION);
  expect(lines[2]).toBe(inboxRedirectedLine('Pi', command.id));
  expect((await threadMessages()).at(-1)).toMatchObject({ id: command.id, to: { host: 'pi', session: 'pi-session-taker' } });
  const mine = pane.locator('article.ib-message[data-author="person"]');
  await expect(mine.locator('.ib-to')).toHaveText('to Pi (another session)');
  // The taker's connection polls idle: it takes it within seconds.
  await expect(pane.locator('[data-delivery="sending"]').locator('.ib-dl-text')).toHaveText('Sending to Pi (another session)…');

  await taker.deliver(command.id);
  await expect(pane.locator('[data-delivery="delivered"]')).toHaveText(/^Delivered to Pi \(another session\), \d{1,2}:\d{2} [AP]M$/);
  await page.waitForTimeout(2_000);
  expect(taker.commands).toHaveLength(1);
  await shot('4-delivered');
});

test('nothing live: the note says the reply will wait, Send sends at once, and the line says it waits for the next agent', async () => {
  const { page } = world;
  for (const connection of world.connections) await connection.stop();
  world.connections = [];
  // The asking session asks again in the thread (it is still the ended one).
  const messages = await threadMessages();
  await world.pi.send({ project_path: world.ledger, reply_to: messages.at(-1)!.id, body: 'One more: should a failed retry page on-call at night?' }, { wakes: true });
  const pane = page.locator('section.ib-pane');
  const note = pane.locator('[data-asker-ended="none-live"]');
  // The send itself is presence (an MCP call naming the session): ended again 60 s after it.
  await expect(note).toBeVisible({ timeout: 100_000 });
  await expect(note).toHaveText('This Pi session has ended, and no agent is running in ledger now. A reply waits here until that session is resumed.');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await pane.getByRole('textbox', { name: 'Reply to Pi' }).fill('Only on the second failure.');
  await shot('3-none-live');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(pane.locator('[data-route-choice]')).toHaveCount(0);
  await expect(pane.locator('[data-delivery="saved"]').locator('.ib-dl-text')).toHaveText(
    "Saved for Pi. That session has ended; it gets this only if it's resumed.",
  );
  const last = (await threadMessages()).at(-1)!;
  expect(last.author.kind).toBe('person');
  expect(last.to ?? null).toBeNull();
  await shot('3b-none-live-saved');
  expect(world.errors).toEqual([]);
});

test('a saved reply moves to a session that started later, which then keeps the thread: the next reply goes to it without asking', async () => {
  const { page } = world;
  const pane = page.locator('section.ib-pane');
  const late = new Connection('pi-session-late', Date.now() - 60_000, 'Nightly ledger sync retry budget and backoff');
  world.connections.push(late);
  const saved = (await threadMessages()).at(-1)!;

  await pane.locator('[data-readdress-open]').click();
  await pane.locator('[data-readdress-session="pi-session-late"]').click();
  // Each button holds its own words.
  await expect.poll(() => pane.locator('[data-readdress-choice] .ib-route-acts button').evaluateAll((buttons) => buttons.map((b) => {
    const words = document.createRange();
    words.selectNodeContents(b);
    return words.getBoundingClientRect().width <= b.getBoundingClientRect().width;
  }))).toEqual([true, true]);
  await shot('5-move');
  // On a phone a long session name wraps the buttons, and Cancel stays on the screen.
  await page.setViewportSize({ width: 320, height: 700 });
  const form = pane.locator('[data-readdress-choice]');
  await form.getByRole('button', { name: 'Cancel' }).scrollIntoViewIfNeeded();
  // Against the screen: nothing in the thread runs off its side.
  expect(await pane.locator('.ib-pbody').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const inside = await form.evaluate((el) => [...el.querySelectorAll('.ib-route-acts .ib-btn')].map((button) => button.getBoundingClientRect().right <= document.documentElement.clientWidth + 0.5));
  expect(inside).toEqual([true, true]);
  await page.screenshot({ path: join(proofDir, '5-move-phone.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await pane.locator('[data-readdress-send]').click();
  const moved = await waitFor('the moved reply handed to the later session', () => late.commands[0]);
  expect(moved).toMatchObject({ id: saved.id, redirected_from: 'Pi' });
  await late.deliver(moved.id);
  await expect(pane.locator('[data-delivery="delivered"]')).toHaveText(/^Delivered to Pi \(another session\), /);
  await expect(page.locator('[data-row-ended]')).toHaveCount(0);

  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(pane.locator('[data-recipient]')).not.toHaveAttribute('aria-label', /ended/);
  await pane.locator('textarea:not([data-question-other])').first().fill('And log each retry.');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('[data-recipient-list]')).toHaveCount(0);
  const next = await waitFor('the next reply handed to the later session', () => late.commands[1]);
  expect((await threadMessages()).at(-1)).toMatchObject({ id: next.id, to: { host: 'pi', session: 'pi-session-late' } });
  await shot('6-after-move');
  expect(world.errors).toEqual([]);
});

test('handed on, the new owner took it and ended without writing: a later reply moved to another session keeps the thread there', async () => {
  test.setTimeout(240_000);
  const { page } = world;
  const pane = page.locator('section.ib-pane');
  const late = world.connections.find((c) => c.session === 'pi-session-late')!;
  const gone = new Connection('pi-session-gone', Date.now() - 30_000, 'Ledger retry follow-up');
  world.connections.push(gone);
  await page.waitForTimeout(1_500);
  const { port } = registry();
  const { serverSession } = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string };
  const handOff = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${(await threadMessages()).at(-1)!.id}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession, idempotency_key: 'hand-on', words: 'Yours now.', tags: [{ host: 'pi', session: 'pi-session-gone', mode: 'handoff' }] }),
  });
  expect(handOff.status, await handOff.clone().text()).toBe(200);
  const handed = (await handOff.json()) as { reply: { id: string } };
  const taken = await waitFor('the hand-off to reach the new owner', () => gone.commands.find((c) => c.id === handed.reply.id), 30_000);
  await gone.deliver(taken.id);
  await gone.stop();

  // Words for the new owner, saved once it has ended (60 s with no poll).
  await page.reload();
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await pane.locator('textarea:not([data-question-other])').first().fill('Also cap the retries at five.');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(pane.locator('[data-readdress-open]')).toBeVisible({ timeout: 100_000 });
  const moving = (await threadMessages()).at(-1)!;
  await pane.locator('[data-readdress-open]').click();
  await pane.locator('[data-readdress-session="pi-session-late"]').click();
  await shot('7-later-reply-move');
  await pane.locator('[data-readdress-send]').click();
  const moved = await waitFor('the moved reply handed to the other session', () => late.commands.find((c) => c.id === moving.id));
  await late.deliver(moved.id);

  // Its answer does not hand the thread back to the session that ended, and the header no longer says it did.
  await world.pi.send({ project_path: world.ledger, reply_to: moved.id, agent_session: 'pi-session-late', body: 'Capped at five.' } as never, { wakes: true });
  await expect(pane.locator('[data-thread-owner]')).toHaveCount(0);
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(pane.locator('[data-recipient]')).not.toHaveAttribute('aria-label', /Ledger retry follow-up/);
  await pane.locator('textarea:not([data-question-other])').first().fill('Thanks, ship it.');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  const next = await waitFor('the next reply handed to the other session', () => late.commands.find((c) => c.body.includes('Thanks, ship it.')));
  expect(gone.commands.some((c) => c.id === next.id)).toBe(false);
  await shot('8-next-reply-after-move');
  expect(world.errors).toEqual([]);
});

test('handed on, the new owner still there, the asker ended: a reply to the asker aimed at a third session stays one reply, and the next goes to the new owner', async () => {
  test.setTimeout(240_000);
  const { page } = world;
  const pane = page.locator('section.ib-pane');
  const third = world.connections.find((c) => c.session === 'pi-session-late')!;
  const asker = new Connection('pi-session-asker-2', Date.now() - 30_000);
  const owner = new Connection('pi-session-owner', Date.now() - 30_000, 'Ledger retry owner');
  world.connections.push(owner);
  await page.waitForTimeout(1_500);
  const asked = await world.pi.send({ project_path: world.ledger, agent_session: asker.session, subject: 'Who keeps the ledger sync', body: 'Who should keep this?' } as never, { wakes: true });
  const { port } = registry();
  const inbox = `http://127.0.0.1:${port}/api/inbox`;
  const { serverSession } = (await (await fetch(`${inbox}/health`)).json()) as { serverSession: string };
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${inbox}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...(body as object) }) });
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json() as Promise<{ reply: { id: string; took_over?: boolean } }>;
  };
  const handed = await post(`/messages/${asked.message_id}/reply`, { idempotency_key: 'keep-1', words: 'Yours now.', tags: [{ host: 'pi', session: owner.session, mode: 'handoff', label: 'Ledger retry owner' }] });
  await owner.deliver((await waitFor('the hand-off to reach the new owner', () => owner.commands.find((c) => c.id === handed.reply.id), 30_000)).id);
  await asker.stop();
  await expect.poll(async () => ((await (await fetch(`${inbox}/sessions?session=${asker.session}`)).json()) as { session: { live: boolean } }).session.live, { timeout: 100_000, intervals: [2_000] }).toBe(false);

  const aimed = await post(`/messages/${asked.message_id}/reply`, { idempotency_key: 'keep-2', words: 'A word for the third session.', to: { host: 'pi', session: third.session } });
  expect(aimed.reply.took_over).toBeUndefined();
  await waitFor('the aimed reply handed to the third session', () => third.commands.find((c) => c.id === aimed.reply.id));

  await page.goto(`${world.url}#thread=${asked.thread_id as string}`);
  await page.reload();
  await expect(pane.locator('[data-thread-owner]')).toContainText('Ledger retry owner');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await pane.locator('textarea:not([data-question-other])').first().fill('Thanks, carry on.');
  await shot('9-owner-keeps-it');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await waitFor('the next reply handed to the new owner', () => owner.commands.find((c) => c.body.includes('Thanks, carry on.')));
  expect(third.commands.some((c) => c.body.includes('Thanks, carry on.'))).toBe(false);
  expect(world.errors).toEqual([]);
});
