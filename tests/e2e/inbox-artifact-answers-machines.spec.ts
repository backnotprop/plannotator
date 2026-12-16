/**
 * A page that answers its question, across two linked Inboxes (experimental `views`; the owner: "Agent should be able
 * to show me a hundred pictures and say, let me know if any of these select look good… And I pick the one I like,
 * and it goes directly back to the agent"), proved in a real browser against compiled Inboxes on loopback, linked
 * through the real CLI pairing. Laptop owns the harbor thread, Studio the fern-api one.
 *
 *  1. Laptop's page pressed in Studio's window: the pick lands once, on Laptop, answering that question; the row
 *     shows the answer; Take back from Studio opens the question again on Laptop.
 *  2. Studio's page pressed in Laptop's window: the same, the other way.
 *  3. Laptop asleep: a press in its page from Studio waits, and lands once when Laptop is back.
 *
 * Pictures land in PLANNOTATOR_ARTIFACT_ANSWERS_MACHINES_SHOTS, else .local/proof/artifact-answers-machines.
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type FrameLocator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_ARTIFACT_ANSWERS_MACHINES_SHOTS ?? join(repo, '.local/proof/artifact-answers-machines'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  dataDir: string;
  root: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
const errors: string[] = [];
const agents: SimAgent[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-artifact-answers-machines-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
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
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_EXPERIMENTAL: 'views',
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
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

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

const NAMES = ['Pier at dawn', 'Red buoy', 'Fog bank', 'Crane at dusk', 'Gulls', 'Night ferry', 'Lighthouse', 'Tide pools', 'Rope coil', 'Dry dock', 'Harbor map', 'Last boat'];
const SKIES = ['#f6c38b', '#9ec5e8', '#cfd6de', '#f2a07b', '#bfe0f2', '#2b3a5c', '#a9c7e6', '#f7d9a6', '#d9e4ec', '#b8c2cc', '#e8eef3', '#e9a27a'];

/**
 * A question and a page of pictures, each a button that answers it, written the way the help tells an agent to:
 * `data-pn-answers` in the markup, single-quoted JSON.
 */
function picturePage(question: string, names: readonly string[]): string {
  const tile = (name: string, i: number) => {
    const sun = 20 + ((i * 37) % 120);
    const sea = i === 5 ? '#16223a' : '#3f7fb0';
    const answers = JSON.stringify({ question, pick: name }).replace(/'/g, '&#39;');
    return `<button class="tile" data-pn-action="pick" data-pn-answers='${answers}'><svg viewBox="0 0 160 100" aria-hidden="true"><rect width="160" height="100" fill="${SKIES[i % SKIES.length]}"/><circle cx="${sun}" cy="34" r="12" fill="#fff6d5"/><path d="M0 62 Q20 56 40 62 T80 62 T120 62 T160 62 V100 H0Z" fill="${sea}"/><rect x="${30 + ((i * 23) % 90)}" y="50" width="26" height="8" rx="2" fill="#7a4b2a"/></svg><span>${name}</span></button>`;
  };
  return [
    '<style>body{font:14px var(--font-sans,system-ui);margin:0;padding:4px 0;color:var(--foreground)} .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}',
    '.tile{border:1px solid var(--border);border-radius:10px;padding:0;background:transparent;cursor:pointer;text-align:left;overflow:hidden;font:inherit;color:inherit}',
    '.tile:hover{border-color:var(--muted-foreground)} .tile svg{display:block;width:100%;height:auto} .tile span{display:block;padding:6px 8px}',
    '#out{color:var(--muted-foreground);margin:10px 0 0}</style>',
    `<div class="grid">${names.map(tile).join('')}</div>`,
    '<p id="out" data-acks="">Press the one you like.</p>',
    '<script>',
    "var out = document.getElementById('out');",
    "addEventListener('plannotator-ack', function (e) { var a = e.detail.answered; out.dataset.acks += ' ' + (a ? (a.missed ? 'missed:' + a.missed : a.type) : e.detail.reason || 'plain'); out.textContent = e.detail.ok ? (e.detail.reason === 'queued' ? 'Sent. It reaches the agent when its computer is back.' : 'Sent.') : 'Not sent: ' + e.detail.reason; });",
    '</script>',
  ].join('\n');
}

const ask = (question: string, names: readonly string[]) => `:::question\n${question}\n${names.map((n) => `- [ ] ${n}`).join('\n')}\n:::`;

async function sendPage(m: Machine, project: string, subject: string, question: string, names: readonly string[] = NAMES): Promise<{ thread: string; message: string; agent: SimAgent }> {
  const agent = await SimAgent.connect({ binary, env: m.env, name: 'Claude Code', host: 'claude-code', cwd: m.root });
  agents.push(agent);
  const body = ['Twelve takes for the header.', '', ask(question, names), '', '```html', picturePage(question, names), '```'].join('\n');
  const sent = await agent.send({ project_path: scratchProject(join(m.root, 'code'), project), subject, body });
  return { thread: sent.thread_id as string, message: sent.message_id as string, agent };
}

type ThreadRead = { thread: { messages: { id: string; author: { kind: string }; pressed_in_page?: unknown; taken_back_at?: string; page_actions?: { actions: unknown[] }; questions?: { state: string; answer?: { selected?: string[] } | null }[] }[] } };
const threadOn = (m: Machine, id: string) => read<ThreadRead>(m, `/api/inbox/threads/${id}`);
/** On the machine that owns the thread: its questions, the answers pressed in the page (not taken back), the page rows. */
async function landed(m: Machine, id: string) {
  const { thread } = await threadOn(m, id);
  return {
    questions: thread.messages.flatMap((msg) => (msg.questions ?? []).map((q) => [q.state, q.answer?.selected ?? null])),
    answers: thread.messages.filter((msg) => msg.author.kind === 'person' && msg.pressed_in_page && !msg.taken_back_at).length,
    rows: thread.messages.filter((msg) => (msg.page_actions?.actions.length ?? 0) > 0).length,
  };
}

const stateOf = async (viewer: Machine, other: Machine) => (await read<{ machines: { id: string; state: string }[] }>(viewer, '/api/inbox/machines')).machines.find((x) => x.id === other.id)?.state;
const frameIn = (page: Page, message: string): FrameLocator => page.frameLocator(`[data-message-id="${message}"] iframe[data-html-embed-frame="inline"]`);
const answerArticle = (page: Page) => page.locator('[data-message-article]', { has: page.locator('[data-pressed-in-page]') });
const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));
async function shot(page: Page, name: string): Promise<void> {
  // Away from the left edge, where a closed sidebar peeks out under the pointer.
  await page.mouse.move(1000, 2);
  await settled(page);
  await page.screenshot({ path: join(shots, name) });
}

async function windowOf(m: Machine, colorScheme: 'light' | 'dark' = 'light'): Promise<Page> {
  const ctx = colorScheme === 'light' ? context : await context.browser()!.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme });
  // The sidebar closed, as the person keeps it for a wide picture.
  await ctx.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: m.url }]);
  const page = await ctx.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  return page;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  link(studio, laptop);
  context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' });
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("1. Laptop's page pressed in Studio's window: lands once on Laptop, the row shows it, and Take back opens it again", async () => {
  const question = 'Which picture goes on the harbor page?';
  const far = await sendPage(laptop, 'harbor', 'Harbor header pictures', question);
  await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/threads?machines=1')).includes(far.thread), { timeout: 15_000 }).toBe(true);
  const page = await windowOf(studio);
  await page.goto(`${studio.url}#thread=${far.thread}`);
  const frame = frameIn(page, far.message);
  await expect(frame.getByRole('button', { name: 'Lighthouse' })).toBeVisible({ timeout: 15_000 });
  await frame.getByRole('button', { name: 'Fog bank' }).scrollIntoViewIfNeeded();
  await shot(page, 'r6-pictures.png');

  await frame.getByRole('button', { name: 'Lighthouse' }).click();
  await expect(frame.locator('#out')).toHaveAttribute('data-acks', ' question.answered');
  await expect.poll(() => landed(laptop, far.thread), { timeout: 15_000 }).toEqual({ questions: [['sent', ['Lighthouse']]], answers: 1, rows: 1 });
  await expect(answerArticle(page)).toHaveCount(1, { timeout: 15_000 });
  await expect(answerArticle(page).locator('[data-pressed-in-page]')).toHaveText('Sent from the page: Lighthouse');
  await answerArticle(page).scrollIntoViewIfNeeded();
  await shot(page, 'r6-after-pick.png');

  // The thread's row in the list, the thread closed: it shows the answer.
  await page.goto(`${studio.url}#`);
  const row = page.locator(`.ib-listcol [data-thread-id="${far.thread}"]`).first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect.soft(row).toContainText('Lighthouse');
  await shot(page, 'r6-row-answer.png');

  // Take back, from Studio: the question is open again on Laptop, and no answer stands.
  await page.goto(`${studio.url}#thread=${far.thread}`);
  const takeBack = answerArticle(page).locator('[data-take-back]');
  await expect(takeBack).toBeVisible({ timeout: 15_000 });
  await answerArticle(page).scrollIntoViewIfNeeded();
  await shot(page, 'r6-take-back.png');
  await takeBack.click();
  await expect.poll(async () => (await landed(laptop, far.thread)).answers, { timeout: 15_000 }).toBe(0);
  expect((await landed(laptop, far.thread)).questions[0]![0]).not.toBe('sent');
  await shot(page, 'r6-taken-back.png');

  // Picked again, in dark: lands once more, and only once.
  const dark = await windowOf(studio, 'dark');
  await dark.goto(`${studio.url}#thread=${far.thread}`);
  const darkFrame = frameIn(dark, far.message);
  await darkFrame.getByRole('button', { name: 'Night ferry' }).click();
  await expect.poll(async () => { const now = await landed(laptop, far.thread); return { questions: now.questions, answers: now.answers }; }, { timeout: 15_000 }).toEqual({ questions: [['sent', ['Night ferry']]], answers: 1 });
  await expect(answerArticle(dark)).toHaveCount(1, { timeout: 15_000 });
  await answerArticle(dark).scrollIntoViewIfNeeded();
  await shot(dark, 'r6-dark.png');
  await dark.context().close();
  await page.close();
  expect(errors).toEqual([]);
});

test("2. Studio's page pressed in Laptop's window: lands once on Studio, answering its own question", async () => {
  const question = 'Which header goes on the fern-api docs?';
  const own = await sendPage(studio, 'fern-api', 'fern-api docs header', question);
  await expect.poll(async () => JSON.stringify(await read(laptop, '/api/inbox/threads?machines=1')).includes(own.thread), { timeout: 15_000 }).toBe(true);
  const page = await windowOf(laptop);
  await page.goto(`${laptop.url}#thread=${own.thread}`);
  const frame = frameIn(page, own.message);
  await frame.getByRole('button', { name: 'Gulls' }).click();
  await expect(frame.locator('#out')).toHaveAttribute('data-acks', ' question.answered');
  await expect.poll(() => landed(studio, own.thread), { timeout: 15_000 }).toEqual({ questions: [['sent', ['Gulls']]], answers: 1, rows: 1 });
  await expect(answerArticle(page)).toHaveCount(1, { timeout: 15_000 });
  await answerArticle(page).scrollIntoViewIfNeeded();
  await shot(page, 'r6-reverse.png');
  await page.close();
  expect(errors).toEqual([]);
});

test('3. Laptop asleep: a press in its page from Studio waits, says so, and lands once when Laptop is back', async () => {
  const question = 'Which picture goes on the harbor blog?';
  const far = await sendPage(laptop, 'harbor', 'Harbor blog pictures', question);
  await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/threads?machines=1')).includes(far.thread), { timeout: 15_000 }).toBe(true);
  const page = await windowOf(studio);
  await page.goto(`${studio.url}#thread=${far.thread}`);
  const frame = frameIn(page, far.message);
  await expect(frame.getByRole('button', { name: 'Red buoy' })).toBeVisible({ timeout: 15_000 });

  await stopScratchInbox(laptop.dataDir);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 30_000 }).toBe('offline');
  await frame.getByRole('button', { name: 'Red buoy' }).click();
  await expect(frame.locator('#out')).toHaveAttribute('data-acks', / \S+/, { timeout: 15_000 });
  const ack = await frame.locator('#out').getAttribute('data-acks');
  test.info().annotations.push({ type: 'asleep ack', description: String(ack) });
  await page.waitForTimeout(1500);
  await shot(page, 'r6-asleep.png');
  const said = await page.locator(`[data-message-id="${far.message}"]`).locator('..').innerText().catch(() => '');
  test.info().annotations.push({ type: 'asleep window', description: said.slice(-600) });
  console.log(`asleep: ack ${ack}; page says: ${await frame.locator('#out').textContent()}; window: ${said.slice(-400).replace(/\s+/g, ' ')}`);

  await start(laptop);
  await expect.poll(() => landed(laptop, far.thread), { timeout: 60_000 }).toEqual({ questions: [['sent', ['Red buoy']]], answers: 1, rows: 1 });
  await expect(answerArticle(page)).toHaveCount(1, { timeout: 30_000 });
  await answerArticle(page).scrollIntoViewIfNeeded();
  await shot(page, 'r6-asleep-landed.png');
  await page.close();
  expect(errors).toEqual([]);
});
