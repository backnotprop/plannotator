/**
 * Prototype capture, not a proof: a test Inbox with a coordinator (the fake Pi) is recorded state by state, the
 * recordings go into the live preview (apps/inbox/live.html), an agent sends it with the approved pictures, and the
 * Review card that draws it is photographed. Temp HOME and data dir: the person's Inbox is never touched.
 */
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { pack } from '../../apps/inbox/live/pack';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const out = join(repo, '.local/live-proto');
const approvedDir = join(repo, 'tests/e2e/live-proto-approved');

interface Machine { env: Record<string, string>; home: string; base: string; url: string; fake: FakePi; chat: string; session: string }
let m: Machine;
let root = '';
const contexts: BrowserContext[] = [];

const cli = (...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.home, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

async function tell(project: string, args: Record<string, unknown>): Promise<string> {
  const dir = join(m.home, project);
  mkdirSync(dir, { recursive: true });
  const res = await fetch(`${m.base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: dir, agent_host: 'pi', ...args } } }),
  });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  expect(text, text).not.toContain('"isError":true');
  // A reply's answer names its thread too: the new message is the other id.
  const ids = text.match(/msg_[0-9A-Z]{26}/g)!;
  return ids.find((id) => id !== args.reply_to) ?? ids[0]!;
}

async function open(browser: Browser, phone = false): Promise<Page> {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 780 } : { width: 1900, height: 1100 }, deviceScaleFactor: phone ? 2 : 1, colorScheme: 'dark' });
  contexts.push(context);
  await context.route('**/voice/status*', (route) => route.fulfill({ json: { state: 'ready', plan: null } }));
  // A control that moved fails in a minute, not at the end of the run.
  context.setDefaultTimeout(60_000);
  return context.newPage();
}

const paneOf = (page: Page) => page.locator('section.ib-pane[data-co-chat]').first();
const fieldOf = (pane: Locator) => pane.locator('.ib-pfoot .ib-rbox textarea').first();

async function chatIn(browser: Browser, phone = false): Promise<{ page: Page; pane: Locator }> {
  const page = await open(browser, phone);
  await page.goto(`${m.url}#thread=${m.chat}`);
  const pane = paneOf(page);
  await expect(pane.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  await expect(fieldOf(pane)).toBeVisible({ timeout: 30_000 });
  if (!phone) {
    const side = page.locator('.ib-side').first();
    if (await side.isVisible()) await pane.locator('.ib-co-navtoggle').click();
    await expect(side).toBeHidden();
  }
  return { page, pane };
}

interface Recorded { status: number; type: string; body: string; b64?: boolean }
interface State { label: string; responses: Record<string, Recorded>; events: { type: string; data: string }[]; stored: [string, string][]; cookie: string; answer?: unknown }

/** One state of the chat, as a fresh window reads it: every response, and every event the Inbox pushed. */
async function record(browser: Browser, label: string, act?: (page: Page) => Promise<void>): Promise<State> {
  const page = await open(browser);
  const state: State = { label, responses: {}, events: [], stored: [], cookie: '' };
  await page.addInitScript(() => {
    const seen: { type: string; data: string }[] = [];
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const Own = window.EventSource;
    window.EventSource = class extends Own {
      override addEventListener(type: string, listener: unknown, options?: unknown) {
        super.addEventListener(type, ((event: MessageEvent) => {
          if (typeof event.data === 'string') seen.push({ type, data: event.data });
          (listener as (e: Event) => void)(event);
        }) as EventListener, options as boolean);
      }
      override set onmessage(listener: ((e: MessageEvent) => void) | null) {
        super.onmessage = listener && ((event: MessageEvent) => { seen.push({ type: 'message', data: event.data }); listener(event); });
      }
    };
  });
  const reads: Promise<void>[] = [];
  const listed = new Set<string>();
  page.on('response', (res) => {
    const url = new URL(res.url());
    // Review keeps the list as it first arrived: once the card is on screen the Inbox marks it seen.
    if (label === 'Review' && url.pathname === '/api/inbox/looks') {
      if (listed.has(url.search)) return;
      listed.add(url.search);
    }
    if (res.request().method() !== 'GET' || url.pathname.endsWith('/events') || url.protocol === 'data:' || url.pathname === '/') return;
    if (!url.pathname.startsWith('/api/')) return;
    reads.push(res.body().then((body) => {
      const type = res.headers()['content-type'] ?? 'application/octet-stream';
      const text = /json|text|javascript|svg/.test(type);
      state.responses[`GET ${url.pathname}${url.search}`] = { status: res.status(), type, body: body.toString(text ? 'utf8' : 'base64'), ...(text ? {} : { b64: true }) };
    }).catch(() => {}));
  });
  await page.goto(`${m.url}#thread=${m.chat}`);
  const pane = paneOf(page);
  await expect(fieldOf(pane)).toBeVisible({ timeout: 30_000 });
  const side = page.locator('.ib-side').first();
  if (await side.isVisible()) await pane.locator('.ib-co-navtoggle').click();
  await act?.(page);
  await page.waitForTimeout(2500);
  await Promise.all(reads);
  state.events = await page.evaluate(() => (window as unknown as { __seen: State['events'] }).__seen);
  // What the window remembers about itself (the closed sidebar) lives in the browser, not on the Inbox.
  state.stored = await page.evaluate(() => Object.entries(localStorage) as [string, string][]);
  state.cookie = await page.evaluate(() => document.cookie);
  await page.context().close();
  return state;
}

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), 'build the binary first').toBe(true);
  mkdirSync(out, { recursive: true });
  root = inboxScratch('plannotator-live-proto-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], favicon: 'glass',
  }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_MACHINE_NAME: 'Studio',
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  m = { env, home, fake, base: '', url: '', chat: '', session: '' };
  mkdirSync(join(home, 'harbor'), { recursive: true });
  m.url = cli('--background');
  rememberInboxOf(dataDir);
  m.base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });

  m.fake.configure({ workMs: 200, answer: 'On it.' });
  const page = await open(browser);
  await page.goto(m.url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the work on the harbor app. Tell me here when something needs me.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Harbor desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  const pane = paneOf(page);
  await expect(pane.locator('article.ib-message:not([data-co-first])')).toHaveCount(2, { timeout: 40_000 });
  m.chat = (await pane.getAttribute('data-thread-id'))!;
  const argv = m.fake.starts()[0]!.argv;
  m.session = argv[argv.indexOf('--session-id') + 1]!;
  await page.context().close();
  const say = (body: string, more: Record<string, unknown> = {}) => tell('harbor', { reply_to: m.chat, agent_session: m.session, body, ...more });
  await say('Good morning. I read every thread from the night.\n\n- The usage page names the account it counts\n- The tailnet address stays the same after a restart\n- The chat opens faster on a linked computer\n\nNothing is stuck. Two agents are still running their checks.');
  await say('Three things went in tonight. The review of the chat found one thing: your place jumped when a card folded. That is being fixed now, and the fix is small.', {
    steps: [{ step: 'Usage page names its account', status: 'done' }, { step: 'The chat flips one thing at a time', status: 'doing' }, { step: 'Permission card on a phone', status: 'todo' }],
  });
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  if (m?.base) spawnSync(binary, ['inbox', 'stop'], { env: m.env, cwd: m.home, timeout: 30_000 });
  if (root) removeInboxScratch(root);
});

test('record the box in each state, send the preview, photograph the Review card', async ({ browser }) => {
  test.setTimeout(900_000);
  const states: Record<string, State> = {};
  const order: string[] = [];
  const keep = async (id: string, label: string) => { order.push(id); states[id] = await record(browser, label); };
  // The window keeps the box's words on the Inbox: each state is set up in one window, then read by a fresh one.
  const settle = (page: Page) => page.waitForTimeout(2500);

  // Read once, so no state opens on the new-messages marker.
  const first = await chatIn(browser);
  await settle(first.page);
  await first.page.context().close();
  await keep('empty', 'Empty');

  let at = await chatIn(browser);
  await fieldOf(at.pane).fill('Before you merge it, look at the box on the phone with the keyboard up. The last one covered the line above, and I could not see what you were doing.\n\nAlso keep my place when a card folds, and tell me in one line when both are in. If the pictures differ from what I picked, show me the two side by side first.');
  await settle(at.page);
  await at.page.context().close();
  await keep('long', 'Long text');

  at = await chatIn(browser);
  await fieldOf(at.pane).fill('');
  await settle(at.page);
  await at.page.context().close();
  at = await chatIn(browser);
  const art = await open(browser);
  await art.setViewportSize({ width: 980, height: 430 });
  await art.setContent('<body style="margin:0;background:#1c1f26;color:#e6e6e6;font:15px system-ui"><div style="padding:30px 36px"><b style="font-size:22px">Usage</b><p>Claude · 55% used</p><div style="height:9px;width:55%;border-radius:4px;background:#9fb4e0"></div><p>Codex · 5% used</p><div style="height:9px;width:5%;border-radius:4px;background:#9fb4e0"></div></div></body>');
  const b64 = (await art.screenshot()).toString('base64');
  await art.context().close();
  await fieldOf(at.pane).evaluate((el, b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'usage.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, b64);
  await fieldOf(at.pane).fill('Like this, but with the account name on top.');
  await settle(at.page);
  await at.page.context().close();
  await keep('picture', 'Picture');
  at = await chatIn(browser);
  await at.pane.getByRole('button', { name: /^Remove usage/ }).first().click();
  await fieldOf(at.pane).fill('');
  await settle(at.page);
  await at.page.context().close();
  const asked = await tell('harbor', { reply_to: m.chat, agent_session: m.session, body: ':::question\nShould the usage page name the account on every card?\n\n- [ ] Yes, like this\n- [ ] Only on the first card\n:::' });
  at = await chatIn(browser);
  await at.pane.getByText('Yes, like this', { exact: true }).last().click();
  await settle(at.page);
  await at.page.context().close();
  await keep('answer', 'Answer waiting');
  // Review shows open questions before finished work: withdraw this one so the item is what stands there.
  await tell('harbor', { reply_to: asked, agent_session: m.session, body: 'No need to answer that one.', supersedes: [`${asked}/q-26cba68c@1`] });

  // The preview file of this commit, with its recording in it.
  const built = readFileSync(join(repo, 'apps/inbox/dist-live/live.html'), 'utf8');
  const preview = pack(built, { chat: m.chat, order: ['empty', 'long', 'answer', 'picture'], states });
  expect(preview.length).toBeLessThan(8 * 1024 * 1024);
  const project = join(m.home, 'harbor');
  writeFileSync(join(project, 'input-box.live.html'), preview);
  writeFileSync(join(out, 'input-box.live.html'), preview);
  console.log(`preview: ${(preview.length / 1024 / 1024).toFixed(2)} MB`);

  // As it goes in real life: a card with two drawings, their pick, then the built thing. The pick is what the record holds.
  copyFileSync(join(approvedDir, 'approved-empty.png'), join(project, 'line-above.png'));
  copyFileSync(join(approvedDir, 'approved-long.png'), join(project, 'bubbles.png'));
  const asked2 = await tell('harbor', {
    subject: 'Input box: room to type', agent_session: 'ses-box',
    body: ':::question\nWhich input box?\n\n- [ ] Line above — ![Line above](line-above.png)\n- [ ] Bubbles — ![Bubbles](bubbles.png)\n:::',
  });
  const found = (value: unknown): { key: string; revision: number } | undefined => {
    if (!value || typeof value !== 'object') return;
    const o = value as Record<string, unknown>;
    if (o.prompt === 'Which input box?' && typeof o.key === 'string') return o as unknown as { key: string; revision: number };
    for (const v of Object.values(o)) { const hit = found(v); if (hit) return hit; }
  };
  const question = found(await (await fetch(`${m.base}/api/inbox/threads/${asked2}`)).json())!;
  const picked = await fetch(`${m.base}/api/inbox/messages/${asked2}/reply`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: m.base, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify({ idempotency_key: 'proto-pick', questions: [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: 'single', prompt: 'Which input box?', selected: ['Line above'] } }] }),
  });
  expect(picked.status, await picked.text()).toBeLessThan(300);
  await tell('harbor', {
    reply_to: asked2, agent_session: 'ses-box', look: 'picked', look_name: 'The coordinator chat input box',
    body: 'You picked this input box from drawings. This is it as built now, running live, with one difference: the empty box is three lines tall, not one.',
    attachments: ['input-box.live.html'],
  });
  const look = asked2;
  const by = { host: 'pi', session: m.session };
  for (const call of [{ verb: 'adopt', thread: look, by }, { verb: 'review', op: 'add', threads: [look], why: 'You picked this from pictures; you have not seen it running.', by }]) {
    const res = await fetch(`${m.base}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: m.base, 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify(call) });
    expect(res.status, await res.text()).toBe(200);
  }

  // The card itself, as they would use it: Review with the live box, then what the Inbox shows after Approve.
  const cardOf = (page: Page) => page.locator('article.ib-look');
  // The button is a switch, and a new window may open on Review already; one seen item waits on the wall.
  const enterReview = async (page: Page) => {
    const button = page.locator('button.ib-review-icon').first();
    await button.waitFor();
    await page.waitForTimeout(1500);
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  };
  const toReview = async (page: Page) => {
    await enterReview(page);
    const card = cardOf(page);
    if (!(await card.waitFor({ timeout: 8000 }).then(() => true, () => false))) await page.getByRole('button', { name: 'One at a time' }).click();
  };
  const press = async (card: Locator, group: string, button: string, wait = 3000) => {
    await card.getByRole('group', { name: group }).getByRole('button', { name: button, exact: true }).click();
    await card.page().waitForTimeout(wait);
  };
  const review = await record(browser, 'Review', async (page) => {
    await toReview(page);
    const card = cardOf(page);
    await card.frameLocator('iframe').locator('.ib-pfoot .ib-rbox textarea').first().waitFor({ timeout: 60_000 });
    // Each approved picture is read once, so the link has it.
    await press(card, 'Compare', 'Side by side', 800);
    for (const label of ['Long text', 'Answer waiting', 'Picture', 'Empty']) await press(card, 'State', label, 800);
    await press(card, 'Screen', 'Phone', 800);
    await press(card, 'Screen', 'Computer', 800);
    await press(card, 'Compare', 'Live', 800);
  });
  const at2 = await chatIn(browser);
  await toReview(at2.page);
  const approvedAnswer = at2.page.waitForResponse((r) => r.request().method() === 'POST' && /\/messages\/[^/]+\/look$/.test(new URL(r.url()).pathname));
  await cardOf(at2.page).getByRole('button', { name: 'Approve', exact: true }).click();
  const answer = await (await approvedAnswer).json();
  await settle(at2.page);
  await at2.page.context().close();
  const good = await record(browser, 'Approved', async (page) => { await enterReview(page); await page.waitForTimeout(1500); });
  good.answer = answer;

  // The test agent echoes what it was told: keep only its words.
  for (const state of [...Object.values(states), review, good]) {
    for (const hit of Object.values(state.responses)) if (!hit.b64) hit.body = hit.body.replace(/On it\.: [^"\\]*?\(context \d+\)/g, 'On it.');
    for (const event of state.events) event.data = event.data.replace(/On it\.: [^"\\]*?\(context \d+\)/g, 'On it.');
  }
  // The link builds its frame from its own code: the preview file, and the page served from it, are not needed again.
  for (const state of [review, good]) {
    for (const key of Object.keys(state.responses)) if (/\/api\/inbox\/(pages\/|attachments\/[^/]+\/view)/.test(key)) delete state.responses[key];
  }
  const link = pack(built, { chat: m.chat, order: ['review'], states: { review, good }, inner: { chat: m.chat, order: ['empty', 'long', 'answer', 'picture'], states } });
  writeFileSync(join(out, 'try-the-review-card.html'), link);
  console.log(`link: ${(link.length / 1024 / 1024).toFixed(2)} MB`);

  // The link as a host shows it: one sandboxed frame, no Inbox behind it.
  const host = await open(browser);
  await host.context().route('http://try.invalid/**', (route) => route.fulfill(route.request().url().endsWith('/card.html')
    ? { contentType: 'text/html', body: link }
    : { contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#111"><iframe sandbox="allow-scripts" src="card.html" style="border:0;width:100vw;height:100vh"></iframe></body>' }));
  const problems: string[] = [];
  host.on('console', (line) => line.type() === 'error' && problems.push(line.text().slice(0, 300)));
  host.on('pageerror', (error) => problems.push(error.message.slice(0, 300)));
  await host.goto('http://try.invalid/');
  // The closed sidebar peeks when the pointer rests at the left edge: cross it and leave before each picture.
  const shot = async (name: string) => {
    await host.mouse.move(120, 500);
    await host.mouse.move(900, 500, { steps: 8 });
    await host.waitForTimeout(900);
    await host.screenshot({ path: join(out, `${name}.png`) });
  };
  const card = host.frameLocator('iframe').locator('article.ib-look');
  const inner = card.frameLocator('iframe').locator('.ib-pfoot .ib-rbox textarea').first();
  try {
    await inner.waitFor({ timeout: 60_000 });
    await host.waitForTimeout(3000);
    await shot('try-1-card');
    await inner.fill('I can type in the real box.');
    const lit = async (group: string, button: string) => {
      await card.getByRole('group', { name: group }).getByRole('button', { name: button, exact: true }).click();
      await host.waitForTimeout(4000);
    };
    await lit('State', 'Answer waiting');
    await lit('Compare', 'Side by side');
    await shot('try-2-beside');
    await lit('Compare', 'Live');
    await lit('Screen', 'Phone');
    await shot('try-3-phone');
    await lit('Screen', 'Computer');
    await card.getByRole('button', { name: 'Approve', exact: true }).click();
    await host.waitForTimeout(4000);
    await shot('try-4-approved');
  } finally {
    await shot('try-last');
    console.log('problems:', JSON.stringify([...new Set(problems)].slice(0, 12)));
  }
  expect(preview.length).toBeGreaterThan(0);
});
