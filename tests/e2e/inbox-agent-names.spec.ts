/**
 * One name per agent in a thread (inbox-compose.md, "One name per agent"), in the real window over compiled Inboxes:
 *  a. two windows Send at once, each starting an agent under the same offered name: each has its own, in both windows and after a restart.
 *  b. a data folder v0.29.60 wrote (PLANNOTATOR_E2E_OLD_BINARY, a file named `plannotator`: only such a process can be stopped): its untitled agents keep their names when a new one
 *     starts, and a draft its window kept, whose words carry a label the `@` list no longer says, tags the same session.
 *  c. two linked Inboxes, one on v0.29.60, a thread on each, read in both windows.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { TagConnection } from '../helpers/inbox-tag-world';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const oldBinary = process.env.PLANNOTATOR_E2E_OLD_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLD_BINARY) : null;
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'one-name');
const CLOSED = 'http://127.0.0.1:9';

interface Machine {
  name: string;
  root: string;
  dataDir: string;
  env: Record<string, string>;
  fake: FakeClaude;
  folder: string;
  id: string;
  url: string;
}
const contexts: BrowserContext[] = [];
const connections: TagConnection[] = [];
const machines: Machine[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`agent-names-${name.replace(/\W/g, '').toLowerCase()}-`);
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'agents-home', '.claude'), { recursive: true });
  const folder = join(root, 'code', 'harbor');
  mkdirSync(folder, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { PATH: '/usr/bin:/bin', HOME: root, PLANNOTATOR_TEST_SANDBOX: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const fake = installFakeClaude({ bin: join(root, 'fakes'), state: join(root, 'fake-claude'), config: { workMs: 60_000, hold: true } });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'agents-home', '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(dataDir, 'agents-home', '.claude.json'), JSON.stringify({ projects: { [realpathSync(folder)]: { hasTrustDialogAccepted: true } } }));
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: root,
    SHELL: fake.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: `${join(root, 'fakes')}:/usr/bin:/bin`,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER: '1',
    NO_ANON_PING: '1',
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: CLOSED,
  };
  const made = { name, root, dataDir, env, fake, folder: realpathSync(folder), id: '', url: '' };
  machines.push(made);
  return made;
}

const cli = (m: Machine, bin: string, ...args: string[]) => {
  const run = spawnSync(bin, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: (run.stdout ?? '').trim(), err: run.stderr ?? '' };
};
const registry = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${registry(m).port}`;
const getJson = async (m: Machine, path: string) => (await (await fetch(`${base(m)}${path}`)).json()) as Record<string, any>;

async function start(m: Machine, bin = binary): Promise<void> {
  const run = cli(m, bin, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.replace(/\/$/, '');
  m.id = (await getJson(m, '/api/inbox/health')).inbox_id;
  await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
}

/** An untitled Claude Code writes; the thread's id. */
async function say(m: Machine, session: string, body: string, more: Record<string, unknown> = {}): Promise<string> {
  const response = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body, project_path: m.folder, agent_session: session, agent_host: 'claude-code', ...more } } }),
  });
  const text = await response.text();
  expect(text).not.toContain('"isError":true');
  return /"thread_id":\s*"([^"]+)"/.exec(text.replace(/\\"/g, '"'))![1]!;
}
const live = (m: Machine, session: string) => {
  const connection = new TagConnection(base(m), registry(m).token, session, 'claude-code', m.folder, { busy: false, tags: true, sendNow: false, startedAt: Date.now() });
  connections.push(connection);
  return connection;
};

async function open(browser: Browser, m: Machine, thread: string): Promise<{ page: Page; box: ReturnType<Page['locator']>; pane: ReturnType<Page['locator']> }> {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
  contexts.push(context);
  const page = await context.newPage();
  await page.addLocatorHandler(page.locator('[data-dialog="agent-note"]'), async (note) => {
    await note.getByRole('button', { name: 'Not now' }).click();
  });
  await page.goto(`${m.url}/#thread=${thread}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.locator('h2.ib-subject')).toBeVisible({ timeout: 40_000 });
  const box = pane.getByRole('textbox', { name: /^Reply to/ });
  const reply = pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ });
  await expect(async () => {
    if (!(await box.isVisible())) await reply.click({ timeout: 1_000 });
    await expect(box).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  return { page, box, pane };
}
/** `@new claude`, its first row picked. */
async function pickNew(page: Page, box: ReturnType<Page['locator']>, label: string): Promise<void> {
  const first = page.locator('[data-tag-option][data-tag-start]').first();
  await expect(async () => {
    await box.fill('');
    await box.pressSequentially('@new claude');
    await expect(first).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 40_000 });
  await first.click();
  await expect(box).toHaveValue(`@${label} `);
}
const headOf = (pane: ReturnType<Page['locator']>, words: string) => pane.locator('[data-message-article]').filter({ hasText: words }).locator('.ib-fl-nm').first();
const namesOf = async (m: Machine, thread: string) => ((await getJson(m, `/api/inbox/threads/${thread}`)).thread.messages[0].agent_names ?? []) as { session: string; name: string }[];
/** What the `@` list calls `session`: its row's words. */
async function listed(page: Page, box: ReturnType<Page['locator']>, session: string) {
  await box.fill('');
  await box.pressSequentially('@');
  return page.locator(`[data-tag-option="${session}"]`);
}

test.use({ actionTimeout: 20_000 });
test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
});
test.afterAll(async () => {
  try {
    for (const context of contexts) await context.close().catch(() => {});
    for (const connection of connections) await connection.stop();
    for (const m of machines) m.fake.stopAll();
  } finally {
    await removeInboxScratch();
  }
});

test('a. two windows Send at once under one offered name: two agents, two names, the same in both windows and after a restart', async ({ browser }) => {
  test.setTimeout(180_000);
  const m = machine('MacBook');
  await start(m);
  const thread = await say(m, 'own', 'Per-berth pricing: the plan is ready.');
  const one = await open(browser, m, thread);
  const two = await open(browser, m, thread);
  await pickNew(one.page, one.box, 'New Claude Code 2');
  await one.box.pressSequentially('check the numbers.');
  await pickNew(two.page, two.box, 'New Claude Code 2');
  await two.box.pressSequentially('write the notes.');
  // Both Sends are held at the door, then let go together.
  let held = 0;
  let release!: () => void;
  const both = new Promise<void>((done) => (release = done));
  for (const { page } of [one, two])
    await page.route(/\/messages\/[^/]+\/reply$/, async (route) => {
      if ((held += 1) === 2) release();
      await both;
      await route.continue();
    });
  const answers = Promise.all([one, two].map(({ page }) => page.waitForResponse((r) => /\/messages\/[^/]+\/reply$/.test(r.url()))));
  await Promise.all([one, two].map(({ box }) => box.press('ControlOrMeta+Enter')));
  const read = await answers;
  expect(read.map((r) => r.status())).toEqual([200, 200]);
  expect(read.map((r) => (r.request().postDataJSON().starts as { label: string }[]).map((s) => s.label))).toEqual([['New Claude Code 2'], ['New Claude Code 2']]);
  await expect.poll(async () => m.fake.starts().length, { timeout: 40_000 }).toBe(2);
  await expect.poll(async () => (await namesOf(m, thread)).filter((n) => !n.session.startsWith('launch:')).length, { timeout: 40_000 }).toBe(3);
  const names = await namesOf(m, thread);
  expect(names.map((n) => n.name).sort()).toEqual(['Claude Code', 'Claude Code 2', 'Claude Code 3']);
  for (const [i, n] of names.filter((n) => n.session !== 'own').reverse().entries()) await say(m, n.session, `Report ${i} from ${n.name}.`, { reply_to: thread });
  for (const { pane } of [one, two]) {
    for (const name of ['Claude Code 2', 'Claude Code 3']) await expect(headOf(pane, `from ${name}.`)).toContainText(name);
    await expect(headOf(pane, 'the plan is ready')).toHaveText(/^Claude Code(?! \d)/);
    const lines = await pane.locator('[data-started-names]').allTextContents();
    expect(lines.map((line) => line.replace(/^.*started /, '')).sort()).toEqual(['Claude Code 2', 'Claude Code 3']);
  }
  await one.page.screenshot({ path: join(proofDir, 'a-two-sends.png') });
  await stopScratchInbox(m.dataDir);
  await start(m);
  expect(await namesOf(m, thread)).toEqual(names);

  // A picked name the words go on to make another agent's is no tag.
  live(m, 'own');
  const again = await open(browser, m, thread);
  await expect(await listed(again.page, again.box, 'own')).toBeVisible({ timeout: 20_000 });
  await again.page.locator('[data-tag-option="own"]').click();
  await expect(again.box).toHaveValue('@Claude Code ');
  const chip = again.pane.locator('.ib-tg-tok');
  await expect(chip).toHaveCount(1);
  await again.box.pressSequentially('2 stop');
  await expect(again.box).toHaveValue('@Claude Code 2 stop');
  await expect(chip).toHaveCount(0);
});

test('b. a data folder v0.29.60 wrote: names stay when a new agent starts, and its draft still tags the same session', async ({ browser }) => {
  test.skip(!oldBinary || !existsSync(oldBinary), 'PLANNOTATOR_E2E_OLD_BINARY: the v0.29.60 build');
  test.setTimeout(240_000);
  const m = machine('Studio');
  await start(m, oldBinary!);
  const were = [live(m, 'one'), live(m, 'two')];
  const pair = await say(m, 'one', 'Dead-letter queue: the first pass is in.');
  await say(m, 'two', 'The second pass is in.', { reply_to: pair });
  const drafted = await say(m, 'one', 'Retry worker: ready for your read.');
  const before = await open(browser, m, drafted);
  const said = 'Claude Code (another session)';
  await expect(await listed(before.page, before.box, 'two')).toBeVisible({ timeout: 20_000 });
  await before.page.locator('[data-tag-option="two"]').click();
  await expect(before.box).toHaveValue(`@${said} `);
  await before.box.pressSequentially('fix it');
  await expect.poll(async () => JSON.stringify(await getJson(m, `/api/inbox/threads/${drafted}/draft`)), { timeout: 20_000 }).toContain('"session":"two"');
  const old = await open(browser, m, pair);
  await expect(headOf(old.pane, 'first pass')).toHaveText(/^Claude Code(?! \d)/);
  await expect(headOf(old.pane, 'second pass')).toContainText('Claude Code 2');
  for (const context of contexts.splice(0)) await context.close();
  for (const connection of were) await connection.stop();
  await stopScratchInbox(m.dataDir);

  await start(m);
  live(m, 'one');
  live(m, 'two');
  const now = await open(browser, m, pair);
  await expect(headOf(now.pane, 'second pass')).toContainText('Claude Code 2');
  await pickNew(now.page, now.box, 'New Claude Code 3');
  await now.box.pressSequentially('look at the third.');
  await now.box.press('ControlOrMeta+Enter');
  await expect(now.pane.locator('[data-started-names]')).toHaveText(/started Claude Code 3$/, { timeout: 40_000 });
  await expect(headOf(now.pane, 'first pass')).toHaveText(/^Claude Code(?! \d)/);
  await expect(headOf(now.pane, 'second pass')).toContainText('Claude Code 2');
  expect((await namesOf(m, pair)).slice(0, 2)).toEqual([{ session: 'one', name: 'Claude Code' }, { session: 'two', name: 'Claude Code 2' }]);
  await now.page.screenshot({ path: join(proofDir, 'b-older-thread.png') });

  // The tagged agent has a name in the drafted thread now, which its words do not say.
  await say(m, 'two', 'I read this one too.', { reply_to: drafted });
  await say(m, 'one', 'Then it is ready for you.', { reply_to: drafted });
  const after = await open(browser, m, drafted);
  await expect(after.box).toHaveValue(new RegExp(`^@Claude Code \\(another session\\) fix it`));
  await expect.poll(async () => JSON.stringify((await getJson(m, `/api/inbox/threads/${drafted}/taggable`)).sessions.map((s: { session: string; agent_name?: string }) => [s.session, s.agent_name])), { timeout: 20_000 }).toContain('["two","Claude Code 2"]');
  await after.page.waitForTimeout(1_000);
  await after.page.screenshot({ path: join(proofDir, 'b-older-draft.png') });
  await after.box.press('ControlOrMeta+Enter');
  await expect.poll(async () => ((await getJson(m, `/api/inbox/threads/${drafted}`)).thread.messages as { body: string; tags?: { session: string }[] }[]).find((x) => x.body.includes('fix it'))?.tags?.map((t) => t.session), { timeout: 20_000 }).toEqual(['two']);
});

test('c. linked Inboxes, one on v0.29.60: a thread on either reads one name per agent in the newer window, and the older window reads as it did', async ({ browser }) => {
  test.skip(!oldBinary || !existsSync(oldBinary), 'PLANNOTATOR_E2E_OLD_BINARY: the v0.29.60 build');
  test.setTimeout(240_000);
  const now = machine('Now');
  const older = machine('Older');
  await start(now);
  await start(older, oldBinary!);
  const offered = cli(older, oldBinary!, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(now, binary, 'link', offered.out, '--address', base(older), '--back', base(now));
  expect(linked.status, linked.err).toBe(0);
  for (const [a, b] of [[now, older], [older, now]] as const)
    await expect.poll(async () => ((await getJson(a, '/api/inbox/machines')).machines as { id: string; state: string }[]).find((x) => x.id === b.id)?.state, { timeout: 40_000 }).toBe('online');
  const threads = new Map<Machine, string>();
  for (const m of [now, older]) {
    live(m, `${m.name}-one`);
    live(m, `${m.name}-two`);
    const thread = await say(m, `${m.name}-one`, 'The first pass is in.');
    await say(m, `${m.name}-two`, 'The second pass is in.', { reply_to: thread });
    await say(m, `${m.name}-one`, 'Both are ready for you.', { reply_to: thread });
    threads.set(m, thread);
  }
  for (const [viewer, owner, name] of [[now, older, 'Claude Code (another session)'], [older, now, 'Claude Code (another session)'], [now, now, 'Claude Code 2']] as const) {
    const { page, box, pane } = await open(browser, viewer, threads.get(owner)!);
    await expect(headOf(pane, 'first pass')).toHaveText(/^Claude Code(?! \d)/);
    await expect(headOf(pane, 'second pass')).toContainText('Claude Code 2');
    await expect(await listed(page, box, `${owner.name}-two`)).toContainText(name, { timeout: 20_000 });
    await page.locator(`[data-tag-option="${owner.name}-two"]`).click();
    await box.pressSequentially(`from ${viewer.name}`);
    await box.press('ControlOrMeta+Enter');
    await expect.poll(async () => ((await getJson(owner, `/api/inbox/threads/${threads.get(owner)!}`)).thread.messages as { body: string; tags?: { session: string }[]; reply_to: string | null }[]).filter((x) => x.body.includes(`from ${viewer.name}`)).length, { timeout: 30_000 }).toBe(1);
  }

  // Two agents started here, the second writes first: the older window numbers its heads by that, so its `@` rows say no number of ours.
  const thread = threads.get(now)!;
  for (const [label, count] of [['New Claude Code 3', 3], ['New Claude Code 4', 4]] as const) {
    // The box closes with a Send: a window each.
    const mine = await open(browser, now, thread);
    await pickNew(mine.page, mine.box, label);
    await mine.box.pressSequentially('go.');
    await mine.box.press('ControlOrMeta+Enter');
    await expect.poll(async () => (await namesOf(now, thread)).filter((n) => !n.session.startsWith('launch:')).length, { timeout: 40_000 }).toBe(count);
  }
  const started = (await namesOf(now, thread)).slice(-2);
  expect(started.map((n) => n.name)).toEqual(['Claude Code 3', 'Claude Code 4']);
  // Each polls by itself (the fake agent's own connection): a second one here would say it rests while it works.
  for (const { session, name } of [...started].reverse()) await say(now, session, `Written by ${name}.`, { reply_to: thread });
  for (const viewer of [now, older]) {
    const { page, box, pane } = await open(browser, viewer, thread);
    for (const { session, name } of started) {
      await expect(pane.locator('[data-message-article]').filter({ hasText: `Written by ${name}.` })).toBeVisible({ timeout: 20_000 });
      const row = await listed(page, box, session);
      await expect(row).toBeVisible({ timeout: 20_000 });
      if (viewer === now) {
        await expect(headOf(pane, `Written by ${name}.`)).toContainText(name);
        await expect(row).toContainText(name);
      } else await expect(row).not.toContainText(/Claude Code \d/);
    }
    await page.screenshot({ path: join(proofDir, `c-started-in-${viewer.name}.png`) });
  }
});
