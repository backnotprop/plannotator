/**
 * The list's Priority view against two compiled Inboxes on loopback, linked through the real CLI pairing: Desk shows
 * the list, Tower owns one ranked thread and one that only waits. Pictures land in PLANNOTATOR_PRIORITY_VIEW_SHOTS,
 * else .local/proof/priority-view. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, launchOff, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_PRIORITY_VIEW_SHOTS ?? join(repo, '.local/proof/priority-view'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string }
let desk: Machine;
let tower: Machine;
const agents: SimAgent[] = [];
const contexts: BrowserContext[] = [];
const ids: Record<string, string> = {};

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-priority-view-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  launchOff(dataDir);
  mkdirSync(join(dataDir, 'inbox'), { recursive: true });
  const at = Date.now();
  writeFileSync(join(dataDir, 'inbox', 'session-labels.json'), JSON.stringify({ sessions: { ses_fern_ci: { label: 'fern-api · ci', at }, ses_harbor_deploy: { label: 'harbor · deploy', at }, ses_quill: { label: 'quill-docs · release', at } } }));
  return {
    name, root, dataDir, id: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, p: string): Promise<T> => (await (await fetch(`${base(m)}${p}`)).json()) as T;

async function start(m: Machine) {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
  const health = await read<{ serverSession: string }>(m, '/api/inbox/health');
  await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], notifications: { dismissed: true }, serverSession: health.serverSession }) });
}

/** Marks as an older version left them in priority.json, read at the next start. */
async function marks(m: Machine, threads: object[]) {
  expect(cli(m, 'stop').status).toBe(0);
  const file = join(m.dataDir, 'inbox', 'priority.json');
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { v: 1, off: [] };
  writeFileSync(file, JSON.stringify({ ...kept, threads }));
  await start(m);
}

type Ranked = { thread_id: string };
const ranking = async () => ((await read<{ ranking?: Ranked[] }>(desk, '/api/inbox/threads?machines=1')).ranking ?? []).map((r) => r.thread_id);

async function open(browser: Browser, { width = 1900, height = 1000, scheme = 'dark', touch = false, priority = true }: { width?: number; height?: number; scheme?: 'dark' | 'light'; touch?: boolean; priority?: boolean } = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 2, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  await context.addInitScript(
    (mode) => {
      for (const [k, v] of [['plannotator-inbox-sidebar-open', 'false'], ['plannotator-inbox-list-view', 'list'], ['plannotator-theme', mode]] as [string, string][]) {
        if (document.cookie.includes(`${k}=`)) continue;
        document.cookie = `${k}=${encodeURIComponent(v)}; path=/`;
        try { localStorage.setItem(k, v); } catch {}
      }
    },
    scheme,
  );
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(base(desk));
  if (priority) await toPriority(page);
  return page;
}
/** Every page load opens on New: Priority is picked. */
const toPriority = (page: Page) => page.locator('[data-view-switch-to="priority"]').click();
const drawn = (page: Page) => page.locator('[data-priority-list] [data-thread-id]:has([data-priority-place])').evaluateAll((els) => els.map((el) => el.getAttribute('data-thread-id')!));
const listRow = (page: Page, id: string) => page.locator(`[data-priority-list] .ib-rw[data-row="${id}"]`);
const ask = (q: string, wait = '') => ['Details are in the thread.', '', ':::question', q, ...(wait ? [wait] : []), '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  desk = machine('Desk');
  tower = machine('Tower');
  await start(desk);
  await start(tower);
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  for (const a of agents) await a.close().catch(() => {});
  await removeInboxScratch();
});

test('the ranked list, a linked computer\'s rows in it; what only waits, here or there, is in the plain list alone', async ({ browser }) => {
  test.setTimeout(180_000);
  const offered = cli(tower, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(desk, 'link', offered.out.trim(), '--address', base(tower), '--back', base(desk));
  expect(linked.status, linked.err).toBe(0);
  const claude = await SimAgent.connect({ binary, env: desk.env, name: 'Claude Code', host: 'claude-code', cwd: desk.root });
  const codex = await SimAgent.connect({ binary, env: tower.env, name: 'Codex', host: 'codex', cwd: tower.root });
  agents.push(claude, codex);
  const projects = new Map<string, string>();
  const send = async (agent: SimAgent, m: Machine, project: string, session: string, subject: string, body: string, priority?: unknown) => {
    const path = projects.get(m.name + project) ?? scratchProject(join(m.root, 'code'), project);
    projects.set(m.name + project, path);
    return String((await agent.send({ project_path: path, subject, body, agent_session: session, ...(priority ? { priority } : {}) } as Parameters<SimAgent['send']>[0])).thread_id);
  };
  ids.ci = await send(claude, desk, 'fern-api', 'ses_fern_ci', 'CI is green again', 'The flaky lane is fixed.');
  ids.deploy = await send(claude, desk, 'harbor', 'ses_harbor_deploy', 'Deploy is staged', 'Waiting for the go.');
  ids.release = await send(claude, desk, 'quill-docs', 'ses_quill', 'Release notes are drafted', 'Ready when the key is.');
  ids.pin = await send(claude, desk, 'quill-docs', 'ses_pin', 'Docs release: go or no go?', ask('Ship the docs release on Thursday?'));
  ids.stopped = await send(claude, desk, 'fern-api', 'ses_key', 'Key rotation: approve the new signing key', ask('Approve the new signing key?', 'Stopped: the old key expires tonight'), { why: 'fern-api deploy, quill-docs release can’t move', urgency: 'urgent', blocks: ['ses_fern_ci', 'ses_harbor_deploy', 'ses_quill'] });
  ids.linked = await send(codex, tower, 'harbor', 'ses_preview', 'Preview environments: delete the old ones?', ask('Delete the old preview environments?'), { why: 'waiting on your yes / no to clear harbor CI', urgency: 'high', blocks: ['ses_fern_ci', 'ses_harbor_deploy', ids.ci, ids.deploy, `${ids.pin}/ship`] });
  ids.palette = await send(claude, desk, 'quill-docs', 'ses_palette', 'Dark code theme: pick the palette for the guides', ask('Which palette?'), { why: 'holds up the docs ship', urgency: 'medium', blocks: ['ses_quill'], blocked_by: [ids.linked] });
  ids.waits = await send(codex, tower, 'ledger', 'ses_waits', 'Invoice export: keep the old CSV columns?', ask('Keep the old CSV columns?'));
  const health = await read<{ serverSession: string }>(desk, '/api/inbox/health');
  expect(health.serverSession).toBeTruthy();
  await expect.poll(ranking, { timeout: 30_000 }).toContain(ids.linked);

  // Eight marks from before, on threads that wait and threads that do not, here and on the linked computer.
  const at = (n: number) => `2026-11-0${n}T09:00:00.000Z`;
  for (const n of [1, 2]) ids[`old${n}`] = await send(claude, desk, 'fern-api', `ses_old_${n}`, `Weekly report ${n}`, 'Nothing to answer.');
  await marks(desk, [{ thread_id: ids.pin, at: at(1), by_person: true }, { thread_id: ids.ci, at: at(2) }, { thread_id: ids.deploy, at: at(3), by: { host: 'codex', session: 'ses_x' } }, { thread_id: ids.release, at: at(4) }, { thread_id: ids.old1, at: at(5), by_person: true }, { thread_id: ids.old2, at: at(6) }, { thread_id: ids.palette, at: at(7), by_person: true }]);
  await marks(tower, [{ thread_id: ids.waits, at: at(8), by_person: true }]);
  const whole = [ids.stopped, ids.linked, ids.palette];
  await expect.poll(ranking, { timeout: 45_000 }).toEqual(whole);

  const page = await open(browser);
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual(whole);
  await expect(page.locator('[data-priority-place]')).toHaveText(['1', '2', '3']);
  await expect(page.locator('[data-machine-away]')).toHaveCount(0, { timeout: 30_000 });
  await page.mouse.move(1500, 960);
  await page.screenshot({ path: join(shots, 'old-marks-priority.png') });
  const to = (view: string) => page.locator(view).click();
  await to('[data-view-switch-new]');
  const plain = (id: string) => page.locator(`.ib-lbody [data-thread-id="${id}"]`);
  for (const id of [...whole, ids.pin, ids.waits]) await expect(plain(id)).toBeVisible();
  await page.mouse.move(1500, 960);
  await page.screenshot({ path: join(shots, 'plain-list.png') });
  await plain(ids.pin).click({ button: 'right' });
  await expect(page.locator('[data-row-menu]')).toBeVisible();
  await expect(page.locator('[data-row-menu] [data-row-action^="priority-"]')).toHaveText('Add to Priority');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'old-marks-row-menu.png') });
  await page.keyboard.press('Escape');
  await to('[data-view-switch-to="priority"]');
  await expect(listRow(page, ids.linked).locator('[data-priority-reason]')).toHaveText('waiting on your yes / no to clear harbor CI');
  await expect(listRow(page, ids.linked).locator('[data-priority-end]')).toHaveText('Holds up 5');
  await page.mouse.move(1500, 960);
  await page.screenshot({ path: join(shots, 'priority-list.png') });

  const arrow = listRow(page, ids.linked).locator('[data-priority-open]');
  const still = await listRow(page, ids.linked).boundingBox();
  await expect(arrow).toHaveCSS('opacity', '0');
  await listRow(page, ids.linked).hover();
  await expect(arrow).toHaveCSS('opacity', '1');
  expect(await listRow(page, ids.linked).boundingBox()).toEqual(still);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'priority-row-hover.png') });
  await page.mouse.move(1500, 960);

  const box = await listRow(page, ids.linked).locator('.ib-title').boundingBox();
  await listRow(page, ids.linked).locator('[data-priority-open]').click();
  const details = listRow(page, ids.linked).locator('[data-priority-details]');
  await expect(details).toContainText('Blocks 2 other agents');
  await expect(details).toContainText('2 threads');
  await expect(details).toContainText('Nothing — it’s ready for you.');
  expect(await listRow(page, ids.linked).locator('.ib-title').boundingBox()).toEqual(box);
  await page.mouse.move(1500, 960);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'priority-row-open.png') });
  await listRow(page, ids.linked).locator('[data-priority-open]').click();
  await listRow(page, ids.palette).locator('[data-priority-open]').click();
  await expect(listRow(page, ids.palette).locator('[data-priority-details]')).toContainText('Preview environments: delete the old ones?');
});

test('Remove from Priority takes out a row that still asks at once, and Undo brings it back to its place, on a linked computer too', async ({ browser }) => {
  const page = await open(browser);
  const whole = [ids.stopped, ids.linked, ids.palette];
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual(whole);
  for (const id of [ids.stopped, ids.linked]) {
    await listRow(page, id).locator('[data-thread-id]').click({ button: 'right' });
    const remove = page.locator('[data-row-menu] [data-row-action="priority-remove"]');
    await expect(remove).toHaveText('Remove from Priority');
    if (id === ids.stopped) await page.screenshot({ path: join(shots, 'remove-menu.png') });
    await remove.click();
    await expect(page.locator('[data-inbox-toast]')).toContainText('Removed from Priority');
    await expect.poll(() => drawn(page)).toEqual(whole.filter((one) => one !== id));
    if (id === ids.stopped) await page.screenshot({ path: join(shots, 'remove-toast.png') });
    await page.locator('[data-inbox-toast] [data-toast-undo]').click();
    await expect.poll(() => drawn(page)).toEqual(whole);
  }
});

test('Add to Priority on a thread here and on a linked computer: each in its place, saying the person added it, through a reload, until Remove from Priority', async ({ browser }) => {
  const page = await open(browser);
  const whole = [ids.stopped, ids.linked, ids.palette];
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual(whole);
  await page.locator('[data-view-switch-new]').click();
  const added: string[] = [];
  for (const id of [ids.pin, ids.waits]) {
    await page.locator(`.ib-lbody [data-thread-id="${id}"]`).click({ button: 'right' });
    await page.locator('[data-row-menu] [data-row-action="priority-add"]').click();
    await expect(page.locator('[data-inbox-toast]')).toContainText('Added to Priority');
    added.push(id);
    await expect.poll(ranking, { timeout: 15_000 }).toEqual([...whole, ...added]);
  }
  await page.reload();
  await toPriority(page);
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual([...whole, ...added]);
  for (const id of added) {
    await expect(listRow(page, id).locator('[data-priority-reason]')).toHaveCount(0);
    await listRow(page, id).locator('[data-priority-open]').click();
    await expect(listRow(page, id).locator('[data-priority-details]')).toContainText('You added this thread.');
    await listRow(page, id).locator('[data-priority-open]').click();
  }
  // The linked computer's own window has it too: one copy, kept there.
  expect(((await read<{ ranking?: Ranked[] }>(tower, '/api/inbox/threads')).ranking ?? []).map((r) => r.thread_id)).toContain(ids.waits);
  await page.mouse.move(1500, 960);
  await page.screenshot({ path: join(shots, 'person-added.png') });
  for (const id of [...added].reverse()) {
    await listRow(page, id).locator('[data-thread-id]').click({ button: 'right' });
    await page.locator('[data-row-menu] [data-row-action="priority-remove"]').click();
    await expect(page.locator('[data-inbox-toast]')).toContainText('Removed from Priority');
    // It asks the person something, so its row stays, under Waiting on you.
    await expect(listRow(page, id).locator('[data-priority-place]')).toHaveCount(0);
    await expect(listRow(page, id)).toBeVisible();
  }
  await expect.poll(ranking, { timeout: 15_000 }).toEqual(whole);
});

test('a ranked thread with nothing to answer, here and on a linked computer: Remove from Priority says so and the row leaves', async ({ browser }) => {
  const page = await open(browser);
  const send = async (agent: SimAgent, m: Machine, session: string, subject: string) =>
    String((await agent.send({ project_path: scratchProject(join(m.root, 'code'), 'harbor-plans'), subject, body: 'The plan is in the thread. Please look it over.', agent_session: session, priority: { why: 'the cleanup starts once you have read it', urgency: 'low' } } as Parameters<SimAgent['send']>[0])).thread_id);
  const plain = [await send(agents[0]!, desk, 'ses_plan', 'Cleanup plan for the previews'), await send(agents[1]!, tower, 'ses_plan_far', 'Cleanup plan for the caches')];
  await expect.poll(async () => (await ranking()).filter((id) => plain.includes(id)).length, { timeout: 30_000 }).toBe(2);
  await page.reload();
  await toPriority(page);
  for (const id of plain) {
    await expect(listRow(page, id)).toBeVisible({ timeout: 15_000 });
    await listRow(page, id).locator('[data-thread-id]').click({ button: 'right' });
    const remove = page.locator('[data-row-menu] [data-row-action="priority-remove"]');
    await expect(remove).toHaveText('Remove from Priority');
    if (id === plain[0]) await page.screenshot({ path: join(shots, 'leaves-menu.png') });
    await remove.click();
    await expect(page.locator('[data-inbox-toast]')).toContainText('Removed from Priority');
    await expect(listRow(page, id)).toHaveCount(0);
    if (id === plain[0]) await page.screenshot({ path: join(shots, 'leaves-toast.png') });
  }
});

test('every width, light too: nothing spills, and a phone opens a row', async ({ browser }) => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [320, 390, 700, 1024, 1440]) {
      const page = await open(browser, { width, height: 844, scheme, touch: width < 500 });
      await expect.poll(async () => (await drawn(page)).length, { timeout: 15_000 }).toBe(3);
      const arrow = listRow(page, ids.linked).locator('[data-priority-open]');
      if (width < 500) await expect(arrow).toHaveCSS('opacity', '1');
      await arrow.click();
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shots, `width-${width}-${scheme}.png`) });
      const spill = await page.locator('.ib-lbody').evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(spill, `${width} ${scheme}`).toBeLessThanOrEqual(0);
      await page.context().close();
    }
});

test('an answered thread leaves; the linked computer away keeps its rows; the thread it held up says so no more', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await open(browser);
  await expect.poll(async () => (await drawn(page)).length, { timeout: 15_000 }).toBe(3);
  await listRow(page, ids.palette).locator('[data-thread-id]').click();
  const pane = page.locator('section.ib-pane');
  await pane.getByText('Yes', { exact: true }).first().click();
  await pane.getByRole('button', { name: /^Send/ }).first().click();
  await expect.poll(() => drawn(page), { timeout: 30_000 }).not.toContain(ids.palette);
  await expect.poll(ranking, { timeout: 15_000 }).not.toContain(ids.palette);
  expect(cli(tower, 'stop').status).toBe(0);
  await page.waitForTimeout(3000);
  await page.goto(base(desk));
  await toPriority(page);
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual([ids.stopped, ids.linked]);
  await page.screenshot({ path: join(shots, 'linked-away.png') });
});

test('picking shows its marks in the place\'s stead; archived threads leave; nothing ranked leaves what waits', async ({ browser }) => {
  test.setTimeout(120_000);
  await start(tower);
  const page = await open(browser);
  await expect.poll(async () => (await drawn(page)).length, { timeout: 15_000 }).toBe(2);
  await listRow(page, ids.stopped).locator('[data-thread-id]').click({ button: 'right' });
  await page.locator('[data-row-menu] [data-row-action="select"]').click();
  await expect(listRow(page, ids.stopped).locator('[data-priority-place]')).toHaveCount(0);
  await page.screenshot({ path: join(shots, 'picking.png') });
  await page.keyboard.press('Escape');
  await expect(listRow(page, ids.stopped).locator('[data-priority-place]')).toHaveText('1');
  for (const id of [ids.stopped, ids.linked]) {
    await expect(async () => {
      await listRow(page, id).locator('[data-thread-id]').click({ button: 'right' });
      await page.locator('[data-row-menu] [data-row-action="archive"]').click({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect.poll(() => drawn(page), { timeout: 15_000 }).not.toContain(id);
  }
  await expect(page.locator('[data-list-part="waiting"]')).toBeVisible();
  await expect(page.locator('[data-priority-place]')).toHaveCount(0);
  await page.screenshot({ path: join(shots, 'priority-empty.png') });
  await page.goto(base(desk));
  await expect(page.locator('[data-view-switch-to="recent"]')).toBeVisible();
  await expect(page.locator('[data-view-switch-to="priority"]')).toBeVisible();
  await page.mouse.move(1500, 960);
  await page.screenshot({ path: join(shots, 'button-nothing-in-priority.png') });
});

test('a thread ranked only on the linked computer is ranked here, stays so while that computer is away, and is not once taken out there', async ({ browser }) => {
  test.setTimeout(120_000);
  const codex = agents[1]!;
  const button = (page: Page) => page.locator('[data-view-switch-to="priority"]');
  const page = await open(browser, { priority: false });
  await button(page).click();
  await expect.poll(() => drawn(page)).toEqual([]);
  const far = String((await codex.send({ project_path: scratchProject(join(tower.root, 'code'), 'harbor-far'), subject: 'Cache keys: rotate them tonight?', body: ask('Rotate the cache keys tonight?'), agent_session: 'ses_far_only', priority: { why: 'the nightly run waits on it', urgency: 'high' } } as Parameters<SimAgent['send']>[0])).thread_id);
  await expect.poll(ranking, { timeout: 30_000 }).toEqual([far]);
  await page.reload();
  await expect(page.locator('[data-machine-away]')).toHaveCount(0, { timeout: 30_000 });
  await page.mouse.move(1500, 960);
  await page.screenshot({ path: join(shots, 'button-one-in-priority.png') });
  await button(page).click();
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual([far]);
  expect(cli(tower, 'stop').status).toBe(0);
  await page.waitForTimeout(3000);
  await page.reload();
  await button(page).click();
  await expect.poll(() => drawn(page), { timeout: 15_000 }).toEqual([far]);
  await start(tower);
  const { serverSession } = await read<{ serverSession: string }>(tower, '/api/inbox/health');
  await expect(async () => {
    const put = await fetch(`${base(tower)}/api/inbox/threads/${far}/priority`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, priority: false }) });
    expect(put.status).toBe(200);
  }).toPass({ timeout: 15_000 });
  await expect.poll(ranking, { timeout: 45_000 }).toEqual([]);
  await page.reload();
  await button(page).click();
  await expect(page.locator(`[data-thread-id="${far}"]`).first()).toBeVisible();
  expect(await drawn(page)).toEqual([]);
});
