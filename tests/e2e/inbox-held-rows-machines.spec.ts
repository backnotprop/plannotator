/**
 * Archive, Mark read and their Undo on a linked computer's threads while that computer is away or slow, in a real
 * browser on two compiled Inboxes linked through the CLI, each way round. Catches: the rows coming back while the write
 * waits, a second window or the counts that still have them, an Undo that does not bring them back, and an agent's
 * message from after the press hidden when the archive lands late.
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';
import { inboxEntryOf, mustSignalInbox } from '../helpers/inbox-process';
import { NO_BROWSER } from '../helpers/no-browser';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';
interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string }
const agents: SimAgent[] = [];
function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-held-rows-${name.toLowerCase()}-`);
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(join(root, 'bin/tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(root, 'bin/tailscale'), 0o755);
  const dataDir = join(root, 'data');
  return { name, root, dataDir, id: '', env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback` } };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 120_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox/inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async (m: Machine, path: string): Promise<any> => (await fetch(`${base(m)}${path}`)).json();
async function start(m: Machine) {
  cli(m, '--background');
  rememberInboxOf(m.dataDir);
  await expect.poll(async () => (m.id = (await read(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}
const LIST = '/api/inbox/threads?machines=1&archived=exclude&snoozed=exclude';
const model = (m: Machine) => read(m, LIST);
const rowsIn = (list: any) => (list.sections as any[]).flatMap((s) => s.threads as any[]);
const listed = async (m: Machine, ids: string[]) => { const held = new Set(rowsIn(await model(m)).map((t) => t.thread_id)); return ids.map((id) => held.has(id)); };
const counts = async (m: Machine, owner: Machine) => {
  const list = await model(m);
  const project = list.projects.find((p: any) => p.machine === owner.id);
  const agent = list.agents.find((g: any) => g.machine === owner.id).agents[0];
  return { listed: project.listed, archived: project.archived, unread: project.unread, waiting: agent.waiting };
};
const ask = (line: string) => [line, '', ':::question', line, '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');
const row = (page: Page, id: string) => page.locator(`.ib-lbody [data-thread-id="${id}"]`);
const windowOn = async (browser: Browser, m: Machine) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(base(m));
  return page;
};
/** Every row of `ids` seen in the page from now on, each time the set changes. */
const watch = (page: Page, ids: string[]) =>
  page.evaluate((all) => {
    const w = window as any;
    clearInterval(w.__timer);
    w.__seen = [];
    const look = () => {
      const now = all.map((id) => (document.querySelector(`.ib-lbody [data-thread-id="${id}"]`) ? '1' : '0')).join('');
      if (now !== w.__seen.at(-1)) w.__seen.push(now);
    };
    w.__timer = setInterval(look, 16);
    look();
  }, ids);
const seen = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__seen);
const away = (m: Machine, other: Machine) => expect.poll(async () => (await read(m, '/api/inbox/machines')).machines.find((x: any) => x.id === other.id)?.state, { timeout: 30_000 }).toBe('offline');
const back = (m: Machine, other: Machine) => expect.poll(async () => (await read(m, '/api/inbox/machines')).machines.find((x: any) => x.id === other.id)?.state, { timeout: 40_000 }).toBe('online');
/** A thread that comes back from elsewhere waits behind the list's "N new · Show", as any news does. */
const comesBack = async (page: Page, id: string) => {
  await expect(async () => {
    const show = page.locator('#ib-list').getByRole('button', { name: / Show$/ });
    if ((await show.count()) > 0) await show.first().click();
    await expect(row(page, id)).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 20_000 });
};
const act = async (page: Page, id: string, action: string) => {
  await row(page, id).click({ button: 'right' });
  await page.locator(`[data-row-menu="${id}"] [data-row-action="${action}"]`).click();
};
const pickAll = async (page: Page, ids: string[]) => { for (const id of ids) await row(page, id).click({ modifiers: ['ControlOrMeta'] }); };

let studio: Machine;
let macbook: Machine;
test.beforeAll(async () => {
  studio = machine('Studio');
  macbook = machine('MacBook');
  await start(studio);
  await start(macbook);
  cli(studio, 'link', cli(macbook, 'link', '--offer'), '--address', base(macbook), '--back', base(studio));
});
test.afterAll(async () => { for (const a of agents) await a.close().catch(() => {}); await removeInboxScratch(); });

async function threadsOn(owner: Machine, viewer: Machine, n: number, name: string) {
  const agent = await SimAgent.connect({ binary, env: owner.env, name: 'Claude Code', host: 'claude-code', cwd: owner.root });
  agents.push(agent);
  const project_path = scratchProject(join(owner.root, 'code'), name);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await agent.send({ project_path, subject: `${name} ${i + 1}`, body: ask(`Ship part ${i + 1}?`) })).thread_id as string);
  await expect.poll(async () => (await listed(viewer, ids)).every(Boolean), { timeout: 20_000 }).toBe(true);
  return { agent, ids, project_path };
}

for (const way of ['MacBook away from Studio', 'Studio away from MacBook'] as const) {
  test(`archived and read rows stay as pressed: ${way}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const [here, there] = way.startsWith('MacBook') ? [studio, macbook] : [macbook, studio];
    const { agent, ids } = await threadsOn(there, here, 6, `svc-${there.name.toLowerCase()}`);
    const page = await windowOn(browser, here);
    const second = await windowOn(browser, here);
    for (const id of ids) for (const p of [page, second]) await expect(row(p, id)).toBeVisible();
    const before = await counts(here, there);
    await agent.close();
    await stopScratchInbox(there.dataDir);
    await away(here, there);

    await watch(page, ids);
    await pickAll(page, ids.slice(0, 3));
    await page.locator('[data-pick-bar] [data-pick-menu="more"]').click();
    await page.locator('[data-pick-popup="more"] [data-bulk-action="archive"]').click();
    await expect(row(page, ids[0]!)).toHaveCount(0);
    await act(page, ids[3]!, 'archive');
    await expect(row(page, ids[3]!)).toHaveCount(0);
    await page.waitForTimeout(6_000);
    const drawn = await seen(page);
    expect(drawn.at(-1)).toBe('000011');
    for (let i = 1; i < drawn.length; i++) for (let at = 0; at < 6; at++) expect(`${drawn[i - 1]![at]}${drawn[i]![at]}`, drawn.join(' ')).not.toBe('01');
    await expect.poll(async () => (await Promise.all(ids.map((id) => row(second, id).count()))).join('')).toBe('000011');
    const after = await counts(here, there);
    expect(after).toEqual({ listed: before.listed - 4, archived: before.archived + 4, unread: before.unread - 4, waiting: before.waiting - 4 });
    const archive = await read(here, '/api/inbox/threads/archived?machines=1');
    expect(archive.threads.map((t: any) => t.thread_id)).toEqual(expect.arrayContaining(ids.slice(0, 4)));

    await page.locator('[data-inbox-toast] [data-toast-undo]').click();
    await expect(row(page, ids[3]!)).toBeVisible();
    await comesBack(second, ids[3]!);

    const isRead = async (id: string) => { const one = rowsIn(await model(here)).find((t) => t.thread_id === id); return [one.unread, one.section]; };
    await page.evaluate((id) => {
      const w = window as any;
      w.__bold = [];
      setInterval(() => { const now = document.querySelector(`.ib-lbody [data-thread-id="${id}"]`)?.classList.contains('ib-u') ?? null; if (now !== w.__bold.at(-1)) w.__bold.push(now); }, 16);
    }, ids[4]!);
    await act(page, ids[4]!, 'read');
    await expect.poll(async () => isRead(ids[4]!)).toEqual([false, 'quiet']);
    await expect.poll(async () => (await counts(here, there)).waiting).toBe(before.waiting - 4);
    await page.waitForTimeout(2_000);
    expect(await page.evaluate(() => (window as any).__bold)).toEqual([true, false]);
    await page.locator('[data-inbox-toast] [data-toast-undo]').click();
    await expect.poll(async () => isRead(ids[4]!)).toEqual([true, 'waiting']);

    await start(there);
    await back(here, there);
    await expect.poll(async () => (await listed(there, ids)).map(Number).join(''), { timeout: 30_000 }).toBe('000111');
    await expect.poll(async () => (await listed(here, ids)).map(Number).join(''), { timeout: 30_000 }).toBe('000111');
    await expect.poll(async () => (await Promise.all(ids.map((id) => row(page, id).count()))).join('')).toBe('000111');
    await page.context().close();
    await second.context().close();
  });
}

test('a slow computer: the archived rows stay gone, and are gone there once it answers', async ({ browser }) => {
  test.setTimeout(120_000);
  const { ids } = await threadsOn(macbook, studio, 2, 'slow-svc');
  const page = await windowOn(browser, studio);
  for (const id of ids) await expect(row(page, id)).toBeVisible();
  await mustSignalInbox(inboxEntryOf(macbook.dataDir), macbook.root, 'SIGSTOP');
  try {
    await watch(page, ids);
    await act(page, ids[0]!, 'archive');
    await expect(row(page, ids[0]!)).toHaveCount(0);
    await page.waitForTimeout(8_000);
    expect(await seen(page)).toEqual(['11', '01']);
  } finally {
    await mustSignalInbox(inboxEntryOf(macbook.dataDir), macbook.root, 'SIGCONT');
  }
  await expect.poll(async () => (await listed(macbook, ids)).map(Number).join(''), { timeout: 40_000 }).toBe('01');
  await page.waitForTimeout(2_000);
  expect(await seen(page)).toEqual(['11', '01']);
  await page.context().close();
});

test('an agent writes there after the press: the thread is in both lists once the archive lands', async ({ browser }) => {
  test.setTimeout(120_000);
  const { agent, ids, project_path } = await threadsOn(macbook, studio, 2, 'late-svc');
  const page = await windowOn(browser, studio);
  for (const id of ids) await expect(row(page, id)).toBeVisible();
  await agent.close();
  await stopScratchInbox(macbook.dataDir);
  await away(studio, macbook);
  await pickAll(page, ids);
  await page.locator('[data-pick-bar] [data-pick-menu="more"]').click();
    await page.locator('[data-pick-popup="more"] [data-bulk-action="archive"]').click();
  for (const id of ids) await expect(row(page, id)).toHaveCount(0);
  await mustSignalInbox(inboxEntryOf(studio.dataDir), studio.root, 'SIGSTOP');
  try {
    await start(macbook);
    const again = await SimAgent.connect({ binary, env: macbook.env, name: 'Claude Code', host: 'claude-code', cwd: macbook.root });
    agents.push(again);
    await again.send({ project_path, reply_to: ids[0]!, body: ask('The deploy failed. Roll back?') });
  } finally {
    await mustSignalInbox(inboxEntryOf(studio.dataDir), studio.root, 'SIGCONT');
  }
  await back(studio, macbook);
  await expect.poll(async () => (await listed(macbook, ids)).map(Number).join(''), { timeout: 30_000 }).toBe('10');
  await comesBack(page, ids[0]!);
  await expect(row(page, ids[1]!)).toHaveCount(0);
  await page.context().close();
});

for (const press of ['Archive', 'Archive all', 'Mark all as read'] as const) {
  test(`${press} in the seconds after the line drops, a question asked there meanwhile: it is still open in both`, async ({ browser }) => {
    test.setTimeout(150_000);
    const { agent, ids, project_path } = await threadsOn(macbook, studio, 2, `drop-${press.toLowerCase().replaceAll(' ', '-')}`);
    const page = await windowOn(browser, studio);
    for (const id of ids) await expect(row(page, id)).toBeVisible();
    const project = rowsIn(await model(studio)).find((t) => t.thread_id === ids[0])!.project.id as string;
    await agent.close();
    // A stopped process reads online until the line has been silent for its limit.
    await mustSignalInbox(inboxEntryOf(macbook.dataDir), macbook.root, 'SIGSTOP');
    expect((await read(studio, '/api/inbox/machines')).machines.find((x: any) => x.id === macbook.id).state).toBe('online');
    const pressed = press === 'Archive' ? `/api/inbox/m/${macbook.id}/messages/${ids[0]}/resolve` : `/api/inbox/m/${macbook.id}/projects/${project}/${press === 'Archive all' ? 'resolve' : 'read'}`;
    const answer = await page.evaluate(async ([path, key]) => {
      const { serverSession } = await (await fetch('/api/inbox/health')).json();
      return (await fetch(path!, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, idempotency_key: key, ...(path!.endsWith('resolve') ? { resolved: true } : {}) }) })).status;
    }, [pressed, `drop-${press}`]);
    expect(answer).toBe(202);
    // The press never reached it: that Inbox starts again, and its agent asks before the line is back.
    await mustSignalInbox(inboxEntryOf(studio.dataDir), studio.root, 'SIGSTOP');
    try {
      await stopScratchInbox(macbook.dataDir, 'SIGKILL');
      await start(macbook);
      const again = await SimAgent.connect({ binary, env: macbook.env, name: 'Claude Code', host: 'claude-code', cwd: macbook.root });
      agents.push(again);
      await again.send({ project_path, reply_to: ids[0]!, body: ask('The deploy failed. Roll back?') });
    } finally {
      await mustSignalInbox(inboxEntryOf(studio.dataDir), studio.root, 'SIGCONT');
    }
    await back(studio, macbook);
    const openOf = async (m: Machine) => rowsIn(await model(m)).find((t) => t.thread_id === ids[0])?.questions.open ?? 0;
    if (press !== 'Archive') await expect.poll(async () => { const other = rowsIn(await model(macbook)).find((t) => t.thread_id === ids[1]); return !other || other.read_at !== null; }, { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3_000);
    expect([await openOf(macbook), await openOf(studio)]).toEqual([2, 2]);
    await page.context().close();
  });
}

test('Archive all on a project with news from after the press: the toast says what stayed, and says so too when all did', async ({ browser }) => {
  test.setTimeout(120_000);
  const { ids } = await threadsOn(studio, studio, 3, 'harbor-api');
  const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' })).newPage();
  await page.goto(base(studio));
  for (const id of ids) await expect(row(page, id)).toBeVisible();
  // The press as a linked computer sends it: the time it knew of each thread; one it does not name is newer.
  let known = Object.fromEntries(rowsIn(await model(studio)).filter((t) => ids.slice(0, 2).includes(t.thread_id)).map((t) => [t.thread_id, t.last_at]));
  await page.route('**/api/inbox/projects/*/resolve', (route) => route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), newest_at: known }) }));
  const archiveAll = async () => {
    await page.locator('.ib-projrow', { has: page.locator('.ib-name', { hasText: /^harbor-api$/ }) }).locator('.ib-proj').click({ button: 'right' });
    await page.locator('[data-project-menu] [data-project-action="archive"]').click();
  };
  const toast = page.locator('[data-inbox-toast]');
  await archiveAll();
  await expect(toast).toContainText('Archived 2 of 3 threads');
  await expect(toast).toContainText('1 did not change: An agent just wrote there, so the thread stays.');
  await expect(row(page, ids[2]!)).toBeVisible();
  for (const id of ids.slice(0, 2)) await expect(row(page, id)).toHaveCount(0);
  if (process.env.HELD_ROWS_SHOTS) {
    await page.getByRole('button', { name: 'Hide', exact: true }).click();
    await page.keyboard.press('ControlOrMeta+b');
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(process.env.HELD_ROWS_SHOTS, 'stayed.png') });
    await page.keyboard.press('ControlOrMeta+b');
    await page.waitForTimeout(700);
  }
  known = {};
  await archiveAll();
  const refused = page.locator('[data-toast-place="error"] [data-inbox-toast]');
  await expect(refused).toContainText('An agent just wrote there, so the thread stays.');
  await expect(refused).not.toContainText('Archived');
  await expect(row(page, ids[2]!)).toBeVisible();
  await page.context().close();
});
