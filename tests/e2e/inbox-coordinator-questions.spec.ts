/**
 * The state of questions in a coordinator's chat, end to end (docs/agent-guides/inbox-coordinator.md, "Passed-up
 * questions"), in a real browser against two compiled Inboxes linked both ways through the real CLI pairing. Laptop
 * holds the coordinator and its agents' threads; Studio is the person's other computer; a phone-sized window is open on
 * Laptop too. Agents speak through the Inbox's own routes. Nothing else is faked but the `claude` one thread launches.
 *
 *  1. Count: only what the coordinator brought up counts, the same on every device and after a reload.
 *  2. Answer and clear: picks outlive a reload and show on the other devices; a card's Send, or the chat's, delivers each to the
 *     agent that asked; every count clears everywhere with no reload. Answered on Laptop, then from Studio.
 *  3. Answered in the agent's own thread, or by the coordinator: the same clears.
 *  4. An agent's permission prompt: counted and a card in the chat at once, answered there.
 *  5. Skip closes a question everywhere and wakes no one; its Undo, from another device or right behind it, opens it again.
 *  6. Laptop asleep: what Studio answers waits, says so, and lands once Laptop is back.
 *  7. The coordinator asks an agent's question in its own words (`For:`): one card, one count; the answer goes straight
 *     to the agent, its choice named as the agent's own; answered or dropped in the agent's thread, the card says so.
 *
 * The bug it guards (the person, 2026-12-14: "The state of questions is completely broken"): picks that lived only on
 * their cards, a Send that left them behind, and a count that read 3 of 10 after a reload.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_QUESTIONS_SHOTS or .local/test-results/coordinator-questions/. Made-up projects only.
 * Build the binary first (see inbox.spec.ts).
 */
import { devices, expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fakeSpeech, micOf } from './fake-speech';
import { png } from './phone-touch';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { sideways } from './sideways';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_QUESTIONS_SHOTS ?? join(repo, '.local/test-results/coordinator-questions'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  fake: FakeClaude;
  id: string;
  url: string;
}
interface Asked {
  thread: string;
  message: string;
  key: string;
  prompt: string;
}

let studio: Machine;
let laptop: Machine;
let folder = '';
let fresh: () => Promise<{ here: Page; phone: Page; far: Page; close: () => Promise<void> }>;
const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-coordinator-questions-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  // Where a sandboxed Inbox looks for its agents' own files.
  const home = join(dataDir, 'agents-home');
  for (const dir of [bin, join(home, '.claude')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  markTourDecided(dataDir);
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {}), inboxLaunch: { enabled: true }, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  return {
    name, root, dataDir, fake, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1',
      PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;
const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  expect(res.ok, `${url}: ${text}`).toBe(true);
  return text;
};

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
  await post(`${base(m)}/api/inbox/settings`, { notifications: { dismissed: true } });
}

/** An agent on Laptop writes (its `send_message`). */
async function say(session: string, subject: string | null, body: string, reply_to?: string, attachments?: string[], more: Record<string, unknown> = {}): Promise<{ thread_id: string; message_id: string; questions?: { key: string }[] }> {
  const text = await post(`${base(laptop)}/mcp`, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, body, ...(subject ? { subject } : {}), ...(reply_to ? { reply_to } : {}), ...(attachments ? { attachments } : {}), ...more } },
  });
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: never } }).result.structuredContent;
}
const question = (prompt: string, ...labels: string[]) => [':::question', prompt, '', ...labels.map((l) => `- [ ] ${l}`), ':::'].join('\n');

async function press(path: string, body: Record<string, unknown>): Promise<Record<string, any>> {
  const { serverSession } = await read<{ serverSession: string }>(laptop, '/api/inbox/health');
  return JSON.parse(await post(`${base(laptop)}${path}`, { serverSession, ...body }, { Origin: base(laptop) }));
}

type Q = { key: string; state: string; revision: number; kind: string; prompt: string; picked_by?: { id: string } | null; answer: { selected: string[] } | null };
async function questionOf(a: Asked): Promise<Q> {
  const { thread } = await read<{ thread: { messages: { id: string; questions?: Q[] }[] } }>(laptop, `/api/inbox/threads/${a.thread}`);
  return thread.messages.find((m) => m.id === a.message)!.questions!.find((q) => q.key === a.key)!;
}

let rounds = 0;
/** A coordinator's chat that asks one question itself and brought up one from each of `jobs`, all under a message that is folded away when `later`. */
async function round(jobs: string[], later = 0) {
  const n = ++rounds;
  const session = `ses-lead-${n}`;
  const name = `Release week ${n}`;
  const chat = await say(session, name, question('Which day should the release go out?', 'Tuesday', 'Thursday'));
  const coordinator = (await press('/api/inbox/coordinators', { thread_id: chat.thread_id, name })).coordinator.id as string;
  const verb = (body: Record<string, unknown>) => post(`${base(laptop)}/api/inbox/coordinator`, { by: { host: 'claude-code', session }, ...body });
  const brought = await say(session, null, 'These came from the team. They are yours to decide.', chat.thread_id);
  const asked: Asked[] = [];
  for (const [i, job] of jobs.entries()) {
    const prompt = `Should ${job} ship this week?`;
    const m = await say(`ses-${n}-${i}`, `${job} ${n}`, question(prompt, 'Yes, ship it', 'No, next week'));
    await verb({ verb: 'adopt', thread: m.thread_id });
    await verb({ verb: 'pass-up', item: `${m.message_id}/${m.questions![0]!.key}`, why: 'It changes what customers see.' });
    asked.push({ thread: m.thread_id, message: m.message_id, key: m.questions![0]!.key, prompt });
  }
  for (let i = 0; i < later; i++) await say(session, null, `Update ${i + 1}: the build is green and the notes are in review.`, chat.thread_id);
  return { chat: chat.thread_id, own: { thread: chat.thread_id, message: chat.message_id, key: chat.questions![0]!.key, prompt: '' } as Asked, under: brought.message_id, session, name, coordinator, asked, verb };
}

const pane = (page: Page, chat: string) => page.locator(`section.ib-pane[data-thread-id="${chat}"]`);
const open = async (page: Page, m: Machine, chat: string) => {
  await page.goto('about:blank');
  await page.goto(`${m.url.split('#')[0]}#thread=${chat}`);
  await expect(pane(page, chat)).toBeVisible({ timeout: 30_000 });
};
/** The header's "Only questions" button, whose number is the person's count. Gone: 0. */
/** Read in one go: the switch goes away at 0, and a second look at it would wait for it to come back. */
const count = async (page: Page, chat: string): Promise<number> =>
  Number(/(\d+) open/.exec((await pane(page, chat).locator('[data-questions-only-switch]').evaluateAll((all) => all[0]?.getAttribute('aria-label'))) ?? '')?.[1] ?? 0);
const counts = (pages: Page[], chat: string) => Promise.all(pages.map((page) => count(page, chat)));
const card = (page: Page, a: Asked) => page.locator(`[data-co-passed-up="${a.message}/${a.key}"]`).first();
const choice = (page: Page, a: Asked, label: string) => card(page, a).locator('label[data-question-option]', { hasText: label });
const picked = (page: Page, a: Asked, label: string) => choice(page, a, label).locator('input[data-question-control]');

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.dataDir, 'agents-home', 'src'), 'harbor');
  // The person trusted this folder for Claude Code once.
  writeFileSync(join(laptop.dataDir, 'agents-home', '.claude.json'), JSON.stringify({ projects: { [realpathSync(folder)]: { hasTrustDialogAccepted: true } } }));
  fresh = async () => {
    const wide = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const small = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined, colorScheme: 'light' } as never);
    const [here, far, phone] = [await wide.newPage(), await wide.newPage(), await small.newPage()];
    for (const page of [here, far, phone]) page.on('pageerror', (error) => errors.push(error.message));
    return { here, far, phone, close: async () => void (await Promise.all([wide.close(), small.close()])) };
  };
});

test.afterAll(async () => {
  laptop?.fake.stopAll();
  studio?.fake.stopAll();
  await removeInboxScratch();
});

test('1. only what the coordinator brought up counts, the same on each device and after a reload', async () => {
  const r = await round(['The changelog', 'The signing fix', 'The docs search', 'The status page', 'The export button'], 14);
  // An agent it looks after asks something the coordinator has not brought up.
  const quiet = await say(`ses-quiet-${rounds}`, 'Cache size', question('How big should the cache be?', '1 GB', '4 GB'));
  await r.verb({ verb: 'adopt', thread: quiet.thread_id });
  const w = await fresh();
  const pages = [w.here, w.phone, w.far];
  await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
  await w.here.waitForTimeout(3000);
  await shot(w.here, '1-count-desktop');
  await shot(w.phone, '1-count-phone');
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([6, 6, 6]);
  await Promise.all(pages.map((page) => page.reload()));
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([6, 6, 6]);
  await w.here.waitForTimeout(2000);
  expect(await counts(pages, r.chat)).toEqual([6, 6, 6]);
  expect(errors).toEqual([]);
  await w.close();
});

for (const from of ['laptop', 'studio', 'phone'] as const) {
  test(`2. answered in the coordinator's chat on ${from}: picks outlive a reload, the chat's Send takes each card's pick to its agent, every count clears everywhere`, async () => {
    const r = await round(['The changelog', 'The signing fix']);
    const [a, b] = r.asked as [Asked, Asked];
    const w = await fresh();
    const pages = [w.here, w.phone, w.far];
    await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
    const page = from === 'laptop' ? w.here : from === 'studio' ? w.far : w.phone;
    const others = pages.filter((p) => p !== page);
    await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([3, 3, 3]);

    // Passing up and then folding a question keeps both edges on the chat column.
    const checkWidth = async (p: Page, selector: string) => {
      const gap = await card(p, a).locator(selector).evaluate(el => el.closest('[data-co-passed-up]')!.clientWidth - el.getBoundingClientRect().width);
      expect(Math.abs(gap), selector).toBeLessThanOrEqual(1);
    };
    for (const p of pages) await checkWidth(p, '.question-block');
    await choice(page, a, 'Yes, ship it').click();
    await choice(page, b, 'No, next week').click();
    await page.locator(`article[data-message-article="${r.own.message}"] label[data-question-option]`, { hasText: 'Thursday' }).first().click();
    await expect.poll(async () => (await questionOf(r.own)).state, { timeout: 10_000 }).toBe('picked');
    // The chat's own pick is in the box's draft. The other two wait for a Send, so they still count.
    await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
    await shot(page, `2-${from}-picked`);
    await page.reload();
    await expect(card(page, a)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shot(page, `2-${from}-after-reload`);
    await expect.soft(picked(page, a, 'Yes, ship it')).toBeChecked();
    await expect.soft(picked(page, b, 'No, next week')).toBeChecked();
    for (const other of others) await expect.soft(picked(other, a, 'Yes, ship it')).toBeChecked();

    const send = pane(page, r.chat).locator('.ib-pfoot').getByRole('button', { name: 'Send answer', exact: true });
    await expect(send).toBeEnabled({ timeout: 10_000 });
    const field = pane(page, r.chat).locator('.ib-pfoot .ib-rbox textarea').first();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/messages\/[^/]+\/reply$/, async route => { await gate; await route.continue(); });
    try {
      if (from === 'phone') await send.tap();
      else await send.click();
      await page.keyboard.type('One more thing.');
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('One more thing.');
    } finally {
      release();
    }
    await expect.poll(async () => (await questionOf(r.own)).state, { timeout: 15_000 }).toBe('sent');
    await page.waitForTimeout(1500);
    await shot(page, `2-${from}-after-send`);
    await expect(field).toHaveValue('One more thing.');
    // The box's Send took both cards' picks too, each to the agent that asked; the words typed meanwhile stay in the box.
    await expect.poll(async () => [(await questionOf(a)).state, (await questionOf(b)).state], { timeout: 15_000 }).toEqual(['sent', 'sent']);
    await expect(field).toHaveValue('One more thing.');
    expect((await questionOf(a)).answer?.selected).toEqual(['Yes, ship it']);
    expect((await questionOf(b)).answer?.selected).toEqual(['No, next week']);
    // The agent that asked reads it as the person's reply, once.
    const { thread } = await read<{ thread: { messages: { author: { kind: string }; body: string }[] } }>(laptop, `/api/inbox/threads/${a.thread}`);
    const replies = thread.messages.filter((m) => m.author.kind === 'person');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.body).toContain('Yes, ship it');
    await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([0, 0, 0]);
    for (const p of pages) await expect(card(p, a)).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 15_000 });
    for (const p of pages) await checkWidth(p, '[data-co-passed-up-fold]');
    await shot(w.far, `2-${from}-cleared-on-studio`);
    // The coordinator's own list says the same.
    expect(await r.verb({ verb: 'person', thread: a.thread })).toContain('answered');
    expect(errors).toEqual([]);
    await w.close();
  });
}

test('the chat never slides sideways on a computer, before a passed-up card comes, while it waits and after its answer', async () => {
  const r = await round([], 6);
  for (const name of ['a', 'b']) writeFileSync(join(folder, `${name}.png`), readFileSync(join(repo, 'apps/marketing/public/assets/spaces/shelf/question-phone-light.png')));
  const w = await fresh();
  const sizes = [[1900, 1000], [1100, 800], [720, 800]] as const;
  const look = async (when: string, at?: Asked) => {
    const seen: Record<string, unknown> = {};
    for (const [who, page] of [['here', w.here], ['linked', w.far]] as const) {
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(500);
        if (at) await card(page, at).evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const feed = pane(page, r.chat).locator('.ib-pbody');
        const box = (await feed.boundingBox())!;
        // A trackpad's sideways swipe over the messages.
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
        for (let i = 0; i < 5; i++) await page.mouse.wheel(60, 0);
        await page.waitForTimeout(200);
        const swiped = await feed.evaluate((el) => el.scrollLeft);
        seen[`${who} ${width}`] = { ...(await sideways(page, r.chat)), swiped };
        mkdirSync(shots, { recursive: true });
        if (who === 'here') await page.screenshot({ path: join(shots, `sideways-${when}-${width}.png`) });
      }
    }
    console.log(`SIDEWAYS ${when}: ${JSON.stringify(seen)}`);
    for (const [at, value] of Object.entries(seen)) expect.soft(value, `${when}, ${at}`).toEqual({ wide: [], slid: 0, page: 0, swiped: 0 });
  };
  try {
    await Promise.all([open(w.here, laptop, r.chat), open(w.far, studio, r.chat)]);
    await look('before');
    const long = 'averylongwordwithoutabreak'.repeat(6);
    const m = await say(`ses-wide-${rounds}`, 'Which box goes in, and what does it change for everyone who writes in this chat', [':::question', `Which box goes in? See packages/inbox/${long}.tsx`, '', '- [ ] A · Line above ![A](a.png)', `- [ ] B · Filled ${long} ![B](b.png)`, '', 'Recommended: A · Line above', ':::'].join('\n'));
    const asked: Asked = { thread: m.thread_id, message: m.message_id, key: m.questions![0]!.key, prompt: '' };
    await r.verb({ verb: 'adopt', thread: m.thread_id });
    await r.verb({ verb: 'pass-up', item: `${m.message_id}/${asked.key}`, why: 'It changes what everyone sees.' });
    for (const page of [w.here, w.far]) await expect(card(page, asked)).toHaveAttribute('data-co-passed-up-state', 'waiting', { timeout: 20_000 });
    await look('waiting', asked);
    await card(w.here, asked).locator('input[data-question-control]').first().click({ force: true });
    await card(w.here, asked).locator('[data-co-passed-up-send]').click();
    for (const page of [w.here, w.far]) await expect(card(page, asked)).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 20_000 });
    await look('answered', asked);
    // The coordinator asks for its agent in a message of its own: the newest one, with a card in it, until the answer.
    const job = await say(`ses-own-${rounds}`, 'The release day', question('When should it ship?', 'Monday', 'Friday'));
    await r.verb({ verb: 'adopt', thread: job.thread_id });
    const mine = await say(r.session, null, [':::question', 'When should it ship?', '', `For: ${job.message_id}/${job.questions![0]!.key}`, '', '- [ ] Monday', '- [ ] Friday', ':::'].join('\n'), r.chat);
    const inChat = (page: Page) => pane(page, r.chat).locator(`[data-message-article="${mine.message_id}"]`);
    for (const page of [w.here, w.far]) await expect(inChat(page).locator('.question-block')).toBeVisible({ timeout: 20_000 });
    await look('asked-itself');
    await w.here.setViewportSize({ width: 1440, height: 900 });
    await inChat(w.here).locator('[data-question-option]', { hasText: 'Monday' }).first().click();
    await pane(w.here, r.chat).locator('.ib-pfoot [data-reply-send]').click();
    await expect.poll(async () => (await questionOf({ thread: job.thread_id, message: job.message_id, key: job.questions![0]!.key, prompt: '' })).answer?.selected, { timeout: 20_000 }).toEqual(['Monday']);
    await look('asked-itself-answered');
  } finally {
    await w.close();
  }
});

for (const from of ['laptop', 'studio', 'phone'] as const) {
  // The person, 2026-12-16: "if I had answered some of the proxied questions down below, when I hit send, they get sent as well."
  test(`a card's Send takes its answer alone; the chat's Send takes the words and every card's pick, each to its agent, on ${from}`, async () => {
    const r = await round(['The catalog', 'The digest']);
    const [a, b] = r.asked as [Asked, Asked];
    const w = await fresh();
    const repliesOf = async (thread: string) =>
      (await read<{ thread: { messages: { author: { kind: string }; body: string }[] } }>(laptop, `/api/inbox/threads/${thread}`)).thread.messages.filter((m) => m.author.kind === 'person').map((m) => m.body);
    try {
      await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
      const page = from === 'laptop' ? w.here : from === 'studio' ? w.far : w.phone;
      const foot = pane(page, r.chat).locator('.ib-pfoot');
      const send = foot.locator('[data-reply-send]');
      const before = (await repliesOf(r.chat)).length;
      await choice(page, a, 'Yes, ship it').click();
      await choice(page, b, 'No, next week').click();
      await expect.poll(async () => [(await questionOf(a)).state, (await questionOf(b)).state], { timeout: 15_000 }).toEqual(['picked', 'picked']);
      const field = foot.getByRole('textbox', { name: /^(Reply|Message)/ });
      await field.fill('Please publish the release notes.');
      // The box holds the words alone: no answers listed or named.
      await expect(send).toHaveAttribute('aria-label', 'Send');
      await expect(foot).not.toContainText('Yes, ship it');
      await page.waitForTimeout(500);
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `one-send-${from}.png`) });

      await card(page, a).locator('[data-co-passed-up-send]').click();
      await expect.poll(async () => (await questionOf(a)).state, { timeout: 15_000 }).toBe('sent');
      await expect(field).toHaveValue('Please publish the release notes.');
      expect(await repliesOf(r.chat)).toHaveLength(before);
      const told = await repliesOf(a.thread);
      expect(told).toHaveLength(1);
      expect(told[0]).toContain('Yes, ship it');
      expect(told[0]).not.toContain('release notes');

      // Enter in the box (a phone's Send: Enter is a new line there): the words to the coordinator, and b's pick to
      // its own agent, one reply each.
      const go = () => (from === 'phone' ? send.tap() : field.press('Enter'));
      await go();
      await expect.poll(async () => (await repliesOf(r.chat)).length, { timeout: 15_000 }).toBe(before + 1);
      const words = (await repliesOf(r.chat)).at(-1)!;
      expect(words).toContain('Please publish the release notes.');
      expect(words).not.toContain('No, next week');
      await expect.poll(async () => (await questionOf(b)).state, { timeout: 15_000 }).toBe('sent');
      const toB = await repliesOf(b.thread);
      expect(toB).toHaveLength(1);
      expect(toB[0]).toContain('No, next week');
      expect(toB[0]).not.toContain('release notes');
      expect(await repliesOf(a.thread)).toHaveLength(1);
      await expect(card(page, b)).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 15_000 });
      await page.waitForTimeout(800);
      await page.screenshot({ path: join(shots, `chat-send-${from}.png`) });
      // Nothing picked: the chat's Send is the words alone.
      await field.fill('Thanks.');
      await send.click();
      await expect.poll(async () => (await repliesOf(r.chat)).length, { timeout: 15_000 }).toBe(before + 2);
      expect(await repliesOf(b.thread)).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await w.close();
    }
  });
}

test("3. answered in the agent's own thread, or by the coordinator: the card and every count clear everywhere", async () => {
  const r = await round(['The changelog', 'The signing fix']);
  const [a, b] = r.asked as [Asked, Asked];
  const w = await fresh();
  const pages = [w.here, w.phone, w.far];
  await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([3, 3, 3]);
  const q = await questionOf(a);
  await press(`/api/inbox/messages/${a.message}/reply`, { idempotency_key: 'own-thread', words: '', questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['Yes, ship it'] } }] });
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
  await r.verb({ verb: 'answer', question: `${b.message}/${b.key}`, pick: ['No, next week'] });
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([1, 1, 1]);
  for (const p of pages) for (const one of [a, b]) await expect(card(p, one)).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 15_000 });
  expect(errors).toEqual([]);
  await w.close();
});

test("4. an agent's permission prompt is counted and a card in the chat at once, and is answered there", async () => {
  const r = await round(['The changelog']);
  const w = await fresh();
  const pages = [w.here, w.phone, w.far];
  await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
  laptop.fake.configure({ prompts: [{ tool_name: 'Bash', tool_input: { command: 'bun run build', description: 'Build the release' } }] });
  await r.verb({ verb: 'start', agent: 'claude-code', folder, name: 'Release build', body: 'Build the release.' });
  await expect.poll(() => counts(pages, r.chat), { timeout: 60_000 }).toEqual([3, 3, 3]);
  const prompt = (page: Page) => pane(page, r.chat).locator('[data-co-passed-up] section.pc-card').first();
  for (const page of pages) await expect(prompt(page)).toBeVisible({ timeout: 20_000 });
  await prompt(w.here).scrollIntoViewIfNeeded();
  await shot(w.here, '4-permission-desktop');
  await prompt(w.phone).scrollIntoViewIfNeeded();
  await shot(w.phone, '4-permission-phone');
  await expect(prompt(w.far)).toHaveAttribute('data-perm-armed', '', { timeout: 10_000 });
  await prompt(w.far).locator('[data-perm="once"]').click();
  await expect.poll(() => laptop.fake.permissions().length, { timeout: 20_000 }).toBe(1);
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
  // Answered, it stays in the chat as the card's own line of what happened, with nothing left to press on it.
  for (const page of pages) {
    const answered = pane(page, r.chat).locator('[data-co-passed-up] [data-perm-record="once"]');
    await expect(answered).toBeVisible({ timeout: 15_000 });
    await expect(answered).toContainText('bun run build');
    await expect(pane(page, r.chat).locator('[data-co-passed-up] [data-perm]')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
  await w.close();
});

test('5. Skip on one device counts on every one and wakes no one; its card stays on every device for a note and Send, as in its thread; an Unskip right behind its Skip over the link holds', async () => {
  const r = await round(['The changelog']);
  const [a] = r.asked as [Asked];
  const w = await fresh();
  const pages = [w.here, w.phone, w.far];
  await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
  const skip = (page: Page) => card(page, a).getByRole('button', { name: 'Skip', exact: true });
  const unskip = (page: Page) => card(page, a).getByRole('button', { name: 'Unskip', exact: true });
  const whole = (page: Page) => card(page, a).getByRole('button', { name: 'Show the whole question' });

  await skip(w.far).click();
  await expect.poll(async () => (await questionOf(a)).state, { timeout: 10_000 }).toBe('sent');
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([1, 1, 1]);
  // On every device the card stays, small, as in its thread: opened, it has Unskip, a note, its Send.
  for (const page of pages) {
    await expect(card(page, a).locator('[data-question-status-word]')).toHaveText('Skipped', { timeout: 15_000 });
    await whole(page).click();
    await expect(unskip(page)).toBeVisible();
  }
  await expect(card(w.far, a).getByRole('button', { name: 'Add note', exact: true })).toBeVisible();
  // It wakes no one: no reply in the agent's thread.
  const { thread } = await read<{ thread: { messages: { author: { kind: string } }[] } }>(laptop, `/api/inbox/threads/${a.thread}`);
  expect(thread.messages.filter((m) => m.author.kind === 'person')).toHaveLength(0);
  await unskip(w.phone).scrollIntoViewIfNeeded();
  await shot(w.phone, '5-skipped-phone');
  await shot(w.far, '5-skipped-studio');

  await unskip(w.phone).click();
  await expect.poll(async () => (await questionOf(a)).state, { timeout: 10_000 }).toBe('open');
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
  for (const page of pages) await expect(card(page, a)).toHaveAttribute('data-co-passed-up-state', 'waiting', { timeout: 15_000 });

  const before = (await questionOf(a)).revision;
  await skip(w.far).click();
  await whole(w.far).click();
  await unskip(w.far).click();
  // Both landed, in order: the Skip, then its Undo.
  await expect.poll(async () => (await questionOf(a)).revision, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 2);
  expect(await questionOf(a)).toMatchObject({ state: 'open', answer: null });
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);

  // Skip, a note, Send: from the other computer, and it reaches the agent's thread once.
  await skip(w.far).click();
  await expect.poll(async () => (await questionOf(a)).state, { timeout: 10_000 }).toBe('sent');
  await whole(w.far).click();
  await card(w.far, a).getByRole('button', { name: 'Add note', exact: true }).click();
  await card(w.far, a).locator('textarea').last().fill('Not before the release.');
  await expect.poll(async () => (await questionOf(a)).state, { timeout: 10_000 }).toBe('picked');
  await shot(w.far, '5-skip-note-studio');
  await card(w.far, a).locator('[data-co-passed-up-send]').click();
  const replies = async () => (await read<{ thread: { messages: { body: string; author: { kind: string } }[] } }>(laptop, `/api/inbox/threads/${a.thread}`)).thread.messages.filter((m) => m.author.kind === 'person');
  await expect.poll(async () => (await replies()).length, { timeout: 15_000 }).toBe(1);
  expect((await replies())[0]!.body).toContain('Skipped\nNote: Not before the release.');
  for (const page of pages) await expect(card(page, a)).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 15_000 });
  expect(errors).toEqual([]);
  await w.close();
});

test('6. Laptop asleep: a Send and a pick made on Studio wait and say so, land when it is back, and the pick then goes with its card’s Send', async () => {
  const r = await round(['The changelog', 'The signing fix']);
  const [a, b] = r.asked as [Asked, Asked];
  const w = await fresh();
  await open(w.far, studio, r.chat);
  await expect.poll(() => count(w.far, r.chat), { timeout: 20_000 }).toBe(3);
  await expect(card(w.far, b)).toBeVisible({ timeout: 20_000 });
  const line = (one: Asked) => card(w.far, one).locator('.ib-co-pu-to');

  await stopScratchInbox(laptop.dataDir);
  await expect.poll(async () => (await read<{ machines: { id: string; state: string }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.state, { timeout: 30_000 }).toBe('offline');
  await choice(w.far, a, 'Yes, ship it').click();
  await card(w.far, a).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(line(a)).toContainText('when Laptop is back', { timeout: 15_000 });
  // Its Send is the thread's foot's: gone while the answer waits for Laptop (nothing left to send here).
  await expect(card(w.far, a).locator('[data-co-passed-up-send]:enabled')).toHaveCount(0);
  await choice(w.far, b, 'No, next week').click();
  await expect(line(b)).toContainText('when Laptop is back', { timeout: 15_000 });
  await expect(picked(w.far, a, 'Yes, ship it')).toBeChecked();
  await expect(picked(w.far, b, 'No, next week')).toBeChecked();
  await expect(pane(w.far, r.chat).locator('.ib-pfoot [role="alert"]')).toHaveCount(0);
  // The first is sent as far as Studio goes; the second is still a draft on its card.
  await expect.poll(() => count(w.far, r.chat), { timeout: 10_000 }).toBe(2);
  await line(a).scrollIntoViewIfNeeded();
  await shot(w.far, '6-laptop-asleep');

  await start(laptop);
  await expect.poll(async () => [(await questionOf(a)).state, (await questionOf(b)).state], { timeout: 45_000 }).toEqual(['sent', 'picked']);
  await expect(card(w.far, a)).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 20_000 });
  await expect.poll(() => count(w.far, r.chat), { timeout: 20_000 }).toBe(2);
  const send = card(w.far, b).locator('[data-co-passed-up-send]');
  await expect(send).toBeEnabled({ timeout: 10_000 });
  await send.click();
  await expect.poll(async () => (await questionOf(b)).state, { timeout: 15_000 }).toBe('sent');
  for (const [one, words] of [[a, 'Yes, ship it'], [b, 'No, next week']] as const) {
    expect((await questionOf(one)).answer?.selected).toEqual([words]);
    const { thread } = await read<{ thread: { messages: { author: { kind: string } }[] } }>(laptop, `/api/inbox/threads/${one.thread}`);
    expect(thread.messages.filter((m) => m.author.kind === 'person')).toHaveLength(1);
  }
  await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat)]);
  await expect.poll(() => counts([w.here, w.phone, w.far], r.chat), { timeout: 20_000 }).toEqual([1, 1, 1]);
  await shot(w.far, '6-laptop-back');
  expect(errors).toEqual([]);
  await w.close();
});

test("7. asked in the coordinator's own words: one card, and the person's answer goes straight to the agent", async () => {
  const r = await round([]);
  const w = await fresh();
  const pages = [w.here, w.phone, w.far];
  const ask = async (job: string) => {
    const m = await say(`ses-own-${rounds}-${job}`, `${job} ${rounds}`, question(`applyRefund(${job}): HALF_UP or HALF_EVEN?`, 'HALF_UP', 'HALF_EVEN'));
    await r.verb({ verb: 'adopt', thread: m.thread_id });
    const worker: Asked = { thread: m.thread_id, message: m.message_id, key: m.questions![0]!.key, prompt: '' };
    const sent = await say(r.session, null, [':::question', `Half a cent on a ${job}: which way?`, '', `For: ${worker.message}/${worker.key}`, '', '- [ ] Always up', '  For: HALF_UP', '- [ ] To the nearest even cent', '  For: HALF_EVEN', ':::'].join('\n'), r.chat);
    return { worker, mine: { thread: r.chat, message: sent.message_id, key: sent.questions![0]!.key, prompt: '' } as Asked };
  };
  const mineCard = (page: Page, a: Asked) => page.locator(`article[data-message-article="${a.message}"]`).first();
  const refund = await ask('refund');
  await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
  // The coordinator's own first question, and this one: the agent's is neither drawn nor counted beside it.
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([2, 2, 2]);
  await expect(card(w.here, refund.worker)).toHaveCount(0);
  await expect(mineCard(w.here, refund.mine)).not.toContainText('For:');
  await shot(w.here, '7-own-words');

  await mineCard(w.far, refund.mine).locator('label[data-question-option]', { hasText: 'To the nearest even cent' }).click();
  await expect.poll(async () => (await questionOf(refund.mine)).state, { timeout: 10_000 }).toBe('picked');
  await pane(w.far, r.chat).locator('.ib-pfoot').getByRole('button', { name: /^Send/ }).first().click();
  await expect.poll(async () => (await questionOf(refund.worker)).state, { timeout: 15_000 }).toBe('sent');
  expect((await questionOf(refund.worker)).answer?.selected).toEqual(['HALF_EVEN']);
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([1, 1, 1]);

  // Answered in the agent's own thread; then one its agent stops asking.
  const fee = await ask('fee');
  const q = await questionOf(fee.worker);
  await press(`/api/inbox/messages/${fee.worker.message}/reply`, { idempotency_key: 'own-words-there', words: '', questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['HALF_UP'] } }] });
  const tax = await ask('tax');
  await say(`ses-own-${rounds}-tax`, null, question('Tax is out of scope: fine?', 'Yes', 'No').replace('\n\n', `\n\nReplaces: ${tax.worker.message}/${tax.worker.key}\n\n`), tax.worker.message);
  // Its agent takes one back and says why: the coordinator's card closes, its record says who and why.
  const vat = await ask('vat');
  await say(`ses-own-${rounds}-vat`, null, 'VAT rounding is set by the ledger.', vat.worker.message, undefined, { supersedes: [`${vat.worker.message}/${vat.worker.key}`], reason: '  VAT rounding is set\nby the ledger.  ' });
  for (const page of pages) {
    await expect(mineCard(page, fee.mine).locator('[data-question-status-word]')).toHaveText('Answered', { timeout: 20_000 });
    await expect(mineCard(page, fee.mine).locator('[data-question-status-time]')).toHaveText(/^in the agent’s thread · /);
    await expect(mineCard(page, tax.mine)).toContainText('Closed by Claude Code · ', { timeout: 20_000 });
    await expect(mineCard(page, vat.mine)).toContainText('Closed by Claude Code: VAT rounding is set by the ledger · ', { timeout: 20_000 });
  }
  const closed = (await questionOf(vat.mine)) as Q & { stand_in?: { settled?: Record<string, unknown> } };
  expect(closed).toMatchObject({ state: 'closed', stand_in: { settled: { state: 'replaced', closed_by: 'Claude Code', reason: 'VAT rounding is set by the ledger.' } } });
  expect(((await questionOf(vat.worker)) as Q & { superseded_by?: { reason?: string } }).superseded_by?.reason).toBe('VAT rounding is set by the ledger.');
  await expect.poll(() => counts(pages, r.chat), { timeout: 20_000 }).toEqual([1, 1, 1]);
  await shot(w.here, '7-answered-there');
  await shot(w.phone, '7-answered-there-phone');
  expect(errors).toEqual([]);
  await w.close();
});

test("a question's picture opens over that question's options: on a computer the lightbox, then Open in viewer, in the chat, an agent's tab and on a passed-up card, and from the other computer; the phone's full screen viewer; a picture in the text over its message's pictures", async () => {
  const r = await round([]);
  for (const [i, name] of ['one', 'pair', 'first', 'second'].entries()) {
    writeFileSync(join(folder, name + '.png'), png(520, 360, [45 + i * 50, 110, 170]));
  }
  const pictures = await say(r.session, null, '![Draft](first.png)\n\n![Final](second.png)', r.chat);
  const body = question('How should we show the next item?', 'A · One by one — ![One](one.png)', 'B · Together — ![Both](pair.png)');
  const ask = await say(r.session, null, body, r.chat);
  const agent = await say('ses-picture-worker', 'Picture options', body);
  await r.verb({ verb: 'adopt', thread: agent.thread_id });
  await r.verb({ verb: 'pass-up', item: `${agent.message_id}/${agent.questions![0]!.key}` });
  const w = await fresh();
  const viewer = (page: Page) => page.locator('[data-image-lightbox]');
  /** The chat and an agent's tab: a computer's lightbox over the choices, then Open in viewer; a phone's viewer. Never Review. */
  const overChoices = async (page: Page, zoom: ReturnType<Page['locator']>, opens: () => Promise<void> = () => zoom.click()) => {
    await zoom.scrollIntoViewIfNeeded();
    await opens();
    const file = page.locator('[data-attachment-pane]');
    const caption = page.locator('[data-option-caption]');
    {
      await expect(viewer(page)).toHaveAttribute('aria-label', 'A · One by one, image 1 of 2');
      await page.keyboard.press('ArrowRight');
      await expect(viewer(page)).toHaveAttribute('aria-label', 'B · Together, image 2 of 2');
      await page.keyboard.press('ArrowLeft');
      await expect(viewer(page)).toHaveAttribute('aria-label', 'A · One by one, image 1 of 2');
      await expect(file).toHaveCount(0);
      await viewer(page).locator('[data-lightbox-more] > button').click();
      await viewer(page).locator('[data-lightbox-open-viewer]').click();
    }
    await expect(file).toHaveClass(/ib-full/);
    await expect(caption).toContainText('A · One by one');
    await expect(viewer(page)).toHaveCount(0);
    await expect(page.locator('.ib-review-window')).toHaveCount(0);
    if (!(page.viewportSize()!.width < 500)) {
      await caption.locator('[data-option-step="next"]').click();
      await expect(caption).toContainText('B · Together');
      await expect(caption.locator('[data-option-step="next"]')).toHaveAttribute('aria-disabled', 'true');
      await caption.locator('[data-option-step="prev"]').click();
      await expect(caption).toContainText('A · One by one');
    }
    await page.keyboard.press('Escape');
    await expect(file).toHaveCount(0);
    await expect(zoom).toBeInViewport();
  };
  const inMessage = (page: Page, id: string) => page.locator(`article[data-message-article="${id}"] [data-question-zoom]`).first();
  try {
    await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
    for (const page of [w.here, w.far]) {
      await overChoices(page, inMessage(page, ask.message_id));
      await overChoices(page, page.locator('[data-co-passed-up] [data-question-zoom]').first());
      // The card's picture opened in the agent's own tab: back to the list of threads.
      const threads = page.getByRole('tab', { name: /^Threads/ });
      if ((await threads.getAttribute('aria-selected')) !== 'true') await threads.click();
      await page.locator(`[data-co-row="${agent.thread_id}"]`).first().click();
      await page.locator(`[data-co-peek="${agent.thread_id}"] .ib-co-open-thread`).click();
      await overChoices(page, inMessage(page, agent.message_id));
    }
    // A picture in the text: the lightbox over its message's two pictures; on its hover, Open in viewer opens the viewer
    // as in any thread, the whole window, through every file of the thread, and Escape is back in the chat.
    for (const page of [w.here, w.far]) {
      const inText = page.locator(`article[data-message-article="${pictures.message_id}"] img`).first();
      await inText.click();
      await expect(viewer(page)).toHaveAttribute('aria-label', 'Draft, image 1 of 2');
      await page.keyboard.press('ArrowRight');
      await expect(viewer(page)).toHaveAttribute('aria-label', 'Final, image 2 of 2');
      await page.keyboard.press('ArrowRight');
      await expect(viewer(page)).toHaveAttribute('aria-label', 'Final, image 2 of 2');
      await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await inText.hover();
      await page.locator(`[data-picture-view]`).first().click();
      const file = page.locator('[data-attachment-pane]');
      await expect(file).toHaveAccessibleName('first.png, file 1 of 4');
      await expect(file).toHaveClass(/ib-full/);
      const size = page.viewportSize()!;
      await expect.poll(() => file.boundingBox()).toEqual({ x: 0, y: 0, width: size.width, height: size.height });
      await page.keyboard.press('ArrowRight');
      await expect(file).toHaveAccessibleName('second.png, file 2 of 4');
      await page.keyboard.press('ArrowRight');
      await expect(file).toHaveAccessibleName(/, file 3 of 4$/);
      await page.keyboard.press('Escape');
      await expect(file).toHaveCount(0);
      await expect(pane(page, r.chat)).toBeVisible();
    }

    await overChoices(w.phone, inMessage(w.phone, ask.message_id), () => inMessage(w.phone, ask.message_id).tap());
    const zoom = w.phone.locator('[data-co-passed-up] [data-question-zoom]').first();
    await overChoices(w.phone, zoom, () => zoom.tap());
    await expect(zoom).toBeInViewport();
  } finally {
    await w.close();
  }
});

test('a before and after on a passed-up card opens as a pair, on the computer that asked, on the phone and from the other computer', async () => {
  const r = await round([]);
  for (const [i, name] of ['today', 'after'].entries()) writeFileSync(join(folder, name + '.png'), png(520, 360, [45 + i * 90, 110, 170]));
  const agent = await say('ses-pair-worker', 'New header', [':::question', 'Use the new header?', 'Where: Homepage, the header', 'Before: ![Today](today.png)', 'After: ![New](after.png)', '- [ ] Yes', '- [ ] No', ':::'].join('\n'));
  await r.verb({ verb: 'adopt', thread: agent.thread_id });
  await r.verb({ verb: 'pass-up', item: `${agent.message_id}/${agent.questions![0]!.key}` });
  const w = await fresh();
  try {
    await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
    for (const page of [w.here, w.far, w.phone]) {
      const viewer = page.locator('[data-image-lightbox]');
      const picture = page.locator('[data-co-passed-up] [data-question-change-picture] button').last();
      await picture.scrollIntoViewIfNeeded();
      await (page === w.phone ? picture.tap() : picture.click());
      // One pair: no steps, its place is the title.
      await expect(viewer.locator('[data-lightbox-name]')).toHaveText('Homepage, the header');
      for (const side of ['old', 'new']) await expect.poll(() => viewer.locator(`[data-image-layer="${side}"]`).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(520);
      await page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
    }
  } finally {
    await w.close();
  }
});

test('a passed-up card draws its message whole, as in its thread: its pictures where it shows them, each opening as there (a computer: the lightbox, then Open in viewer)', async () => {
  const r = await round([]);
  // The real case (the person, 2026-12-16): "finish it like these pictures" with every picture above the block.
  for (const [i, name] of ['step-1', 'step-2', 'step-3'].entries()) writeFileSync(join(folder, `${name}.png`), png(960, 600, [40 + i * 60, 120, 180]));
  writeFileSync(join(folder, 'First-message.html'), '<!doctype html><title>First message</title><h1>Click through it</h1>');
  const above = ['The new start. [Click through it](First-message.html).', '![New message, plain again](step-1.png)', '![The card in the first message](step-2.png)', '![After answering](step-3.png)'].join('\n\n');
  const worker = await say('ses-first-message', 'First message', `${above}\n\n${question('Is this how a coordinator should start?', 'Yes, build it like this', 'Change something first').replace('\n\n', '\n\nA yes means I finish it like these pictures.\n\n')}`, undefined, ['First-message.html']);
  await r.verb({ verb: 'adopt', thread: worker.thread_id });
  await r.verb({ verb: 'pass-up', item: `${worker.message_id}/${worker.questions![0]!.key}`, why: 'You asked for the welcome in the first message.' });
  const a: Asked = { thread: worker.thread_id, message: worker.message_id, key: worker.questions![0]!.key, prompt: '' };
  const w = await fresh();
  try {
    await Promise.all([open(w.here, laptop, r.chat), open(w.phone, laptop, r.chat), open(w.far, studio, r.chat)]);
    for (const [page, name] of [[w.here, 'here'], [w.far, 'linked'], [w.phone, 'phone']] as const) {
      const pictures = card(page, a).locator('img[alt]');
      await expect(card(page, a)).toContainText('The new start.', { timeout: 20_000 });
      await expect.poll(() => pictures.evaluateAll((all) => all.filter((img) => (img as HTMLImageElement).naturalWidth > 0).map((img) => img.getAttribute('alt'))))
        .toEqual(expect.arrayContaining(['New message, plain again', 'The card in the first message', 'After answering']));
      await card(page, a).scrollIntoViewIfNeeded();
      await shot(page, `8-pictures-around-${name}`);
      await card(page, a).locator('img[alt="The card in the first message"]').first().click();
      {
        // The lightbox over the message's three pictures, then the viewer one step away.
        await expect(page.locator('[data-image-lightbox]')).toHaveAttribute('aria-label', 'The card in the first message, image 2 of 3');
        await page.locator('[data-lightbox-more] > button').click();
        await page.locator('[data-lightbox-open-viewer]').click();
      }
      await expect(page.locator('[data-attachment-pane]')).toHaveAccessibleName(/step-2\.png/, { timeout: 15_000 });
      await shot(page, `8-picture-open-${name}`);
      await open(page, page === w.far ? studio : laptop, r.chat);
    }
    expect(errors).toEqual([]);
  } finally {
    await w.close();
  }
});

/** Drag over `words` on a passed-up card with the real mouse: the selection bar opens over them. */
async function selectOnCard(page: Page, a: Asked, words: string): Promise<void> {
  await card(page, a).scrollIntoViewIfNeeded();
  await selectIn(page, card(page, a), words);
}

/** Drag over `words` inside `within` with the real mouse. */
async function selectIn(page: Page, within: Locator, words: string): Promise<void> {
  const box = await within.evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(needle) ?? -1;
      if (at < 0) continue;
      // On a phone the card is taller than the window.
      node.parentElement!.scrollIntoView({ block: 'center' });
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      const rects = [...range.getClientRects()];
      return { x1: rects[0]!.left + 1, y1: rects[0]!.top + rects[0]!.height / 2, x2: rects.at(-1)!.right - 1, y2: rects.at(-1)!.top + rects.at(-1)!.height / 2 };
    }
    return null;
  }, words);
  expect(box, `"${words}" is on the card`).not.toBeNull();
  await page.mouse.move(box!.x1, box!.y1);
  await page.mouse.down();
  await page.mouse.move(box!.x2, box!.y2, { steps: 12 });
  await page.mouse.up();
}

async function commentOnCard(page: Page, a: Asked, words: string, text: string): Promise<void> {
  await selectOnCard(page, a, words);
  await page.locator('.annotation-toolbar').getByRole('button', { name: 'Comment' }).click();
  await page.locator('[data-comment-popover] textarea').last().fill(text);
  await page.locator('[data-comment-popover] textarea').last().press('ControlOrMeta+Enter');
  await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
}

async function pastePng(page: Page, picture: Buffer): Promise<void> {
  await page.evaluate((b64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, picture.toString('base64'));
}

// The person, 2026-12-16: "In coordinator mode, I can't annotate questions that are proxied and I want to know if I can
// attach images or not." Everything the thread's card takes, on the card in the chat, over the thread's own draft.
for (const from of ['laptop', 'studio', 'phone'] as const) {
  test(`9. the real question card on ${from}: comments on words and pictures, a pasted picture, a prototype; the same in the thread; one Send takes it all to the agent`, async ({ browser }) => {
    const r = await round([]);
    for (const [i, name] of ['header-a', 'header-b'].entries()) writeFileSync(join(folder, `${name}.png`), png(960, 600, [60 + i * 70, 110, 170]));
    for (const name of ['compact', 'tall']) writeFileSync(join(folder, `${name}.html`), `<!doctype html><title>${name}</title><body style="font:24px sans-serif;padding:40px"><h1>${name} header</h1><p>Scroll and try it.</p>`);
    const body = [
      'Both headers are built.', '',
      ':::question', 'Which header should the shop open with?', '',
      'It is the first thing people see on the start page. Today it is tall and hides the first product on a phone.', '',
      '- [ ] A · Compact — ![Compact](header-a.png) the first product shows at once', '  Prototype: compact.html',
      '- [ ] B · Tall — ![Tall](header-b.png) more room for the season picture', '  Prototype: tall.html', '',
      'Recommended: A · Compact', ':::',
    ].join('\n');
    const worker = await say(`ses-real-${from}`, `Shop header ${from}`, body, undefined, ['compact.html', 'tall.html']);
    await r.verb({ verb: 'adopt', thread: worker.thread_id });
    await r.verb({ verb: 'pass-up', item: `${worker.message_id}/${worker.questions![0]!.key}` });
    const a: Asked = { thread: worker.thread_id, message: worker.message_id, key: worker.questions![0]!.key, prompt: '' };
    const phone = from === 'phone';
    const film = join(shots, `film-${from}`);
    const size = phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
    const context = await browser.newContext({ viewport: size, colorScheme: 'dark', recordVideo: { dir: film, size } } as never);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const home = from === 'studio' ? studio : laptop;
    await context.addCookies([{ url: home.url.split('#')[0]!, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
    // One theme, the window as it is: these are the film's frames too.
    const still = (name: string) => page.screenshot({ path: join(shots, `${name}-${from}.png`) });
    const go = async (thread: string) => {
      await open(page, home, thread);
      // A pointer at the left edge slides the closed sidebar out.
      if (!phone) await page.mouse.move(950, 500, { steps: 4 });
    };
    try {
      await go(r.chat);
      const one = card(page, a);
      await expect(one).toBeVisible({ timeout: 20_000 });
      await one.scrollIntoViewIfNeeded();
      await page.waitForTimeout(1_000);
      await still('9-card');

      // Words on the card take a comment, counted in the draft's line beside Send, as in the thread's foot.
      await commentOnCard(page, a, 'hides the first product', 'How many phones is this?');
      const counted = (n: number) => phone
        ? expect(one.locator('[data-edit-draft]')).toHaveAttribute('aria-label', new RegExp(`${n} comments?`), { timeout: 20_000 })
        : expect(one.locator('[data-draft-pill-count]')).toHaveText(String(n), { timeout: 20_000 });
      await counted(1);
      await expect(one.locator('mark.annotation-highlight')).not.toHaveCount(0);
      await page.waitForTimeout(1_000);

      // A picture pasted into the answer.
      await choice(page, a, 'Compact').locator('input[data-question-control]').click();
      await one.getByRole('button', { name: 'Add note' }).click();
      const note = one.locator('textarea').last();
      await note.fill('Like this one, with our colours.');
      await note.focus();
      await pastePng(page, png(320, 200, [220, 120, 60]));
      const tile = one.locator('[data-question-files] [data-compose-file]');
      await expect(tile).toHaveAttribute('data-compose-file', 'done');
      await page.waitForTimeout(1_000);
      await still('9-filled');

      // Its prototype opens in the thread's own window, and closes back to the card.
      await one.locator('[data-try-prototype]').click();
      const win = page.locator('[data-prototype-window]');
      await expect(page.frameLocator('[data-prototype-window] iframe').locator('h1')).toHaveText('compact header');
      await page.waitForTimeout(1_000);
      await still('9-prototype');
      await win.locator('[data-prototype-close]').click();
      await expect(win).toHaveCount(0);

      // A choice's picture: on a computer the lightbox over this question's choices, then the worker's full screen viewer, as in its thread.
      await one.locator('[data-question-zoom]').first().click();
      {
        await expect(page.locator('[data-image-lightbox]')).toHaveAttribute('aria-label', 'A · Compact, image 1 of 2');
        await page.waitForTimeout(800);
        await still('9-lightbox');
        await page.locator('[data-lightbox-more] > button').click();
        await page.locator('[data-lightbox-open-viewer]').click();
      }
      const box = page.locator('[data-attachment-pane].ib-full');
      await expect(box).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-option-caption]')).toContainText('Compact');
      await page.waitForTimeout(800);
      await still('9-viewer');
      await page.keyboard.press('Escape');
      await expect(box).toHaveCount(0);
      // A second comment, on a choice's words: it is this question's too.
      await commentOnCard(page, a, 'more room for the season picture', 'More space above the logo.');

      // The thread itself has the same draft; what is typed there is on the card, after a reload too.
      await go(a.thread);
      await page.waitForTimeout(1_500);
      await still('9-thread');
      await expect(page.locator(`[data-message-id="${a.message}"] :is([data-bind-id], [data-highlight-id])`)).not.toHaveCount(0);
      await expect(page.locator(`[data-message-id="${a.message}"] [data-question-files] [data-compose-file]`)).toHaveCount(1);
      const there = page.locator(`[data-message-id="${a.message}"] fieldset[data-question-key] textarea`).last();
      await expect(there).toHaveValue('Like this one, with our colours.');
      await there.fill('Like this one, with our colours. Before Friday.');
      await expect.poll(async () => JSON.stringify((await questionOf(a)).answer), { timeout: 15_000 }).toContain('Before Friday.');
      await go(r.chat);
      await counted(2);
      await expect(one.locator('textarea').last()).toHaveValue('Like this one, with our colours. Before Friday.');
      await one.scrollIntoViewIfNeeded();
      // The draft's list of comments opens from its count (a phone's foot has none: the thread's opens there).
      if (!phone) {
        // Its comments link: the words "2 comments" on a wide foot, the pill's count on a squeezed one (as the thread's foot).
        // The chat's box floats over the feed's end: it is pressed where the person sees it, mid-view.
        const list = one.locator('.ib-comments-link').filter({ visible: true }).first();
        await list.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await list.click();
        await expect(page.locator('.ib-annpop [data-annotation-row]')).toHaveCount(2);
        // The list is over the card, not behind it.
        expect(await page.locator('.ib-annpop').evaluate((list) => {
          const box = list.getBoundingClientRect();
          return list.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        })).toBe(true);
        await page.waitForTimeout(1_000);
        await still('9-comments');
        await page.locator('.ib-annpop').getByRole('button', { name: 'Close the list' }).click();
      }

      // One Send: one reply, in the agent's thread, with the answer, the note, the picture and both comments.
      await expect(pane(page, r.chat).locator('.ib-pfoot [data-bulk-answers]')).toHaveCount(0);
      await one.locator('[data-co-passed-up-send]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await one.locator('[data-co-passed-up-send]').click();
      await expect.poll(async () => (await questionOf(a)).state, { timeout: 20_000 }).toBe('sent');
      const { thread } = await read<{ thread: { messages: { author: { kind: string }; body: string; attachments?: { kind: string }[] }[] } }>(laptop, `/api/inbox/threads/${a.thread}`);
      const replies = thread.messages.filter((m) => m.author.kind === 'person');
      expect(replies).toHaveLength(1);
      for (const words of ['A · Compact', 'Before Friday.', 'hides the first product', 'How many phones is this?', 'More space above the logo.', 'Attached images']) expect(replies[0]!.body).toContain(words);
      expect(replies[0]!.attachments?.filter((f) => f.kind === 'image')).toHaveLength(1);
      const left = await read<{ annotations: unknown[] }>(laptop, `/api/inbox/threads/${a.thread}/attachments`);
      expect(left.annotations).toEqual([]);
      await expect(page.locator(`[data-co-passed-up="${a.message}/${a.key}"]`).first()).toHaveAttribute('data-co-passed-up-state', 'folded', { timeout: 20_000 });
      await page.waitForTimeout(1_000);
      await still('9-sent');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// The person, 2026-12-16: "What exactly are these floating cards? ... I can't actually do anything." The card under a
// waiting thread's line says its question, and one press decides it there, with the chat where it was.
for (const from of ['laptop', 'studio', 'phone'] as const) {
  test(`10. a waiting thread's card in the chat on ${from}: its question, a press opens Decide on it, the answer goes and the next question takes its place`, async ({ browser }) => {
    // The permission an earlier test has the agent ask for would wait here too.
    laptop.fake.configure({ prompts: [] });
    const r = await round([]);
    const started = await r.verb({ verb: 'start', agent: 'claude-code', folder, name: `Sources in any space, ${from}`, body: 'Make sources work in any space.' });
    const worker = /msg_[0-9A-Z]{26}/.exec(started)![0];
    await say(r.session, null, 'Sources work in any space now. Two things are yours.', r.chat);
    const asks = await say(`ses-sources-${from}`, null, [
      ':::question', 'May sources go on staging tonight?', '', '- [ ] Yes, tonight', '- [ ] After the demo', '', 'Holds up: putting sources on staging', ':::', '',
      ':::question', 'Should a space without a plan still show the Plan tab?', '', '- [ ] Hide it', '- [ ] Show it empty', '', 'Stopped: I build the model once you pick', ':::',
    ].join('\n'), worker);
    for (const q of asks.questions!) await r.verb({ verb: 'pass-up', item: `${asks.message_id}/${q.key}`, why: 'Yours to decide.' });
    const phone = from === 'phone';
    const size = phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
    const context = await browser.newContext({ viewport: size, colorScheme: 'dark', recordVideo: { dir: join(shots, `film-wait-${from}`), size } });
    const home = from === 'studio' ? studio : laptop;
    await context.addCookies([{ url: home.url.split('#')[0]!, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await open(page, home, r.chat);
      // A pointer at the left edge slides the closed sidebar out.
      if (!phone) await page.mouse.move(950, 500, { steps: 4 });
      const wait = pane(page, r.chat).locator('[data-co-wait]');
      const mode = page.locator('[data-decision-mode]');
      // One card, for the question that stops the agent.
      await expect(wait).toHaveCount(1, { timeout: 30_000 });
      await expect(wait).toContainText('Should a space without a plan still show the Plan tab?');
      await expect(wait).toHaveAttribute('aria-haspopup', 'dialog', { timeout: 15_000 });
      // This coordinator never runs, so once the passed-up questions could not wake it the chat says so at its top
      // (CoordinatorNotRunning.tsx), on Studio over the link a moment later. Its arrival is not Decide moving the chat.
      await expect(pane(page, r.chat).locator('[data-co-not-running]')).toBeVisible({ timeout: 30_000 });
      await wait.scrollIntoViewIfNeeded();
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(shots, `10-card-${from}.png`) });
      const top = (await wait.boundingBox())!.y;
      await wait.click();
      await expect(mode.locator('[data-question-part="prompt"]')).toHaveText('Should a space without a plan still show the Plan tab?');
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(shots, `10-decide-${from}.png`) });
      await mode.locator('[data-question-option]', { hasText: 'Hide it' }).click();
      await expect(mode).toHaveCount(0, { timeout: 15_000 });
      // Back in this chat at the same spot, on the thread's other question.
      await expect(wait).toContainText('May sources go on staging tonight?', { timeout: 15_000 });
      await expect(page).toHaveURL(new RegExp(r.chat));
      expect(Math.abs((await wait.boundingBox())!.y - top)).toBeLessThan(4);
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(shots, `10-next-${from}.png`) });
      await wait.click();
      await mode.locator('[data-question-option]', { hasText: 'After the demo' }).click();
      await expect(mode).toHaveCount(0, { timeout: 15_000 });
      await expect(wait).toHaveCount(0, { timeout: 15_000 });
      for (const q of asks.questions!) expect((await questionOf({ thread: worker, message: asks.message_id, key: q.key, prompt: '' })).state).toBe('sent');
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(shots, `10-gone-${from}.png`) });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// The person, 2026-12-16, from the phone: "Why in the decision question cards, on the input for optional or other
// answer, is the microphone missing?" The note and the free text never had one, nor any field of a passed-up card.
for (const from of ['laptop', 'studio', 'phone'] as const) {
  test(`11. every answer field has its mic on ${from}: in the thread, in Decide and on a passed-up card, whose Send waits for the words`, async ({ browser }) => {
    const r = await round([]);
    const asks = await say(`ses-mic-${from}`, `Spring banner ${from}`, [
      ':::question', 'When should the spring banner go up?', '', 'It sits over the shop header until the end of April.', '', '- [ ] This Friday', '- [ ] With the newsletter on Monday', '', 'Recommended: This Friday', ':::', '',
      ':::question-text', 'What should the banner say?', ':::',
    ].join('\n'));
    await r.verb({ verb: 'adopt', thread: asks.thread_id });
    for (const q of asks.questions!) await r.verb({ verb: 'pass-up', item: `${asks.message_id}/${q.key}` });
    const [pick, words] = asks.questions!.map((q): Asked => ({ thread: asks.thread_id, message: asks.message_id, key: q.key, prompt: '' })) as [Asked, Asked];
    const phone = from === 'phone';
    const home = from === 'studio' ? studio : laptop;
    const { serverSession } = await read<{ serverSession: string }>(home, '/api/inbox/health');
    await post(`${base(home)}/api/inbox/settings`, { serverSession, voice: { on: true } }, { Origin: base(home) });
    const size = phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
    const context = await browser.newContext({ viewport: size, hasTouch: phone, colorScheme: 'dark' });
    await context.addCookies([{ url: home.url.split('#')[0]!, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const go = async (thread: string) => {
      await open(page, home, thread);
      // A pointer at the left edge slides the closed sidebar out.
      if (!phone) await page.mouse.move(950, 500, { steps: 4 });
    };
    /** Each field of `within` has its mic, inside its own right edge; then the picture. */
    const mics = async (within: Locator, fields: number, name: string) => {
      const all = within.locator('textarea');
      await expect(all).toHaveCount(fields);
      for (const field of await all.all()) {
        await expect(micOf(field)).toBeVisible();
        // Inside its field at the right, once a field just opened has its height.
        await expect.poll(async () => {
          const [box, at] = [(await field.boundingBox())!, (await micOf(field).boundingBox())!];
          const y = at.y + at.height / 2;
          return at.x > box.x + box.width / 2 && at.x + at.width <= box.x + box.width + 0.5 && y > box.y && y < box.y + box.height;
        }, { timeout: 5_000 }).toBe(true);
      }
      await within.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(shots, `11-${name}-${from}.png`) });
    };
    mkdirSync(shots, { recursive: true });
    try {
      const speech = await fakeSpeech(page);
      await go(asks.thread_id);
      const inThread = page.locator(`section.ib-pane [data-message-id="${asks.message_id}"]`);
      await inThread.getByRole('button', { name: 'Add note' }).first().click();
      await mics(inThread, 3, 'thread');

      await page.locator('section.ib-pane [data-open-questions]').click();
      await page.locator('[data-thread-decide]').click();
      const decide = page.locator('[data-decision-mode] [data-decision-card]');
      await decide.getByRole('button', { name: 'Add note' }).click();
      await mics(decide, 2, 'decide');

      await go(r.chat);
      await expect(card(page, pick)).toBeVisible({ timeout: 20_000 });
      // The message whole, as in its thread: each question is its fieldset on the one card.
      const fieldOf = (one: Asked) => card(page, pick).locator(`fieldset[data-question-key="${one.key}"]`);
      await fieldOf(pick).getByRole('button', { name: 'Add note' }).click();
      await mics(fieldOf(words), 1, 'card-words');
      await mics(fieldOf(pick), 2, 'card');

      // Said into the note: its card's Send waits while the words are on their way.
      await choice(page, pick, 'This Friday').locator('input[data-question-control]').click();
      const note = card(page, pick).locator(`fieldset[data-question-key="${pick.key}"] textarea`).last();
      const send = card(page, pick).locator('[data-co-passed-up-send]');
      await expect(send).toBeEnabled();
      await speech.take(note);
      await expect(send).toBeDisabled();
      await page.screenshot({ path: join(shots, `11-saying-${from}.png`) });
      await speech.finish();
      await expect(note).toHaveValue('the support team');
      await expect(send).toBeEnabled();
      await send.click();
      await expect.poll(async () => JSON.stringify(await questionOf(pick)), { timeout: 20_000 }).toMatch(/(?=.*"state":"sent")(?=.*the support team)/);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// The person, 2026-12-16: "I cannot select and annotate them ... Why can't I select and annotate like the existing
// production components we have elsewhere?" A question's words and its choices' words take comments wherever its card
// is: in its thread, in Decide and on a passed-up card in a coordinator's chat. The comment goes with that place's Send.
for (const from of ['laptop', 'studio'] as const) {
  test(`12. selecting a question's words opens the selection bar, and the comment goes with the Send, on ${from}: thread, Decide, passed-up card`, async ({ browser }) => {
    const r = await round([]);
    const home = from === 'studio' ? studio : laptop;
    const ask = async (name: string) => {
      const m = await say(`ses-select-${name}-${from}`, `Spring banner, ${name}, ${from}`, question('Put the banner over the shop header this Friday?', 'Yes, this Friday', 'Wait for the newsletter'));
      await r.verb({ verb: 'adopt', thread: m.thread_id });
      await r.verb({ verb: 'pass-up', item: `${m.message_id}/${m.questions![0]!.key}` });
      return { m, a: { thread: m.thread_id, message: m.message_id, key: m.questions![0]!.key, prompt: '' } as Asked };
    };
    const places = [await ask('thread'), await ask('decide'), await ask('chat')];
    const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
    await context.addCookies([{ url: home.url.split('#')[0]!, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const bar = page.locator('.annotation-toolbar');
    const comment = async (within: Locator, words: string, text: string, name: string) => {
      await selectIn(page, within, words);
      await expect(bar, `the selection bar over "${words}"`).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, `12-${name}-${from}.png`) });
      await bar.getByRole('button', { name: 'Comment' }).click();
      await page.locator('[data-comment-popover] textarea').last().fill(text);
      await page.locator('[data-comment-popover] textarea').last().press('ControlOrMeta+Enter');
      await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
    };
    const replyOf = async (thread: string) => (await read<{ thread: { messages: { author: { kind: string }; body: string }[] } }>(laptop, `/api/inbox/threads/${thread}`)).thread.messages.filter((m) => m.author.kind === 'person').map((m) => m.body).join('\n');
    const pick = (within: Locator) => within.locator('label[data-question-option]', { hasText: 'Yes, this Friday' }).click();
    mkdirSync(shots, { recursive: true });
    try {
      // 1. In its thread.
      const [t, d, c] = places as [typeof places[number], typeof places[number], typeof places[number]];
      await open(page, home, t.m.thread_id);
      await page.mouse.move(950, 500, { steps: 4 });
      const inThread = page.locator(`section.ib-pane [data-message-id="${t.m.message_id}"] fieldset[data-question-key]`).first();
      await comment(inThread, 'shop header', 'Only on the home page.', 'thread');
      await selectIn(page, inThread, 'newsletter');
      await expect(bar, 'the bar over a choice').toBeVisible();
      await page.keyboard.press('Escape');
      await pick(inThread);
      await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => replyOf(t.a.thread), { timeout: 20_000 }).toContain('Only on the home page.');

      // 2. In Decide, opened from its thread.
      await open(page, home, d.m.thread_id);
      await page.mouse.move(950, 500, { steps: 4 });
      await page.locator('section.ib-pane [data-open-questions]').click();
      await page.locator('[data-thread-decide]').click();
      const inDecide = page.locator('[data-decision-mode] [data-decision-card]');
      await expect(inDecide).toBeVisible({ timeout: 15_000 });
      await comment(inDecide, 'shop header', 'Only on the home page, Decide.', 'decide');
      await selectIn(page, inDecide, 'newsletter');
      await expect(bar, 'the bar over a choice in Decide').toBeVisible();
      // Not Escape: in Decide it closes the dialog, one layer at a time. A press elsewhere lets go of the words.
      await inDecide.getByRole('button', { name: 'Add note' }).click();
      await pick(inDecide);
      await page.locator('[data-decision-mode] [data-decision-send]').click();
      await expect.poll(() => replyOf(d.a.thread), { timeout: 20_000 }).toContain('Only on the home page, Decide.');

      // 3. On its passed-up card in the coordinator's chat.
      await open(page, home, r.chat);
      await page.mouse.move(950, 500, { steps: 4 });
      const inChat = card(page, c.a);
      await expect(inChat.locator('fieldset[data-question-key]')).toBeVisible({ timeout: 20_000 });
      await inChat.scrollIntoViewIfNeeded();
      await comment(inChat.locator('fieldset[data-question-key]'), 'shop header', 'Only on the home page, chat.', 'chat');
      await selectIn(page, inChat.locator('fieldset[data-question-key]'), 'newsletter');
      await expect(bar, 'the bar over a choice on the card').toBeVisible();
      await page.keyboard.press('Escape');
      await pick(inChat);
      await inChat.locator('[data-co-passed-up-send]').click();
      await expect.poll(() => replyOf(c.a.thread), { timeout: 20_000 }).toContain('Only on the home page, chat.');
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// QA 2026-12-17 (6 of 6): a file opened from a passed-up card's Based on opens over the whole window; the browser's
// Back left the chat. Back returns to the card as Escape does (approval "inbox-fullscreen-close"), and Forward opens it again.
test("Back from a Based on file opened full screen off a passed-up card returns to the card, and Forward opens it again: an agent here and one on the other computer", async () => {
  const r = await round([], 4);
  writeFileSync(join(folder, 'dock-notes.md'), '# Dock notes\n\nCharlie Dunn wants the header row kept.\n');
  const body = ['The export now keeps the header row.', '', ':::question', 'Which file type for finance?', 'Shows: [Dock notes](dock-notes.md) — what Charlie Dunn asked for', '', '- [ ] A · CSV', '- [ ] B · JSON', ':::'].join('\n');
  const worker = await say('ses-based-on-back', 'Finance export', body, undefined, [join(folder, 'dock-notes.md')]);
  await r.verb({ verb: 'adopt', thread: worker.thread_id });
  await r.verb({ verb: 'pass-up', item: `${worker.message_id}/${worker.questions![0]!.key}`, why: 'Finance reads it.' });
  const a: Asked = { thread: worker.thread_id, message: worker.message_id, key: worker.questions![0]!.key, prompt: '' };
  const w = await fresh();
  try {
    for (const [page, m, where] of [[w.here, laptop, 'here'], [w.far, studio, 'far']] as const) {
      const step = (name: string, fn: () => Promise<unknown>) => test.step(`${where}: ${name}`, fn);
      const file = page.locator('[data-attachment-pane]');
      const feed = pane(page, r.chat).locator('.ib-pbody');
      const note = card(page, a).locator('textarea').last();
      let at = { url: '', scroll: 0 };
      const onCard = async (samePlace = true) => {
        await expect(file).toHaveCount(0);
        expect(page.url()).toBe(at.url);
        await expect(card(page, a)).toBeVisible();
        await expect(picked(page, a, 'B · JSON')).toBeChecked();
        await expect(note).toHaveValue('Keep the header row.');
        // Over the same chat (Back, Escape, ×) the feed has not moved. Coming back to the chat from another thread follows
        // the chat's own return rule (it opens where the person had read up to), so there the card is in view, not at the same pixel.
        if (samePlace) expect(await feed.evaluate((el) => el.scrollTop)).toBeCloseTo(at.scroll, 0);
        else await expect(card(page, a)).toBeInViewport();
      };
      await step('open the chat', () => open(page, m, r.chat));
      await step('pick B', () => choice(page, a, 'B · JSON').click({ timeout: 15_000 }));
      await step('write a note', async () => {
        // The note is the card's, so the other computer already has it.
        const add = card(page, a).getByRole('button', { name: 'Add note', exact: true });
        await expect(add.or(note).first()).toBeVisible();
        if (await add.isVisible()) await add.click();
        await note.fill('Keep the header row.');
        await card(page, a).scrollIntoViewIfNeeded();
        at = { url: page.url(), scroll: await feed.evaluate((el) => el.scrollTop) };
      });
      const openFile = () => step('open the Based on file', async () => {
        await card(page, a).locator('[data-question-looks] button').first().click({ timeout: 15_000 });
        await expect(file).toHaveAccessibleName(/dock-notes\.md/);
        await expect(file).toHaveClass(/ib-full/);
      });
      await openFile();
      await step('Back', () => page.evaluate(() => history.back()));
      await step('on the card after Back', onCard);
      await step('Forward', () => page.evaluate(() => history.forward()));
      await step('the file again after Forward', () => expect(file).toHaveAccessibleName(/dock-notes\.md/));
      await step('Escape', () => page.keyboard.press('Escape'));
      await step('on the card after Escape', onCard);
      await openFile();
      await step('close with ×', () => page.locator('[data-full-view-close]').first().click({ timeout: 15_000 }));
      await step('on the card after ×', onCard);
      await openFile();
      await step('Back after opening it again', () => page.evaluate(() => history.back()));
      await step('on the card after the second Back', onCard);
      await openFile();
      await step('leave for another thread', async () => {
        await page.evaluate((id) => { location.hash = `#thread=${id}`; }, worker.thread_id);
        await expect(pane(page, worker.thread_id)).toBeVisible();
      });
      await step('Back to the chat', () => page.evaluate(() => history.back()));
      await step('the chat with its file', async () => {
        await expect(pane(page, r.chat)).toBeVisible();
        expect(page.url()).toBe(at.url);
        await expect(file).toHaveAccessibleName(/dock-notes\.md/);
      });
      await step('Back from the file', () => page.evaluate(() => history.back()));
      await step('on the card after leaving and coming back', () => onCard(false));
    }
    expect(errors).toEqual([]);
  } finally {
    await w.close();
  }
});
