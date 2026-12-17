/**
 * The coordinator's asks linked to its threads (the person, 2026-12-14, option C; docs/agent-guides/inbox-coordinator.md,
 * "Asks"): in the Threads panel a worker counts the person's asks on it, an ask carries no agent (the person, 2026-12-16), and the
 * row under the pointer changes alone (the person, 2026-12-15: "the whole hover interaction needs to go"). The links are
 * written by the coordinator's `ask --thread`, through the Inbox's own coordinator route. ASKS_LINKED_SHOTS=<dir> writes
 * pictures. Made-up projects and people only. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.ASKS_LINKED_SHOTS ? resolve(process.env.ASKS_LINKED_SHOTS) : null;

test.afterAll(async () => removeInboxScratch());

test('asks and threads linked: counts on the workers, no agent on an ask, and the row under the mouse changes alone', async ({ browser }) => {
  test.setTimeout(180_000);
  const root = inboxScratch('plannotator-asks-linked-');
  const dataDir = join(root, 'data');
  mkdirSync(join(root, 'home'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const project = join(home, 'code', 'harbor');
  mkdirSync(project, { recursive: true });
  const say = async (host: string, session: string, subject: string) => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: project, agent_host: host, agent_session: session, subject, body: `${subject}: on it.`, steps: [{ step: 'Check layout', status: 'done' }, { step: 'Verify', status: 'doing' }] } } }) });
    const text = await res.text();
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
  };
  const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
  const window = (path: string, body: Record<string, unknown>) => fetch(`${base}${path}`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
  const coordinatorCall = async (body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: 'ses-chat' }, ...body }) });
    expect(res.status, await res.clone().text()).toBe(200);
    return res.json();
  };

  const chat = await say('claude-code', 'ses-chat', 'Release desk');
  const reply = await say('claude-code', 'ses-reply', 'Coordinator chat: reply box, Tot picker and phone layout');
  const panel = await say('claude-code', 'ses-panel', 'Threads panel: draggable sidebar');
  const audit = await say('codex', 'ses-audit', 'Main Inbox visual audit');
  expect((await window('/api/inbox/coordinators', { thread_id: chat.thread_id, name: 'Release desk' })).status).toBe(200);
  for (const t of [reply, panel, audit]) await coordinatorCall({ verb: 'adopt', thread: t.thread_id });
  // The person's requests in the chat, then the coordinator's records of them.
  const words = ['Use the threads’ reply box in the chat, and let me pick the Tot.', 'Make the Threads panel draggable.', 'How do I change the coordinator’s icon?'];
  for (const [i, w] of words.entries()) expect((await window(`/api/inbox/messages/${chat.message_id}/reply`, { idempotency_key: `ask-${i}`, words: w })).status).toBe(200);
  const thread = (await (await fetch(`${base}/api/inbox/threads/${chat.thread_id}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as { thread: { messages: { id: string; author: { kind: string }; body: string }[] } };
  const from = (start: string) => thread.thread.messages.find((m) => m.author.kind === 'person' && m.body.startsWith(start))!.id;
  await coordinatorCall({ verb: 'ask', key: 'reply-box', from: from('Use the'), name: 'Chat uses the threads’ reply box', state: 'in-progress', threads: [reply.thread_id] });
  await coordinatorCall({ verb: 'ask', key: 'tot', from: from('Use the'), name: 'Choose the coordinator’s Tot', state: 'in-progress', threads: [reply.thread_id] });
  await coordinatorCall({ verb: 'ask', key: 'drag', from: from('Make the'), name: 'Threads panel draggable', state: 'in-progress' });
  // Linked after the work started: the link alone, the state kept.
  expect(await coordinatorCall({ verb: 'ask', key: 'drag', threads: [panel.thread_id] })).toMatchObject({ json: { state: 'in-progress', threads: [{ id: panel.thread_id, name: 'Threads panel: draggable sidebar' }] } });
  await coordinatorCall({ verb: 'ask', key: 'icon', from: from('How do I'), name: 'Changing the coordinator icon', state: 'complete' });

  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}#thread=${chat.thread_id}`);
  const list = page.locator('[data-coordinator-list]').first();
  const row = (id: string) => list.locator(`[data-co-row="${id}"]`);
  const ask = (key: string) => list.locator(`[data-co-ask="${key}"]`);
  /** Every row's look, by its id or key. */
  const looks = () => list.locator('[data-co-row], [data-co-ask]').evaluateAll((all) => Object.fromEntries(all.map((el) => {
    const { backgroundColor, opacity, color } = getComputedStyle(el);
    const count = el.querySelector('.ib-co-askn');
    return [el.getAttribute('data-co-row') ?? el.getAttribute('data-co-ask')!, [backgroundColor, opacity, color, count && getComputedStyle(count).color].join(' ')];
  })));
  const shoot = async (on: Page, name: string) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await on.locator('.ib-co-dock').first().screenshot({ path: join(shots, `${name}.png`) });
  };
  await expect(row(audit.thread_id)).toBeVisible({ timeout: 30_000 });
  await expect(row(reply.thread_id).locator('.ib-co-askn')).toHaveText('2');
  await expect(row(panel.thread_id).locator('.ib-co-askn')).toHaveText('1');
  await expect(row(audit.thread_id).locator('.ib-co-askn')).toHaveCount(0);
  for (const key of ['tot', 'icon']) await expect(ask(key).locator('.ib-co-agent')).toHaveCount(0);
  await page.mouse.move(1, 1);
  await shoot(page, 'desktop-1-rest');

  // Pointing at a row changes its own background and no other row, and the page writes nothing for a worker's: it is CSS.
  const rest = await looks();
  await list.evaluate((el) => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    new MutationObserver((all) => seen.push(...all.map((m) => `${m.type} ${m.attributeName} ${(m.target as Element).className}`))).observe(el, { subtree: true, childList: true, attributes: true });
  });
  for (const [id, el] of [[reply.thread_id, row(reply.thread_id)], [panel.thread_id, row(panel.thread_id)], ['drag', ask('drag')], ['icon', ask('icon')]] as const) {
    // At its name: a row's quick links sit right after the words.
    await el.hover({ position: { x: 40, y: 16 } });
    await expect.poll(async () => (await looks())[id]).not.toBe(rest[id]);
    const now = await looks();
    expect({ ...now, [id]: rest[id] }).toEqual(rest);
    if (id === panel.thread_id) expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
    if (id === reply.thread_id) await shoot(page, 'desktop-2-worker-hovered');
    if (id === 'drag') await shoot(page, 'desktop-3-ask-hovered');
  }
  // Off the list, then out of the window: nothing stays lit, and the goal's tip is gone.
  await page.mouse.move(1, 1);
  await expect.poll(looks).toEqual(rest);
  await ask('tot').hover({ position: { x: 40, y: 16 } });
  await expect(page.locator('[data-co-asktip]')).toBeVisible();
  await page.mouse.move(-20, -20);
  await expect.poll(looks).toEqual(rest);
  await expect(page.locator('[data-co-asktip]')).toHaveCount(0);
  // Keyboard focus draws its ring and lights nothing.
  await row(reply.thread_id).focus();
  expect(await looks()).toEqual(rest);
  await ask('drag').focus();
  expect(await looks()).toEqual(rest);

  // On a phone, a tap on a worker opens its details and lights none of its asks.
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const phone = await phoneCtx.newPage();
  phone.on('pageerror', (error) => errors.push(`phone: ${error.message}`));
  await phone.goto(`${url}#thread=${chat.thread_id}`);
  await phone.locator('[data-co-phone-toggle]').first().tap();
  const phoneList = phone.locator('[data-coordinator-list]').first();
  await expect(phoneList.locator(`[data-co-row="${reply.thread_id}"]`)).toBeVisible({ timeout: 30_000 });
  // A long title and its goal count must leave the same two columns as a short title.
  await expect(phoneList.locator(`[data-co-row="${reply.thread_id}"] .ib-co-askn`)).toHaveText('2');
  for (const width of [320, 390]) {
    await phone.setViewportSize({ width, height: 844 });
    const columns = await phoneList.locator('[data-co-row]').evaluateAll(rows => rows.map(row =>
      ['.ib-co-agent', '.ib-co-steps'].map(sel => Math.round(row.querySelector(sel)!.getBoundingClientRect().left))));
    expect(columns).toHaveLength(3);
    for (const pair of columns) expect(pair).toEqual(columns[0]!);
  }
  await phoneList.locator(`[data-co-row="${reply.thread_id}"]`).tap();
  await expect(phoneList.locator(`[data-co-row="${reply.thread_id}"]`)).toHaveAttribute('aria-expanded', 'true');
  expect(new Set(await phoneList.locator('[data-co-ask]').evaluateAll((all) => all.map((el) => `${getComputedStyle(el).backgroundColor} ${getComputedStyle(el).opacity}`))).size).toBe(1);
  if (shots) await phone.screenshot({ path: join(shots, 'phone-1-worker-tapped.png') });
  await phoneCtx.close();
  expect(errors).toEqual([]);
  await desk.close();
});
