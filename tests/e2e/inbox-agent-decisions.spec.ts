import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_AGENT_DECISIONS_SHOTS ?? join(repo, '.local/test-results/agent-decisions'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  id: string;
  url: string;
}

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-agent-decisions-${name.toLowerCase()}-`);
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
      PLANNOTATOR_TEST_SAME_COMPUTER: '1',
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
const base = (m: Machine) =>
  `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect
    .poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), {
      timeout: 15_000,
    })
    .not.toBe('');
}

/** An agent's call of an Inbox tool on its own computer. */
async function tool<T>(m: Machine, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { agent_host: 'claude-code', ...args } } }),
  });
  const text = await res.text();
  const { result } = JSON.parse(
    text.startsWith('{')
      ? text
      : text
          .split('\n')
          .find((l) => l.startsWith('data: '))!
          .slice(6),
  ) as { result: { isError?: boolean; structuredContent: T } };
  expect(result.isError ?? false, text).toBe(false);
  return result.structuredContent;
}
const learn = (m: Machine, session: string, rule: string) => tool(m, 'add_rule', { agent_session: session, rule });
const sharedOn = async (m: Machine) =>
  (await read<{ prompts: { rules: { shared: string | null } } }>(m, '/api/inbox/settings?store=0')).prompts.rules.shared;

const rule = 'Show a preview before changing the layout.';
async function seed(m: Machine, agent: string, subject: string, body: string) {
  const ask = { agent_session: 'ses-' + agent, agent_name: agent, project_path: scratchProject(join(m.root, 'src'), 'Plannotator') };
  const sent = await tool<{ thread_id: string; message_id: string }>(m, 'send_message', {
    ...ask,
    subject,
    body: ':::question\nWhich default should I use?\n\n- [ ] Sync\n- [ ] Local\n:::',
  });
  const done = await tool<{ message_id: string }>(m, 'send_message', {
    ...ask,
    reply_to: sent.thread_id,
    supersedes: [sent.message_id],
    body: 'Decided: ' + body,
  });
  return { thread_id: sent.thread_id, message_id: done.message_id, text: body, session: ask.agent_session };
}

test('lookup and ordinary replies in each direction, including a shared rule', async ({ browser }) => {
  test.setTimeout(90000);
  const studio = machine('Studio'),
    laptop = machine('Mac mini');
  mkdirSync(shots, { recursive: true });
  try {
    await start(studio);
    await start(laptop);
    const offered = cli(laptop, 'link', '--offer');
    expect(offered.status, offered.err).toBe(0);
    const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
    expect(linked.status, linked.err).toBe(0);
    const empty = await browser.newPage({ viewport: { width: 390, height: 812 }, deviceScaleFactor: 2 });
    await empty.goto(studio.url + '#settings/prompts/agent-decisions');
    await expect(empty.getByText('No agent decisions yet.')).toBeVisible();
    await empty.screenshot({ path: join(shots, '390-empty.png') });
    await empty.getByRole('link', { name: 'Prompts', exact: true }).click();
    await expect(empty.locator('[data-rules-section]')).toBeVisible();
    await empty.close();

    const a = await seed(studio, 'Sam', 'Image exports', 'Chose PNG for transparent images.');
    const b = await seed(laptop, 'Mira', 'Offline drafts', 'Kept drafts on one device.');
    await learn(studio, a.session, rule);
    // Trigger a read from each machine to settle shared rules.
    await expect
      .poll(
        async () => {
          await read(laptop, '/api/inbox/threads?machines=1');
          return sharedOn(laptop);
        },
        { timeout: 20000 },
      )
      .toContain(rule);
    for (const [here, there, remote, width] of [
      [studio, laptop, b, 1050],
      [laptop, studio, a, 390],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height: 812 }, reducedMotion: 'reduce', deviceScaleFactor: 2 });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const shot = async (name: string) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(320);
        await page.screenshot({ path: join(shots, width + '-' + name + '.png') });
      };
      let reads = 0;
      page.on('request', (req) => {
        if (new URL(req.url()).pathname === '/api/inbox/decided') reads++;
      });
      await page.goto(here.url + '#settings/prompts');
      await expect(page.locator('[data-rules-section]')).toBeVisible();
      await shot('entry');
      expect(reads).toBe(0);
      // No link leads here for now (the owner, 2026-12-15: confusing beside the rules). The address still works.
      await expect(page.getByRole('link', { name: 'Agent decisions' })).toHaveCount(0);
      await page.goto(here.url + '#settings/prompts/agent-decisions');
      await expect(page.locator('.ib-ad-row')).toHaveCount(3);
      await shot('history');
      await page.emulateMedia({ colorScheme: 'dark' });
      await shot('dark');
      await page.emulateMedia({ colorScheme: 'light' });
      const entry = page.locator('.ib-ad-row').filter({ hasText: remote.text });
      await expect(entry).toContainText(there.name);
      await entry.getByRole('button', { name: 'Change' }).click();
      const words = here === studio ? 'Sync drafts across my devices instead.' : 'Use WebP for smaller exports.';
      await entry.locator('textarea').fill(words);
      await shot('change');
      await entry.locator('button[type=submit]').click();
      await expect(entry.locator('[role=status]')).toBeVisible();
      const answer = await read<{ thread: { messages: { body: string; reply_to: string }[] } }>(there, '/api/inbox/threads/' + remote.thread_id);
      const reply = answer.thread.messages.at(-1)!;
      expect(reply.body).toContain(words);
      expect(reply.reply_to).toBe(remote.message_id);
      const saved = page.locator('.ib-ad-row').filter({ hasText: rule });
      await expect(saved.getByRole('link')).toHaveAttribute('href', new RegExp(a.thread_id));
      await saved.getByRole('button', { name: 'Remove rule' }).click();
      await expect(saved.getByRole('button', { name: 'Undo' })).toBeVisible();
      await expect.poll(() => sharedOn(there), { timeout: 15000 }).toBeNull();
      await saved.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => sharedOn(there), { timeout: 15000 }).toContain(rule);
      await entry.getByRole('link').click();
      await expect(page.locator('.ib-pane[data-thread-id="' + remote.thread_id + '"]')).toBeVisible();
      expect(errors).toEqual([]);
      await page.close();
    }
    // The source is the worker's message, but Change must reach the coordinator's chat on the other computer.
    for (const [here, there] of [
      [studio, laptop],
      [laptop, studio],
    ] as const) {
      const project_path = scratchProject(join(there.root, 'src'), 'Release');
      const session = 'ses-lead-' + there.id;
      const name = 'Release on ' + there.name;
      const chat = await tool<{ thread_id: string }>(there, 'send_message', {
        project_path,
        agent_session: session,
        subject: name,
        body: 'I’m looking after the release.',
      });
      const { serverSession } = await read<{ serverSession: string }>(there, '/api/inbox/health');
      const post = async (route: string, body: object, headers: Record<string, string> = {}) => {
        const response = await fetch(base(there) + '/api/inbox/' + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        });
        expect(response.ok, await response.text()).toBe(true);
      };
      await post('coordinators', { serverSession, thread_id: chat.thread_id, name }, { Origin: base(there) });
      const question = await tool<{ thread_id: string; message_id: string; questions: { key: string }[] }>(there, 'send_message', {
        project_path,
        agent_session: 'ses-worker-' + there.id,
        subject: 'Release date',
        body: ':::question\nWhen should the release go out?\n\n- [ ] Tuesday\n- [ ] Thursday\n:::',
      });
      const by = { host: 'claude-code', session };
      await post('coordinator', { by, verb: 'adopt', thread: question.thread_id });
      await post('coordinator', { by, verb: 'answer', question: question.message_id + '/' + question.questions[0]!.key, pick: ['Tuesday'] });
      const page = await browser.newPage({ viewport: { width: 1050, height: 812 }, reducedMotion: 'reduce' });
      await page.goto(here.url + '#settings/prompts/agent-decisions');
      const entry = page.locator('.ib-ad-row').filter({ hasText: name });
      await expect(entry).toContainText('Tuesday');
      await expect(entry.getByRole('link')).toHaveAttribute('href', new RegExp(question.thread_id));
      await entry.getByRole('button', { name: 'Change' }).click();
      const words = 'Move the release to Thursday.';
      await entry.locator('textarea').fill(words);
      await entry.locator('button[type=submit]').click();
      await expect(entry.locator('[role=status]')).toBeVisible();
      const result = await read<{ thread: { messages: { body: string }[] } }>(there, '/api/inbox/threads/' + chat.thread_id);
      expect(result.thread.messages.at(-1)!.body).toContain(words);
      await page.close();
    }
  } finally {
    await removeInboxScratch();
  }
});

test('search includes older pages and filtering preserves a correction in progress', async ({ browser }) => {
  test.setTimeout(60000);
  const m = machine('Desk');
  try {
    await start(m);
    const project_path = scratchProject(join(m.root, 'src'), 'Plannotator');
    for (let i = 0; i < 40; i++) {
      const body = Array.from({ length: i < 20 ? 8 : 7 }, (_, j) => 'Decided: Kept revision ' + i + '.' + j + ' for review.').join('\n');
      await tool(m, 'send_message', { project_path, agent_session: 'worker-' + i, agent_name: 'Editor ' + i, subject: 'Review ' + i, body });
    }
    const page = await browser.newPage({ viewport: { width: 390, height: 812 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.goto(m.url + '#settings/prompts/agent-decisions');
    const rows = page.locator('.ib-ad-row:visible');
    await expect(rows).toHaveCount(300);
    const search = page.getByRole('searchbox');
    await search.fill('revision 0.7');
    await expect(rows).toHaveCount(1);
    await rows.getByRole('button', { name: 'Change' }).click();
    await rows.locator('textarea').fill('Use the earlier draft.');
    const agent = page.getByLabel('Filter by agent');
    await agent.selectOption('Editor 39');
    await expect(page.getByText('No matching decisions.')).toBeVisible();
    await search.clear();
    await expect(rows).toHaveCount(7);
    await agent.selectOption('Editor 0');
    await expect(rows.locator('textarea')).toHaveValue('Use the earlier draft.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.close();
  } finally {
    await removeInboxScratch();
  }
});
