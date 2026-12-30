/**
 * "Hand off" on a row of the reply's "to" list (packages/inbox/thread/handOffPick.ts), in a real browser against the
 * compiled binary, with the tag world of inbox-tag-handoff.spec.ts: Claude Code in billing-api owns the threads, Pi in
 * infra never wrote there (it is under "Add an agent").
 *
 *  1. Hand off on Pi with nothing typed: the chip says "hand off to Pi", Send hands the thread over at once; after the
 *     Undo window Pi gets the hand-off wake, the owner only its stop notice, and the next reply goes to Pi.
 *  2. Hand off with nothing typed, then Undo: the reply is taken back whole; nobody is handed anything.
 *  3. A phone: Hand off is in the row's ⋯ ("Hand off this thread").
 *
 * PNGs land in PLANNOTATOR_E2E_PROOF_DIR/thread-handoff/ (else .local/proof/thread-handoff/).
 */

import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  INBOX_HANDOFF_NO_NOTE_INSTRUCTION,
  inboxHandedAwayLine,
  inboxStopNoticeId,
  inboxWakeText,
} from '../../packages/shared/inbox/connection';
import { seedTagWorld, TAG_SESSIONS, type TagWorld } from '../helpers/inbox-tag-world';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'thread-handoff');
const S = TAG_SESSIONS;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: 'reduce' as const };

interface World {
  url: string;
  tags: TagWorld;
  context: BrowserContext;
  page: Page;
  errors: string[];
}
let world: World;

type Tag = { host?: string; session: string; label?: string; wakes: boolean; joined?: boolean; handed_away?: boolean; delivery?: { at: string } | null };
type Message = {
  id: string;
  body: string;
  reply_to?: string;
  to?: { host?: string; session: string };
  tags?: Tag[];
  handoff?: { label?: string; settled_at?: string; undone_at?: string } | null;
  author: { kind: string; session?: string };
};

async function messages(threadId: string): Promise<Message[]> {
  return ((await (await fetch(`${world.url}/api/inbox/threads/${threadId}`)).json()) as { thread: { messages: Message[] } }).thread.messages;
}
const lastPersonMessage = async (threadId: string) => (await messages(threadId)).filter((m) => m.author.kind === 'person').at(-1)!;
const connection = (session: string) => world.tags.connections.find((c) => c.session === session)!;
const handed = (session: string, id: string) => connection(session).commands.find((c) => c.id === id);

async function shot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(proofDir, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

/** Open a thread and its reply box, empty. */
async function openReply(page: Page, threadId: string): Promise<Locator> {
  await page.goto(`${world.url}#thread=${threadId}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.locator('h2.ib-subject')).toBeVisible();
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  const reply = pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ });
  for (let attempt = 0; attempt < 10 && !(await box.isVisible()); attempt += 1) {
    await reply.click({ timeout: 1_000 }).catch(() => {});
  }
  await expect(box).toBeVisible();
  await box.fill('');
  return box;
}

async function send(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Enter');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-thread-handoff-e2e-');
  const dataDir = join(root, 'data');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim().replace(/\/$/, '');
  const { token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string };
  const tags = await seedTagWorld(url, token, join(root, 'projects'));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  // WebKit reports a read cut off by a navigation (openReply's goto reloads the window) as "… due to access control checks": not an error of the page.
  page.on('pageerror', (error) => {
    if (!/due to access control checks/.test(error.message)) errors.push(error.message);
  });
  world = { url, tags, context, page, errors };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.tags.stop();
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

/** An agent writing in a thread through the Inbox's own /mcp, as its plugin does. */
async function agentWrites(args: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${world.url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: args, _meta: { 'ai.plannotator/inbox-wakes': true } } }),
  });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  expect(text).not.toContain('"isError":true');
}
/** A second agent writes in the thread, so it has a "to" list (a thread with one agent has none). */
/** The owner writes last again: the reply still goes to it, so a hand-off is from it. */
async function secondWriter(threadId: string): Promise<void> {
  const cc = { agent_host: 'claude-code', agent_name: 'Claude Code', project_path: world.tags.projects.billing, reply_to: threadId };
  await agentWrites({ ...cc, agent_session: S.claudeTwo, body: 'I looked at the queue side too.' });
  await agentWrites({ ...cc, agent_session: S.owner, body: 'Thanks; I still have it.' });
}

const chip = (page: Page) => page.locator('[data-recipient-chip]');
const list = (page: Page) => page.locator('[data-recipient-list]');

/** The "to" list open, and Hand off pressed on a row (it shows on hover, as Remove does). */
async function handOff(page: Page, session: string): Promise<void> {
  await chip(page).click();
  await expect(list(page)).toBeVisible();
  const row = list(page).locator(`[data-recipient-row="${session}"]`);
  await row.hover();
  await page.locator(`[data-recipient-hand="${session}"]`).click();
  await expect(list(page)).toHaveCount(0);
  await expect(chip(page)).toHaveAttribute('data-handing', '');
}

test('Hand off on an agent that never wrote here, nothing typed: Send hands the thread over; it settles as a hand-off', async () => {
  test.setTimeout(120_000);
  const { page } = world;
  await secondWriter(world.tags.ids.t1);
  await openReply(page, world.tags.ids.t1);
  await expect(async () => {
    await chip(page).click();
    await expect(list(page).locator(`[data-recipient-add="${S.pi}"]`)).toBeVisible({ timeout: 2_000 });
    await chip(page).click();
  }).toPass({ timeout: 30_000 });
  await handOff(page, S.pi);
  await expect(chip(page)).toContainText('hand off to');
  // The whole name: nothing of it is cut at this width.
  expect(await chip(page).locator('.ib-rto-n').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, '1-chip-hand-off');
  await send(page);
  const move = page.locator('[data-thread-move="handoff"]');
  await expect(move).toBeVisible({ timeout: 10_000 });
  const sent = await lastPersonMessage(world.tags.ids.t1);
  expect(sent.to?.session).toBe(S.pi);
  await expect.poll(async () => !!(await lastPersonMessage(world.tags.ids.t1)).handoff?.settled_at, { timeout: 25_000 }).toBe(true);
  await expect.poll(() => !!handed(S.pi, sent.id), { timeout: 15_000 }).toBe(true);
  expect(inboxWakeText(handed(S.pi, sent.id)!).split('\n')[1]).toBe(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
  await expect.poll(() => !!handed(S.owner, inboxStopNoticeId(sent.id)), { timeout: 15_000 }).toBe(true);
  expect(handed(S.owner, inboxStopNoticeId(sent.id))!.body).toBe(inboxHandedAwayLine('Pi'));
  await expect(page.locator('[data-thread-owner]')).toContainText('Now with Pi');
  await shot(page, '2-thread-after');
  // The next reply goes to Pi.
  const next = await openReply(page, world.tags.ids.t1);
  await next.pressSequentially('Ship it tonight.');
  await send(page);
  await expect.poll(async () => (await lastPersonMessage(world.tags.ids.t1)).body).toBe('Ship it tonight.');
  expect((await lastPersonMessage(world.tags.ids.t1)).to?.session).toBe(S.pi);
  expect(world.errors).toEqual([]);
});

test('Hand off with nothing typed, then Undo: the reply is taken back whole, and nobody is handed it', async () => {
  test.setTimeout(90_000);
  const { page } = world;
  await secondWriter(world.tags.ids.t2);
  await openReply(page, world.tags.ids.t2);
  await expect(async () => {
    await chip(page).click();
    await expect(list(page).locator(`[data-recipient-hand="${S.opencode}"]`)).toHaveCount(1, { timeout: 2_000 });
    await chip(page).click();
  }).toPass({ timeout: 30_000 });
  await handOff(page, S.opencode);
  await send(page);
  const move = page.locator('[data-thread-move="handoff"]');
  await expect(move.locator('[data-handoff-undo]')).toBeVisible({ timeout: 10_000 });
  const sent = await lastPersonMessage(world.tags.ids.t2);
  await move.locator('[data-handoff-undo]').click();
  // Taken back: the thread no longer has it (a thread's read leaves out a reply taken back).
  await expect.poll(async () => (await messages(world.tags.ids.t2)).some((m) => m.id === sent.id)).toBe(false);
  await expect(page.locator('[data-thread-move]')).toHaveCount(0);
  await page.waitForTimeout(3_000);
  expect(handed(S.opencode, sent.id)).toBeUndefined();
  expect(handed(S.owner, sent.id)).toBeUndefined();
  expect(world.errors).toEqual([]);
});

test('a phone: Hand off this thread is in the row\'s ⋯', async ({ browser }: { browser: Browser }) => {
  const phone = await browser.newContext({ ...PHONE, colorScheme: 'light' });
  try {
    const small = await phone.newPage();
    await secondWriter(world.tags.ids.t3);
    await openReply(small, world.tags.ids.t3);
    const control = small.locator('[data-reply-row] [data-recipient]');
    await expect(async () => {
      await control.click();
      await expect(small.locator(`[data-recipient-list] [data-recipient-more="${S.pi}"]`)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await small.locator(`[data-recipient-list] [data-recipient-more="${S.pi}"]`).click();
    const item = small.locator(`[data-recipient-menu="${S.pi}"] [data-recipient-action="handoff"]`);
    await expect(item).toHaveText('Hand off this thread');
    await small.screenshot({ path: join(proofDir, '3-phone-menu.png') });
    await item.click();
    await expect(control).toHaveAttribute('aria-label', /^Hand off to /);
    // The box says who gets the thread, "Hand off to Pi": the words whole, the name cut with "…" only when there is no room, never hidden.
    for (const width of [390, 360, 320]) {
      await small.setViewportSize({ width, height: 844 });
      await expect(control.locator('.ib-apill-l')).toHaveText('Hand off to');
      await expect(control.locator('.ib-apill-n')).toContainText('Pi');
      const fit = await control.evaluate((el) => {
        const lead = el.querySelector('.ib-apill-l')!;
        const name = el.querySelector<HTMLElement>('.ib-apill-n')!;
        const row = el.closest('[data-reply-row]')!.getBoundingClientRect();
        return { leadWhole: lead.scrollWidth <= lead.clientWidth + 1, name: name.getBoundingClientRect().width, inRow: el.getBoundingClientRect().right <= row.right + 1 };
      });
      expect(fit.leadWhole, `${width}`).toBe(true);
      expect(fit.name, `${width}`).toBeGreaterThan(12);
      expect(fit.inRow, `${width}`).toBe(true);
      await small.screenshot({ path: join(proofDir, `4-phone-box-${width}.png`) });
    }
    // Sent: no toast over the thread; the line shows at the top of the view, its time and Undo together on the line
    // under the sentence, with no dot at that line's start.
    await small.setViewportSize({ width: 320, height: 700 });
    await small.getByRole('textbox', { name: /^Reply to/ }).pressSequentially('Yours for the week.');
    await small.locator('section.ib-pane .ib-pfoot [data-reply-send]').click();
    const move = small.locator('[data-thread-move="handoff"]');
    await expect(move.locator('[data-handoff-undo]')).toBeVisible({ timeout: 10_000 });
    await expect(small.locator('[data-inbox-toast]', { hasText: 'Handed' })).toHaveCount(0);
    await expect(move.locator('.ib-tmove-lead')).toBeHidden();
    const when = await move.locator('.ib-tmove-when').boundingBox();
    const sentence = await move.locator('.ib-tmove-t').boundingBox();
    const time = await move.locator('.ib-tmove-tm').boundingBox();
    const undo = await move.locator('[data-handoff-undo]').boundingBox();
    expect(when!.y).toBeGreaterThanOrEqual(sentence!.y + sentence!.height - 1);
    expect(Math.abs(time!.y + time!.height / 2 - (undo!.y + undo!.height / 2))).toBeLessThan(4);
    // The line and the reply after it in view; "Now with …" never half under the bar.
    await small.waitForTimeout(800);
    const view = await small.evaluate(() => {
      const body = document.querySelector('section.ib-pane .ib-pbody')!.getBoundingClientRect();
      const box = (s: string) => [...document.querySelectorAll(s)].at(-1)?.getBoundingClientRect() ?? null;
      const line = box('[data-thread-move="handoff"]')!;
      const head = box('[data-message-article] [data-fold-head]')!;
      const owner = box('[data-thread-owner]');
      return { lineIn: line.top >= body.top - 1 && line.bottom <= body.bottom + 1, headIn: head.top >= body.top - 1 && head.bottom <= body.bottom + 1, ownerCut: !!owner && owner.top < body.top - 1 && owner.bottom > body.top + 1 };
    });
    expect(view).toEqual({ lineIn: true, headIn: true, ownerCut: false });
    await small.screenshot({ path: join(proofDir, '5-phone-after-320.png') });
  } finally {
    await phone.close();
  }
});
