/**
 * In a coordinator's chat Enter sends (docs/agent-guides/inbox-messages.md, "In a coordinator's chat, Enter sends"), in
 * a real browser against the compiled binary, in Chromium and in WebKit (playwright.config.ts).
 *
 * What only a browser shows: the key's own default (a new line, or none) in a real field, a held Enter, a paste, the
 * field keeping focus through a Send so a second Enter lands nowhere else, an input method's Enter, and a phone.
 *
 * Temp HOME and PLANNOTATOR_DATA_DIR; the sessions are this file's own bridge polls.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Locator, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? resolve(__dirname, '../../.local/plannotator'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SKILLS = [{ name: 'readback', root: 'claude', description: 'Read it back', humanOnly: false }];
const HELPER = 'ses-enter-helper';

let url = '';
let port = 0;
let token = '';
let folder = '';
let stopped = false;

/** A running session: it polls the bridge and takes what it is handed, so it can be tagged and a reply reaches it. */
function holdSession(session: string, host: string, label: string): void {
  const bridge = (path: string, body: object) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  void (async () => {
    while (!stopped) {
      const answer = (await bridge('/api/inbox/bridge/poll', { session, host, label, project_path: folder, started_at: Date.now() - 2_400_000, busy: false, waitMs: 2_000, tags: true }).then((r) => r.json(), () => null)) as { commands?: { id: string }[] } | null;
      for (const command of answer?.commands ?? []) await bridge('/api/inbox/bridge/event', { session, host, type: 'delivered', id: command.id }).catch(() => null);
      if (!answer) await new Promise((r) => setTimeout(r, 200));
    }
  })();
}

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  stopped = false;
  const root = inboxScratch('inbox-coordinator-enter-');
  const [home, dataDir] = [join(root, 'home'), join(root, 'data')];
  for (const dir of [home, dataDir, join(home, 'harbor')]) mkdirSync(dir, { recursive: true });
  folder = realpathSync(join(home, 'harbor'));
  writeFileSync(join(folder, 'shot.png'), PNG);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify(E2E_LAUNCH_OFF));
  markTourDecided(dataDir);
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: realpathSync(home),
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
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  ({ port, token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string });
  holdSession(HELPER, 'pi', 'Docs helper');
});

test.afterAll(async () => {
  stopped = true;
  await removeInboxScratch();
});

const PLAIN = 'The release is nearly there.';
const QUESTION = PLAIN + '\n\n:::question\nShip the docs tonight?\n\n- [ ] Yes\n- [ ] No\n:::';

type Told = { author: { kind: string }; body: string; coordinator_note?: unknown; attachments?: { id: string; name: string }[] };
const messages = async (chat: string) => ((await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${chat}`)).json()) as { thread: { messages: Told[] } }).thread.messages;
/** What the person sent: not the note that made the chat a coordinator's. */
const sent = async (chat: string) => (await messages(chat)).filter((m) => m.author.kind === 'person' && !m.coordinator_note).map((m) => m.body);

let askers = 0;
/** A thread of its own running session: a session runs one coordinator's chat. */
async function newThread(subject: string, body: string): Promise<string> {
  const asker = `ses-enter-asker-${(askers += 1)}`;
  holdSession(asker, 'claude-code', `Release desk ${askers}`);
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: asker, subject, body, attachments: [join(folder, 'shot.png')] } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
}

interface Chat {
  page: Page;
  chat: string;
  field: Locator;
  foot: Locator;
  close: () => Promise<void>;
}

/** A thread open in the window, a coordinator's chat unless `ordinary`, its box focused. */
async function open(browser: Browser, name: string, { phone = false, ordinary = false, body = PLAIN } = {}): Promise<Chat> {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  await context.route(/\/api\/inbox\/skills(\?.*)?$/, (route) => route.fulfill({ json: { skills: SKILLS } }));
  const page = await context.newPage();
  const chat = await newThread(`${name} ${Date.now()}`, body);
  await page.goto(`${url}#thread=${chat}`);
  const pane = page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);
  await expect(pane).toBeVisible({ timeout: 30_000 });
  if (ordinary) {
    await pane.locator('[data-reply-button]').first().click();
  } else {
    const made = await page.evaluate(async (thread) => {
      const { serverSession } = (await (await fetch('/api/inbox/coordinators')).json()) as { serverSession: string };
      return (await fetch('/api/inbox/coordinators', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread_id: thread, serverSession }) })).status;
    }, chat);
    expect(made, 'the chat is a coordinator’s').toBeLessThan(300);
    await page.reload();
    await expect(pane.locator('[data-co-head]')).toBeVisible({ timeout: 30_000 });
  }
  const field = pane.locator('.ib-rbox textarea').first();
  await (phone ? field.tap() : field.click());
  await expect(field).toBeFocused();
  return { page, chat, field, foot: pane.locator('.ib-pfoot'), close: () => context.close() };
}

/** Nothing the window opens on a key is up, and the box still has the person's caret. */
async function stillWriting({ page, field }: Chat) {
  await expect(field).toBeFocused();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

test('Enter sends; a second one, a held one and an empty box send nothing more and leave the caret where it was', async ({ browser }) => {
  const c = await open(browser, 'Enter sends');
  const { page, chat, field, foot } = c;
  try {
    // Nothing to send: no new line, no message, no complaint.
    await page.keyboard.press('Enter');
    await expect(field).toHaveValue('');
    await page.route(/\/messages\/[^/]+\/reply$/, async (route) => {
      await new Promise((done) => setTimeout(done, 700));
      await route.continue();
    });
    await page.keyboard.type('Ship it after the docs land.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    // Held down: the browser repeats the key.
    await page.keyboard.down('Enter');
    for (let i = 0; i < 5; i += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(field).toHaveValue('');
    await stillWriting(c);
    // Written while the first is on its way: its own message.
    await page.keyboard.type('And tell me when.');
    await expect(field).toHaveValue('And tell me when.');
    await page.keyboard.press('Enter');
    await expect.poll(() => sent(chat), { timeout: 20_000 }).toEqual(['Ship it after the docs land.', 'And tell me when.']);
    await page.keyboard.type('One more.');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => sent(chat), { timeout: 20_000 }).toHaveLength(3);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    expect(await sent(chat)).toHaveLength(3);
    await expect(field).toHaveValue('');
    await expect(foot.locator('[role="alert"]:visible')).toHaveCount(0);
    await stillWriting(c);
  } finally {
    await c.close();
  }
});

test('Shift+Enter, a list, a paste and an open code block keep their lines; Enter sends them as written', async ({ browser }) => {
  const c = await open(browser, 'Lines');
  const { page, chat, field } = c;
  try {
    await page.keyboard.type('- docs');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('- notes');
    await expect(field).toHaveValue('- docs\n- notes');
    // A paste with line breaks: cut and put back by the browser itself.
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('ControlOrMeta+X');
    await expect(field).toHaveValue('');
    await page.keyboard.press('ControlOrMeta+V');
    await expect(field).toHaveValue('- docs\n- notes');
    expect(await sent(chat)).toHaveLength(0);
    await page.keyboard.press('Enter');
    await expect.poll(() => sent(chat), { timeout: 20_000 }).toEqual(['- docs\n- notes']);

    await page.keyboard.type('```');
    await page.keyboard.press('Enter');
    await page.keyboard.type('bun test');
    await page.keyboard.press('Enter');
    await page.keyboard.type('```');
    await expect(field).toHaveValue('```\nbun test\n```');
    expect(await sent(chat)).toHaveLength(1);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sent(chat)).at(-1), { timeout: 20_000 }).toBe('```\nbun test\n```');
  } finally {
    await c.close();
  }
});

test('Enter that picks a skill or an agent, or ends an input method’s word, does not send', async ({ browser }) => {
  const c = await open(browser, 'Picks');
  const { page, chat, field } = c;
  try {
    await page.keyboard.type('Use /read');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(field).toHaveValue('Use /readback ');
    await page.keyboard.type('and ask @Docs');
    await expect(page.locator('[data-tag-picker]')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-tag-picker]')).toHaveCount(0);
    await expect(field).toHaveValue(/and ask @.+ $/);
    expect(await sent(chat)).toHaveLength(0);

    // An input method's own Enter, as Chromium (`isComposing`) and Safari (key code 229) report it.
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      const kept = await field.evaluate((el, init) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })), init);
      expect(kept).toBe(true);
    }
    await page.waitForTimeout(500);
    expect(await sent(chat)).toHaveLength(0);
    await page.keyboard.press('Enter');
    await expect.poll(() => sent(chat), { timeout: 20_000 }).toHaveLength(1);
  } finally {
    await c.close();
  }
});

test('picked answers go along with Enter', async ({ browser }) => {
  const c = await open(browser, 'Picked', { body: QUESTION });
  const { page, chat, field, foot } = c;
  try {
    await page.getByRole('radio', { name: 'Yes' }).first().click();
    await expect(foot.locator('[data-reply-send]')).toBeEnabled();
    await field.click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sent(chat)).join('\n'), { timeout: 20_000 }).toContain('Yes');
  } finally {
    await c.close();
  }
});

test('while a file uploads, Enter does what a press of Send does then', async ({ browser }) => {
  /** What the person has in front of them after `press` with a file still on its way, and the file once it is there. */
  const after = async (name: string, press: (c: Chat) => Promise<void>) => {
    const c = await open(browser, name);
    const { page, chat, field, foot } = c;
    try {
      let release = () => {};
      const held = new Promise<void>((done) => (release = done));
      await page.route(/\/api\/inbox\/uploads/, async (route) => {
        if (route.request().method() === 'POST') await held;
        await route.continue();
      });
      await page.keyboard.type('Here are the notes.');
      await foot.locator('[data-reply-attach]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n') });
      await expect(foot.locator('[data-compose-file]')).toHaveCount(1);
      await field.focus();
      await press(c);
      await page.waitForTimeout(700);
      const seen = { words: await field.inputValue(), line: await foot.locator('[role="alert"]:visible').allInnerTexts(), sent: (await sent(chat)).length };
      release();
      // Held back until then: the same press again takes it.
      if (seen.words !== '') {
        await expect(foot.locator('[data-compose-file="done"]')).toHaveCount(1);
        await press(c);
      }
      await expect.poll(async () => (await messages(chat)).at(-1)!.attachments?.map((a) => a.name), { timeout: 20_000 }).toEqual(['notes.md']);
      return { ...seen, sentInTheEnd: (await sent(chat)).length };
    } finally {
      await c.close();
    }
  };
  const bySend = await after('By Send', ({ foot }) => foot.locator('[data-reply-send]').click());
  const byEnter = await after('By Enter', async ({ page, field }) => {
    await field.focus();
    await page.keyboard.press('Enter');
  });
  expect(byEnter).toEqual(bySend);
  expect(byEnter.sentInTheEnd).toBe(1);
});

test('over a full-screen file the same chat’s box sends on Enter too', async ({ browser }) => {
  const c = await open(browser, 'Full screen');
  const { page, chat } = c;
  try {
    const file = (await messages(chat))[0]!.attachments![0]!.id;
    await page.goto(`${url}#thread=${chat}&file=${file}&view=full`);
    const card = page.locator('[data-fcomp]');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.locator('[data-fcomp-mode="reply"]').click();
    const field = card.locator('[data-fcomp-field] textarea');
    await field.click();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Looks right.');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Ship it.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(() => sent(chat), { timeout: 20_000 }).toEqual(['Looks right.\nShip it.']);
    await expect(field).toHaveValue('');
    await expect(card).toBeVisible();
  } finally {
    await c.close();
  }
});

for (const [name, options] of [['on a phone', { phone: true }], ['in an ordinary thread', { ordinary: true }]] as const) {
  test(`${name} Enter stays a new line`, async ({ browser }) => {
    const c = await open(browser, name, options);
    try {
      await c.page.keyboard.type('one');
      await c.page.keyboard.press('Enter');
      await c.page.keyboard.type('two');
      await expect(c.field).toHaveValue('one\ntwo');
      await c.page.waitForTimeout(500);
      expect(await sent(c.chat)).toHaveLength(0);
    } finally {
      await c.close();
    }
  });
}
