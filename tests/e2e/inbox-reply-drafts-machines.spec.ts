/**
 * A reply draft on a thread that lives on another linked machine (the owner, 2026-11-24: "Whatever I can do on one
 * computer, I should be able to do across computers"), proved in a real browser against compiled Inboxes on loopback,
 * linked through the real CLI pairing. Studio is the window's; MacBook owns the thread.
 *
 *  1. Type in MacBook's thread from Studio's window and leave: the draft is on MacBook's disk and not on Studio's, the
 *     row says Draft, and the words are back in the box after a reload.
 *  2. MacBook's own window shows the same words in its box.
 *  3. Studio's Drafts page lists it.
 *  4. The Send that carries it clears it on MacBook.
 *  4b. A Send pressed while the Send before it still reads MacBook's thread goes as its own reply; the box closes and
 *      no draft is left on MacBook.
 *  5. MacBook asleep: the words typed are held here (nothing waiting, no notice) and land on MacBook when it is back.
 *
 *  6. Two windows with conflicting edits retain both through a reload.
 *  7. A phone reloads mid-word and continues on desktop, in both directions.
 *  8. A browser offline retries when the connection returns.
 *  9. With PLANNOTATOR_E2E_OLDER_BINARY pointing to a release before linked reply drafts (e.g. 0.29.1),
 *     words survive a reload and land there once the peer upgrades. Name the executable plannotator so
 *     stopScratchInbox can verify it before switching to the new binary.
 *
 * PNGs land in .local/proof/reply-drafts-machines/ (or PLANNOTATOR_E2E_PROOF_DIR). Build the binary first (see
 * inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'reply-drafts-machines');
const CLOSED = 'http://127.0.0.1:9';
const WORDS = 'Retry it once, then page me if the second try fails.';

interface Machine {
  binary: string;
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let macbook: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
const agents: SimAgent[] = [];

function machine(name: string, executable = binary): Machine {
  const root = inboxScratch(`plannotator-reply-drafts-machines-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  return {
    name,
    binary: executable,
    root,
    dataDir,
    id: '',
    url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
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
  const run = spawnSync(m.binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, at: string): Promise<T> => (await (await fetch(`${base(m)}${at}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

async function asked(m: Machine, subject: string): Promise<string> {
  const agent = await SimAgent.connect({ binary: m.binary, env: m.env, name: 'Claude Code', host: 'claude-code', cwd: m.root });
  agents.push(agent);
  const sent = await agent.send({ project_path: scratchProject(join(m.root, 'code'), 'billing-svc'), subject, body: `${subject} Tell me how to handle a failed refund webhook.` });
  return sent.thread_id as string;
}

/** The thread's reply draft as it sits on `m`'s disk: its words, or null. */
const onDisk = (m: Machine, threadId: string): string | null => {
  const file = join(m.dataDir, 'inbox', 'reply-drafts', `${threadId}.json`);
  return existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { body: string }).body ?? null) : null;
};
const stateOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; state: string }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.state;

const row = (p: Page, id: string) => p.locator(`.ib-lbody [data-thread-id="${id}"]`);
const pane = (p: Page) => p.locator('section.ib-pane');
const box = (p: Page) => pane(p).locator('textarea');

async function shot(p: Page, name: string): Promise<void> {
  await p.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));
  await p.screenshot({ path: join(proofDir, `${name}.png`) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  studio = machine('Studio');
  macbook = machine('MacBook');
  await start(studio);
  await start(macbook);
  link(studio, macbook);
  // Studio has read MacBook's list, and it keeps MacBook's drafts there.
  await expect.poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === macbook.id)?.marks?.includes('reply-drafts') ?? false, { timeout: 30_000 }).toBe(true);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

let thread = '';

test("1. Type in MacBook's thread and leave: the draft is on MacBook, the row says Draft, and a reload brings the words back", async () => {
  thread = await asked(macbook, 'Refund webhook on the MacBook.');
  await page.goto(studio.url);
  await row(page, thread).click();
  await pane(page).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await box(page).fill(WORDS);
  await expect.poll(() => onDisk(macbook, thread), { timeout: 15_000 }).toBe(WORDS);
  expect(onDisk(studio, thread)).toBeNull();
  await page.setViewportSize({ width: 1280, height: 860 });
  await shot(page, 'linked-inside-thread-draft-1280');
  await pane(page).getByRole('button', { name: 'Close the thread' }).click();
  await expect(pane(page)).toHaveCount(0);
  await expect(row(page, thread).locator('[data-draft-label]')).toHaveText('Draft');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(row(page, thread).locator('[data-draft-label]')).toHaveText('Draft · Your reply');
  await expect(row(page, thread).locator('.ib-c')).toHaveAttribute('data-count-words', 'Draft · Your reply');
  await shot(page, 'linked-list-draft-1440');
  await page.reload();
  await row(page, thread).click();
  await expect(box(page)).toHaveValue(WORDS);
  await expect(box(page)).not.toBeFocused();
});

test("2. MacBook's own window shows the same words", async ({ browser }: { browser: Browser }) => {
  const own = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  try {
    const p = await own.newPage();
    p.on('pageerror', (error) => errors.push(error.message));
    await p.goto(macbook.url);
    await expect(row(p, thread).locator('[data-draft-label]')).toHaveText('Draft · Your reply');
    await expect(row(p, thread).locator('.ib-c')).toHaveAttribute('data-count-words', 'Draft · Your reply');
    await row(p, thread).click();
    await expect(box(p)).toHaveValue(WORDS);
    await shot(p, 'linked-own-window-draft-1440');
  } finally {
    await own.close();
  }
});

test("3. Studio's Drafts page lists it", async () => {
  await page.goto(studio.url);
  const nav = page.locator('[data-drafts-nav]');
  await expect(nav).toHaveText(/^Drafts\s*1$/);
  await nav.click();
  await expect(page.locator(`[data-reply-draft="${thread}"]`)).toContainText(WORDS);
  await shot(page, 'linked-drafts-page-1440');
});

test('4. The Send that carries it clears it on MacBook', async () => {
  await page.goto(studio.url);
  await row(page, thread).click();
  await expect(box(page)).toHaveValue(WORDS);
  await pane(page).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(box(page)).toHaveCount(0);
  await expect.poll(() => onDisk(macbook, thread), { timeout: 15_000 }).toBeNull();
  await pane(page).getByRole('button', { name: 'Close the thread' }).click();
  await expect(row(page, thread).locator('[data-draft-label]')).toHaveCount(0);
});

test("4b. A Send pressed while the Send before it still reads MacBook's thread: the file goes as its own reply, the box closes, and no draft is left on MacBook", async () => {
  const asking = await asked(macbook, 'Which retry policy for the refund queue?');
  await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/threads?machines=1')).includes(asking), { timeout: 15_000 }).toBe(true);
  await page.goto(studio.url);
  await row(page, asking).click();
  await pane(page).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  const rbox = pane(page).locator('.ib-rbox');
  const attach = (name: string) => pane(page).locator('input[type="file"][data-reply-attach]').setInputFiles([{ name, mimeType: 'text/markdown', buffer: Buffer.from(`# ${name}\n`) }]);
  await box(page).fill('First shot.');
  await attach('first.md');
  await expect(rbox.locator('[data-compose-file="done"]')).toHaveCount(1);

  // The first reply is held on its way out, then the read of the thread that follows it.
  let replies = 0;
  let reads = 0;
  let replyGoes!: () => void;
  let readsGo!: () => void;
  const replyHeld = new Promise<void>((r) => (replyGoes = r));
  const readsHeld = new Promise<void>((r) => (readsGo = r));
  let holdReads = false;
  const threadRead = new RegExp(`/api/inbox/m/${macbook.id}/threads/${asking}$`);
  await page.route((url) => url.pathname.endsWith('/reply'), async (route) => {
    if (route.request().method() === 'POST' && ++replies === 1) await replyHeld;
    await route.fallback();
  });
  await page.route((url) => threadRead.test(url.pathname), async (route) => {
    if (route.request().method() === 'GET' && holdReads) {
      reads += 1;
      await readsHeld;
    }
    await route.fallback();
  });
  try {
    await rbox.locator('[data-reply-send]').click();
    await expect.poll(() => replies).toBe(1);
    await attach('second.md');
    await expect(rbox.locator('[data-compose-file-name="second.md"][data-compose-file="done"]')).toHaveCount(1);
    holdReads = true;
    replyGoes();
    await expect.poll(() => reads, { timeout: 15_000 }).toBeGreaterThan(0);
    await expect(rbox.locator('[data-compose-file]')).toHaveCount(1);
    await expect(box(page)).toHaveValue('');

    await rbox.locator('[data-reply-send]').click();
    await expect.poll(() => replies, { timeout: 15_000 }).toBe(2);
    await expect(rbox).toHaveCount(0);
  } finally {
    replyGoes();
    readsGo();
    await page.unrouteAll({ behavior: 'wait' });
  }

  type Mine = { thread: { messages: { author: { kind: string }; body: string; attachments?: { name: string }[] }[] } };
  const mine = async () => (await read<Mine>(macbook, `/api/inbox/threads/${asking}`)).thread.messages.filter((m) => m.author.kind === 'person');
  await expect.poll(async () => (await mine()).length, { timeout: 15_000 }).toBe(2);
  const [first, second] = await mine();
  expect(first!.body.startsWith('First shot.')).toBe(true);
  expect((first!.attachments ?? []).map((a) => a.name)).toEqual(['first.md']);
  expect((second!.attachments ?? []).map((a) => a.name)).toEqual(['second.md']);
  // The Send before it has ended: nothing of either reply is a draft on MacBook, here, or after a reload.
  await page.waitForTimeout(1_000);
  await expect(rbox).toHaveCount(0);
  expect(onDisk(macbook, asking)).toBeNull();
  expect(onDisk(studio, asking)).toBeNull();
  await page.reload();
  await expect(row(page, asking).locator('[data-draft-label]')).toHaveCount(0);
});

test('5. MacBook asleep: the words are held here, nothing waits or warns, and they land when it is back', async () => {
  const asleep = await asked(macbook, 'A second webhook question.');
  await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/threads?machines=1')).includes(asleep), { timeout: 15_000 }).toBe(true);
  await page.reload();
  await row(page, asleep).click();
  await pane(page).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await expect(box(page)).toBeVisible();

  await stopScratchInbox(macbook.dataDir);
  await expect.poll(() => stateOf(studio, macbook), { timeout: 30_000 }).toBe('offline');
  await box(page).fill('Typed while the MacBook sleeps.');
  await expect
    .poll(async () => (await read<{ draft: { body: string } | null }>(studio, `/api/inbox/m/${macbook.id}/threads/${asleep}/draft`)).draft?.body ?? null, { timeout: 15_000 })
    .toBe('Typed while the MacBook sleeps.');
  const outbox = await read<{ waiting: unknown[]; notices: unknown[] }>(studio, '/api/inbox/outbox');
  expect(outbox.waiting).toEqual([]);
  expect(outbox.notices).toEqual([]);
  await expect(page.locator('[data-inbox-toast]')).toHaveCount(0);
  await shot(page, 'linked-draft-held-machine-asleep-1440');

  await start(macbook);
  await expect.poll(() => onDisk(macbook, asleep), { timeout: 45_000 }).toBe('Typed while the MacBook sleeps.');
  expect((await read<{ notices: unknown[] }>(studio, '/api/inbox/outbox')).notices).toEqual([]);
  // The page lost MacBook's stream while it slept: only those errors are expected.
  expect(errors.filter((e) => !/net::ERR_|Failed to fetch|cannot be reached/.test(e))).toEqual([]);
});

// A newly arrived row may be waiting behind Show in an existing window.
async function visit(p: Page, viewer: Machine, id: string) {
  await expect.poll(async () => JSON.stringify(await read(viewer, '/api/inbox/threads?machines=1')).includes(id), { timeout: 15_000 }).toBe(true);
  await p.goto(`${viewer.url}#thread=${id}`);
  await expect(p.locator(`section.ib-pane[data-thread-id="${id}"] .ib-pfoot`)).toBeVisible();
}

test('two windows editing one reply keep both versions through a conflict, leaving and reloading', async () => {
  test.setTimeout(60_000);
  const id = await asked(studio, 'Concurrent refund edits.');
  const first = 'Refund the original purchase.';
  const second = 'Refund the shipping charge too.';
  const other = await context.newPage();
  const release = Promise.withResolvers<void>();
  try {
    for (const p of [page, other]) {
      await visit(p, studio, id);
      await pane(p).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
    }
    // Hold the second writer after it chose its base. The first save and its stream
    // notification now race an unanswered save in the other window.
    await other.route(`**/threads/${id}/draft`, async (route) => {
      if (route.request().method() === 'POST') {
        await release.promise;
      }
      await route.continue();
    });
    const posted = other.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(`/threads/${id}/draft`), { timeout: 15_000 });
    await box(other).fill(second);
    await posted;
    await box(page).fill(first);
    await expect.poll(() => onDisk(studio, id)).toBe(first);
    release.resolve();
    await expect(other.locator('[data-draft-conflict]')).toBeVisible();
    await expect(box(other)).toHaveValue(second);
    await expect(box(page)).toHaveValue(first);
    await pane(other).getByRole('button', { name: 'Close the thread' }).click();
    await expect(pane(other)).toHaveCount(0);
    await visit(other, studio, id);
    await expect(box(other)).toHaveValue(second);
    other.on('dialog', (dialog) => dialog.accept());
    await other.reload();
    await expect(box(other)).toHaveValue(second);
    await other.locator('[data-draft-keep-mine]').click();
    await expect.poll(() => onDisk(studio, id)).toBe(second);
    // A box the person wrote in is never silently replaced.
    await expect(page.locator('[data-draft-restore]')).toBeVisible();
    await expect(box(page)).toHaveValue(first);
    await page.locator('[data-draft-restore]').click();
    await expect(box(page)).toHaveValue(second);
  } finally {
    release.resolve();
    await other.close();
  }
});

test('phone to desktop in both directions, with a reload in the middle of a word', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(90_000);
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    for (const [viewer, owner] of [[studio, macbook], [macbook, studio]] as const) {
      const id = await asked(owner, 'A partial refund on ' + owner.name);
      const phone = await mobile.newPage();
      phone.on('dialog', (dialog) => dialog.accept());
      await visit(phone, viewer, id);
      await pane(phone).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).tap();
      const partial = 'Please reimbur';
      await box(phone).fill(partial);
      await phone.reload();
      await expect(box(phone)).toHaveValue(partial);
      // Resume the word at its end. Replacing the whole field would miss a lost or duplicated prefix.
      await box(phone).tap();
      await box(phone).press('End');
      await box(phone).pressSequentially('se the fee.');
      expect(await box(phone).inputValue()).toBe('Please reimburse the fee.');
      await phone.goto(viewer.url);
      await expect.poll(() => onDisk(owner, id), { timeout: 15_000 }).toBe(partial + 'se the fee.');
      await phone.close();
      await visit(page, owner, id);
      await expect(box(page)).toHaveValue(partial + 'se the fee.');
      await box(page).press('End');
      await box(page).press('Backspace');
      await box(page).pressSequentially(' today.');
      expect(await box(page).inputValue()).toBe('Please reimburse the fee today.');
      await expect.poll(() => onDisk(owner, id)).toBe('Please reimburse the fee today.');
      await visit(page, viewer, id);
      await expect(box(page)).toHaveValue('Please reimburse the fee today.');
      expect(onDisk(viewer, id)).toBeNull();
    }
  } finally {
    await mobile.close();
  }
});

test('a browser that goes offline keeps unsaved words until it reconnects', async () => {
  const id = await asked(studio, 'Refund while offline.');
  const words = 'Keep this offline edit — including café.';
  await visit(page, studio, id);
  await pane(page).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await expect(box(page)).toBeVisible();
  await context.setOffline(true);
  try {
    await box(page).fill(words);
    await expect(page.locator('[data-draft-failed]')).toBeVisible({ timeout: 15_000 });
    expect(onDisk(studio, id)).toBeNull();
    await expect(box(page)).toHaveValue(words);
  } finally {
    await context.setOffline(false);
  }
  await expect.poll(() => onDisk(studio, id), { timeout: 20_000 }).toBe(words);
  await page.reload();
  await expect(box(page)).toHaveValue(words);
});

test('a peer without linked drafts gets the words only after it upgrades', async () => {
  const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY;
  test.skip(!older, 'Set PLANNOTATOR_E2E_OLDER_BINARY to a release before linked reply drafts.');
  test.setTimeout(120_000);
  const mini = machine('Mini', resolve(older!));
  await start(mini);
  link(studio, mini);
  const id = await asked(mini, 'Upgrade before sending.');
  const words = 'Keep this across the update.';
  await visit(page, studio, id);
  await pane(page).locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await box(page).fill(words);
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(box(page)).toHaveValue(words);
  expect(onDisk(studio, id)).toBeNull();
  expect(onDisk(mini, id)).toBeNull();
  await stopScratchInbox(mini.dataDir);
  mini.binary = binary;
  await start(mini);
  await expect.poll(() => onDisk(mini, id), { timeout: 60_000 }).toBe(words);
  await expect(box(page)).toHaveValue(words);
});
// check run only
