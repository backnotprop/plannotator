/**
 * Pictures for the owner's pick of the lean headers (packages/inbox/leanHeaders.css, apps/inbox/leanHeaders.ts): one
 * real build, the same state shot as today (no `data-lean`), A and B. Not a test of behaviour: it measures every header
 * it sees into shots/measure.json and leaves the pictures in shots/. Removed before the chosen version merges.
 */

import { devices, expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(repo, 'shots');
const VARIANTS = [['today', ''], ['a', 'a'], ['b', 'a b']] as const;
const measured: Record<string, unknown> = {};

const PAGE = `<!doctype html><meta charset="utf-8"><title>Berth planner</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 ui-sans-serif,system-ui,sans-serif;background:#0f1115;color:#e6e7ea}
header{display:flex;align-items:center;justify-content:space-between;padding:22px 40px;border-bottom:1px solid #22252c}
header b{font-size:17px;letter-spacing:-.01em}header span{color:#8b8f99;font-size:13px}
main{padding:32px 40px;display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
.k{background:#161920;border:1px solid #22252c;border-radius:12px;padding:18px 20px}.k i{display:block;font-style:normal;color:#8b8f99;font-size:12px}
.k strong{font-size:28px;font-weight:600;letter-spacing:-.02em}.k small{color:#5fb98a}
.wide{grid-column:1/-1}table{width:100%;border-collapse:collapse;font-size:13.5px}td,th{padding:10px 8px;border-bottom:1px solid #22252c;text-align:left}
th{color:#8b8f99;font-weight:500}.bar{height:8px;border-radius:4px;background:#22252c}.bar>span{display:block;height:100%;border-radius:4px;background:#6d8cff}
.tl{display:grid;grid-template-columns:repeat(24,1fr);gap:3px;margin-top:12px}.tl>span{height:44px;border-radius:4px;background:#1c2029}.tl>span.on{background:#2c3b6b}
</style><header><b>Harbor · Berth planner</b><span>Week 51 · updated 06:40</span></header><main>
<div class="k"><i>Ships due</i><strong>14</strong> <small>+3 on last week</small></div>
<div class="k"><i>Berths free tonight</i><strong>5 of 12</strong></div>
<div class="k"><i>Average turnaround</i><strong>19.4 h</strong> <small>−1.2 h</small></div>
<div class="k wide"><i>Berth 4 · today</i><div class="tl">${Array.from({ length: 24 }, (_, i) => `<span class="${i > 5 && i < 15 ? 'on' : ''}"></span>`).join('')}</div></div>
<div class="k wide"><table><tr><th>Vessel</th><th>Berth</th><th>Arrives</th><th>Cargo</th><th>Load</th></tr>
${['Northern Fern|4|06:00|Containers|72', 'Quill Star|7|09:30|Timber|40', 'Bay Runner|2|13:15|Grain|88', 'Ada Novak|9|18:00|Steel coil|55', 'Tully Point|1|22:40|Containers|30'].map((r) => { const [a, b, c, d, e] = r.split('|'); return `<tr><td>${a}</td><td>${b}</td><td>${c}</td><td>${d}</td><td><div class="bar"><span style="width:${e}%"></span></div></td></tr>`; }).join('')}
</table></div></main>`;

const MD = ['# Berth planner: scope', '', 'Harbor plans berths a week ahead. This page says what the planner does first.', '',
  ...Array.from({ length: 8 }, (_, i) => [`## Part ${i + 1}`, '', `Part ${i + 1}: a ship's window moves when its pilot reports a delay; the berth after it moves only if the gap is under two hours.`, '']).flat()].join('\n');
const CODE = `import { berthFor, type Vessel } from './berths';

/** The next free berth for a vessel, or null when every berth is taken in its window. */
export function plan(vessel: Vessel, at: Date): string | null {
  const window = { from: at, to: new Date(at.getTime() + vessel.hours * 3_600_000) };
  for (const berth of berthFor(vessel.draft)) {
    if (berth.free(window)) return berth.id;
  }
  return null;
}
`;

let url = '';
let base = '';
let fake: FakePi;
let agent: SimAgent;
let env: Record<string, string> = {};
let fileThread = '';
let plainThread = '';
let plainMessage = '';
const ids: Record<string, string> = {};
let project = '';

async function tell(args: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: 'pi', ...args } } }),
  });
  expect(res.status, await res.text()).toBe(200);
}

test.setTimeout(240_000);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-lean-headers-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'],
  }));
  env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_MACHINE_NAME: 'Studio',
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/$/, '');
  rememberInboxOf(dataDir);
  base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  await fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });

  // Three projects, many threads, long titles.
  const projects: Record<string, string> = {};
  for (const name of ['harbor', 'fern-api', 'quill-docs']) projects[name] = scratchProject(join(root, 'src'), name);
  project = projects.harbor!;
  const titles: [string, string][] = [
    ['fern-api', 'Rate limits for the public endpoints: per key, per route, and what a 429 tells the caller'],
    ['quill-docs', 'Docs search ranks the API reference above the guides; proposal to weigh titles twice'],
    ['harbor', 'Tide table import fails on the February file because of the leap day'],
    ['fern-api', 'Migrate the webhook signer to the new key format without dropping deliveries in flight'],
    ['quill-docs', 'Broken links after the move to versioned docs: 41 found, 38 fixed, 3 need a redirect'],
    ['harbor', 'Pilot delay reports arrive twice when the radio relay reconnects'],
    ['fern-api', 'Pagination cursors expire after an hour; clients that sleep lose their place'],
    ['quill-docs', 'Code samples in the quickstart drift from the SDK; check them in CI'],
    ['harbor', 'Crane schedule export to the port authority, the format they asked for'],
  ];
  let n = 0;
  for (const [p, subject] of titles) {
    n += 1;
    const r = await agent.send({ project_path: projects[p]!, subject, body: `${subject}.\n\nNothing to answer yet; this is the summary so far.`, agent_session: `ses_lean_${n}` } as Parameters<SimAgent['send']>[0]);
    if (subject.startsWith('Tide table')) { plainThread = String(r.thread_id); plainMessage = String(r.message_id); }
  }
  // A follow-up on the plain thread, so it reads as a conversation.
  await agent.send({ project_path: projects.harbor!, reply_to: plainMessage, body: 'Found it: the importer builds dates from day-of-year and skips 29 February. The fix and a test for the leap day are in the branch; the March file imports clean now.', agent_session: 'ses_lean_3' } as Parameters<SimAgent['send']>[0]).catch(() => {});

  // The owner's case: a thread with 16 files, the HTML page last.
  const dir = projects.harbor!;
  for (const sub of ['docs', 'src', 'shots', 'proto']) mkdirSync(join(dir, sub), { recursive: true });
  const maker = await browser.newContext({ viewport: { width: 900, height: 600 }, colorScheme: 'dark' });
  const mp = await maker.newPage();
  await mp.setContent(PAGE);
  const png = await mp.screenshot();
  await maker.close();
  const files: string[] = [];
  const put = (rel: string, body: string | Buffer) => { writeFileSync(join(dir, rel), body); files.push(rel); };
  put('docs/SCOPE.md', MD);
  put('src/plan.ts', CODE);
  for (let i = 1; i <= 5; i++) put(`docs/notes-${i}.md`, `# Note ${i}\n\nBerth ${i} keeps a two hour gap after a pilot delay.\n`);
  for (let i = 1; i <= 4; i++) put(`src/berth-${i}.ts`, `export const berth${i} = { id: 'B${i}', draft: ${9 + i} };\n`);
  for (let i = 1; i <= 3; i++) put(`shots/board-${i}.png`, png);
  put('docs/berths.csv', 'berth,draft\nB1,10\nB2,11\n');
  put('proto/berth-planner.html', PAGE);
  expect(files.length).toBe(16);
  const first: any = await agent.send({ project_path: dir, subject: 'Berth planner: the first working page, its scope and the planning code', body: 'The scope, the planning code and the notes per berth.', attachments: files.slice(0, 8), agent_session: 'ses_lean_files' } as Parameters<SimAgent['send']>[0]);
  const second: any = await agent.send({ project_path: dir, reply_to: first.message_id as string, body: 'The rest of the files, and the page itself: open berth-planner.html to click through it.', attachments: files.slice(8), agent_session: 'ses_lean_files' } as Parameters<SimAgent['send']>[0]);
  fileThread = String(first.thread_id);
  for (const a of [...first.attachments, ...second.attachments] as { name: string; id: string }[]) ids[a.name] = a.id;
});

test.afterAll(async () => {
  writeFileSync(join(shots, 'measure.json'), JSON.stringify(measured, null, 2));
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

async function open(browser: Browser, phone = false, sidebar = false, width = 1900): Promise<Page> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 15']!;
  const context = await browser.newContext({ ...(phone ? iphone : { viewport: { width, height: 1000 }, deviceScaleFactor: 2 }), colorScheme: 'dark', reducedMotion: 'reduce' });
  if (!sidebar) await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
  await context.route('**/voice/status*', (route) => route.fulfill({ json: { state: 'ready', plan: null } }));
  return context.newPage();
}

/** Every header on screen: its box, its title's type, its icons and controls. */
const measure = (page: Page) => page.evaluate(() => {
  const out: Record<string, unknown>[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('.ib-lhead, .ib-phead, .ib-vhead, .ib-co-sidehead, .ib-co-tabs, .ib-pr-bar, .ib-bhead, .ib-dh, .ib-fvbar')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const t = el.querySelector<HTMLElement>('h1, h2, .ib-fn, .ib-phsubj-t');
    const ts = t ? getComputedStyle(t) : null;
    const icon = el.querySelector<SVGElement>('svg.ib-ic');
    const is = icon ? getComputedStyle(icon) : null;
    const face = el.querySelector<HTMLElement>('.ib-tface .ib-mk');
    const controls = [...el.querySelectorAll<HTMLElement>('button, [role="button"]')].filter((b) => b.getBoundingClientRect().width > 0);
    out.push({
      cls: el.className, top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height),
      border: getComputedStyle(el).borderBottomWidth, title: t?.textContent?.slice(0, 40), titleSize: ts?.fontSize, titleWeight: ts?.fontWeight,
      icon: is ? `${is.width} / ${is.strokeWidth}` : null, face: face ? Math.round(face.getBoundingClientRect().width) : null,
      controls: controls.length, names: controls.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim().slice(0, 20)),
      minTarget: controls.length ? Math.min(...controls.map((b) => Math.round(Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)))) : null,
    });
  }
  return out;
});

/** The same state as today, A and B; `close` is a 2x crop of the top band. */
async function shoot(page: Page, name: string, close = false): Promise<void> {
  for (const [label, value] of VARIANTS) {
    await page.evaluate((v) => (v ? document.documentElement.setAttribute('data-lean', v) : document.documentElement.removeAttribute('data-lean')), value);
    await page.mouse.move(960, 990);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shots, `${name}-${label}.png`), scale: 'css' });
    if (close) await page.screenshot({ path: join(shots, `${name}-${label}-close.png`), clip: { x: 0, y: 0, width: 1900, height: 120 } });
    measured[`${name}-${label}`] = await measure(page);
    // How much of an open file's page shows.
    measured[`${name}-${label}-frame`] = await page.evaluate(() => {
      const f = document.querySelector<HTMLElement>('[data-attachment-pane] iframe');
      if (!f) return null;
      const r = f.getBoundingClientRect();
      return { top: Math.round(r.top), height: Math.round(r.height), width: Math.round(r.width) };
    });
  }
}

const pane = (page: Page) => page.locator('[data-attachment-pane]');

async function openFile(page: Page, name: string): Promise<void> {
  await page.goto(`${url}#thread=${fileThread}&file=${ids[name]}&view=side`);
  await page.reload();
  await expect(pane(page)).toBeVisible({ timeout: 30_000 });
  if (await pane(page).evaluate((el) => el.classList.contains('ib-full'))) {
    await page.locator('[data-attachment-pane] [data-full-view-more]').click();
    await page.getByRole('menuitem', { name: 'Side by side', exact: true }).click();
  }
  await expect(pane(page)).not.toHaveClass(/ib-full/);
  await page.waitForTimeout(1200);
}

test('1, 2 and 5: a thread beside its open HTML page, that page full screen, Markdown and code', async ({ browser }) => {
  const page = await open(browser);
  await openFile(page, 'berth-planner.html');
  await shoot(page, '1-thread-html', true);
  // B with the pointer on the file's bar: what shows on pointing.
  await page.evaluate(() => document.documentElement.setAttribute('data-lean', 'a b'));
  await page.locator('.ib-vhead.ib-file-head .ib-fn').hover();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, '1-thread-html-b-hover.png'), scale: 'css' });
  await page.screenshot({ path: join(shots, '1-thread-html-b-hover-close.png'), clip: { x: 0, y: 0, width: 1900, height: 120 } });
  await page.locator('[data-full-screen-toggle]').click();
  await expect(pane(page)).toHaveClass(/ib-full/);
  await page.waitForTimeout(1200);
  await shoot(page, '2-html-full');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  await openFile(page, 'SCOPE.md');
  await shoot(page, '5-markdown');
  await openFile(page, 'plan.ts');
  await shoot(page, '5-code');
  await page.context().close();
});

test('3: a plain thread with the list', async ({ browser }) => {
  const page = await open(browser);
  await page.goto(`${url}#thread=${plainThread}`);
  await expect(page.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  await shoot(page, '3-thread-list', true);
  await page.context().close();
});

test('phone: the thread and a file', async ({ browser }) => {
  const page = await open(browser, true);
  await page.goto(`${url}#thread=${fileThread}`);
  await expect(page.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  for (const [label, value] of VARIANTS) {
    await page.evaluate((v) => (v ? document.documentElement.setAttribute('data-lean', v) : document.documentElement.removeAttribute('data-lean')), value);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `6-phone-thread-${label}.png`) });
    measured[`6-phone-thread-${label}`] = await measure(page);
  }
  await page.context().close();
});

test('7: A with the text one size up and a 700 px thread', async ({ browser }) => {
  const post = (text_size: number) => fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text_size }) });
  await post(15);
  try {
    const page = await open(browser, false, false, 1084);
    await page.goto(`${url}#thread=${plainThread}`);
    await expect(page.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
    measured['7-pane'] = await page.locator('section.ib-pane').first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
    await shoot(page, '7-text15-700', true);
    await openFile(page, 'berth-planner.html');
    await shoot(page, '7-text15-file', true);
    await page.context().close();
  } finally {
    await post(14);
  }
});

test('4: the coordinator\'s chat with its Threads panel', async ({ browser }) => {
  fake.configure({ workMs: 200, answer: 'On it.' });
  let page = await open(browser, false, true);
  await page.goto(url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the work on harbor. Tell me here when something needs me.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Studio desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  const chat = page.locator('section.ib-pane[data-co-chat]').first();
  await expect(chat.locator('article.ib-message:not([data-co-first])')).toHaveCount(2, { timeout: 40_000 });
  const id = (await chat.getAttribute('data-thread-id'))!;
  const argv = fake.starts()[0]!.argv;
  const session = argv[argv.indexOf('--session-id') + 1]!;
  await tell({ reply_to: id, agent_session: session, body: 'Good morning. I read every thread from the night: the tide import is fixed, the berth planner page is up for review, and nothing is stuck.' });
  await expect(chat.locator('article.ib-message:not([data-co-first])')).toHaveCount(3, { timeout: 30_000 });
  await page.context().close();
  page = await open(browser);
  await page.goto(`${url}#thread=${id}`);
  await expect(page.locator('section.ib-pane[data-co-chat] article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await shoot(page, '4-coordinator', true);
  await page.context().close();
});
