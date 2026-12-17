/**
 * A placed subagent's line (parts/SubagentLine.tsx) comes above Reply as a line of its own: Reply and the checklist
 * beside it never move, from the first frame, while it comes, changes its action and goes, on a computer and a phone.
 * Its dot and words start where Reply's icon and word do, in the checklist's size and weight.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

test.afterAll(async () => removeInboxScratch());

const FOOT = ['section.ib-pane [data-reply-button]', 'section.ib-pane .ib-pfoot [data-steps-button]'];

/** Every frame from now on, where Reply and the checklist stand; a frame where either differs from the first is kept. */
async function watchFoot(page: Page) {
  await page.evaluate((selectors) => {
    const at = () => selectors.map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? `${r.x},${r.y},${r.width},${r.height}` : 'gone'; }).join(' | ');
    const first = at();
    const moved: string[] = [];
    (window as unknown as { footMoves: () => { first: string; moved: string[] } }).footMoves = () => ({ first, moved });
    const frame = () => { const now = at(); if (now !== first && moved.length < 20) moved.push(now); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  }, FOOT);
}
const footMoves = (page: Page) => page.evaluate(() => (window as unknown as { footMoves: () => { first: string; moved: string[] } }).footMoves());

test('a subagent’s line comes, changes and goes above Reply without moving Reply or the checklist', async ({ browser }) => {
  test.setTimeout(120_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-sub-foot-');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { subagents: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_TEST_SANDBOX: '1', PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const harbor = join(home, 'harbor');
  mkdirSync(harbor, { recursive: true });
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port, token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  const send = async (args: Record<string, unknown>) => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor, agent_host: 'claude-code', agent_session: 'ses-orch', ...args } } }) });
    return /"thread_id\\?":\\?"(msg_[0-9A-Z]{26})/.exec(await res.text())![1]!;
  };
  const bridge = (path: string, body: object) => fetch(`${base}/api/inbox/bridge/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ session: 'ses-orch', host: 'claude-code', ...body }) }).then((res) => res.json());
  // The session stays connected, as a running Claude Code session's plugin polls.
  const poll = () => bridge('poll', { waitMs: 0, project_path: harbor, started_at: Date.now(), busy: true }).catch(() => null);
  await poll();
  const alive = setInterval(() => void poll(), 4_000);
  const steps = [{ step: 'Read the berth model', status: 'done' }, { step: 'Change BerthMenu to allow two ships', status: 'doing' }, { step: 'Run the berth tests', status: 'todo' }];
  const desk = await send({ thread: 'Harbor berths: let two ships dock at the same time', body: 'Here is the plan.', steps });
  const phone = await send({ thread: 'Harbor tides: import the new tide tables', body: 'Here is the plan.', steps });
  const crew: { id: string; name: string; type: string; state: string; threads: string[] }[] = [];
  const act = (id: string, n: number, name: string, input: object) => ({ id, events: [{ kind: 'tool', id: `t-${id}-${n}`, name, input }] });

  async function round(browser: Browser, thread: string, id: string, options: Parameters<Browser['newContext']>[0]) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    await page.goto(`${url}#thread=${thread}`);
    const line = page.locator('section.ib-pane .ib-sub-line');
    await expect(page.locator(FOOT[1]!)).toBeVisible();
    await expect(page.locator(FOOT[0]!)).toBeVisible();
    await page.waitForTimeout(800);
    await watchFoot(page);
    crew.push({ id, name: 'Change BerthMenu to allow two ships', type: 'general-purpose', state: 'working', threads: [thread] });
    await bridge('event', { type: 'subagents', agents: crew, steps: [act(id, 1, 'Read', { file_path: '/w/harbor/src/BerthMenu.tsx' })] });
    await expect(line).toContainText('A subagent is on this');
    await expect(line).toContainText('BerthMenu.tsx');
    // The checklist is not drawn in the line's row: one checklist, beside Reply.
    await expect(page.locator('section.ib-pane [data-steps-button]')).toHaveCount(1);
    await bridge('event', { type: 'subagents', steps: [act(id, 2, 'Bash', { command: 'bun test berths' })] });
    await expect(line).toContainText('Running the tests');
    const look = await page.evaluate(() => {
      const box = (el: Element | null | undefined) => el?.getBoundingClientRect();
      const reply = document.querySelector('section.ib-pane [data-reply-button]')!;
      const words = document.createRange();
      const text = [...reply.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
      if (text) words.selectNodeContents(text);
      const on = document.querySelector('section.ib-pane .ib-sub-on')!;
      const steps = document.querySelector('section.ib-pane .ib-pfoot [data-steps-button]')!;
      return {
        icon: box(reply.querySelector('svg'))?.left, word: text ? words.getBoundingClientRect().left : null,
        dot: box(document.querySelector('section.ib-pane .ib-sub-line .ib-work-dot'))?.left, on: box(on)?.left,
        size: [getComputedStyle(on).fontSize, getComputedStyle(steps).fontSize], weight: [getComputedStyle(on).fontWeight, getComputedStyle(steps).fontWeight],
      };
    });
    console.log(`line ${options?.isMobile ? 'phone' : 'computer'}: ${JSON.stringify(look)}`);
    if (look.word != null) {
      expect(Math.abs(look.dot! - look.icon!)).toBeLessThanOrEqual(1);
      expect(Math.abs(look.on! - look.word)).toBeLessThanOrEqual(1);
    }
    expect(look.size[0]).toBe(look.size[1]);
    expect(look.weight[0]).toBe(look.weight[1]);
    crew.find((one) => one.id === id)!.state = 'done';
    await bridge('event', { type: 'subagents', agents: crew, steps: [{ id, events: [{ kind: 'turn_end' }] }] });
    await expect(line).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await footMoves(page)).toEqual({ first: expect.not.stringContaining('gone'), moved: [] });
    await context.close();
  }

  await round(browser, desk, 'h1', { viewport: { width: 1900, height: 1000 } });
  await round(browser, phone, 'h2', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  clearInterval(alive);
});
