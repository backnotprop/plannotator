/**
 * The coordinator chat's reply box (docs/agent-guides/inbox-coordinator.md, "Chat"),
 * in WebKit against the compiled binary: a phone (390×844, touch) and a computer (1440×900).
 *
 * The shared field is always there. It takes focus on demand, grows with a draft and returns to one line at Send.
 * Picks, quotes and files travel with the reply.
 *
 * The foot floats over the feed, and no frame after Send draws a line in the feed or over the box. The
 * last message stays clear of it at the feed's end, a reply growing or the keyboard up, and so does "↓ N new".
 *
 * Pictures: PLANNOTATOR_COORDINATOR_REPLY_SHOTS (default .local/proof/coordinator-reply). With
 * PLANNOTATOR_COORDINATOR_REPLY_VIDEO=1 the Send tests also record there.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installFakePi } from '../helpers/fake-pi';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Locator, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_REPLY_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'coordinator-reply'));
const NOTES = { name: 'release-notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Release\n\nShip the docs first.\n') };

let url = '';
let pi: ReturnType<typeof installFakePi>;
let send: (session: string, subject: string, body: string) => Promise<string>;
/** The same agent's next message in its thread. */
let say: (session: string, thread: string, body: string) => Promise<void>;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('inbox-coordinator-reply-');
  const [home, dataDir, bin] = [join(root, 'home'), join(root, 'data'), join(root, 'bin')];
  // Under the test sandbox an Inbox starts agents from this home and PLANNOTATOR_TEST_LAUNCH_PATH alone.
  const agentsHome = join(dataDir, 'agents-home');
  for (const dir of [home, dataDir, bin, agentsHome]) mkdirSync(dir, { recursive: true });
  // An agent whose turn keeps running: two steps, then it holds.
  pi = installFakePi({ bin, state: join(root, 'fake-pi'), home: agentsHome });
  pi.configure({
    steps: [
      { waitMs: 200, event: { type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'docs/CHANGELOG.md' } } },
      { waitMs: 200, event: { type: 'tool_execution_end', toolCallId: 't1', result: { content: [] }, isError: false } },
    ],
    hold: true,
    answer: 'The changelog is ready.',
  });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxLaunch: { enabled: true } }));
  markTourDecided(dataDir);
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: realpathSync(home),
    SHELL: pi.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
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
  say = async (session, thread, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, reply_to: thread, body } } }),
    });
    expect(await res.text()).toContain('thread_id');
  };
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
  pi?.stopAll();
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
  test(`${name}: one tap types in the chat, and Send carries picks and a file`, async ({ browser }) => {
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
      const box = foot.locator('.ib-rbox');
      const field = box.getByRole('textbox');
      await expect(field).toBeVisible();
      await expect(field).not.toBeFocused();
      await expect(foot.locator('[data-reply-button], [data-reply-close]')).toHaveCount(0);
      await expect(field).toHaveAttribute('placeholder', /^Message .+/);
      const rest = (await box.boundingBox())!.height;
      await shot('1-rest');
      for (const option of ['Yes', 'Harbor']) await press(pane(page, chat).getByRole('radio', { name: option }));
      await expect(box.getByRole('button', { name: 'Send 2 answers', exact: true })).toBeEnabled();
      // A phone keeps the two answers behind one line, so they never take the room to type; a press opens them.
      if (phone) {
        const line = box.getByRole('button', { name: '2 answers go with this reply' });
        await expect(box.locator('[data-reply-answer]').first()).toBeHidden();
        await line.tap();
        await expect(box.locator('[data-reply-answer]')).toHaveCount(2);
        await expect(box.locator('[data-reply-answer]').first()).toBeVisible();
        await line.tap();
      }
      let chooser = false;
      page.on('filechooser', () => (chooser = true));
      await press(field);
      await expect(box.getByRole('textbox')).toBeFocused();
      expect(chooser).toBe(false);
      await box.getByRole('textbox').fill('Ship it after the docs land.');
      await box.locator('[data-reply-attach]').setInputFiles(NOTES);
      await expect(box.locator('[data-compose-file="done"]')).toHaveCount(1);
      await shot('2-reply-box');
      const send = box.getByRole('button', { name: /^Send/ }).first();
      await page.route(/\/messages\/[^/]+\/reply$/, route => route.fulfill({ status: 409, json: { error: 'Retry this reply.' } }), { times: 1 });
      await field.evaluate(el => el.addEventListener('blur', () => el.setAttribute('data-blurred', '')));
      await press(send);
      await expect(foot.getByText('Retry this reply.', { exact: false }).first()).toBeVisible();
      await expect(field).toHaveValue('Ship it after the docs land.');
      await expect(box.locator('[data-compose-file="done"]')).toHaveCount(1);
      await press(send);

      // Sent as a thread's reply: the words, the picks and the file, from the person; the same field is empty again.
      await expect.poll(async () => (await lastMessage(page, chat)).author, { timeout: 15_000 }).toBe('person');
      const sent = await lastMessage(page, chat);
      expect(sent.body).toContain('Ship it after the docs land.');
      expect(sent.body).toContain('Harbor');
      expect(sent.files).toEqual(['release-notes.md']);
      await expect(field).toBeVisible();
      await expect(field).toHaveValue('');
      await expect.poll(async () => (await box.boundingBox())?.height).toBe(rest);
      await shot('3-sent');
      await expect(field).toBeFocused();
      await expect(field).not.toHaveAttribute('data-blurred', '');
      await page.keyboard.type('Next message');
      await expect(field).toHaveValue('Next message');
    } finally {
      await context.close();
    }
  });
}

// The owner, 2026-12-14: "whenever I send a message, there's like a flash of a weird line border above the message".
// Two things drew one. While the agent worked, the reply still "Sending…" followed its working block and not a message,
// so it kept the thread's line over it until it landed. And as a sent message passed under the bar, the bar's "text
// under me" shadow began to fade in.
/** From now on, every frame: each line drawn across the feed, and any line or shadow of the foot, until `__stop`. */
const watchLines = (p: Locator) =>
  p.evaluate((pane) => {
    const seen = { lines: new Set<string>(), frames: 0, pending: 0, pendingUnderWork: 0, stop: false };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const visible = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return canvas.getImageData(0, 0, 1, 1).data[3]! > 0;
    };
    const side = (cs: CSSStyleDeclaration, which: 'top' | 'bottom' | 'left') =>
      parseFloat(cs.getPropertyValue(`border-${which}-width`)) > 0 && cs.getPropertyValue(`border-${which}-style`) !== 'none' && visible(cs.getPropertyValue(`border-${which}-color`));
    const look = () => {
      const body = pane.querySelector<HTMLElement>(':scope > .ib-pbody')!;
      const foot = pane.querySelector<HTMLElement>(':scope > .ib-pfoot')!;
      const pending = body.querySelector('[data-sending]');
      seen.frames += 1;
      if (pending) seen.pending += 1;
      if (pending && body.querySelector('[data-co-run-foot] .ib-run')) seen.pendingUnderWork += 1;
      const wide = body.clientWidth / 2;
      for (const el of body.querySelectorAll<HTMLElement>('*')) {
        const box = el.getBoundingClientRect();
        if (box.width < wide) continue;
        const name = `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}${el.hasAttribute('data-sending') ? '[sending]' : ''}`;
        const cs = getComputedStyle(el);
        // A card has all its sides; a rule across the feed has a top or a bottom only.
        if (!side(cs, 'left') && (side(cs, 'top') || side(cs, 'bottom'))) seen.lines.add(`${name}: border`);
        if (box.height > 0 && box.height <= 2 && visible(cs.backgroundColor)) seen.lines.add(`${name}: thin`);
      }
      const cs = getComputedStyle(foot);
      if (side(cs, 'top')) seen.lines.add('foot: border');
      if (cs.boxShadow !== 'none' && visible(cs.boxShadow.replace(/ -?[\d.]+px.*$/, ''))) seen.lines.add('foot: shadow');
      if (!seen.stop) requestAnimationFrame(look);
    };
    look();
  });
const linesSeen = (page: Page) =>
  page.evaluate(() => {
    const seen = (window as unknown as { __seen: { lines: Set<string>; frames: number; pending: number; pendingUnderWork: number; stop: boolean } }).__seen;
    seen.stop = true;
    return { lines: [...seen.lines], frames: seen.frames, pending: seen.pending, pendingUnderWork: seen.pendingUnderWork };
  });

/** The Send's own request takes a moment, as it does on a busy computer, so "Sending…" is on screen for many frames. */
const slowSend = (page: Page) =>
  page.route(/\/api\/inbox\/messages\/[^/]+\/reply$/, async (route) => {
    await new Promise((done) => setTimeout(done, 1_200));
    await route.continue();
  });

for (const scheme of ['light', 'dark'] as const) {
  const sendContext = (browser: Browser) =>
    browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: scheme,
      ...(process.env.PLANNOTATOR_COORDINATOR_REPLY_VIDEO ? { recordVideo: { dir: join(shots, `video-${scheme}`), size: { width: 1440, height: 900 } } } : {}),
    });

  test(`Send while the agent works (${scheme}): no line over the message on its way, nor over the box, in any frame`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await sendContext(browser);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    try {
      await page.goto(url);
      await page.locator('[data-coordinator-new]').first().click();
      const d = page.locator('dialog[data-compose]');
      await d.locator('[data-compose-to]').click();
      await d.locator('[data-compose-start="pi"]').click();
      await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos.');
      await d.getByRole('textbox', { name: 'Thread name' }).fill(`Release desk ${scheme}`);
      await d.locator('[data-compose-send]').click();
      await expect(d).toHaveCount(0);
      const p = page.locator('section.ib-pane[data-co-chat]').first();
      await expect(p.locator('.ib-pfoot [data-run-stop]')).toBeVisible({ timeout: 30_000 });
      const write = async (words: string) => {
        await p.getByRole('textbox', { name: /^(Reply|Message)/ }).fill(words);
      };
      // A chat of one message draws no lines at all (`ib-folding` is for two or more), so one reply lands first.
      await write('Start with the API repo.');
      await p.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
      await expect(p.locator('.ib-message[data-author="person"]:not([data-sending])')).toHaveCount(2, { timeout: 15_000 });
      await expect(p.locator('[data-sending]')).toHaveCount(0);
      await expect(p.locator('.ib-pfoot [data-run-stop]')).toBeVisible();
      await slowSend(page);
      await write('Wait for the signing fix, then ship.');
      await watchLines(p);
      await p.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
      await expect(p.locator('[data-sending]')).toBeVisible();
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `working-${scheme}-sending.png`) });
      await expect(p.locator('[data-sending]')).toHaveCount(0, { timeout: 15_000 });
      await expect(p.locator('.ib-message[data-author="person"]').last()).toContainText('Wait for the signing fix, then ship.');
      await page.waitForTimeout(800);
      const seen = await linesSeen(page);
      // It looked at the state the person saw: the reply on its way, under the working block.
      expect(seen.pendingUnderWork).toBeGreaterThan(5);
      expect(seen.lines).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('Send in a chat that scrolls: no line or shadow over the box, nor over the message, in any frame', async ({ browser }) => {
  const context = await contextOf(browser, false);
  const page = await context.newPage();
  try {
    const { chat } = await openCoordinator(page, 'ses-flash', LONG);
    const p = pane(page, chat);
    await slowSend(page);
    await p.getByRole('textbox', { name: /^(Reply|Message)/ }).fill('Ship it after the docs land.');
    await watchLines(p);
    await p.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(async () => (await lastMessage(page, chat)).body, { timeout: 15_000 }).toContain('Ship it after the docs land.');
    await expect(p.locator('[data-sending]')).toHaveCount(0, { timeout: 15_000 });
    await page.waitForTimeout(800);
    const seen = await linesSeen(page);
    expect(seen.pending).toBeGreaterThan(5);
    expect(seen.lines).toEqual([]);
  } finally {
    await context.close();
  }
});

/** The last message's lowest words and the top of the box's own edge, from the window's top, and how far the feed is from its end. */
const clearance = (p: Locator) =>
  p.evaluate((pane) => {
    const body = pane.querySelector<HTMLElement>(':scope > .ib-pbody')!;
    const last = [...body.querySelectorAll<HTMLElement>('[data-message-article]')].at(-1)!;
    const box = pane.querySelector<HTMLElement>(':scope > .ib-pfoot > .ib-rbox, :scope > .ib-pfoot > [data-foot-row]')!;
    // A foot scrolled inside itself (the keyboard up) starts at its own edge, not at the box's.
    const edge = Math.max(box.getBoundingClientRect().top, pane.querySelector(':scope > .ib-pfoot')!.getBoundingClientRect().top);
    return { over: last.getBoundingClientRect().bottom - edge, left: body.scrollHeight - body.clientHeight - body.scrollTop, top: body.scrollTop };
  });
const toEnd = (p: Locator) => p.locator(':scope > .ib-pbody').evaluate((body) => void (body.scrollTop = body.scrollHeight));
const DRAFT = Array.from({ length: 7 }, (_, i) => `Line ${i + 1} of a longer reply.`).join('\n');

for (const phone of [true, false]) {
  const name = phone ? 'phone' : 'desktop';
  test(`${name}: at the end of a long chat the last message stays clear of the box as a reply grows; read higher up, nothing moves`, async ({ browser }) => {
    const context = await contextOf(browser, phone);
    const page = await context.newPage();
    try {
      const { chat } = await openCoordinator(page, `ses-clear-${name}`, LONG);
      const p = pane(page, chat);
      const press = (target: Locator) => (phone ? target.tap() : target.click());
      await toEnd(p);
      expect((await clearance(p)).over).toBeLessThanOrEqual(0);
      const field = p.locator('.ib-rbox').getByRole('textbox');
      await expect(field).not.toBeFocused();
      await press(field);
      await expect(field).toBeFocused();
      const held = async () => {
        await expect.poll(async () => (await clearance(p)).left, { timeout: 5_000 }).toBeLessThanOrEqual(1);
        expect((await clearance(p)).over).toBeLessThanOrEqual(0);
      };
      await held();
      const before = (await p.locator('.ib-rbox').boundingBox())!.height;
      await field.fill(DRAFT);
      expect((await p.locator('.ib-rbox').boundingBox())!.height).toBeGreaterThan(before + 40);
      await held();
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${name}-5-long-reply-at-the-end.png`) });

      // Higher up: the same growth moves nothing.
      await field.fill('');
      await p.locator(':scope > .ib-pbody').evaluate((body) => void (body.scrollTop = 120));
      const { top } = await clearance(p);
      await field.fill(DRAFT);
      await page.waitForTimeout(300);
      expect((await clearance(p)).top).toBe(top);

      // What takes the thread's own padding leaves the box's room: decision mode's pill, and a short screen's keyboard
      // (phone.ts sets its mark only where the system's keyboard is; the rule is the page's).
      const rules: [string, () => Promise<unknown>][] = [
        ['the decision pill', () => page.evaluate(() => void document.querySelector('.pn-inbox')!.appendChild(Object.assign(document.createElement('i'), { className: 'ib-dm-pill', hidden: true })))],
        ...(phone ? [['the keyboard', () => page.evaluate(() => void (document.documentElement.dataset.ibKeyboardPin = 'tight'))] as [string, () => Promise<unknown>]] : []),
      ];
      for (const [what, on] of rules) {
        await on();
        if (what === 'the keyboard') await page.setViewportSize({ width: 390, height: 380 });
        await page.waitForTimeout(300);
        await toEnd(p);
        expect((await clearance(p)).over, what).toBeLessThanOrEqual(0);
        await page.screenshot({ path: join(shots, `${name}-6-clear-with-${what.replaceAll(' ', '-')}.png`) });
      }
    } finally {
      await context.close();
    }
  });

  test(`${name}: a message that arrives out of view offers one way to it, clear of the box; a pick that was not saved says so on a solid ground`, async ({ browser }) => {
    const context = await contextOf(browser, phone);
    const page = await context.newPage();
    try {
      const { chat } = await openCoordinator(page, `ses-new-${name}`, `${LONG}\n\n${QUESTIONS}`);
      const p = pane(page, chat);
      const press = (target: Locator) => (phone ? target.tap() : target.click());
      await p.locator(':scope > .ib-pbody').evaluate((body) => void (body.scrollTop = 0));
      await say(`ses-new-${name}`, chat, LONG);
      const pill = p.locator('[data-new-pill]:not([aria-hidden="true"])');
      await expect(pill).toHaveCount(1, { timeout: 20_000 });
      const clear = async () => {
        const [a, b] = [(await pill.boundingBox())!, (await p.locator(':scope > .ib-pfoot').boundingBox())!];
        if (a.x + a.width <= b.x || b.x + b.width <= a.x) return;
        // Just over the foot (the box and the line's room): not adrift in the middle of the messages.
        expect(b.y - (a.y + a.height)).toBeGreaterThanOrEqual(4);
        expect(b.y - (a.y + a.height)).toBeLessThanOrEqual(40);
      };
      await clear();
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${name}-7-new-message-button.png`) });
      await p.locator('.ib-rbox').getByRole('textbox').fill(DRAFT);
      await expect(pill).toHaveCount(1);
      await clear();
      await page.screenshot({ path: join(shots, `${name}-8-new-message-button-over-the-box.png`) });
      // The browser's own press lands on it: nothing lies over it.
      await press(pill);
      await expect(pill).toHaveCount(0);

      await page.reload();
      await expect(p.locator('[data-co-head]')).toBeVisible({ timeout: 30_000 });
      await page.route(/\/picks$/, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'store_failed', message: 'The pick was not saved.' }) }));
      await press(p.getByRole('radio', { name: 'Yes' }));
      const error = p.locator('.ib-pfoot').getByRole('alert');
      await expect(error.first()).toBeVisible({ timeout: 15_000 });
      // The feed ends inside the box: no message shows between it and a line under it.
      const [feed, box] = [(await p.locator(':scope > .ib-pbody').boundingBox())!, (await p.locator(':scope > .ib-pfoot > .ib-rbox, :scope > .ib-pfoot > .ib-footrow').last().boundingBox())!];
      expect(feed.y + feed.height).toBeLessThanOrEqual(box.y + box.height);
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(200);
        // What is drawn behind its words: its own opaque ground, or a parent's inside the foot.
        const solid = await error.first().evaluate((el) => {
          const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
          for (let at: HTMLElement | null = el as HTMLElement; at && !at.classList.contains('ib-pfoot'); at = at.parentElement) {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = getComputedStyle(at).backgroundColor;
            canvas.fillRect(0, 0, 1, 1);
            if (canvas.getImageData(0, 0, 1, 1).data[3] === 255) return true;
          }
          return false;
        });
        expect(solid, scheme).toBe(true);
        await page.screenshot({ path: join(shots, `${name}-9-pick-not-saved-${scheme}.png`) });
      }
    } finally {
      await context.close();
    }
  });
}

test('at 360 px the open question count and Send share one row under the field, inside the box', async ({ browser }) => {
  const context = await contextOf(browser, true);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 360, height: 740 });
    const { chat } = await openCoordinator(page, 'ses-narrow-foot', QUESTIONS);
    const foot = pane(page, chat).locator('.ib-rbox');
    const reply = foot.getByRole('textbox');
    const questions = foot.locator('[data-open-questions]');
    const checkRow = async () => {
      await expect(questions).toBeVisible();
      await expect(questions).toContainText('2');
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expect.poll(async () => {
        const [field, count, send, box] = await Promise.all([reply, questions, foot.locator('[data-chat-action]'), foot].map((l) => l.boundingBox()));
        return field && count && send && box
          && count.y >= field.y + field.height - 1
          && Math.abs(count.y + count.height / 2 - send.y - send.height / 2) < 3
          && send.x + send.width <= box.x + box.width;
      }).toBe(true);
    };
    // Closed, the box holds no count; words open it.
    await expect(questions).toBeHidden();
    await reply.fill('Y');
    await checkRow();
    await reply.fill('');
    await reply.tap();
    const box = pane(page, chat).locator('.ib-rbox');
    const field = box.getByRole('textbox');
    await expect(field).toBeFocused();
    const action = box.locator('[data-chat-action]');
    const empty = (await action.boundingBox())!;
    await field.fill('Y');
    await expect(action.locator('button')).toBeEnabled();
    expect(await action.boundingBox()).toEqual(empty);
    await field.fill('');
    await field.press('Escape');
    await expect(field).not.toBeFocused();
    await expect(questions).toBeHidden();
  } finally {
    await context.close();
  }
});

test('clearing the coordinator field removes the saved draft and native undo brings the words back', async ({ browser }) => {
  const context = await contextOf(browser, false);
  const page = await context.newPage();
  try {
    const { chat } = await openCoordinator(page, 'ses-clear-undo', 'The release is ready.');
    const foot = pane(page, chat).locator('.ib-pfoot');
    await foot.getByRole('textbox').click();
    const field = foot.getByRole('textbox');
    const draft = () => page.evaluate(async (id) => {
      const result = await (await fetch(`/api/inbox/threads/${id}/draft`)).json();
      return result.draft?.body ?? null;
    }, chat);
    await expect(field).toBeFocused();
    await field.pressSequentially('Check the notes');
    await expect.poll(draft).toBe('Check the notes');
    await field.selectText();
    await field.press('Backspace');
    await expect.poll(draft).toBeNull();
    await expect(field).toBeFocused();
    await field.press('ControlOrMeta+z');
    await expect(field).toHaveValue('Check the notes');
    await expect.poll(draft).toBe('Check the notes');
    const add = foot.getByRole('button', { name: 'Add', exact: true });
    await add.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Attach a file' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Skills' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
    await expect(field).toHaveValue('Check the notes');
  } finally {
    await context.close();
  }
});

test('a coordinator draft survives Escape and reload, and Reply quotes the latest message in the same field', async ({ browser }) => {
  const context = await contextOf(browser, false);
  const page = await context.newPage();
  try {
    const session = 'ses-chat-focus';
    const { chat } = await openCoordinator(page, session, 'The release notes are ready.');
    const p = pane(page, chat);
    const field = p.locator('.ib-rbox textarea');
    await expect(field).toBeVisible();
    await expect(field).not.toBeFocused();
    // No 👍 in a coordinator's box (the person, 2026-12-15); it stays on a message.
    await expect(p.locator('.ib-rbox [data-ack]')).toHaveCount(0);
    await field.click();
    const draft = 'Check the dates before publishing.';
    await field.fill(draft);
    await field.press('Escape');
    await expect(field).not.toBeFocused();
    await expect(field).toHaveValue(draft);
    await page.keyboard.press('r');
    await expect(field).toBeFocused();
    await field.press('Escape');
    await say(session, chat, 'The examples are ready too.');
    await expect(p.getByText('The examples are ready too.').first()).toBeVisible();
    await expect(field).not.toBeFocused();
    await page.reload();
    await expect(field).toHaveValue(draft);
    await expect(field).not.toBeFocused();
    const latest = p.locator('article[data-author="agent"]').last();
    await latest.hover();
    await latest.locator('[data-message-reply]').click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(draft);
    await expect(p.locator('[data-reply-quote]')).toContainText('The examples are ready too.');
  } finally {
    await context.close();
  }
});

// A person who opens the chat and scrolls straight to its end stays there: nothing in it is drawn or grows after its
// first frame (coordinator/chatReady.ts). The coordinator's first message, its look and its agents came late and left
// the view 54 to 610 px short.
for (const phone of [true, false]) {
  const name = phone ? 'phone' : 'desktop';
  test(`${name}: scrolled to the end the moment the chat shows, the view stays at the end`, async ({ browser }) => {
    const context = await contextOf(browser, phone);
    const page = await context.newPage();
    try {
      const { chat } = await openCoordinator(page, `ses-straight-${name}`, LONG);
      const body = pane(page, chat).locator(':scope > .ib-pbody');
      for (let i = 0; i < 3; i++) {
        await page.reload();
        await expect(body.locator(':scope > *').first()).toBeAttached({ timeout: 30_000 });
        if (phone) {
          await body.evaluate((b) => {
            b.dispatchEvent(new Event('touchmove', { bubbles: true }));
            b.scrollTop = b.scrollHeight;
          });
        } else {
          const box = (await body.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + 200);
          await page.mouse.wheel(0, 50_000);
        }
        await page.waitForTimeout(3000);
        expect(await body.evaluate((b) => b.scrollHeight - b.clientHeight - b.scrollTop), `try ${i + 1}`).toBeLessThanOrEqual(2);
      }
    } finally {
      await context.close();
    }
  });
}
