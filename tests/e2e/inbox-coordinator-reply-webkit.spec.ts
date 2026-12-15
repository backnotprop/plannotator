/**
 * The coordinator chat's reply box (docs/agent-guides/inbox-coordinator.md, "Chat"),
 * in WebKit against the compiled binary: a phone (390×844, touch) and a computer (1440×900).
 *
 * The owner, 2026-12-14, from a phone: "It looks like coordinator has its own send box? On mobile it doesn't work and it
 * always opens the attachment so click issue. I'd rather have same input reply box as threads though". The chat had its
 * own entry (a "Message <agent>" button, a paperclip over a file input, a Send): now its foot is a thread's, the same
 * Reply / Draft N and Send, and Reply opens the threads' reply box with the picks, files and Send a thread has.
 *
 * And, the same day: the foot floats over the feed, and Send draws no line or shadow over the box in any frame.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_REPLY_SHOTS (default .local/proof/coordinator-reply).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Locator, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_REPLY_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'coordinator-reply'));
const NOTES = { name: 'release-notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Release\n\nShip the docs first.\n') };

let url = '';
let send: (session: string, subject: string, body: string) => Promise<string>;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('inbox-coordinator-reply-');
  const [home, dataDir] = [join(root, 'home'), join(root, 'data')];
  for (const dir of [home, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxLaunch: { enabled: true } }));
  markTourDecided(dataDir);
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  mkdirSync(join(home, 'harbor'), { recursive: true });
  const folder = realpathSync(join(home, 'harbor'));
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  writeFileSync(join(folder, 'plan.md'), '# Plan\n\nThree threads.\n');
  send = async (session, subject, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, subject, body, attachments: [join(folder, 'plan.md')] } } }),
    });
    const text = await res.text();
    const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6);
    return (JSON.parse(json) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  };
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const QUESTIONS = 'Three threads are moving.\n\n:::question\nShip the docs tonight?\n\n- [ ] Yes\n- [ ] No\n:::\n\n:::question\nWhich release name?\n\n- [ ] Harbor\n- [ ] Quill\n:::';

const pane = (page: Page, chat: string) => page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);

/** A new chat, made a coordinator from the window, open. */
async function openCoordinator(page: Page, session: string, body = QUESTIONS): Promise<{ chat: string; id: string }> {
  const chat = await send(session, `Release week ${session}`, body);
  await page.goto(`${url}#thread=${chat}`);
  await expect(pane(page, chat)).toBeVisible({ timeout: 30_000 });
  const id = await page.evaluate(async (thread) => {
    const read = async () => (await (await fetch('/api/inbox/coordinators')).json()) as { serverSession: string };
    const { serverSession } = await read();
    const made = await fetch('/api/inbox/coordinators', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread_id: thread, serverSession }) });
    return ((await made.json()) as { coordinator: { id: string } }).coordinator.id;
  }, chat);
  await page.reload();
  await expect(pane(page, chat).locator('[data-co-head]')).toBeVisible({ timeout: 30_000 });
  return { chat, id };
}

const lastMessage = (page: Page, chat: string) =>
  page.evaluate(async (chat) => {
    const { thread } = (await (await fetch(`/api/inbox/threads/${chat}`)).json()) as { thread: { messages: { author: { kind: string }; body: string; attachments?: { name: string }[] }[] } };
    const m = thread.messages.at(-1)!;
    return { author: m.author.kind, body: m.body, files: (m.attachments ?? []).map((a) => a.name) };
  }, chat);

/** Enough words that the chat scrolls, so the person's message lands below the fold and the feed moves to it. */
const LONG = Array.from({ length: 14 }, (_, i) => `Thread ${i + 1}: the docs site rebuild is waiting on review, and the release notes draft needs one more pass before it ships.`).join('\n\n');

async function contextOf(browser: Browser, phone: boolean) {
  return browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
}

for (const phone of [true, false]) {
  const name = phone ? 'phone' : 'desktop';
  test(`${name}: the chat's foot is a thread's; picks wait as a draft, Reply opens the threads' reply box, and a file and Send go as in a thread`, async ({ browser }) => {
    const context = await contextOf(browser, phone);
    const page = await context.newPage();
    const shot = async (what: string) => {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${name}-${what}.png`) });
    };
    const press = (target: Locator) => (phone ? target.tap() : target.click());
    try {
      const { chat } = await openCoordinator(page, `ses-reply-${name}`);
      const foot = pane(page, chat).locator('.ib-pfoot');
      // No entry of its own: the thread's foot row, with Reply.
      await expect(foot.locator('.ib-co-input')).toHaveCount(0);
      await expect(foot.locator('[data-foot-row] [data-reply-button]')).toBeVisible();
      // Two picks wait as a draft, with Send, as in a thread.
      for (const option of ['Yes', 'Harbor']) await press(pane(page, chat).getByRole('radio', { name: option }));
      const reply = foot.locator('[data-reply-button]');
      if (phone) await expect(reply).toHaveAccessibleName(/^Draft 2: 2 picks/);
      else await expect(reply).toHaveText(/Edit draft/);
      await expect(foot.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
      await shot('1-foot-with-picks');

      // A tap opens the threads' reply box (never a file chooser), its field focused, the picks listed with it.
      let chooser = false;
      page.on('filechooser', () => (chooser = true));
      await press(reply);
      const box = foot.locator('.ib-rbox');
      await expect(box).toBeVisible();
      await expect(box.getByRole('textbox')).toBeFocused();
      expect(chooser).toBe(false);
      await box.getByRole('textbox').fill('Ship it after the docs land.');
      await box.locator('[data-reply-attach]').setInputFiles(NOTES);
      await expect(box.locator('[data-compose-file="done"]')).toHaveCount(1);
      await shot('2-reply-box');
      await press(box.getByRole('button', { name: /^Send/ }).first());

      // Sent as a thread's reply: the words, the picks and the file, from the person; the foot is Reply again.
      await expect.poll(async () => (await lastMessage(page, chat)).author, { timeout: 15_000 }).toBe('person');
      const sent = await lastMessage(page, chat);
      expect(sent.body).toContain('Ship it after the docs land.');
      expect(sent.body).toContain('Harbor');
      expect(sent.files).toEqual(['release-notes.md']);
      await expect(foot.locator('.ib-rbox')).toHaveCount(0);
      await expect(foot.locator('[data-reply-button]')).toHaveAccessibleName(/Reply/);
      await shot('3-sent');
    } finally {
      await context.close();
    }
  });
}

// The owner, 2026-12-14: "whenever I send a message, there's like a flash of a weird line border above the message".
// The person's message landed under the bar for a frame or two, and the bar began to fade in its "text under me"
// shadow. Every frame from Send until the message is drawn: no line and no shadow above the coordinator's box.
test('desktop: Send in the coordinator chat draws no line or shadow above the box in any frame', async ({ browser }) => {
  const context = await contextOf(browser, false);
  const page = await context.newPage();
  const { chat } = await openCoordinator(page, 'ses-flash', LONG);
  const p = pane(page, chat);
  await p.locator('.ib-pfoot [data-reply-button]').click();
  await p.locator('.ib-rbox').getByRole('textbox').fill('Ship it after the docs land.');
  await page.evaluate((chat) => {
    const pane = document.querySelector(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`)!;
    const seen: string[] = [];
    (window as unknown as { __lines: string[] }).__lines = seen;
    const t0 = performance.now();
    const look = () => {
      const foot = pane.querySelector<HTMLElement>(':scope > .ib-pfoot');
      if (foot) {
        const cs = getComputedStyle(foot);
        const line = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && !/(\/ 0\)|, 0\))$|transparent/.test(cs.borderTopColor);
        const shadow = cs.boxShadow !== 'none' && !/^(oklab|oklch|rgba)\([^)]*(\/ 0|, 0)\)/.test(cs.boxShadow);
        if (line || shadow) seen.push(`${Math.round(performance.now() - t0)}ms ${line ? `line ${cs.borderTopColor}` : ''} ${shadow ? `shadow ${cs.boxShadow}` : ''}`);
      }
      if (performance.now() - t0 < 2000) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, chat);
  await p.locator('.ib-rbox').getByRole('button', { name: /^Send/ }).first().click();
  await expect(p.locator('.ib-message[data-author="person"]').last()).toContainText('Ship it after the docs land.');
  await page.waitForTimeout(2100);
  expect(await page.evaluate(() => (window as unknown as { __lines: string[] }).__lines)).toEqual([]);
  await context.close();
});
