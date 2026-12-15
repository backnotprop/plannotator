import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { INBOX_BRIDGE_POLL_PATH, inboxBlockedField } from '../../packages/shared/inbox/connection';
import { markTourDecided } from '../helpers/tour-decided';

import { backToCoordinator } from './coordinator-back';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve('.local/proof/replies');
const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-laptop-release';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
let page: Page;
const errors: string[] = [];
let folder = '';
let chat = '';
let workers: string[] = [];
let other = '';
let coordinator = '';

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-coordinator-linked-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  // Never a real tailscale: one that only fails.
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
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
      NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator',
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
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** An agent on Laptop writes a new thread (its `send_message`). */
async function say(session: string, subject: string, body: string, replyTo?: string, machine = laptop, path = folder): Promise<string> {
  const res = await fetch(`${base(machine)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: path, agent_host: 'claude-code', agent_session: session, ...(replyTo ? { reply_to: replyTo } : { subject }), body } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
}

/** A press on the owning machine (its Origin and page session). */
async function pressOn(path: string, body: Record<string, unknown>, machine = laptop): Promise<Record<string, any>> {
  const { serverSession } = await read<{ serverSession: string }>(machine, '/api/inbox/health');
  const res = await fetch(`${base(machine)}${path}`, { method: 'POST', headers: { Origin: base(machine), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Record<string, any>;
}

const settled = (on: Page) => on.evaluate(() => Promise.all(document.getAnimations().filter((motion) => motion.effect?.getTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))));
/** A whole-window shot, light and dark. */
async function shot(name: string): Promise<void> {
  await page.mouse.move(1, 1);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    await settled(page);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const row = (thread: string) => page.locator(`.ib-lbody [data-thread-id="${thread}"]`);
/** The list's threads as drawn, top to bottom. */
const drawn = (on: Page) => on.locator('.ib-lbody [data-thread-id]').evaluateAll((rows) => rows.map((el) => (el as HTMLElement).dataset.threadId));

test.describe.configure({ mode: 'default' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  expect(linked.out).toContain('both ways');
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});

test.afterAll(async () => {
  try {
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

// One conversation in each direction. The thread's routing address on every plain Send
// must not turn five messages in a row into five quotes of the same agent.
for (const phone of [false, true]) {
  test('coordinator reply previews on the other computer point to the right two of five messages ' + (phone ? 'on phone' : 'on desktop'), async ({ browser }) => {
    const [owner, reader] = phone ? [studio, laptop] : [laptop, studio];
    const session = 'ses-release-' + owner.name;
    const project = scratchProject(join(owner.root, 'src'), 'harbor-release');
    const write = (body: string, to?: string) => say(session, 'Release desk', body, to, owner, project);
    const thread = await write('The release candidate is ready.');
    const made = await pressOn('/api/inbox/coordinators', { thread_id: thread, name: 'Release desk' }, owner);
    const device = phone ? 'phone' : 'desktop';
    const view = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1360, height: 850 },
      isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, reducedMotion: 'reduce',
    });
    try {
      const words = ['Is the Mac build signed?', 'Move the demo to Friday.', 'Did the import fix make it in?', 'Leave the pricing page alone.', 'Send me the notes when ready.'];
      for (const [i, text] of words.entries()) {
        await pressOn(`/api/inbox/messages/${thread}/reply`, { words: text, idempotency_key: `release-${i}` }, owner);
      }
      const messages = async () => {
        const res = await fetch(`${base(owner)}/api/inbox/threads/${thread}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
        return (await res.json()).thread.messages as { id: string; body: string }[];
      };
      const originals = await messages();
      const ids = words.map(text => originals.find(m => m.body.startsWith(text))!.id);
      await write('Yes. Apple signed it this morning.', ids[0]);
      await write('It’s in the build. I tested it with the sample file.', ids[2]);
      await view.goto(`${reader.url}#thread=${thread}`);
      const pane = view.locator(`[data-co-chat][data-thread-id="${thread}"]`);
      const quotes = pane.locator('[data-sent-quote]');
      await expect(pane.getByText('It’s in the build.', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
      {
        const step = pane.locator('[data-fold-step]').first();
        if (await step.isVisible()) await step.click();
        await view.waitForTimeout(400);
        await pane.locator('.ib-pbody').evaluate(el => { el.scrollTop = el.scrollHeight; });
        await view.mouse.move(1, 1);
        for (const scheme of ['light', 'dark'] as const) {
          await view.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
          await view.evaluate(() => document.fonts.ready);
          await view.waitForTimeout(650);
          await settled(view);
          const capture = (letter: string) => view.screenshot({ path: join('.local/proof/replies', `${letter}-${device}-${scheme}.png`) });
          await capture('A');
          await pane.screenshot({path:join(shots, `detail-A-${device}-${scheme}.png`)});
          const other = await view.addStyleTag({ content: `
            .ib-co-context { padding: 0 0 0 4px; margin-bottom: -6px; }
            .ib-co-context::before { display:none; }
            .ib-co-original { background: transparent; }
            .ib-co-original::before { content: "↩"; font: 17px/1 system-ui; color:var(--muted-foreground); }
            .ib-co-original button { padding-inline: 6px; }
          ` });
          await capture('B');
          await pane.screenshot({path:join(shots, `detail-B-${device}-${scheme}.png`)});
          await other.evaluate(el => el.remove());
        }
      }
      await expect(quotes).toHaveText([words[0]!, words[2]!]);
      await expect(quotes.first()).toHaveAccessibleName(/your message.*Mac build/);
      expect(await pane.locator('.ib-pbody').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (phone) await quotes.last().tap();
      else await quotes.last().press('Enter');
      await expect(pane.locator(`[data-message-article="${ids[2]}"]`)).toBeFocused();
      // Far enough for Back, with a long history the first message may be folded into.
      for (let i = 0; i < 32; i++) await write(`Check ${i + 1} passed.`, thread);
      await write('The signed build is now live.', ids[0]);
      const last = pane.locator('article').filter({ hasText: 'The signed build is now live.' });
      const link = last.locator('[data-sent-quote]');
      await link.scrollIntoViewIfNeeded({ timeout: 30_000 });
      await link.click();
      await expect(pane.locator(`[data-message-article="${ids[0]}"]`)).toBeFocused();
      await pane.getByRole('button', { name: 'Back to where you were' }).click({ timeout: 8_000 });
      await expect(last).toBeInViewport();
    } finally {
      await view.close();
      await pressOn(`/api/inbox/coordinators/${made.coordinator.id}/end`, {}, owner);
    }
  });
}
