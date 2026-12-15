/** Visual comparison of the two worker header prototypes. Uses the same paired scratch Inboxes as the Threads panel spec. */
import { expect, test, devices, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_THREADS_PANEL_SHOTS ?? join(repo, '.local/proof/worker-header'));

const CLOSED = 'http://127.0.0.1:9';
const CHAT_SESSION = 'ses-laptop-desk';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string }
let studio: Machine;
let laptop: Machine;
let folder = '';
let chat = '';
let busy = '';

const errors: string[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-threads-panel-${name.toLowerCase()}-`);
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


  chat = (await say(CHAT_SESSION, { subject: 'Coordinator', body: 'All 38 icons are in. The last decision is how to show them in the picker.' })).thread_id;
  writeFileSync(join(folder, 'sizes.md'), '# Icon sizes\n\nUse a 16 px mark in the sidebar and 32 px in the picker.');
  busy = (await say('ses-picker', { subject: 'All 38 Tots as icons', body: 'I brought all 38 Tots into the icon picker. Each one has a light and dark version.\n\n**At sidebar size**\n\nThe tiny details in the hats disappeared at 16 px. I simplified the outlines and gave each face a little more room. The eyes now stay sharp at both sizes.' })).thread_id;
  await say('ses-picker', { reply_to: busy, body: 'The picker now keeps the selected Tot in view when you resize the window.\n\n:::question\nHow should the picker order the Tots?\n\n- [ ] Favorites first\n- [ ] Alphabetically\n:::' });
  await say('ses-picker', { reply_to: busy, body: 'I checked the two themes side by side. The darker hats needed a lighter edge so they still read against the sidebar.\n\n**Keyboard access**\n\nEvery icon has a name. Arrow keys move between faces and Escape returns to the button that opened the picker.\n\n**On the phone**\n\nA row fits six faces, with enough room to tap one without hitting its neighbor.', attachments: ['sizes.md'] });
  await say('ses-picker', { reply_to: busy, body: 'The full set is ready for review. Switching Tots preserves the conversation and your place in the thread.' });
  const made = await fetch(`${base(laptop)}/api/inbox/coordinators`, {
    method: 'POST',
    headers: { Origin: base(laptop), 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession: (await read<{ serverSession: string }>(laptop, '/api/inbox/health')).serverSession, thread_id: chat, name: 'Coordinator' }),
  });
  expect(made.status, await made.clone().text()).toBe(200);
  await coordinatorSays({ verb: 'adopt', thread: busy });
});
test.afterAll(async () => removeInboxScratch());

async function open(page: Page, layout: string, reader: Machine, phone = false) {
  const url = new URL(reader.url);
  url.searchParams.set('workerHeader', layout);
  page.on('pageerror', e => errors.push(e.message));
  await page.route(u => u.pathname.endsWith('/pulls') && u.pathname.includes('/threads/') && u.pathname.includes(busy), route => {
    const pull = 'github.com/acme/widgets#412';
    return route.fulfill({ json: { pulls: [{ id: busy + ':' + pull, thread_id: busy, pull, url: 'https://github.com/acme/widgets/pull/412',
      state: 'open', title: 'Add the Tot picker', read_at: new Date().toISOString(), added_at: new Date().toISOString(),
      platform: 'github', host: 'github.com', repo: 'acme/widgets', number: 412, label: '#412', ref: 'acme/widgets#412',
      added_by: {kind: 'agent', host: 'claude-code', name: 'Claude Code'}, checks: 'passing', review: null }], groups: [{kind:'related',pulls:[pull]}], removed: [] } });
  });
  if (phone) url.hash = 'thread=' + chat;
  await page.goto(url.href);
  if (phone) await page.locator('[data-co-phone-toggle]').first().click();
  else await page.locator('[data-coordinator-nav]').getByText('Coordinator').first().click({timeout:30000});
  const dock = page.locator('.ib-co-dock:visible');
  await dock.locator('[data-co-row]').first().click({timeout:30000});
  await dock.locator('.ib-co-open-thread').first().click();
  const pane = dock.locator('.ib-co-worker:not([hidden]) section.ib-pane');
  await expect(pane.locator('h2[data-header-subject]')).toContainText('All 38 Tots', {timeout:30000});
  const body = pane.locator('.ib-pbody');
  const tools = dock.locator('[data-worker-tools]');
  await expect(tools).toHaveAttribute('data-worker-tools',layout);
  await expect(pane.getByRole('button',{name:'Close the thread'})).toHaveCount(0);
  const expand = tools.locator('[data-expand-all]');
  if (await expand.getAttribute('aria-label', {timeout:1200}).catch(() => '') === 'Expand all messages') await expand.click();
  await page.mouse.move(1,1);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await body.evaluate(el => el.scrollTop = 0);
  return {dock, pane, body, tools};
}

for (const layout of ['tabs','scroll']) {
  test(layout + ' • read down and return to the top', async ({browser}) => {
    test.setTimeout(180000);
    const page = await browser.newPage({viewport:{width:1800,height:760}, deviceScaleFactor:2, colorScheme:'light', reducedMotion:'reduce'});
    try {
      const {dock, body, tools} = await open(page,layout,laptop);
      for (const width of [420,800,360]) {
        await dock.evaluate((el,w) => el.style.setProperty('--co-dock-user-w', w+'px'),width);
        for (const colorScheme of ['light','dark'] as const) {
          await page.emulateMedia({ colorScheme });
          await page.waitForTimeout(250);
          await body.evaluate(el=>el.scrollTop=0);
          const box = (await dock.boundingBox())!;
          expect.soft(Math.round(box.width)).toBe(width);
          await page.screenshot({path:join(shots,layout+'-'+width+'-'+colorScheme+'.png'),clip:box});
          if (width === 800) await page.screenshot({path:join(shots,layout+'-context-'+colorScheme+'.png'),clip:{x:box.x-660,y:box.y,width:1460,height:320}});
        }
      }
      await dock.evaluate(el => el.style.setProperty('--co-dock-user-w','420px'));
      await page.waitForTimeout(300);
      const clip = (await dock.boundingBox())!;
      const max = await body.evaluate(el => Math.min(510,el.scrollHeight-el.clientHeight));
      expect.soft(max).toBeGreaterThan(70);
      for (let f=0; f<=100; f++) {
        const t = Math.max(0,Math.min(1,(Math.min(f,100-f)-10)/34));
        await body.evaluate((el,y)=>el.scrollTop=y, Math.round(max*t*t*(3-2*t)));
        await page.screenshot({path:join(shots,layout,'frame-'+String(f).padStart(3,'0')+'.jpg'),quality:94,clip});
        if (f===50) expect.soft(await tools.evaluate(el=>el.getBoundingClientRect().bottom>el.closest('.ib-co-dock')!.querySelector('.ib-co-tabs')!.getBoundingClientRect().top)).toBe(layout==='tabs');
      }
      await tools.locator('[data-thread-more]').click();
      await expect(page.locator('[data-thread-menu]')).toBeVisible();
      await page.keyboard.press('Escape');
      await dock.locator('[data-co-wide-toggle]').click();
      await expect(dock).toHaveAttribute('data-co-wide','true');
      await dock.locator('[data-co-wide-toggle]').click();
      await dock.locator('[data-attachment-name="sizes.md"]').first().click();
      await expect(dock.locator('[data-attachment-pane]')).toBeVisible();
      await expect(dock.locator('[data-worker-tools]:visible')).toHaveCount(0);
      await dock.locator('[role="tab"][data-key="'+busy+'"]').click();
      await expect(tools).toBeVisible();
      await tools.locator('[data-questions-only-switch]').click();
      await expect(tools.locator('[data-questions-only-switch]')).toHaveAttribute('aria-pressed','true');
      await tools.locator('[data-questions-only-switch]').click();
    } finally { await page.close(); }
  });

  test(layout + ' • linked window and phone', async ({browser}) => {
    for (const phone of [false,true]) {
      const page = await browser.newPage({...(phone ? devices['Pixel 7'] : {}), viewport:{width:phone?360:1440,height:800},reducedMotion:'reduce'});
      try {
        const {dock,tools} = await open(page,layout,phone?laptop:studio,phone);
        await dock.screenshot({path:join(shots,layout+(phone?'-phone':'-linked')+'.png')});
        if (phone) for (const el of await dock.locator('.ib-co-tabs button:visible, [data-worker-tools] button:visible').all()) {
          const rect = (await el.boundingBox())!;
          expect.soft(Math.min(rect.width,rect.height)).toBeGreaterThanOrEqual(44);
        }
        await tools.locator('[data-thread-more]').click();
        await expect(page.locator('[data-thread-menu]')).toBeVisible();
      } finally { await page.close(); }
    }
    expect(errors).toEqual([]);
  });
}
