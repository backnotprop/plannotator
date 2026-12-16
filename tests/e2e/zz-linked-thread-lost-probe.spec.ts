/**
 * Probe (not for merge): where a linked computer's thread goes after a fresh page load opens it, in both list views,
 * on a wide window and a phone, and whether the window's search finds it. Two compiled Inboxes on loopback, linked
 * through the real CLI pairing: Desk shows the list, Tower owns the thread and its stand-in Codex.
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
const shots = resolve(process.env.PROBE_SHOTS ?? join(repo, '.local/proof/linked-thread-lost'));
const CLOSED = 'http://127.0.0.1:9';
const log: string[] = [];
const note = (line: string) => {
  log.push(line);
  console.log(`[probe] ${line}`);
};

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string }
let desk: Machine;
let tower: Machine;
const agents: SimAgent[] = [];
const contexts: BrowserContext[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`probe-lost-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  launchOff(dataDir);
  return {
    name, root, dataDir, id: '', url: '',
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
const post = async (m: Machine, p: string, body: unknown) => (await fetch(`${base(m)}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;

async function start(m: Machine) {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
  const health = await read<{ serverSession: string }>(m, '/api/inbox/health');
  await post(m, '/api/inbox/settings', { rows: ['smallNames'], notifications: { dismissed: true }, serverSession: health.serverSession });
}

type Row = { thread_id: string; section: string; unseen: number; unread: boolean; last_at: string; read_at?: string | null };
async function rowOn(m: Machine, id: string): Promise<Row | undefined> {
  const list = await read<{ sections?: { id: string; threads?: Row[] }[] }>(m, '/api/inbox/threads?machines=1');
  const rows = (list.sections ?? []).flatMap((s) => (s.threads ?? []).map((r) => ({ ...r, section: r.section ?? s.id })));
  return rows.find((r) => r.thread_id === id);
}
const brief = (r: Row | undefined) => (r ? `section=${r.section} unseen=${r.unseen} unread=${r.unread} last_at=${r.last_at} read_at=${r.read_at ?? null}` : 'ROW MISSING');

async function context(browser: Browser, view: 'grouped' | 'list', phone = false, hidden = false): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 }, colorScheme: 'dark', ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  await ctx.addInitScript(([v, h]) => {
    for (const [k, val] of [['plannotator-inbox-sidebar-open', 'false'], ['plannotator-inbox-list-view', v], ['plannotator-theme', 'dark']]) {
      document.cookie = `${k}=${val}; path=/`;
      try { localStorage.setItem(k!, val!); } catch {}
    }
    if (h) {
      Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'hidden', configurable: true });
      Object.defineProperty(Document.prototype, 'hidden', { get: () => true, configurable: true });
      Document.prototype.hasFocus = () => false;
    }
  }, [view, hidden] as const);
  contexts.push(ctx);
  return ctx;
}
const shot = async (p: Page, name: string) => {
  await p.mouse.move(1200, 500).catch(() => {});
  await p.waitForTimeout(700);
  await p.screenshot({ path: join(shots, `${name}.png`) });
  note(`shot ${name}.png`);
};
const listRow = (p: Page, id: string) => p.locator(`.ib-lbody [data-thread-id="${id}"]`);

async function searchFor(p: Page, words: string, id: string): Promise<string> {
  await p.keyboard.press('Escape').catch(() => {});
  await p.keyboard.press('ControlOrMeta+k');
  const palette = p.locator('dialog[data-search-palette]');
  await expect(palette).toBeVisible();
  const input = palette.getByRole('combobox');
  await input.fill(words);
  await expect.poll(async () => (await palette.locator('[data-search-group="recent"]').count()) === 0 && (await palette.locator('[data-search-indexing]').count()) === 0, { timeout: 15_000 }).toBe(true);
  await p.waitForTimeout(1500);
  const html = await palette.innerHTML();
  const found = html.includes(id);
  const groups = await palette.locator('[data-search-group]').evaluateAll((gs) => gs.map((g) => `${g.getAttribute('data-search-group')}:${g.querySelectorAll('[data-result]').length}`).join(' '));
  const api = await read<Record<string, unknown>>(desk, `/api/inbox/search?machines=1&q=${encodeURIComponent(words)}`);
  const apiFound = JSON.stringify(api).includes(id);
  await p.keyboard.press('Escape');
  return `window found=${found} groups=[${groups}] api found=${apiFound} unanswered=${JSON.stringify(api.unanswered ?? null)}`;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

test.afterAll(async () => {
  writeFileSync(join(shots, 'probe-log.txt'), log.join('\n') + '\n');
  for (const c of contexts) await c.close().catch(() => {});
  for (const a of agents) await a.close().catch(() => {});
  await removeInboxScratch();
});

test('a linked thread a fresh load opened: where it goes, and search', async ({ browser }) => {
  expect(existsSync(binary)).toBe(true);
  mkdirSync(shots, { recursive: true });
  desk = machine('Desk');
  tower = machine('Tower');
  await start(desk);
  await start(tower);
  const offered = cli(tower, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(desk, 'link', offered.out.trim(), '--address', base(tower), '--back', base(desk));
  expect(linked.status, linked.err).toBe(0);

  // Desk's own work: many threads, three projects, long titles, some with pull requests; most of them read.
  const claude = await SimAgent.connect({ binary, env: desk.env, name: 'Claude Code', host: 'claude-code', cwd: desk.root });
  agents.push(claude);
  const projects = ['web-app', 'billing-svc', 'docs-site'].map((n) => scratchProject(join(desk.root, 'code'), n));
  const topics = ['Rework the session refresh so a long idle tab keeps its place', 'Split the invoice exporter into a queue worker and a writer', 'Move the changelog builder off the release machine', 'Tighten the image cache headers for the marketing pages', 'Retry webhooks with backoff and a dead letter folder', 'Replace the date picker with the shared one in settings'];
  const deskIds: string[] = [];
  for (let i = 0; i < 60; i += 1) {
    const sent = await claude.send({ project_path: projects[i % 3]!, subject: `${topics[i % topics.length]} (${i + 1})`, body: `Progress on part ${i + 1}: the tests pass and the branch is pushed.`, ...(i % 4 === 0 ? { pulls: [`acme/${['web-app', 'billing-svc', 'docs-site'][i % 3]}#${200 + i}`] } : {}) });
    deskIds.push(sent.thread_id as string);
  }
  for (const id of deskIds.slice(0, 45)) await post(desk, `/api/inbox/threads/${id}/seen`, {});

  // Tower: a project only Tower has, a stand-in Codex, the thread and two more.
  const codex = await SimAgent.connect({ binary, env: tower.env, name: 'Codex', host: 'codex', cwd: tower.root });
  agents.push(codex);
  const edge = scratchProject(join(tower.root, 'code'), 'edge-sync');
  const target = (await codex.send({ project_path: edge, subject: 'Warm the edge cache before the morning traffic peak', body: 'Plan:\n\n- [x] Find the cold paths\n- [x] Write the warmer\n- [x] Schedule it\n- [x] Measure\n\nAll four steps are done.' })).thread_id as string;
  const hiddenTarget = (await codex.send({ project_path: edge, subject: 'Rotate the signing keys on the staging gateway', body: 'Keys rotated; the old ones expire on Friday.' })).thread_id as string;
  const other = (await codex.send({ project_path: edge, subject: 'Prune stale preview deployments every night', body: 'The nightly prune is in place.' })).thread_id as string;
  await expect.poll(async () => !!(await rowOn(desk, target)) && !!(await rowOn(desk, other)), { timeout: 30_000 }).toBe(true);

  // 15:50, device 1: opens the thread, reads, writes a message; Codex reads it.
  const one = await (await context(browser, 'grouped')).newPage();
  await one.goto(`${desk.url}#thread=${target}`);
  const pane = one.locator('section.ib-pane');
  const words = 'Please also record the cold start numbers for the eu region and attach them here.';
  await pane.getByRole('button', { name: 'Reply', exact: true }).first().click({ timeout: 20_000 }).catch(() => {});
  const boxShown = await pane.locator('textarea').first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
  if (boxShown) {
    await pane.locator('textarea').first().fill(words);
    await pane.getByRole('button', { name: 'Send', exact: true }).click();
  } else {
    await shot(one, 'debug-device1-no-reply-box');
    note(`no reply box; panes=${await one.locator('section').evaluateAll((e) => e.map((x) => x.className).join(' | '))}`);
    const status = await post(desk, `/api/inbox/m/${tower.id}/messages/${target}/reply`, { idempotency_key: `probe-${Date.now()}`, words, questions: [] });
    note(`reply through the API: ${status}`);
  }
  await expect.poll(async () => (await rowOn(desk, target))?.section, { timeout: 30_000 }).toBe('sent');
  note(`after the person's message: ${brief(await rowOn(desk, target))}`);
  await codex.nextReply(target, 30);
  await expect.poll(async () => (await rowOn(desk, target))?.section, { timeout: 30_000 }).toBe('quiet');
  note(`after Codex read it: ${brief(await rowOn(desk, target))}`);
  await one.goto(`${desk.url}#thread=${deskIds[50]}`);
  await one.waitForTimeout(1500);
  await one.context().close();

  // 16:05: Codex answers in the thread, as it did.
  await codex.send({ project_path: edge, reply_to: target, body: 'Recorded: cold start in eu-west is down from 1.9 s to 180 ms. The screen recording is attached in the run notes.' });
  await codex.send({ project_path: edge, reply_to: hiddenTarget, body: 'Also rotated the keys on the canary gateway.' });
  await expect.poll(async () => (await rowOn(desk, target))?.section, { timeout: 30_000 }).toBe('new');
  note(`after Codex answered: ${brief(await rowOn(desk, target))}`);

  // How the list looks right after the answer (nobody opened it): the control picture.
  for (const view of ['grouped', 'list'] as const) {
    const p = await (await context(browser, view)).newPage();
    await p.goto(desk.url);
    await expect(p.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 30_000 });
    note(`16:05 ${view}: target row visible=${await listRow(p, target).isVisible().catch(() => false)}`);
    await shot(p, `1-before-open-${view}-computer`);
    await p.context().close();
  }

  // 16:06, device 2: a fresh load straight into the thread, gone after 3 seconds, loaded again, then another thread.
  const two = await (await context(browser, 'grouped')).newPage();
  await two.goto(`${desk.url}#thread=${target}`);
  await two.waitForTimeout(2500);
  note(`device 2 load 1 (+2.5 s): ${brief(await rowOn(desk, target))}`);
  await two.reload();
  await two.waitForTimeout(3000);
  await two.goto(`${desk.url}#thread=${deskIds[55]}`);
  await two.waitForTimeout(2000);
  note(`device 2 after reload and another thread: ${brief(await rowOn(desk, target))}`);
  await two.context().close();

  // The same fresh load in a page that is never shown (hidden, no focus): does it count as a look?
  const ghost = await (await context(browser, 'grouped', false, true)).newPage();
  await ghost.goto(`${desk.url}#thread=${hiddenTarget}`);
  await ghost.waitForTimeout(5000);
  note(`HIDDEN page load into a linked thread (+5 s): ${brief(await rowOn(desk, hiddenTarget))} visibility=${await ghost.evaluate(() => document.visibilityState)}`);
  await ghost.context().close();

  // 16:07 and, after more of Desk's work, 16:40: the list in both views, computer and phone.
  for (const [stamp, more] of [['2-at-1607', 0], ['3-at-1640', 12]] as const) {
    for (let i = 0; i < more; i += 1) await claude.send({ project_path: projects[i % 3]!, reply_to: deskIds[i]!, body: `Another pass on part ${i + 1}.` });
    if (more) await new Promise((r) => setTimeout(r, 2000));
    for (const view of ['grouped', 'list'] as const) {
      for (const phone of [false, true]) {
        const p = await (await context(browser, view, phone)).newPage();
        await p.goto(desk.url);
        await expect(p.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 30_000 });
        await p.waitForTimeout(1200);
        const r = listRow(p, target);
        const present = await r.count();
        const box = present ? await r.boundingBox() : null;
        const rank = await p.evaluate((id) => [...document.querySelectorAll('.ib-lbody [data-thread-id]')].findIndex((e) => e.getAttribute('data-thread-id') === id), target);
        note(`${stamp} ${view} ${phone ? 'phone' : 'computer'}: target in DOM=${present} visible=${await r.isVisible().catch(() => false)} rank=${rank} top=${box?.y ?? null}`);
        // The picture shows where the thread is, or where it would be: the Quiet band.
        if (present) await r.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        else await p.locator('.ib-lbody [data-section-id="quiet"]').first().evaluate((el) => el.scrollIntoView({ block: 'end' })).catch(() => {});
        await shot(p, `${stamp}-${view}-${phone ? 'phone' : 'computer'}`);
        await p.context().close();
      }
    }
  }
  note(`final row: ${brief(await rowOn(desk, target))}`);

  // The window's own search, by the thread's name, by the person's words, by Codex's words.
  const s = await (await context(browser, 'grouped')).newPage();
  await s.goto(desk.url);
  await expect(s.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 30_000 });
  for (const words of ['edge cache', 'cold start numbers', 'eu-west', 'edge-sync', 'Warm the edge']) note(`search "${words}": ${await searchFor(s, words, target)}`);
  await s.keyboard.press('ControlOrMeta+k');
  await s.locator('dialog[data-search-palette]').getByRole('combobox').fill('cold start numbers');
  await s.waitForTimeout(2000);
  await shot(s, '4-search-person-words');
});
