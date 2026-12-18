/**
 * The agent's face beside a thread's title and its small icon on each of its messages (thread/TitleFace.tsx,
 * parts/MessageHead.tsx `HeadMark`), in a real browser against compiled Inboxes on loopback, Studio linked to Laptop
 * through the real CLI pairing.
 *
 *  1. A thread on Laptop, read in Studio's window: the face beside the title, every agent message's icon, no arrow on
 *     the person's, and the names in one column; the title, face and names where a thread of Studio's own has them.
 *  2. Its pictures held back two seconds: nothing in the bar or the first message moves when they come.
 *  3. A second agent joins the open thread: the first message's name and words stay where they were; the newcomer's
 *     head draws its face.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; url: string }

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
const agents: SimAgent[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-title-face-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify(E2E_LAUNCH_OFF));
  return {
    name, root, dataDir, url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`, PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
}

async function agentOn(m: Machine, name: string, host: string): Promise<SimAgent> {
  const agent = await SimAgent.connect({ binary, env: m.env, name, host, cwd: m.root });
  agents.push(agent);
  return agent;
}

/** A thread of one agent's two messages and the person's reply between them. */
async function thread(m: Machine, agent: SimAgent, subject: string, name: string): Promise<{ id: string; last: string }> {
  const project = scratchProject(join(m.root, 'code'), 'harbor');
  const first = await agent.send({ project_path: project, subject, thread: name, body: 'I took two of the six myself. The berth list fix is in and tested.' });
  const reply = await fetch(`${base(m)}/api/inbox/messages/${first.message_id}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotency_key: `r-${subject}`, words: 'Good. Ship the fix first.' }) });
  expect(reply.status).toBe(200);
  const last = await agent.send({ project_path: project, reply_to: String(first.message_id), body: 'On it: the fix ships first, then the other four.' });
  return { id: String(first.thread_id), last: String(last.message_id) };
}

const pane = () => page.locator('section.ib-pane').first();
/** Where the bar's title words start, where each head's name starts, and the first message's words. */
const geometry = () =>
  pane().evaluate((el) => {
    const r = (e: Element | null) => (e ? (({ x, y, width, height }) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(width), h: Math.round(height) }))(e.getBoundingClientRect()) : null);
    const h2 = el.querySelector('.ib-phead h2.ib-phsubj')!;
    return {
      title: Math.round(h2.getBoundingClientRect().x + parseFloat(getComputedStyle(h2).paddingLeft)),
      face: r(el.querySelector('.ib-phead [data-title-face] .ib-mk')),
      names: [...el.querySelectorAll('[data-message-article] .ib-fl-nm')].map((n) => Math.round(n.getBoundingClientRect().x)),
      firstName: r(el.querySelector('[data-message-article] .ib-fl-nm')),
      firstWords: r(el.querySelector('[data-message-article] .ib-msg .ib-body, [data-message-article] .ib-fl-sn')),
    };
  });
const marks = () => pane().locator('[data-message-article] .ib-fline').evaluateAll((lines) => lines.map((l) => (l.querySelector(':scope > .ib-mk, :scope > .ib-a11y-skip > .ib-mk')?.hasAttribute('data-mark-bare') ? 'none' : 'mark')));

test.describe.configure({ mode: 'serial' });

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
  context = await browser.newContext({ viewport: { width: 1600, height: 900 }, colorScheme: 'dark' });
  page = await context.newPage();
});

test.afterAll(async () => {
  try {
    for (const agent of agents) await agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('a thread on the linked computer: the face beside the title, each agent message its icon, the title and names as on its own', async () => {
  const far = await thread(laptop, await agentOn(laptop, 'Claude Code', 'claude-code'), 'harbor rollout on Laptop', 'Release batch');
  const near = await thread(studio, await agentOn(studio, 'Claude Code', 'claude-code'), 'harbor rollout on Studio', 'Release batch');
  await expect.poll(async () => (await (await fetch(`${base(studio)}/api/inbox/threads?machines=1`)).text()).includes(far.id), { timeout: 20_000 }).toBe(true);
  await page.goto(studio.url);
  const seen: Record<string, Awaited<ReturnType<typeof geometry>>> = {};
  for (const [where, t] of [['Laptop', far], ['Studio', near]] as const) {
    await page.locator(`.ib-lbody [data-thread-id="${t.id}"]`).first().click();
    await expect(pane().locator('.ib-phead [data-title-face] .ib-mk')).toBeVisible();
    await expect(pane().locator('[data-message-article]')).toHaveCount(3);
    expect(await marks(), where).toEqual(['mark', 'none', 'mark']);
    const g = (seen[where] = await geometry());
    // Lean headers: the face is a 20 px mark.
    expect(g.face).toMatchObject({ w: 20, h: 20 });
    // Lean headers (approved pictures): the title starts 10 px after the 20 px face, no longer above the names.
    for (const x of g.names) expect(Math.abs(x - g.names[0]!), `${where}: a name ${x} out of the names' column`).toBeLessThanOrEqual(1);
  }
  expect(seen.Laptop.title).toBe(seen.Studio.title);
  expect(seen.Laptop.names).toEqual(seen.Studio.names);
});

test('pictures held back, then a second agent joining: nothing the person reads moves', async () => {
  const claude = await agentOn(studio, 'Claude Code', 'claude-code');
  const t = await thread(studio, claude, 'Tide feed check', 'Tide feed');
  let hold = true;
  await page.route(/\/(api\/inbox\/agent-faces|icon-sets\/|api\/inbox\/own-icons?\/)|\.(png|webp|svg)(\?|$)/, async (route) => {
    if (hold) await new Promise((done) => setTimeout(done, 2000));
    await route.continue();
  });
  await page.goto(`${studio.url}#thread=${t.id}`);
  await expect(pane().locator('.ib-phead [data-title-face] .ib-mk')).toBeVisible();
  await expect(pane().locator('[data-message-article] .ib-fl-nm').first()).toBeVisible();
  const before = await geometry();
  await page.waitForTimeout(2600);
  hold = false;
  await page.waitForTimeout(500);
  // The face's box, the title and every name stay where they were drawn first (rows the thread reads later may
  // still come in under them).
  const held = await geometry();
  expect({ title: held.title, face: held.face, x: held.firstName?.x }).toEqual({ title: before.title, face: before.face, x: before.firstName?.x });
  for (const x of held.names) expect(Math.abs(x - held.names[0]!)).toBeLessThanOrEqual(1);
  const heads = (await marks()).length;
  expect(await marks()).toEqual(['mark', 'none', 'mark']);

  const codex = await agentOn(studio, 'Codex', 'codex');
  await codex.send({ project_path: scratchProject(join(studio.root, 'code'), 'harbor'), reply_to: t.last, body: 'The index now weights the last edit.' });
  await expect.poll(async () => (await marks()).length, { timeout: 15_000 }).toBe(heads + 1);
  await page.waitForTimeout(300);
  const after = await geometry();
  // The first message as the person reads it: its name and words where they were across, and the same lines
  // (the thread's sessions line, which a second agent brings above the messages, is not the face's to hold).
  const at = (g: typeof held) => ({ name: g.firstName && { x: g.firstName.x, w: g.firstName.w, h: g.firstName.h }, words: g.firstWords && { x: g.firstWords.x, w: g.firstWords.w, h: g.firstWords.h, below: g.firstWords.y - g.firstName!.y } });
  expect(at(after)).toEqual(at(held));
  expect(await marks()).toEqual(['mark', 'none', 'mark', 'mark']);
  await page.unroute(/\/(api\/inbox\/agent-faces|icon-sets\/|api\/inbox\/own-icons?\/)|\.(png|webp|svg)(\?|$)/);
});
