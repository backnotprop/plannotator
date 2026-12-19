/**
 * The box and the line above it in a coordinator's chat (docs/agent-guides/inbox-coordinator.md, "Chat"), in a real
 * browser against two compiled Inboxes on loopback, linked through the real CLI pairing, each with a coordinator of its
 * own running the fake Pi (tests/helpers/fake-pi/).
 *
 *  1. The line comes and goes and nothing moves: not the box, not what the person reads further up.
 *  2. A press says in the agent's words what happens now; a command shows only when its step is opened.
 *  3. A pasted picture stands whole over the words; a file that is no picture keeps its name.
 *  4. Both ways, each linked computer's window shows the same of the other's coordinator, on a phone too.
 *  5. On a computer six times slower, typing, pasting and Send answer without waiting for the network.
 *
 * Pictures and films go to PLANNOTATOR_CHAT_BOX_SHOTS (default .local/proof/coordinator-chat-box; films only with
 * PLANNOTATOR_CHAT_BOX_FILM=1). Temp HOME and PLANNOTATOR_DATA_DIR for each Inbox, NO_BROWSER: the person's Inbox is
 * never touched. Build the binary first (see inbox.spec.ts).
 */
import { devices, expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_CHAT_BOX_SHOTS ?? join(repo, '.local/proof/coordinator-chat-box'));
const film = process.env.PLANNOTATOR_CHAT_BOX_FILM === '1';

interface Machine { name: string; env: Record<string, string>; home: string; project: string; base: string; url: string; id: string; fake: FakePi; chat: string; session: string }
let studio: Machine;
let laptop: Machine;
const contexts: BrowserContext[] = [];

const SAID = 'The card now folds before the next one opens, so only one thing moves at a time. I am checking that your place in the chat is kept while it does.';
const RAW = 'bun run test:sandbox packages/inbox/coordinator/coordinatorScreen.test.tsx';
const tool = (id: string, toolName: string, args: Record<string, unknown>, waitMs = 150) => ({ waitMs, event: { type: 'tool_execution_start', toolCallId: id, toolName, args } });
const done = (id: string, waitMs = 250) => ({ waitMs, event: { type: 'tool_execution_end', toolCallId: id, result: { content: [] }, isError: false } });
const TURN = [
  { gate: 'go' },
  tool('t1', 'read', { path: 'packages/inbox/coordinator/CoordinatorScreen.tsx' }), done('t1'),
  tool('t2', 'bash', { command: 'sed -n 36,75p packages/inbox/a.tsx', description: 'Read how the cards fold' }), done('t2'),
  tool('t3', 'edit', { path: 'packages/inbox/coordinator/coordinator.css' }), done('t3'),
  { waitMs: 100, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: SAID } } },
  tool('t4', 'bash', { command: RAW, description: 'Run the chat tests' }),
  { gate: 'end' },
  done('t4'),
];
const STEPS = [
  { step: 'Usage page names its account', status: 'done' }, { step: 'Tailnet address stays after a restart', status: 'done' },
  { step: 'The chat flips one thing at a time', status: 'doing' }, { step: 'Goals with pictures', status: 'doing' },
  { step: 'Pick where a picture opens', status: 'waiting' }, { step: 'Permission card on a phone', status: 'todo' }, { step: 'Release notes', status: 'todo' },
];

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.home, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

async function tell(m: Machine, args: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${m.base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: m.project, agent_host: 'pi', ...args } } }),
  });
  expect(res.status, await res.text()).toBe(200);
}

async function start(name: string): Promise<Machine> {
  const root = inboxScratch(`plannotator-chat-box-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
    // The laptop's window wears the theme a fresh Inbox has: its `--secondary` is a bright teal.
    theme: { mode: 'system', light: 'plannotator', dark: name === 'Laptop' ? 'plannotator' : 'kanagawa-wave' }, inboxTextSize: 14,
  }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const project = join(home, 'harbor');
  mkdirSync(project, { recursive: true });
  const m: Machine = { name, env, home, project, fake, base: '', url: '', id: '', chat: '', session: '' };
  m.url = cli(m, '--background');
  rememberInboxOf(dataDir);
  m.base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  m.id = ((await (await fetch(`${m.base}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
  await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await tell(m, { body: `The harbor app builds on ${name}.`, agent_session: 'ses-seed' });
  return m;
}

async function open(browser: Browser, phone = false, record = false): Promise<Page> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 15']!;
  const context = await browser.newContext({
    ...(phone ? iphone : { viewport: { width: 1900, height: 1100 }, deviceScaleFactor: record ? 1 : 2 }), colorScheme: 'dark',
    ...(record && film ? { recordVideo: { dir: join(shotsDir, 'film'), size: { width: 1900, height: 1100 } } } : {}),
  });
  contexts.push(context);
  await context.route('**/voice/status*', (route) => route.fulfill({ json: { state: 'ready', plan: null } }));
  return context.newPage();
}

const paneOf = (page: Page) => page.locator('section.ib-pane[data-co-chat]').first();
const lineOf = (pane: Locator) => pane.locator('.ib-pfoot [data-work-strip]');
const fieldOf = (pane: Locator) => pane.locator('.ib-pfoot .ib-rbox textarea').first();
/** One line never scrolls: the box's scroll area is as tall as its words. */
const expectNoScrollbar = async (pane: Locator) =>
  expect(await pane.locator('.ib-pfoot .ib-rscroll').evaluate((el) => el.scrollHeight - el.clientHeight), 'px the one-line box scrolls').toBe(0);

/** The person starts a coordinator in that computer's own window; it writes a few things and keeps a checklist. */
async function startCoordinator(browser: Browser, m: Machine): Promise<void> {
  m.fake.configure({ workMs: 200, answer: 'On it.' });
  const page = await open(browser);
  await page.goto(m.url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the work on the Inbox. Tell me here when something needs me.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill(`${m.name} desk`);
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  const pane = paneOf(page);
  // Not counting the card, its first message (inbox-coordinator-first-message.spec.ts).
  await expect(pane.locator('article.ib-message:not([data-co-first])')).toHaveCount(2, { timeout: 40_000 });
  m.chat = (await pane.getAttribute('data-thread-id'))!;
  const argv = m.fake.starts()[0]!.argv;
  m.session = argv[argv.indexOf('--session-id') + 1]!;
  const say = (body: string, more: Record<string, unknown> = {}) => tell(m, { reply_to: m.chat, agent_session: m.session, body, ...more });
  await say('Good morning. I read every thread from the night.\n\n- The usage page names the account it counts\n- The tailnet address stays the same after a restart\n- The chat opens faster on a linked computer\n\nNothing is stuck. Two agents are still running their checks, and I will tell you when they are through.');
  await say('Three things went in tonight: the usage page names the account it counts, the tailnet address stays the same after a restart, and the chat opens faster on a linked computer.\n\nStill going:\n\n- The chat that flips one thing at a time, in review\n- Goals with pictures in the side panel\n- The permission card on a phone', { steps: STEPS });
  await say('Both can wait until morning. Nothing is stuck on them.\n\nThe review of the chat found one thing: your place jumped when a card folded. That is being fixed now, and the fix is small.');
  await expect(pane.locator('article.ib-message:not([data-co-first])')).toHaveCount(5, { timeout: 30_000 });
  await page.context().close();
}

/** Open on that chat, the threads beside it put away. */
async function chatIn(browser: Browser, here: Machine, there: Machine, phone = false, record = false): Promise<{ page: Page; pane: Locator }> {
  const page = await open(browser, phone, record);
  await page.goto(`${here.url}#thread=${there.chat}`);
  const pane = paneOf(page);
  await expect(pane.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  await expect(fieldOf(pane)).toBeVisible({ timeout: 30_000 });
  if (!phone) {
    const side = page.locator('.ib-side').first();
    if (await side.isVisible()) await page.locator('[data-window-strip] .ib-sb-trigger').click();
    await expect(side).toBeHidden();
  }
  await page.waitForTimeout(700);
  return { page, pane };
}

async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(shotsDir, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shotsDir, `${name}-${colorScheme}.png`) });
  }
}

/** From here on, every frame: is the line there, where do the foot, the box and the first message on screen stand. */
const watchFrames = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { frames: object[]; watching: boolean };
  w.frames = []; w.watching = true;
  const pane = document.querySelector('section.ib-pane[data-co-chat]')!;
  const body = pane.querySelector('.ib-pbody')!.getBoundingClientRect();
  const read = [...pane.querySelectorAll('article.ib-message')].find((a) => a.getBoundingClientRect().bottom > body.top + 80)!;
  const tick = () => {
    const top = (el: Element | null) => Math.round((el?.getBoundingClientRect().top ?? -1) * 10) / 10;
    w.frames.push({ line: !!pane.querySelector('.ib-pfoot [data-work-strip]'), typed: !!(pane.querySelector('.ib-pfoot .ib-rbox textarea') as HTMLTextAreaElement | null)?.value, foot: top(pane.querySelector('.ib-pfoot')), box: top(pane.querySelector('.ib-pfoot .ib-rbox')), read: top(read) });
    if (w.watching) requestAnimationFrame(tick);
  };
  tick();
});
const framesSeen = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { frames: { line: boolean; typed: boolean; foot: number; box: number; read: number }[]; watching: boolean };
  w.watching = false;
  return w.frames;
});
const places = (frames: Record<string, unknown>[], of: string) => [...new Set(frames.map((frame) => frame[of]))];

const picture = async (browser: Browser) => {
  const art = await browser.newPage({ viewport: { width: 980, height: 430 } });
  await art.setContent('<body style="margin:0;background:#2a2a37;color:#dcd7ba;font:15px system-ui"><div style="padding:30px 36px"><b style="font-size:22px">Usage</b><p>Claude · 55% used</p><div style="height:9px;width:55%;border-radius:4px;background:#9fb4e0"></div><p>Codex · 5% used</p><div style="height:9px;width:5%;border-radius:4px;background:#9fb4e0"></div></div></body>');
  const bytes = await art.screenshot();
  await art.close();
  return bytes.toString('base64');
};
const paste = (pane: Locator, files: { name: string; type: string; b64: string }[]) => fieldOf(pane).evaluate((el, files) => {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, files);

/** The press on the line, and what must and must not stand in what opens. */
async function expectPress(page: Page, pane: Locator): Promise<Locator> {
  await lineOf(pane).locator('button').first().click();
  const panel = page.locator('.ib-cwpop');
  await expect(panel.locator('[data-cw-now]')).toContainText(SAID);
  await expect(panel.locator('[data-cw-now]')).toContainText('Run the chat tests');
  await expect(panel.locator('[data-cw-before]')).toContainText('Read how the cards fold');
  await expect(panel).not.toContainText('sed -n');
  await expect(panel).not.toContainText('bun run');
  await expect(panel.locator('[data-step-status]')).toHaveText([/flips/, /Goals/, /Pick/, /Permission/, /Release/]);
  await expect(panel).toBeInViewport({ ratio: 1 });
  await expectReadable(panel);
  await expectReadable(pane.locator('.ib-pfoot .ib-rbox'));
  return panel;
}

/** A phone with the keyboard up: the box keeps its own corners and face, and nothing of its edge is cut. */
async function expectWholeEdge(page: Page, pane: Locator): Promise<void> {
  const box = pane.locator('.ib-pfoot .ib-rbox');
  // The page reads the real keyboard (phone.ts) and would take the marks away again: they are held while `up`.
  const keyboard = (up: boolean) => page.evaluate((up) => {
    const w = window as unknown as { held?: MutationObserver };
    const root = document.documentElement;
    const names = ['data-ib-keyboard', 'data-ib-keyboard-pin'];
    const set = () => { for (const name of names) if (root.hasAttribute(name) !== up) root.toggleAttribute(name, up); };
    w.held?.disconnect();
    set();
    if (up) (w.held = new MutationObserver(set)).observe(root, { attributes: true, attributeFilter: names });
  }, up);
  await fieldOf(pane).focus();
  await keyboard(true);
  const seen = await box.evaluate((el) => {
    const row = getComputedStyle(el.querySelector(':scope > .ib-rrow')!);
    const own = getComputedStyle(el);
    const foot = el.closest('.ib-pfoot')!.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    return { corners: row.borderRadius === own.borderRadius, face: row.backgroundColor === own.backgroundColor, room: Math.min(at.top - foot.top, foot.bottom - at.bottom, at.left - foot.left) };
  });
  expect(seen).toMatchObject({ corners: true, face: true });
  expect(seen.room).toBeGreaterThanOrEqual(1);
  expect(await pane.locator('.ib-pfoot').evaluate((foot) => { foot.scrollLeft = 200; return foot.scrollLeft; }), 'px the foot slides sideways').toBe(0);
  await shoot(page, '7-phone-keyboard');
  await keyboard(false);
  await fieldOf(pane).blur();
}

/** The words on a surface can be read on it, in whichever theme the window wears. */
async function expectReadable(surface: Locator): Promise<void> {
  const contrast = await surface.evaluate((el) => {
    const ink = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const light = (color: string) => {
      ink.clearRect(0, 0, 1, 1); ink.fillStyle = color; ink.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [a, b] = [light(getComputedStyle(el).color), light(getComputedStyle(el).backgroundColor)].sort((x, y) => y - x);
    return (a! + 0.05) / (b! + 0.05);
  });
  expect(contrast).toBeGreaterThan(7);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await start('Studio');
  laptop = await start('Laptop');
  for (const m of [studio, laptop]) await startCoordinator(browser, m);
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', laptop.base, '--back', studio.base);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    await expect
      .poll(async () => ((await (await fetch(`${here.base}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }).machines.find((x) => x.id === there.id)?.state, { timeout: 45_000 })
      .toBe('online');
  }
});

test.afterAll(async () => {
  try {
    for (const m of [studio, laptop]) m?.fake.stopAll();
    for (const context of contexts) await context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test('the line comes and goes over the box and nothing else moves; a press says what happens now in plain words', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, pane } = await chatIn(browser, studio, studio, false, true);
  await shoot(page, '1-empty');
  await expectNoScrollbar(pane);
  studio.fake.configure({ steps: TURN, hold: true, open: [], answer: 'Your place is kept now.' });
  await watchFrames(page);
  await fieldOf(pane).pressSequentially('Make the chat flip one thing at a time.', { delay: 40 });
  await page.keyboard.press('Enter');
  await expect(lineOf(pane)).toBeVisible({ timeout: 30_000 });
  studio.fake.configure({ open: ['go'] });
  await expect(lineOf(pane).locator('.ib-work-current')).toHaveText('Run the chat tests', { timeout: 30_000 });
  let frames = await framesSeen(page);
  expect(places(frames, 'line')).toEqual([false, true]);
  // The box opens while words are in it and closes on Send; from then on the line comes and nothing moves.
  const resting = frames.filter((frame) => !frame.typed);
  expect(places(resting, 'foot')).toHaveLength(1);
  expect(places(resting, 'box')).toHaveLength(1);
  await shoot(page, '2-working');
  await expectNoScrollbar(pane);

  const panel = await expectPress(page, pane);
  await shoot(page, '3-pressed');
  await panel.locator('[data-cw-now] [data-cw-step] button').click();
  await expect(panel.locator('[data-cw-raw]')).toHaveText(RAW);
  await page.waitForTimeout(400);
  await shoot(page, '4-pressed-step-open');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // The person reads further up while the agent finishes: the answer lands below, the line goes, their place stays.
  await pane.locator('.ib-pbody').evaluate((el) => { el.scrollTop = 40; el.dispatchEvent(new Event('scroll')); });
  await page.waitForTimeout(600);
  await watchFrames(page);
  studio.fake.configure({ open: ['go', 'end'], hold: false });
  await expect(lineOf(pane)).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(800);
  frames = await framesSeen(page);
  expect(places(frames, 'line')).toEqual([true, false]);
  for (const of of ['foot', 'box', 'read']) expect(places(frames, of), of).toHaveLength(1);
});

test('pasted pictures stand whole over the words, a file keeps its name, and × takes one away', async ({ browser }) => {
  const { page, pane } = await chatIn(browser, studio, studio);
  const png = { name: 'image.png', type: 'image/png', b64: await picture(browser) };
  await fieldOf(pane).click();
  await page.keyboard.insertText('Why does this take me to the screen where I add Linear keys? I only wanted to set the account this page counts.');
  await paste(pane, [png]);
  const files = pane.locator('.ib-pfoot .ib-cp-file');
  await expect(files).toHaveCount(1);
  const img = files.first().locator('img');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  const shape = await img.evaluate((el: HTMLImageElement) => ({ drawn: el.clientWidth / el.clientHeight, file: el.naturalWidth / el.naturalHeight }));
  expect(Math.abs(shape.drawn - shape.file)).toBeLessThan(0.05);
  expect((await img.boundingBox())!.y).toBeLessThan((await fieldOf(pane).boundingBox())!.y);
  await page.waitForTimeout(800);
  await shoot(page, '5-picture');
  // The same chat opened again finds the picture, not its file's name.
  await page.reload();
  await expect(files).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await fieldOf(pane).click();
  await paste(pane, [{ ...png, name: 'settings.png' }, { name: 'release-notes.pdf', type: 'application/pdf', b64: Buffer.from('%PDF-1.4\n%fake\n'.repeat(900)).toString('base64') }]);
  await expect(files).toHaveCount(3);
  await expect(pane.locator('.ib-pfoot .ib-cp-file:not([data-compose-file-picture])')).toContainText('release-notes.pdf');
  await page.waitForTimeout(800);
  await shoot(page, '6-files');
  for (let left = 2; left >= 0; left--) {
    await files.last().locator('button.ib-cp-fx').click();
    await expect(files).toHaveCount(left);
  }
  await fieldOf(pane).fill('');
});

test('each linked computer’s window shows the same line and the same press for the other’s coordinator, on a phone too', async ({ browser }) => {
  test.setTimeout(180_000);
  for (const [here, there] of [[studio, laptop], [laptop, studio]] as const) {
    there.fake.configure({ steps: TURN, hold: true, open: ['go'], answer: 'Done.' });
    const name = `${there.name.toLowerCase()}-in-${here.name.toLowerCase()}`;
    const desk = await chatIn(browser, here, there);
    const phone = await chatIn(browser, here, there, true);
    await fieldOf(desk.pane).fill(`Go on, ${there.name}.`);
    await desk.page.keyboard.press('Enter');
    for (const { page, pane } of [desk, phone]) {
      await expect(lineOf(pane).locator('.ib-work-current')).toHaveText('Run the chat tests', { timeout: 45_000 });
      await expect(pane.locator('.ib-pfoot [data-run-stop]')).toBeVisible();
      if (page === phone.page) { await expectWholeEdge(page, pane); await shoot(page, `7-phone-working-${name}`); }
      await expectPress(page, pane);
      await page.waitForTimeout(400);
      await shoot(page, `8-${page === phone.page ? 'phone' : 'desk'}-pressed-${name}`);
      await page.keyboard.press('Escape');
    }
    there.fake.configure({ open: ['go', 'end'], hold: false });
    for (const { pane } of [desk, phone]) await expect(lineOf(pane)).toHaveCount(0, { timeout: 45_000 });
    // A picture left in the box on the computer is that picture on the phone, from whichever computer keeps it.
    await fieldOf(desk.pane).click();
    await paste(desk.pane, [{ name: 'image.png', type: 'image/png', b64: await picture(browser) }]);
    const onPhone = phone.pane.locator('.ib-pfoot .ib-cp-file img');
    await expect(onPhone).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(() => onPhone.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    // Sent from there, it is in both windows, and the box is empty in both.
    const address = await onPhone.getAttribute('src');
    await phone.pane.locator('[data-reply-send]').click();
    const sent = phone.pane.locator('article.ib-message [data-gallery-image] img').last();
    await expect(sent).toHaveAttribute('src', address!);
    // The chat folds a sent message to its first lines: Show more brings the picture.
    const arrived = desk.pane.locator('article[data-author="person"]').filter({ has: desk.page.locator('[data-gallery-image]') }).last();
    await expect(arrived).toBeAttached({ timeout: 30_000 });
    await arrived.getByText('Show more').click({ timeout: 15_000 });
    await expect.poll(() => desk.pane.locator('article.ib-message [data-gallery-image] img').last().evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0);
    for (const { pane } of [desk, phone]) await expect(pane.locator('.ib-pfoot .ib-cp-file')).toHaveCount(0, { timeout: 30_000 });
    await expect(lineOf(desk.pane)).toHaveCount(0, { timeout: 45_000 });
    for (const { page } of [desk, phone]) await page.context().close();
  }
});

test('on a computer six times slower, typing, pasting and Send answer at once', async ({ browser }) => {
  test.setTimeout(300_000);
  const { page, pane } = await chatIn(browser, studio, studio, false, true);
  studio.fake.configure({ steps: TURN, hold: true, open: ['go'], answer: 'Done.' });
  const b64 = await picture(browser);
  await fieldOf(pane).click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  // From the press to the first frame that shows its result.
  // Resolves once the page listens (slowed down, that takes its time too); the answer is then `took` on the window.
  const listen = (what: 'typed' | 'pasted' | 'sent') => page.evaluate((what) => void ((window as unknown as { took: Promise<number> }).took = new Promise<number>((ok) => {
    const foot = document.querySelector('section.ib-pane[data-co-chat] .ib-pfoot')!;
    const field = foot.querySelector('textarea')!;
    const was = field.value;
    const shows = () => (what === 'typed' ? field.value !== was : what === 'pasted' ? !!foot.querySelector('.ib-cp-file') : field.value === '' && !foot.querySelector('.ib-cp-file'));
    const start = (event: Event) => {
      const at = event.timeStamp;
      const look = () => requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => (shows() ? ok(performance.now() - at) : look()); channel.port2.postMessage(0); });
      look();
    };
    document.addEventListener(what === 'pasted' ? 'paste' : 'keydown', start, { capture: true, once: true });
  })), what);
  const took: Record<string, number[]> = { typed: [], pasted: [], sent: [] };
  const time = async (what: 'typed' | 'pasted' | 'sent', act: () => Promise<unknown>) => {
    await listen(what);
    await act();
    took[what]!.push(Math.round(await page.evaluate(() => (window as unknown as { took: Promise<number> }).took)));
  };
  for (const letter of 'Make it flip one thing at a time') await time('typed', () => page.keyboard.press(letter === ' ' ? 'Space' : letter));
  // Send: words alone three times, then words with a picture three times. Out means the box is empty, its picture too.
  const sends: Record<string, number[]> = { words: [], picture: [] };
  for (const kind of ['words', 'picture'] as const) {
    for (let i = 0; i < 3; i++) {
      await fieldOf(pane).fill(`Message ${i} with ${kind}`);
      if (kind === 'picture') await time('pasted', () => paste(pane, [{ name: 'image.png', type: 'image/png', b64 }]));
      await page.waitForTimeout(1500);
      await time('sent', () => page.keyboard.press('Control+Enter'));
      sends[kind]!.push(took.sent!.at(-1)!);
      await page.waitForTimeout(2500);
    }
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const typed = [...took.typed!].sort((a, b) => a - b);
  const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;
  console.log(`chat box, 6x slower: typed median ${typed[typed.length >> 1]} ms, worst ${typed.at(-1)} ms; pasted ${took.pasted} ms; sent words ${sends.words} ms, with a picture ${sends.picture} ms`);
  // Wide of what a slow runner adds (about 35, 350, 350 and 600 ms on ours): what they catch is an answer that waits for the network.
  expect(typed[typed.length >> 1]!).toBeLessThan(150);
  expect(middle(took.pasted!)).toBeLessThan(1500);
  expect(middle(sends.words!)).toBeLessThan(1500);
  expect(middle(sends.picture!)).toBeLessThan(1500);
  await expect(lineOf(pane)).toBeVisible({ timeout: 30_000 });
  studio.fake.configure({ open: ['go', 'end'], hold: false });
  await expect(lineOf(pane)).toHaveCount(0, { timeout: 30_000 });
});

test('with a second agent in the chat, who the message goes to stands in the box, over the words', async ({ browser }) => {
  await tell(studio, { reply_to: studio.chat, agent_session: 'ses-helper', agent_host: 'claude-code', body: 'I looked at the usage page too. The account it counts is the right one.' });
  const { page, pane } = await chatIn(browser, studio, studio);
  const box = pane.locator('.ib-pfoot .ib-rbox');
  const to = box.locator('.ib-chat-context');
  await expect(to).toContainText(/to/i);
  expect((await to.boundingBox())!.y).toBeLessThan((await fieldOf(pane).boundingBox())!.y);
  await shoot(page, '9-two-agents');
  await fieldOf(pane).click();
  await page.keyboard.insertText('Thank you both. Please check the phone as well.');
  await page.waitForTimeout(400);
  await shoot(page, '10-two-agents-words');
});
