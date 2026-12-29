/**
 * After Send, the thread is at its very end: the message sent wholly in view above the reply box, the agent's working
 * line under it, and the view stays there as that line and the first reply arrive, until the person scrolls up.
 *
 * The owner, 2026-12-14: "After sending a message, I want it to auto-scroll me down. I don't like the whole half-scroll
 * thing it does, it's annoying." The view was scrolled at two moments of a Send (the press and the landing), so what
 * came later (the working line, the box closing, the reply) was left below it, and the reply was followed only far
 * enough to show its first lines.
 *
 * In a real browser, against two compiled Inboxes on loopback, linked both ways through the real CLI pairing. Each has
 * a coordinator chat and an ordinary thread, both started from its own window with a fake Pi (tests/helpers/fake-pi/).
 * Every case is driven from Studio's window, on a computer and on a phone: Studio's two threads, then Laptop's two.
 * Chromium and WebKit (no scroll anchoring there, as on an iPhone).
 *
 * Measured after each frame is painted (`watchEnd`), from before the press, not only at the end. SEND_END_SHOTS=<dir> also writes a video of
 * each desktop case. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, devices, type Browser, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { markTourDecided } from '../helpers/tour-decided';
import { nextPostAnswer } from './page-answer';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.SEND_END_SHOTS ? resolve(process.env.SEND_END_SHOTS) : null;
const CLOSED = 'http://127.0.0.1:9';
/** A few px: sub-pixel line heights on a phone's screen. */
const NEAR = 4;

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  fake: FakePi;
  project: string;
  id: string;
  url: string;
  base: string;
  chat: string;
  thread: string;
}
let studio: Machine;
let laptop: Machine;
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-send-end-${name.toLowerCase()}-`);
  const [home, bin, dataDir] = [join(root, 'home'), join(root, 'bin'), join(root, 'data')];
  // Under the test sandbox (linking over loopback needs it) an Inbox starts agents from this home and this PATH alone.
  const agentsHome = join(dataDir, 'agents-home');
  for (const dir of [home, bin, agentsHome]) mkdirSync(dir, { recursive: true });
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home: agentsHome, config: { workMs: 300, answer: 'On it.' } });
  // Never a real tailscale: one that only fails.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const project = join(realpathSync(home), 'code', name === 'Studio' ? 'harbor' : 'quill');
  mkdirSync(project, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: project, env: { PATH: '/usr/bin:/bin', HOME: home } });
  return {
    name, root, dataDir, fake, project, id: '', url: '', base: '', chat: '', thread: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: realpathSync(home), SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${m.base}${path}`)).json()) as T;

type Wire = { id: string; body: string; delivery?: object; author: { kind: string; host?: string; session?: string } };
const messages = async (m: Machine, thread: string) => (await read<{ thread: { messages: Wire[] } }>(m, `/api/inbox/threads/${thread}`)).thread.messages;

/** An agent on `m` writes (its `send_message`); the thread it is in. */
async function say(m: Machine, args: Record<string, unknown>, meta?: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${m.base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: m.project, agent_host: 'pi', ...args }, ...(meta ? { _meta: meta } : {}) } }),
  });
  expect(res.ok).toBe(true);
  return (await res.text()).match(/thread (msg_\w+)/)![1]!;
}

/** The thread's own agent writes in it, between the person's messages. */
async function sayIn(m: Machine, thread: string, body: string): Promise<void> {
  const all = await messages(m, thread);
  const agent = all.findLast((x) => x.author.kind === 'agent')!;
  await say(m, { reply_to: all.at(-1)!.id, agent_session: agent.author.session, body });
}

const LINE = 'the docs site rebuild waits on review, and the release notes need one more pass before they ship.';
const paragraphs = (n: number, what: string) => Array.from({ length: n }, (_, i) => `${what} ${i + 1}: ${LINE}`).join('\n\n');

/** From `m`'s own window: a coordinator, or an ordinary thread, with Pi; its first answer in, then enough written to scroll. */
async function startWith(page: Page, m: Machine, coordinator: boolean): Promise<string> {
  await page.goto(m.url);
  await page.locator(coordinator ? '[data-coordinator-new]' : '[data-window-strip] [data-open-compose]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill(`Look after the release on ${m.name}.`);
  if (coordinator) await d.getByRole('textbox', { name: 'Thread name' }).fill(`${m.name} desk`);
  const answer = await nextPostAnswer<{ thread_id: string }>(page, '/api/inbox/messages');
  await d.locator('[data-compose-send]').click();
  const thread = (await answer()).thread_id;
  await expect.poll(async () => (await messages(m, thread)).some((x) => x.author.kind === 'agent'), { timeout: 60_000 }).toBe(true);
  for (let i = 0; i < 3; i += 1) await sayIn(m, thread, paragraphs(8, `Update ${i + 1}, thread`));
  return thread;
}

/** The threads of two agents that left (`askAndLeave`). */
let left: [string, string];
/** An agent the Inbox did not start: connected once, it asks as a session a reply wakes (only such a one is ever called ended), and is not heard from again. */
async function askAndLeave(m: Machine, session: string): Promise<string> {
  const { port, token } = JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const poll = await fetch(`http://127.0.0.1:${port}/api/inbox/bridge/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ session, host: 'pi', waitMs: 500, tags: true, project_path: m.project, started_at: Date.now(), busy: false, idle_since: Date.now() }),
  });
  expect(poll.status).toBe(200);
  await poll.text();
  return say(m, { subject: 'The mirror is stale', body: 'The package mirror is two days old. Shall I rebuild it?', agent_session: session }, { 'ai.plannotator/inbox-wakes': true });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  for (const m of [studio, laptop]) {
    const run = cli(m, '--background');
    rememberInboxOf(m.dataDir);
    expect(run.status, run.stderr).toBe(0);
    m.url = run.stdout.trim();
    m.base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
    m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health')).inbox_id;
    await say(m, { body: `${m.name} is ready.`, agent_session: `ses-seed-${m.name}` });
  }
  left = [await askAndLeave(studio, 'pi-session-gone'), await askAndLeave(studio, 'pi-session-gone-too')];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  for (const m of [studio, laptop]) {
    m.chat = await startWith(page, m, true);
    m.thread = await startWith(page, m, false);
  }
  await context.close();
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.stderr).toBe(0);
  const linked = cli(studio, 'link', offered.stdout.trim(), '--address', laptop.base, '--back', studio.base);
  expect(linked.status, linked.stderr).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((x) => x.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
});

test.afterAll(async () => {
  for (const m of [studio, laptop]) m?.fake.stopAll();
  await removeInboxScratch();
});

/** How far the view is from the thread's end, and whether the person's message with `words` is wholly in it, above the foot's boxes. */
const measure = (pane: Locator, words: string) =>
  pane.evaluate((section, words) => {
    const body = section.querySelector<HTMLElement>('.ib-pbody')!;
    const view = body.getBoundingClientRect();
    const foot = section.querySelector(':scope > .ib-pfoot')!;
    const over = Math.min(view.bottom, ...[...foot.children].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 1).map((r) => r.top));
    const mine = [...body.querySelectorAll<HTMLElement>('article[data-author="person"]')].filter((a) => a.textContent?.includes(words)).at(-1);
    const box = mine?.querySelector('.ib-body')?.getBoundingClientRect();
    const run = foot.querySelector('[data-work-strip]')?.getBoundingClientRect();
    const reply = foot.querySelector('.ib-footrow, .ib-rbox')?.getBoundingClientRect();
    return {
      gap: Math.round(body.scrollHeight - body.scrollTop - body.clientHeight),
      sentInView: !!box && box.height > 0 && box.top >= view.top - 1 && box.bottom <= over + 1,
      workingInView: !!run && run.height > 0 && run.top >= view.top - 1 && run.bottom <= (reply?.top ?? innerHeight) + 1,
    };
  }, words);

/** Its agent at work, as the pane knows it: a coordinator's chat draws a line for it, an ordinary thread nothing. */
const atWork = (pane: Locator, at: 'thread' | 'chat') =>
  at === 'chat' ? expect(pane.locator('[data-work-strip]:not([data-work-sending])').last()).toBeVisible({ timeout: 30_000 }) : expect(pane.locator('[data-run="working"]').last()).toBeAttached({ timeout: 30_000 });

type Frame = { at: number; top: number; gap: number; after: number };

/**
 * Every frame from now on as it was drawn: where the view is and how far from the end. `stop` gives the frames.
 * An IntersectionObserver's first answer holds the boxes as they are after the frame's own resize observers and right
 * before its paint. Reading the layout in a task after the frame (`after`) also sees a change the next frame corrects
 * before it is drawn, so that one is kept for a failure's words only.
 */
async function watchEnd(pane: Locator): Promise<() => Promise<Frame[]>> {
  await pane.evaluate((section) => {
    const body = section.querySelector<HTMLElement>('.ib-pbody')!;
    const seen = { on: true, frames: [] as Frame[] };
    (window as unknown as { __end: typeof seen }).__end = seen;
    const t0 = performance.now();
    const room = () => parseFloat(getComputedStyle(body).paddingBottom) || 0;
    const look = (now: number) => {
      if (!seen.on) return;
      const [first, last] = [body.firstElementChild!, body.lastElementChild!];
      const before = room();
      // What turns the first part's place in the view into a scroll position.
      const base = body.scrollTop + first.getBoundingClientRect().top - body.getBoundingClientRect().top;
      const drawn = new IntersectionObserver((entries) => {
        drawn.disconnect();
        const view = entries.find((e) => e.target === body);
        const end = entries.find((e) => e.target === last);
        const start = entries.find((e) => e.target === first);
        if (!view || !start || !end || !last.isConnected) return;
        const past = end.boundingClientRect.bottom - view.boundingClientRect.bottom;
        // The room under the last message can change within the frame (the floating foot): either side of it is the end.
        const gaps = [past + before, past + room()];
        seen.frames.push({
          at: Math.round(now - t0),
          top: Math.round(base + view.boundingClientRect.top - start.boundingClientRect.top),
          gap: Math.round(gaps.sort((a, b) => Math.abs(a) - Math.abs(b))[0]!),
          after: Math.round(body.scrollHeight - body.scrollTop - body.clientHeight),
        });
      });
      for (const el of new Set([body, first, last])) drawn.observe(el);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return () =>
    pane.page().evaluate(() => {
      const seen = (window as unknown as { __end: { on: boolean; frames: Frame[] } }).__end;
      seen.on = false;
      // Two frames' measurements can be handed over in either order: they are read in the order they were drawn.
      return seen.frames.sort((a, b) => a.at - b.at);
    });
}

/** The frames short of the end, as words for a failure. */
const short = (frames: Frame[]) => frames.filter((f) => f.gap > NEAR).map((f) => `${f.at} ms: ${f.gap} px short (first frame looked at: ${frames[0]!.at} ms)`).slice(0, 12);

// Navigation can still be laying out the editor. Require the resting field
// before typing, then check the same height from the first frame of Send.
async function restingChat(pane: Locator, phone: boolean) {
  const height = phone ? 54 : 52.5;
  await expect(pane).toHaveAttribute('data-co-chat', '');
  await expect(pane.locator('.ib-rbox textarea')).toHaveValue('');
  await expect(pane.locator('.ib-rbox')).toHaveCSS('height', `${height}px`);
  return height;
}

/** Put words in the field. Keep the press separate so a watch can start before it. */
async function write(pane: Locator, words: string, phone: boolean): Promise<{ press: () => Promise<void> }> {
  const hit = (target: Locator) => (phone ? target.tap() : target.click());
  if (await pane.getAttribute('data-co-chat') === null) await hit(pane.locator('.ib-pfoot [data-reply-button]'));
  await pane.locator('.ib-rbox').getByRole('textbox').fill(words);
  return { press: () => hit(pane.locator('.ib-rbox').getByRole('button', { name: /^Send/ }).first()) };
}

/** The person scrolls up: their wheel on a computer; on a phone the view moves as a drag moves it. */
async function scrollUp(page: Page, pane: Locator, by: number, phone: boolean): Promise<void> {
  if (phone) {
    await pane.locator('.ib-pbody').evaluate((body, by) => {
      body.dispatchEvent(new Event('touchmove', { bubbles: true }));
      body.scrollBy({ top: -by, behavior: 'instant' });
    }, by);
  } else {
    await pane.locator('.ib-pbody').hover({ position: { x: 200, y: 200 } });
    await page.mouse.wheel(0, -by);
  }
  await page.waitForTimeout(300);
}

const CASES = [
  { what: "this computer's coordinator chat", of: () => studio, at: 'chat' as const },
  { what: 'a thread of this computer', of: () => studio, at: 'thread' as const },
  { what: "a linked computer's coordinator chat", of: () => laptop, at: 'chat' as const },
  { what: 'a thread of a linked computer', of: () => laptop, at: 'thread' as const },
];

for (const phone of [false, true]) {
  for (const { what, of, at } of CASES) {
    const name = `${phone ? 'phone' : 'desktop'}: ${what}`;
    test(`${name}: Send lands at the end and stays there until the person scrolls up`, async ({ browser }) => {
      const m = of();
      const thread = m[at];
      const video = shots && !phone ? join(shots, 'raw') : null;
      const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
      const size = { width: 1280, height: 800 };
      const context = await browser.newContext(phone ? iphone : { viewport: size, ...(video ? { recordVideo: { dir: video, size } } : {}) });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
      const pane = page.locator(`section.ib-pane[data-thread-id="${thread}"]:not(.ib-co-page)`);
      const body = pane.locator('.ib-pbody').first();
      const id = `${phone ? 'p' : 'd'}-${at}-${m.name}`;
      try {
        await page.goto(`${studio.url}#thread=${thread}`);
        await expect(pane.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
        if (at === 'chat') await expect(pane).toHaveAttribute('data-co-chat', '', { timeout: 30_000 });
        await page.waitForTimeout(800);

        // Mid-thread, reading something older; then a message.
        m.fake.configure({ hold: true, answer: paragraphs(3, 'Answer') });
        await body.evaluate((b) => (b.scrollTop = Math.round((b.scrollHeight - b.clientHeight) * 0.4)));
        await page.waitForTimeout(400);
        const first = 'How is the signing fix going?';
        const sending = await write(pane, first, phone);
        await page.waitForTimeout(400);
        const from = await body.evaluate((b) => Math.round(b.scrollTop));
        const sent = await watchEnd(pane);
        await sending.press();
        if (at === 'chat') await expect(pane.locator('[data-co-head] [data-co-working]').last()).toBeVisible({ timeout: 30_000 });
        else await atWork(pane, at);
        await page.waitForTimeout(1200);
        const landed = await measure(pane, first);
        expect(landed, 'at the end, the message and a chat\'s working line in view').toEqual({ gap: expect.any(Number), sentInView: true, workingInView: at === 'chat' });
        expect(landed.gap, 'px from the end once the agent works').toBeLessThanOrEqual(NEAR);
        // One move: from where the person was to the end, with no stop on the way, and every frame after it at the end.
        const frames = await sent();
        const there = frames.findIndex((f) => f.gap <= NEAR);
        expect(there, 'it reached the end').toBeGreaterThanOrEqual(0);
        expect(frames.slice(0, there).filter((f) => Math.abs(f.top - from) > 1), 'frames partway to the end').toEqual([]);
        expect(short(frames.slice(there)), 'frames that left the end after Send reached it').toEqual([]);

        // The first reply, shorter than the view: whole, and the view at the end in every frame painted.
        const stop = await watchEnd(pane);
        m.fake.configure({ hold: false });
        await expect(pane.locator('article[data-author="agent"]').last()).toContainText('Answer 3', { timeout: 60_000 });
        await page.waitForTimeout(1500);
        expect(short(await stop()), 'frames not at the end while the reply landed').toEqual([]);
        expect((await measure(pane, first)).gap, 'px from the end once the reply is in').toBeLessThanOrEqual(NEAR);

        // Scrolled up, a little or a lot, what arrives leaves the view where the person put it.
        for (const by of [10, 260]) {
          const before = await body.evaluate((b) => b.scrollTop);
          await scrollUp(page, pane, by, phone);
          const reading = await body.evaluate((b) => b.scrollTop);
          expect(before - reading, 'the person scrolled up').toBeGreaterThan(by / 2);
          await sayIn(m, thread, `One more thing, ${by} (${id}): ${LINE}`);
          await expect(pane.getByText(`One more thing, ${by} (${id})`)).toBeAttached({ timeout: 30_000 });
          await page.waitForTimeout(800);
          expect(Math.abs((await body.evaluate((b) => b.scrollTop)) - reading), `px moved under a person ${by} px up`).toBeLessThanOrEqual(1);
        }

        // A second message goes to the end again; a reply longer than the view stops at its first line.
        const second = 'And the changelog?';
        const answers = await pane.locator('article[data-author="agent"]').filter({ hasText: 'Answer 3' }).count();
        await (await write(pane, second, phone)).press();
        await expect(pane.locator('article[data-author="person"]').last()).toContainText(second, { timeout: 30_000 });
        await expect(pane.locator('article[data-sending]')).toHaveCount(0, { timeout: 30_000 });
        await page.waitForTimeout(800);
        expect((await measure(pane, second)).gap, 'px from the end after the second message').toBeLessThanOrEqual(NEAR);
        // Its answer, on screen long enough to be seen (a second): the long one after it is then the first unseen.
        await expect(pane.locator('article[data-author="agent"]').filter({ hasText: 'Answer 3' })).toHaveCount(answers + 1, { timeout: 60_000 });
        await page.waitForTimeout(2200);
        await sayIn(m, thread, paragraphs(24, `Long ${id}`));
        const long = pane.locator('article[data-author="agent"]').filter({ hasText: `Long ${id} 24` });
        await expect(long).toBeAttached({ timeout: 30_000 });
        await page.waitForTimeout(1000);
        const top = await long.evaluate((a) => a.getBoundingClientRect().top - a.closest('.ib-pbody')!.getBoundingClientRect().top);
        // At the view's top, with a phone's 6 px above it (threadPlace.ts `landingTop`).
        expect(top, "a long reply's first line is at the top of the view").toBeGreaterThanOrEqual(-2);
        expect(top, "a long reply's first line is at the top of the view").toBeLessThanOrEqual(8);
      } finally {
        m.fake.configure({ hold: false });
        const film = video ? page.video() : null;
        await context.close();
        if (film) renameSync(await film.path(), join(shots!, `${id}.webm`));
      }
    });
  }
}

for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'desktop'}: a Send of picks alone goes to the end at the press, and its late landing moves nobody who scrolled up since`, async ({ browser }) => {
    const { thread, fake } = studio;
    const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
    const context = await browser.newContext(phone ? iphone : { viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const pane = page.locator(`section.ib-pane[data-thread-id="${thread}"]`);
    const pick = `Friday ${phone ? 'by phone' : 'by desk'}`;
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    try {
      fake.configure({ hold: true, answer: 'Noted.' });
      await sayIn(studio, thread, [':::question', `When does it ship (${pick})?`, '', `- [ ] ${pick}`, '- [ ] Next week', ':::', '', paragraphs(8, 'Why it matters')].join('\n'));
      await page.goto(`${studio.url}#thread=${thread}`);
      const option = pane.getByRole('radio', { name: pick });
      if (phone) await option.tap();
      else await option.click();
      const sendPicks = pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true });
      await expect(sendPicks).toBeVisible();
      await page.waitForTimeout(600);
      let asked = false;
      await page.route(/\/api\/inbox\/messages\/[^/]+\/reply$/, async (route) => {
        asked = true;
        await held;
        await route.continue();
      });
      if (phone) await sendPicks.tap();
      else await sendPicks.click();
      await expect.poll(() => asked).toBe(true);
      // A loaded phone can defer its first animation frame. Keep the POST held until the scroll finishes.
      await expect.poll(async () => (await measure(pane, pick)).gap, { message: 'at the end while still sending' }).toBeLessThanOrEqual(NEAR);
      const preview = pane.locator('article[data-sending]').filter({ hasText: pick });
      await expect(preview).toBeVisible();
      const original = await preview.elementHandle();
      await scrollUp(page, pane, 200, phone);
      // The line being read, not the scroll offset: the answered card above gets shorter, and the browser or the window
      // then changes the offset to keep this line where it is.
      const line = pane.getByText('Why it matters 6', { exact: false }).last();
      await expect(line).toBeInViewport();
      const lineAt = () => line.evaluate((p) => Math.round(p.getBoundingClientRect().top));
      const reading = await lineAt();
      release();
      await expect.poll(async () => (await messages(studio, thread)).at(-1)!.author.kind).toBe('person');
      await expect(pane.locator('article[data-author="person"]').filter({ hasText: pick }).last()).toBeAttached();
      await page.waitForTimeout(1500);
      expect(await original.evaluate(row => row.isConnected && !row.hasAttribute('data-sending'))).toBe(true);
      expect(Math.abs((await lineAt()) - reading), 'px the line being read moved as the Send landed').toBeLessThanOrEqual(1);
    } finally {
      release();
      fake.configure({ hold: false });
      await context.close();
    }
  });
}

test('no page error in any case', () => {
  expect(errors).toEqual([]);
});

for (const { what, of, at, second } of [
  ...CASES.map((c) => ({ ...c, second: false })),
  { ...CASES[1]!, what: 'a thread of this computer whose agent works on the reply before it', second: true },
  { ...CASES[3]!, what: 'a thread of a linked computer whose agent works on the reply before it', second: true },
]) {
  test(`slow Send keeps one message in place in ${what}`, async ({ browser, browserName }) => {
    const m = of();
    const thread = m[at];
    const phone = m === laptop && !second;
    const { defaultBrowserType: _, ...iphone } = devices['iPhone 15'];
    const size = phone ? iphone.viewport : { width: 1280, height: 800 };
    const context = await browser.newContext({
      ...(phone ? iphone : { viewport: size }),
      colorScheme: phone ? 'dark' : 'light',
      ...(shots ? { recordVideo: { dir: join(shots, 'raw'), size } } : {}),
    });
    const page = await context.newPage();
    const pane = page.locator(`section.ib-pane[data-thread-id="${thread}"]:not(.ib-co-page)`);
    const words = second ? 'Then read the changelog too.' : 'Please check the release notes.';
    try {
      m.fake.configure({ hold: true });
      await page.goto(`${studio.url}#thread=${thread}`);
      if (second) {
        const first = await write(pane, 'Before that, one more thing.', phone);
        await first.press();
        await expect.poll(async () => { const sent = (await messages(m, thread)).at(-1)!; return sent.author.kind === 'person' && !!sent.delivery; }, { timeout: 30_000 }).toBe(true);
        // Opened again its history is folded: a thread too short to scroll, where a line more above moves what is below.
        await page.goto('about:blank');
        await page.goto(`${studio.url}#thread=${thread}`);
        await atWork(pane, at);
      }
      const field = pane.locator('.ib-rbox textarea');
      const restingHeight = at === 'chat' ? await restingChat(pane, phone) : 0;
      const send = await write(pane, words, phone);
      if (at === 'chat') await expect(pane.locator('[data-work-strip]')).toHaveCount(0);
      await page.route(/\/messages\/[^/]+\/reply$/, async route => {
        await page.waitForTimeout(900);
        await route.continue();
      });
      await page.waitForTimeout(600);
      const watch = await pane.evaluateHandle((section, words) => {
        const changes: { n: number; count: number; same: boolean; clear: boolean; open: boolean; editor: number; strip: boolean; receipt: boolean; y: number; width: number; height: number; background: string; opacity: string; gap: number; pending: boolean; parts: string }[] = [];
        let firstBody: Element | null = null;
        let first: Element | undefined;
        let frame = 0;
        let n = 0;
        function sample() {
          n += 1;
          const rows = [...section.querySelectorAll('article[data-author="person"]')].filter(a => a.textContent?.includes(words));
          const row = rows[0];
          // The box as it is seen: hidden while its Send is out.
          const field = section.querySelector<HTMLTextAreaElement>('.ib-rbox:not([hidden]) textarea');
          if (row || first || field?.value === '') {
            const bubble = row?.querySelector('.ib-body');
            if (row && !first) {
              first = row;
              firstBody = bubble ?? null;
            }
            const body = section.querySelector<HTMLElement>('.ib-pbody')!;
            const foot = section.querySelector<HTMLElement>('.ib-pfoot')!;
            const last = body.lastElementChild!;
            const room = () => parseFloat(getComputedStyle(body).paddingBottom) || 0;
            const before = room();
            const state = {
              n, count: rows.length, same: row === first && bubble === firstBody, clear: !field || field.value === '', open: !!field, editor: field?.closest('.ib-rbox')?.getBoundingClientRect().height ?? 0, strip: !!foot.querySelector('[data-work-strip]'), receipt: !!row?.querySelector('.ib-undl'),
              background: bubble ? getComputedStyle(bubble).backgroundColor : '', opacity: row ? getComputedStyle(row).opacity : '',
              pending: !!row?.hasAttribute('data-sending'),
            };
            if (!row || !bubble) changes.push({ ...state, y: 0, width: 0, height: 0, gap: 0, parts: '' });
            else {
              // Where they are as this frame is drawn, as in `watchEnd`: read here, they can still be put right before the paint.
              const drawn = new IntersectionObserver((entries) => {
                drawn.disconnect();
                const box = (of: Element) => entries.find((e) => e.target === of)?.boundingClientRect;
                const [at, view, end, whole, under] = [box(bubble), box(body), box(last), box(row), box(foot)];
                if (!at || !view || !end || !bubble.isConnected || !last.isConnected) return;
                const past = end.bottom - view.bottom;
                const gap = [past + before, past + room()].sort((a, b) => Math.abs(a) - Math.abs(b))[0]!;
                changes.push({ ...state, y: at.y, width: at.width, height: at.height, gap, parts: `view ${view.height}, foot ${under?.height}, message ${whole?.height}, ${row.getAttribute('data-outbox-state') ?? row.querySelector('[data-delivery]')?.getAttribute('data-delivery') ?? 'no receipt'}` });
              });
              for (const el of new Set([bubble, body, last, row, foot])) drawn.observe(el);
            }
          }
          frame = requestAnimationFrame(sample);
        }
        sample();
        // Two frames' measurements can be handed over in either order: they are read in the order they were drawn.
        return () => { cancelAnimationFrame(frame); return changes.sort((a, b) => a.n - b.n); };
      }, words);
      await send.press();
      await expect(pane.locator('article[data-sending]')).toBeVisible();
      if (at === 'chat') await expect(field).toHaveValue('');
      else await expect(pane.locator('.ib-pfoot[data-sending-reply] [data-reply-button]')).toBeVisible();
      if (at === 'chat') await expect(pane.locator('[data-work-sending]')).toHaveText('Sending…');
      await atWork(pane, at);
      // A working line can be there before this Send: the reply itself has to land before the last frames are watched.
      await expect(pane.locator('article[data-sending]')).toHaveCount(0, { timeout: 30_000 });
      await page.waitForTimeout(900);
      const changes = await watch.evaluate(stop => stop());
      expect(changes[0]?.pending).toBe(true);
      expect(changes.at(-1)?.pending).toBe(false);
      const { width, height, background } = changes[0]!;
      expect(height).toBeGreaterThan(0);
      if (at === 'chat') expect(background).not.toBe('rgba(0, 0, 0, 0)');
      let settled: number | undefined;
      let prior = Infinity;
      const moves: string[] = [];
      let was = '';
      for (const frame of changes) {
        expect(frame).toMatchObject({ count: 1, same: true, clear: true, open: at === 'chat', editor: restingHeight, opacity: '1', width, height, background });
        if (at === 'chat') expect(frame.strip, `Sending and Working share the foot from the first frame (${frame.n}, ${frame.parts})`).toBe(true);
        // "Undelivered …" with its buttons is news the reply brings: it makes its own room over the end while it shows.
        if (frame.receipt) continue;
        if (settled === undefined) {
          expect(frame.y).toBeLessThanOrEqual(prior + 1);
          prior = frame.y;
          if (frame.gap <= 1 && frame.pending) settled = frame.y;
        } else if (Math.abs(frame.y - settled) > 1) {
          // Once it is there, nothing moves it: the box reset at the press, and the answer and the agent's start take no room.
          moves.push(`${settled} to ${frame.y}, box ${frame.open ? 'open' : 'closed'}, ${frame.pending ? 'sending' : 'sent'} (${was} then ${frame.parts})`);
          settled = frame.y;
        }
        was = frame.parts;
      }
      expect(moves, 'moves after it reached its place').toEqual([]);
      expect(settled).toBeDefined();
    } finally {
      m.fake.configure({ hold: false });
      await context.close();
      if (shots) renameSync(await page.video()!.path(), join(shots, `${browserName}-${at}-${m.name}.webm`));
    }
  });
}

test('a refused attachment returns to the field, then a retry and consecutive sends each land once', async ({ browser }) => {
  const thread = studio.chat;
  const context = await browser.newContext({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const page = await context.newPage();
  const pane = page.locator(`section.ib-pane[data-thread-id="${thread}"]:not(.ib-co-page)`);
  const field = pane.locator('.ib-rbox textarea');
  const words = 'See the attached notes.';
  try {
    studio.fake.configure({ hold: true });
    await page.goto(`${studio.url}#thread=${thread}`);
    const restingHeight = await restingChat(pane, false);
    const send = await write(pane, words, false);
    await pane.locator('[data-reply-attach]').setInputFiles({ name: 'agenda.md', mimeType: 'text/markdown', buffer: Buffer.from('Ship Friday') });
    await expect(pane.locator('[data-compose-file="done"]')).toHaveCount(1);
    let refuse = true;
    await page.route(/\/messages\/[^/]+\/reply$/, async route => {
      await page.waitForTimeout(600);
      if (refuse) await route.fulfill({ status: 409, json: { error: 'Please retry this reply.' } });
      else await route.continue();
    });
    await send.press();
    const pending = pane.locator('article[data-sending]');
    await expect(pending).toContainText('agenda.md');
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('');
    expect((await pane.locator('.ib-rbox').boundingBox())!.height).toBe(restingHeight);
    await expect(field).toHaveValue(words);
    await expect(pending).toHaveCount(0);
    await expect(pane.locator('[data-compose-file="done"]')).toBeVisible();
    refuse = false;
    await send.press();
    await expect(pending).toContainText('agenda.md');
    const size = async (of: Locator) => of.locator('.ib-body').evaluate((b) => [b.getBoundingClientRect().width, b.getBoundingClientRect().height]);
    const before = await size(pending);
    const sent = pane.locator('article[data-author="person"]').filter({ hasText: words });
    await expect(pending).toHaveCount(0);
    await expect(sent).toContainText('agenda.md');
    const working = pane.locator('[data-work-strip]:not([data-work-sending])');
    await expect(working).toBeVisible();
    const strip = await working.elementHandle();
    expect(await size(sent)).toEqual(before);
    for (const text of ['Check the date.', 'Check the date.', 'Then send a summary.']) {
      await expect(pending).toHaveCount(0);
      await write(pane, text, false);
      await field.press('Control+Enter');
      await expect(pending.filter({ hasText: text })).toBeVisible();
      await expect(field).toBeVisible();
      await expect(field).toHaveValue('');
      expect((await pane.locator('.ib-rbox').boundingBox())!.height).toBe(restingHeight);
      expect(await strip.evaluate(el => el.isConnected && !el.hasAttribute('data-work-sending'))).toBe(true);
    }
    await expect(pending).toHaveCount(0);
    await expect(pane.locator('article[data-author="person"]').filter({ hasText: 'Check the date.' })).toHaveCount(2);
  } finally {
    studio.fake.configure({ hold: false });
    await context.close();
  }
});

for (const phone of [false, true]) {
  test(`long input stays folded through Send, opens on a link and folds again (${phone ? 'phone' : 'desktop'})`, async ({ browser, browserName }) => {
    // Exercise both directions, including the phone reading a coordinator on another computer.
    const home = phone ? studio : laptop;
    const viewer = phone ? laptop : studio;
    const { defaultBrowserType: _, ...iphone } = devices['iPhone 15'];
    const context = await browser.newContext(phone ? { ...iphone, colorScheme: 'dark' } : { viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pane = page.locator(`[data-co-chat][data-thread-id="${home.chat}"]`);
    const words = [
      'Please check the release notes on a phone before publishing. I lost my place twice when I opened the screenshots and came back.',
      'Keep the first paragraph short. Put the steps for moving a project below the picture, with the old folder name and the new one on separate lines.',
      'I also want to see which changes are still waiting for review, especially the fix for the sidebar on smaller screens.',
      'Once the last check passes, send me the updated draft and the final checklist together.',
    ].join('\n\n');
    try {
      home.fake.configure({ hold: true });
      await page.goto(`${viewer.url}#thread=${home.chat}`);
      await expect(pane).toBeVisible();
      const send = await write(pane, words, phone);
      await page.route(/\/messages\/[^/]+\/reply$/, async route => {
        await page.waitForTimeout(800);
        await route.continue();
      });
      const frames = await pane.evaluateHandle(section => {
        const sizes: number[][] = [];
        let frame = 0;
        function sample() {
          const row = section.querySelector('article[data-sending]') ?? section.querySelector('article[data-author="person"]:last-of-type');
          if (row?.textContent?.includes('final checklist together')) {
            // The receipt below the bubble gives its room to the working line at delivery.
            const box = row.querySelector('summary')!.getBoundingClientRect();
            sizes.push([box.y, box.height, box.width]);
          }
          frame = requestAnimationFrame(sample);
        }
        sample();
        return () => { cancelAnimationFrame(frame); return sizes; };
      });
      await send.press();
      const row = pane.locator('article[data-author="person"]').filter({ hasText: 'final checklist together' }).last();
      const more = row.locator('summary').filter({ hasText: 'Show more' });
      await expect(row).toHaveAttribute('data-sending', '');
      await expect(more).toBeVisible();
      await expect(row).not.toHaveAttribute('data-sending', '');
      await page.waitForTimeout(500);
      const sizes = await frames.evaluate(stop => stop());
      expect(sizes.length).toBeGreaterThan(1);
      expect(new Set(sizes.map(s => s.slice(1).join(','))).size).toBe(1);
      expect(Math.max(...sizes.map(s => s[0])) - Math.min(...sizes.map(s => s[0]))).toBeLessThanOrEqual(1);
      await expect(more).toBeInViewport();
      expect(await more.evaluate(el => el.clientHeight)).toBeLessThan(170);
      await more.click();
      const less = row.getByRole('button', { name: 'Show less' });
      await expect(less).toBeVisible();
      await less.click();
      await expect(more).toBeVisible();
      const id = await row.getAttribute('data-message-article');
      await page.goto(`${viewer.url}#thread=${home.chat}&msg=${id}`);
      await expect(less).toBeVisible();
      await less.click();
      if (browserName === 'chromium') {
        // Chromium’s find-in-page reveal path, without relying on the browser’s Find toolbar in headless mode.
        await page.goto(`${viewer.url}#thread=${home.chat}:~:text=final%20checklist%20together`);
        await expect(less).toBeVisible();
      }
    } finally {
      home.fake.configure({ hold: false });
      await context.close();
    }
  });
}

for (const late of [false, true]) test(`a first reply that starts an agent shows it working, in a thread no agent was started in${late ? ', also when the agent starts before the Send is answered' : ''}`, async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const thread = left[late ? 1 : 0];
  const works = Promise.withResolvers<void>();
  let answered = !late;
  try {
    await page.goto(`${studio.url}#thread=${thread}`);
    const pane = page.locator(`section.ib-pane[data-thread-id="${thread}"]:not(.ib-co-page)`);
    await expect(pane.locator('article.ib-message').last()).toBeVisible();
    // Ended is a minute without a word from it, and a minute and a half after the Inbox started.
    await expect(pane.locator('[data-asker-ended]')).toBeVisible({ timeout: 150_000 });
    studio.fake.configure({ hold: true, answer: 'Rebuilt.' });
    const { press } = await write(pane, 'Yes, rebuild it.', false);
    await pane.locator('[data-recipient]').click();
    await page.locator('[data-recipient-list] [data-recipient-start="pi"]').click();
    if (late) await page.route(/\/api\/inbox\/messages\/[^/]+\/reply$/, async (route) => {
      const response = await route.fetch();
      await works.promise;
      await route.fulfill({ response });
      answered = true;
    });
    await press();
    const working = pane.locator('[data-run="working"]').last();
    await expect(working).toBeAttached({ timeout: 30_000 });
    works.resolve();
    await expect.poll(() => answered).toBe(true);
    await expect(pane.locator('article[data-sending]')).toHaveCount(0);
    await page.waitForTimeout(late ? 1_000 : 0);
    await expect(working).toBeAttached();
    await expect(pane.locator('article[data-author="person"]').last()).toContainText('Yes, rebuild it.');
    studio.fake.configure({ hold: false });
    await expect(pane.locator('article[data-author="agent"]').last()).toContainText('Rebuilt.');
    await expect(working).toHaveCount(0);
  } finally {
    works.resolve();
    studio.fake.configure({ hold: false });
    await context.close();
  }
});
