/**
 * Reply and the routine's line hold their place, to the pixel, on every frame while the agent starts to work, moves on,
 * a checklist comes and goes, and it ends; the foot never says it works and has no Stop. A real browser: only layout
 * can fail this. linked-computers.ts's temp Inbox, a stand-in Claude Code; the person's Inbox is never touched.
 */
import { expect, test, type Page } from './inbox-test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base, computer, read, stopComputers } from './linked-computers';
import { E2E_GROUP_TIP_SEEN } from './inbox-scratch';
import { expectWorking } from './working-thread';

const PARTS = { reply: '[data-reply-button]', routine: '[data-scheduled-foot]' };
type Places = Record<keyof typeof PARTS, string[]>;

/** Every place each part is drawn at, frame by frame, until read. */
const watch = (page: Page) => page.evaluate((parts) => {
  const seen: Record<string, string[]> = { reply: [], routine: [] };
  (window as unknown as { places: typeof seen }).places = seen;
  const frame = () => {
    for (const [name, selector] of Object.entries(parts)) {
      const r = document.querySelector(`section.ib-pane .ib-pfoot ${selector}`)?.getBoundingClientRect();
      const at = r && r.width > 0 ? `${r.x},${r.y}` : null;
      if (at && !seen[name]!.includes(at)) seen[name]!.push(at);
    }
    requestAnimationFrame(frame);
  };
  frame();
}, PARTS);
const places = (page: Page) => page.evaluate(() => (window as unknown as { places: Places }).places);

test.afterAll(stopComputers);

test('Reply and the routine’s line stay put as work starts, a checklist comes and goes, and work ends', async ({ browser }) => {
  test.setTimeout(180_000);
  const c = await computer('Studio', { project: 'harbor', subject: 'Berth lights', body: 'They turn on at dusk again.' }, ({ dataDir }) => {
    const file = join(dataDir, 'config.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), inboxLaunch: { enabled: true, fullPermissions: false }, inboxScheduledThreads: true, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  });
  const post = async (path: string, body: object) => {
    const { serverSession } = await read<{ serverSession: string }>(c, '/api/inbox/health');
    const res = await fetch(base(c) + path, { method: 'POST', headers: { Origin: base(c), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
    expect(res.ok, await res.clone().text()).toBe(true);
    return res.json();
  };
  const { token } = JSON.parse(readFileSync(join(c.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string };
  const act = (session: string, ...events: object[]) => fetch(`${base(c)}/api/inbox/bridge/event`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ session, host: 'claude-code', type: 'steps', events }) });
  const tool = (id: string, name: string, input: object) => ({ kind: 'tool', id, name, input });
  const routine = async (id: string) => (await read<{ scheduled: { id: string; state: string; thread_id: string | null }[] }>(c, '/api/inbox/scheduled')).scheduled.find((r) => r.id === id)!;

  c.fake.configure({ hold: false, workMs: 200, body: 'Two shipments have no invoice.' });
  const { scheduled } = await post('/api/inbox/scheduled', { name: 'Nightly ledger check', prompt: 'Check the ledger.', schedule: { cron: '0 19 * * *', tz: 'UTC' }, folder: { scratch: true }, agent: 'claude-code', attachments: [], enabled: true });
  await post(`/api/inbox/scheduled/${scheduled.id}/run`, {});
  await expect.poll(async () => { const r = await routine(scheduled.id); return !!r.thread_id && r.state !== 'running'; }, { timeout: 40_000 }).toBe(true);
  const thread = (await routine(scheduled.id)).thread_id!;
  const session = c.fake.agents().at(-1)!.sessionId;
  // The person's reply is the last message in both windows, so the foot offers the same buttons before and after.
  c.fake.configure({ hold: true });

  const windows = await Promise.all([{ width: 1440, height: 900 }, { width: 390, height: 844 }].map(async (viewport) => {
    const page = await (await browser.newContext({ viewport, hasTouch: viewport.width < 700 })).newPage();
    await page.goto(`${c.url}#thread=${thread}`);
    await expect(page.locator(`section.ib-pane ${PARTS.routine}`)).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1_000);
    await watch(page);
    return page;
  }));
  await post(`/api/inbox/messages/${thread}/reply`, { idempotency_key: 'older', words: 'Which one is older?' });
  for (const page of windows) await expectWorking(page);
  await act(session, { kind: 'turn_start' }, tool('a', 'Read', { file_path: '/w/fees.csv' }));
  await act(session, { kind: 'tool_end', id: 'a' }, tool('b', 'Bash', { command: 'bun test' }));
  const steps = async (...status: string[]) => {
    const list = ['Match the fees', 'Write to accounts'].map((step, i) => ({ step, status: status[i] }));
    await fetch(`${base(c)}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'steps', arguments: { thread_id: thread, agent_session: session, agent_host: 'claude-code', steps: list } } }) });
  };
  const checklist = (page: Page) => page.locator('section.ib-pane .ib-footrow [data-steps-button]');
  await steps('doing', 'todo');
  for (const page of windows) await expect(checklist(page)).toContainText('Match the fees', { timeout: 20_000 });
  await steps('done', 'done');
  for (const page of windows) await expect(checklist(page)).toHaveCount(0, { timeout: 20_000 });
  for (const page of windows) await expectWorking(page);
  c.fake.configure({ hold: false });
  for (const page of windows) {
    await expect(page.locator('section.ib-pane [data-run="working"]')).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(500);
  }

  for (const [i, page] of windows.entries()) {
    const seen = await places(page);
    console.log(i ? 'phone' : 'computer', JSON.stringify(seen));
    for (const [part, at] of Object.entries(seen)) expect.soft(at, `${i ? 'phone' : 'computer'}: ${part}`).toHaveLength(1);
  }
});

test('the reply box leaves the last words in view at the end of a thread, and moves nobody who reads further up', async ({ browser }) => {
  const c = await computer('Pier', { project: 'harbor', subject: 'Winter timetable', body: Array(40).fill('Both evening sailings move by ten minutes.').join('\n\n') });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const body = page.locator('section.ib-pane .ib-pbody');
  const open = async (top: number) => {
    await page.goto('about:blank');
    await page.goto(c.url);
    await page.locator('.ib-row').first().click();
    await expect(page.locator('[data-message-article]').last()).toBeVisible();
    await page.waitForTimeout(800);
    await body.evaluate((el, y) => { el.scrollTop = y; }, top);
    await page.waitForTimeout(200);
    const was = await body.evaluate((el) => el.scrollTop);
    expect(was).toBeGreaterThan(0);
    await page.locator(PARTS.reply).first().click();
    await expect(page.locator('.ib-rbox textarea')).toBeFocused();
    await page.waitForTimeout(400);
    return was;
  };
  const was = await open(200);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(was);
  await open(99_999);
  const under = () => page.evaluate(() => [...document.querySelectorAll('[data-message-article]')].at(-1)!.getBoundingClientRect().bottom - document.querySelector('section.ib-pane .ib-pfoot')!.getBoundingClientRect().top);
  expect(await under()).toBeLessThanOrEqual(0);
  await page.locator('.ib-rbox textarea').fill(Array(8).fill('a line').join('\n'));
  await expect.poll(under).toBeLessThanOrEqual(0);
  // Lines faster than the thread's own scrolls are told.
  const field = page.locator('.ib-rbox textarea');
  const burst = async () => {
    await field.focus();
    await Promise.all(Array.from({ length: 10 }, () => page.keyboard.press('Shift+Enter')));
    await page.waitForTimeout(500);
  };
  await field.fill('');
  await page.waitForTimeout(500);
  await burst();
  expect(await under(), 'after a burst of new lines').toBeLessThanOrEqual(0);
  // A thread that fits has never scrolled.
  await field.fill('');
  await page.setViewportSize({ width: 1440, height: 2600 });
  await page.reload();
  await page.locator(PARTS.reply).first().click();
  await expect(field).toBeFocused();
  await page.waitForTimeout(800);
  await page.setViewportSize({ width: 1440, height: 2600 + Math.ceil(await under()) + 40 });
  await page.waitForTimeout(400);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
  await burst();
  expect(await under(), 'a thread that fitted').toBeLessThanOrEqual(0);
});
