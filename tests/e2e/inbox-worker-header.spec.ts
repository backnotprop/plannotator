/** Worker tab actions and overflow across two paired scratch Inboxes. */
import { expect, test, devices, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_WORKER_HEADER_SHOTS ?? join(repo, '.local/proof/worker-header'));

const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-laptop-desk';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
const workers: { id: string; file: string; subject: string }[] = [];

const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-worker-tabs-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  for (const stub of ['gh', 'glab']) {
    writeFileSync(join(bin, stub), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, stub), 0o755);
  }
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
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
const read = async <T,>(m: Machine, path: string): Promise<T> => (await (await fetch(`${base(m)}${path}`)).json()) as T;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

/** An agent writes on the owning machine. */
async function say(session: string, args: Record<string, unknown>, owner = laptop): Promise<{ thread_id: string; message_id: string }> {
  const res = await fetch(`${base(owner)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result?: { structuredContent?: { thread_id: string; message_id: string } } };
  if (!json.result?.structuredContent) throw new Error(text.slice(0, 400));
  return json.result.structuredContent;
}

/** The coordinator's own command (its session's `plannotator inbox coordinator …`). */
async function coordinatorSays(body: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base(laptop)}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: CHAT_SESSION }, ...body }) });
  expect(res.status, await res.clone().text()).toBe(200);
}

test.beforeAll(async () => {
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
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await expect
    .poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === laptop.id)?.marks?.includes('coordinators') ?? false, { timeout: 30_000 })
    .toBe(true);
  folder = scratchProject(join(laptop.root, 'src'), 'harbor');
  chat = (await say(CHAT_SESSION, { subject: 'Coordinator', body: 'Check the release on every platform.' })).thread_id;
  const made = await fetch(`${base(laptop)}/api/inbox/coordinators`, {
    method: 'POST',
    headers: { Origin: base(laptop), 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession: (await read<{ serverSession: string }>(laptop, '/api/inbox/health')).serverSession, thread_id: chat, name: 'Coordinator' }),
  });
  expect(made.status, await made.clone().text()).toBe(200);
  for (const target of ['macOS', 'Linux', 'Chrome', 'Windows', 'Safari', 'Android', 'iOS', '東京', 'Firefox', 'Edge', 'iPad', 'العربية', 'Debian', 'Ubuntu', 'Fedora']) {
    const subject = 'Release checks for the new icon picker · ' + target;
    const file = 'icon-picker-release-checklist-' + target + '.md';
    writeFileSync(join(folder, file), '# Icon picker on ' + target + '\n\n- Check the 16 px icons\n- Compare light and dark mode\n- Try keyboard navigation');
    const {thread_id: id} = await say('ses-' + workers.length, {
      subject, attachments: [file],
      steps: [{ step: 'Check the spacing', status: 'done' }, { step: 'Compare icons', status: 'doing' }],
      body: 'All 38 icons fit at sidebar size on ' + target + '. I checked both themes.\n\n:::question\nShip the picker on ' + target + '?\n\n- [ ] Ship it\n- [ ] Hold for review\n:::',
    });
    workers.push({ id, file, subject });
    await coordinatorSays({ verb: 'adopt', thread: id });
  }
});
test.afterAll(async () => removeInboxScratch());

async function open(page: Page, reader: Machine, phone = false) {
  const url = new URL(reader.url);
  page.on('pageerror', e => errors.push(e.message));
  await page.route(u => u.pathname.endsWith('/pulls') && u.pathname.includes('/threads/'), async route => {
    const busy = workers.find(w => route.request().url().includes(w.id))?.id;
    if (!busy) return route.continue();
    const pull = 'github.com/acme/widgets#412';
    return route.fulfill({ json: { pulls: [{ id: busy + ':' + pull, thread_id: busy, pull, url: 'https://github.com/acme/widgets/pull/412',
      state: 'open', title: 'Add the icon picker', read_at: new Date().toISOString(), added_at: new Date().toISOString(),
      platform: 'github', host: 'github.com', repo: 'acme/widgets', number: 412, label: '#412', ref: 'acme/widgets#412',
      added_by: {kind: 'agent', host: 'claude-code', name: 'Claude Code'}, checks: 'passing', review: null }], groups: [{kind:'related',pulls:[pull]}], removed: [] } });
  });
  if (phone) url.hash = 'thread=' + chat;
  await page.goto(url.href);
  if (phone) await page.locator('[data-co-phone-toggle]').first().click();
  else await page.locator('[data-coordinator-nav]').getByText('Coordinator', { exact: true }).first().click({timeout:30000});
  const dock = page.locator('.ib-co-dock:visible');
  return dock;
}

// Scrollable strips can report a tab as visible even when its close target is
// outside the strip. Check the actual hit targets after each layout change.
async function checkStrip(dock: Locator, phone: boolean) {
  const problems = await dock.locator('.ib-co-tabs').evaluate((nav, touch) => {
    const list = nav.querySelector('[role=tablist]')!;
    const issues: string[] = [];
    if (list.scrollWidth > list.clientWidth + 1) issues.push('scroll ' + (list.scrollWidth - list.clientWidth));
    for (const el of nav.querySelectorAll('button')) {
      const b = el.getBoundingClientRect();
      if (!b.height) continue;
      const box = (list.contains(el) ? list : nav).getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      if (b.left < box.left - 1 || b.right > box.right + 1 || !el.contains(hit) || (touch && Math.min(b.width,b.height) < 44)) {
        issues.push([el.className, b.left, b.width, b.height, hit?.className].join(' '));
      }
    }
    return issues;
  }, phone);
  expect.soft(problems).toEqual([]);
}

for (const phone of [false, true]) {
  test(`2, 8 and 30 mixed tabs keep the selected tab and controls reachable on ${phone ? 'phone' : 'desktop'}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await browser.newPage({ ...(phone ? devices['Pixel 7'] : { deviceScaleFactor: 2 }),
      viewport: { width: phone ? 360 : 1800, height: 800 }, reducedMotion: 'reduce' });
    try {
      const dock = await open(page, laptop, phone);
      const strip = dock.locator('.ib-co-tabs');
      const selected = strip.locator('[role=tab][aria-selected=true]');
      const tools = strip.locator('[data-worker-tools]');
      const picker = strip.locator('[data-co-pick]');
      const worker = dock.locator('.ib-co-worker:not([hidden])');
      const platform = phone ? 'phone' : 'desktop';
      const capture = async (name: string, height = 240) => {
        await page.mouse.move(1, 1);
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const box = (await dock.boundingBox())!;
        if (name === 'picker' && !phone) {
          const left = (await page.locator('[role=menu]').first().boundingBox())!.x - 10;
          box.width += box.x - left;
          box.x = left;
        }
        await page.screenshot({ path: join(shots, platform + '-' + name + '.png'), clip: { ...box, height: Math.min(height,box.height) } });
      };
      await expect(dock.locator('[data-co-row]').first()).toBeVisible({timeout:30_000});
      if (!phone) await dock.getByRole('separator', { name: 'Threads width' }).press('Home');
      await capture('empty');
      for (const [i, {id, file, subject}] of workers.entries()) {
        const n = 2 * (i + 1);
        if (i) await selected.press('Home');
        await dock.locator(`[data-co-row="${id}"]`).click();
        await dock.locator(`[data-co-peek="${id}"] .ib-co-open-thread`).click();
        await expect(worker.locator('h2[data-header-subject]')).toHaveText(subject);
        if (!i) await capture('one');
        await worker.locator(`[data-attachment-name="${file}"]`).first().click();
        await expect(selected).toHaveAttribute('data-key', 'file:' + id);
        await expect(tools).toHaveCount(0);
        await expect(strip.locator('[data-full-view-more]')).toBeVisible();
        await expect(worker.locator('.ib-vhead, .ib-vfoot')).toHaveCount(0);
        await expect(worker.locator('.ib-view')).toBeVisible();
        if (![2, 8, 30].includes(n)) continue;
        await expect(picker).toContainText(String(n));
        await capture(n + '-file');
        await checkStrip(dock, phone);
        await selected.press('ArrowLeft');
        await expect(selected).toHaveAttribute('data-key', id);
        await expect(tools.locator('[data-thread-more]')).toBeVisible();
        await expect(strip.locator('[data-file-actions]')).toHaveCount(0);
        await expect(tools.locator('[data-questions-only-switch]')).toBeVisible();
        await expect.soft(selected).toBeFocused({timeout: 1500});
        // Leave keyboard focus after checking it so the hover title clears before the pictures.
        await worker.locator('.ib-pbody').click({position:{x:30,y:20}});
        for (const width of phone ? [320,390,360] : [800,420,360]) {
          if (phone) await page.setViewportSize({width, height:800});
          else await dock.evaluate((el,w) => el.style.setProperty('--co-dock-user-w',w + 'px'),width);
          for (const colorScheme of ['light','dark'] as const) {
            await page.emulateMedia({colorScheme});
            await capture([n,width,colorScheme].join('-'));
            expect.soft(Math.round((await dock.boundingBox())!.width)).toBe(width);
            await checkStrip(dock,phone);
            await expect(tools.locator('[data-pr-button="open"]')).toBeVisible({ visible: !phone || width >= 370 });
            // A compact name shows only the platform. Screen readers still get the full title.
            // Otherwise the shared opening can shrink independently of the visible ending.
            const name = selected.locator('.pn-space-tab-name');
            const ending = name.locator('[data-tab-detail], span + span');
            await expect(ending).toHaveText(subject.split(' · ').at(-1)!);
            const overflow = await ending.evaluate(el => {
              const box = el.hasAttribute('data-tab-detail') ? el.parentElement! : el;
              return box.scrollWidth - box.clientWidth;
            });
            expect.soft(overflow, subject + ' at ' + width).toBeLessThanOrEqual(1);
          }
        }
        await page.emulateMedia({colorScheme:'light'});
      }

      await picker.click();
      const options = page.locator('[data-co-option]');
      await expect(options).toHaveCount(32);
      await options.first().scrollIntoViewIfNeeded();
      await capture('picker',800);
      await page.locator(`[data-co-option="${workers[0].id}"]`).click();
      await expect(selected).toHaveAttribute('data-key',workers[0].id);
      await expect.soft(selected).toBeFocused({timeout: 1500});
      await capture('first');
      await checkStrip(dock,phone);
      await tools.locator('[data-thread-more]').click();
      await expect(page.locator('[data-thread-menu]')).toBeVisible();
      const menu = page.locator('[data-thread-menu]');
      await expect(menu.getByRole('menuitem', { name: /Artifacts/ })).toBeVisible();
      if (phone) {
        await menu.getByRole('menuitem', { name: /Pull requests/ }).click();
        await expect(page.locator('[data-pr-popover]')).toContainText('Add the icon picker');
        await page.keyboard.press('Escape');
        await tools.locator('[data-thread-more]').click();
      }
      await menu.getByRole('menuitem', { name: /Steps/ }).click();
      await expect(page.locator('[data-steps-panel]')).toContainText('Compare icons');
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-steps-panel]')).toBeHidden();
      if (!phone) {
        await tools.locator('[data-questions-only-switch]').click();
        await expect(tools.locator('[data-questions-only-switch]')).toHaveAttribute('aria-pressed','true');
        await tools.locator('[data-questions-only-switch]').click();
        await expect(dock.locator('[data-co-wide-toggle]')).toHaveCount(0);
      }
      await selected.press('End');
      await expect(selected).toHaveAttribute('data-key','file:' + workers[14].id);
      await selected.press('Delete');
      await expect(selected).toHaveAttribute('data-key',workers[14].id);
      await expect(picker).toHaveText('29');
      await expect(tools.locator('[data-thread-more]')).toBeVisible();
      await capture('closed');
      await checkStrip(dock,phone);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

test('Studio opens a Laptop worker with its own actions', async ({browser}) => {
  const page = await browser.newPage({viewport:{width:1440,height:840},reducedMotion:'reduce'});
  try {
    const dock = await open(page,studio);
    const { id } = workers[0];
    await dock.locator(`[data-co-row="${id}"]`).click({timeout:30000});
    await dock.locator(`[data-co-peek="${id}"] .ib-co-open-thread`).click();
    await dock.locator('[data-worker-tools] [data-thread-more]').click();
    await expect(page.locator('[data-thread-menu]')).toBeVisible();
  } finally { await page.close(); }
});

// Reverse the direction of the linked read as well. A worker on Studio must not borrow
// the Laptop coordinator's actions, even when the two windows have open tabs.
test('Studio coordinator read from Laptop keeps the worker controls scoped to the selected tab', async ({browser}) => {
  const project = scratchProject(join(studio.root, 'src'), 'reverse');
  const session = 'ses-studio';
  const {thread_id} = await say(session, {project_path:project,subject:'Studio desk',body:'Check the icon captions.'},studio);
  const child = await say('ses-captions', {project_path:project,subject:'Icon captions',body:'The labels fit.\n\n:::question\nKeep the captions?\n\n- [ ] Yes\n- [ ] No\n:::'},studio);
  const { serverSession } = await read<{serverSession:string}>(studio,'/api/inbox/health');
  const made = await fetch(base(studio)+'/api/inbox/coordinators', {
    method:'POST', headers:{Origin:base(studio),'Content-Type':'application/json'},
    body:JSON.stringify({serverSession,thread_id,name:'Studio desk'}),
  });
  expect(made.status,await made.clone().text()).toBe(200);
  const adopted = await fetch(base(studio)+'/api/inbox/coordinator',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({by:{host:'claude-code',session},verb:'adopt',thread:child.thread_id}),
  });
  expect(adopted.status,await adopted.clone().text()).toBe(200);
  const page = await browser.newPage({viewport:{width:1440,height:840},reducedMotion:'reduce'});
  try {
    const url = new URL(laptop.url);
    await page.goto(url.href);
    await page.locator('[data-coordinator-nav]').getByText('Studio desk').first().click({timeout:30000});
    const dock = page.locator('.ib-co-dock:visible');
    await dock.locator('[data-co-row]').filter({hasText:'Icon captions'}).first().click({timeout:30000});
    await dock.locator('.ib-co-open-thread').first().click();
    const more = dock.locator('[data-worker-tools] [data-thread-more]:visible');
    await expect(more).toHaveCount(1);
    await expect(dock.getByRole('heading', {name:'Icon captions',level:2})).toBeVisible();
    await more.click();
    await expect(page.locator('[data-thread-menu]')).toBeVisible();
    await page.keyboard.press('Escape');
    await dock.locator('[role=tab][data-key=threads]').click();
    await expect(more).toHaveCount(0);
    await dock.getByRole('tab',{name:/Icon captions/}).click();
    await expect(more).toHaveCount(1);
    await dock.getByRole('tab',{name:/Icon captions/}).press('Delete');
    await expect(more).toHaveCount(0);
  } finally { await page.close(); }
});

for (const own of [true, false]) {
  test(`a worker's tab never draws a thread from before news this window missed, ${own ? 'here' : 'on a linked computer'}`, async ({ browser }) => {
    const { id } = workers[own ? 1 : 2]!;
    const page = await browser.newPage({ viewport: { width: 1440, height: 840 }, reducedMotion: 'reduce' });
    const happens = (event: string) => page.evaluate((name) => void document.dispatchEvent(new Event(name)), event);
    try {
      const dock = await open(page, own ? laptop : studio);
      const worker = dock.locator('.ib-co-worker:not([hidden])');
      const body = worker.locator('.ib-pbody');
      const threads = dock.locator('[role=tab][data-key=threads]');
      const tab = dock.locator(`[role=tab][data-key="${id}"]`);
      await dock.locator(`[data-co-row="${id}"]`).click({ timeout: 30_000 });
      await dock.locator(`[data-co-peek="${id}"] .ib-co-open-thread`).click();
      await expect(body.getByText('Ship the picker on').first()).toBeVisible();
      for (const closed of [false, true]) {
        const news = `Checked again, ${closed ? 'twice' : 'once'}.`;
        if (closed) await tab.press('Delete');
        else await threads.click();
        await expect(worker).toHaveCount(0);
        await happens('freeze');
        await say(own ? 'ses-1' : 'ses-2', { reply_to: id, body: news });
        let release = () => {};
        const held = new Promise<void>((done) => (release = done));
        await page.route((url) => url.pathname.endsWith(`/threads/${id}`), async (route) => { await held; await route.continue(); });
        await happens('resume');
        await page.waitForTimeout(1_500);
        if (closed) {
          const more = dock.locator(`[data-co-peek="${id}"] .ib-co-open-thread`);
          if (!(await more.isVisible())) await dock.locator(`[data-co-row="${id}"]`).click();
          await more.click();
        } else await tab.click();
        await expect(worker.getByText('Loading…')).toBeVisible();
        await expect(worker.getByText('Ship the picker on').first()).toBeHidden();
        release();
        await expect(body.getByText(news)).toBeVisible();
        await expect(worker.getByText('Loading…')).toHaveCount(0);
        await page.unrouteAll({ behavior: 'wait' });
      }
    } finally { await page.close(); }
  });
}
