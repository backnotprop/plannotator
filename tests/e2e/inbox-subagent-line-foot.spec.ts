/**
 * A placed subagent's work (parts/SubagentWords.tsx) shows in the foot's own words: after the checklist's step beside
 * Reply, quieter, or alone where the checklist would stand. No line of its own, no dot, no count, no clock, and no row in
 * the conversation, started or finished. Opened, it says it is a subagent, and its name once. Reply and the checklist
 * never move, from the first frame, while it comes, changes its action and goes, on a computer and a phone.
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
/** A row of their own in the conversation ("Started 1 subagent", "1 subagent finished"): never, in any frame. */
const ROW = 'section.ib-pane :is(.ib-sub-marker, .ib-sub-receipt)';

/** Every frame from now on, where Reply and the checklist stand (the checklist's start; its words may grow); a frame where either differs from the first is kept, and whether a row of theirs ever showed. */
async function watchFoot(page: Page) {
  await page.evaluate(([selectors, row]) => {
    const at = () => selectors.map((s, i) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? `${r.x},${r.y},${i ? '' : r.width},${r.height}` : 'gone'; }).join(' | ');
    const first = at();
    const moved: string[] = [];
    let rowShown = false;
    (window as unknown as { footMoves: () => { first: string; moved: string[]; rowShown: boolean } }).footMoves = () => ({ first, moved, rowShown });
    const frame = () => { const now = at(); if (now !== first && moved.length < 20) moved.push(now); rowShown ||= !!document.querySelector(row); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  }, [FOOT, ROW] as const);
}
const footMoves = (page: Page) => page.evaluate(() => (window as unknown as { footMoves: () => { first: string; moved: string[]; rowShown: boolean } }).footMoves());

test('a subagent’s work shows in the checklist beside Reply, or in its place, and nothing moves', async ({ browser }) => {
  test.setTimeout(150_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-sub-foot-');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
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
  const bare = await send({ thread: 'Harbor pilots: show the next three slots', body: 'Looking into it.' });
  const crew: { id: string; name: string; type: string; state: string; threads: string[] }[] = [];
  const act = (id: string, n: number, name: string, input: object) => ({ id, events: [{ kind: 'tool', id: `t-${id}-${n}`, name, input }] });

  async function round(browser: Browser, thread: string, id: string, options: Parameters<Browser['newContext']>[0], checklist = true) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    await page.goto(`${url}#thread=${thread}`);
    const foot = page.locator('section.ib-pane .ib-pfoot');
    const words = foot.locator(checklist ? '[data-steps-button] .ib-st-also' : '[data-sub-words] .ib-st-also');
    if (checklist) await expect(page.locator(FOOT[1]!)).toBeVisible();
    await expect(page.locator(FOOT[0]!)).toBeVisible();
    await page.waitForTimeout(800);
    await watchFoot(page);
    crew.push({ id, name: 'Change BerthMenu to allow two ships', type: 'general-purpose', state: 'working', threads: [thread] });
    await bridge('event', { type: 'subagents', agents: crew, steps: [act(id, 1, 'Read', { file_path: '/w/harbor/src/BerthMenu.tsx' })] });
    await expect(words).toContainText('BerthMenu.tsx');
    // Part of what is there: one checklist, no line, dot, count or clock of its own.
    await expect(foot.locator('[data-steps-button]')).toHaveCount(checklist ? 1 : 0);
    await expect(foot.locator('.ib-work-dot, .ib-sub-sum, [data-work-strip]')).toHaveCount(0);
    expect(await foot.innerText()).not.toMatch(/subagent|\d+ s\b/i);
    if (checklist) {
      // The step is read first; the action after it, quieter.
      const [step, doing] = await Promise.all([foot.locator('.ib-st-name').boundingBox(), words.boundingBox()]);
      expect(doing!.x).toBeGreaterThan(step!.x + step!.width - 1);
    }
    if (checklist && !options?.isMobile) {
      // Squeezed 2 px at a time, the words show after the step's whole name with a few letters and their "·", or leave
      // the line whole: never a sliver, and never at the cost of the name.
      const slivers = await page.evaluate(() => {
        const line = document.querySelector<HTMLElement>('section.ib-pane .ib-pfoot [data-steps-button]')!;
        const [also, words, name] = [line.querySelector('.ib-st-also')!, line.querySelector('.ib-st-words')!, line.querySelector('.ib-st-name')!];
        const text = document.createRange();
        text.selectNodeContents(name);
        const bad: string[] = [];
        for (let w = Math.ceil(line.getBoundingClientRect().width); w > 80; w -= 2) {
          line.style.maxWidth = `${w}px`;
          const [a, t] = [also.getBoundingClientRect(), words.getBoundingClientRect()];
          if (a.top < t.bottom - 1 && a.width > 0.5 && (a.width < 40 || text.getBoundingClientRect().width > name.getBoundingClientRect().width + 1)) bad.push(`${w}: ${Math.round(a.width)}`);
        }
        line.style.maxWidth = '';
        return bad;
      });
      expect(slivers).toEqual([]);
    }
    await bridge('event', { type: 'subagents', steps: [act(id, 2, 'Bash', { command: 'bun test berths' })] });
    await expect(words).toContainText('Running the tests');
    // A press opens what exists: the checklist first, then who works on it.
    await (checklist ? page.locator(FOOT[1]!) : foot.locator('[data-sub-words] button')).click();
    const panel = page.locator(checklist ? '[data-steps-panel]' : '.ib-sub.ib-rsl-pop');
    await expect(panel).toContainText('Change BerthMenu to allow two ships');
    if (checklist) await expect(panel.locator('.ib-stp-subs')).toContainText('Subagents');
    // Open on the newest: it says plainly it is a subagent, how long it works, and its name, what it was asked, once.
    const entry = panel.locator(`[data-subagent="${id}"]`);
    await expect(entry.locator('.ib-sub-now')).toHaveText(/^Subagent · working for \d+ s\b/);
    await expect(entry.getByText('Change BerthMenu to allow two ships', { exact: true })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    crew.find((one) => one.id === id)!.state = 'done';
    await bridge('event', { type: 'subagents', agents: crew, steps: [{ id, events: [{ kind: 'turn_end' }] }] });
    // When the last one ends the words go, and nothing stays behind in the foot.
    await expect(foot.locator('.ib-st-also')).toHaveCount(0);
    expect(await foot.innerText()).not.toMatch(/subagent/i);
    await page.waitForTimeout(500);
    await expect(page.locator(ROW)).toHaveCount(0);
    expect(await footMoves(page)).toEqual({ first: checklist ? expect.not.stringContaining('gone') : expect.stringMatching(/^[^g]+ \| gone$/), moved: [], rowShown: false });
    await context.close();
  }

  await round(browser, desk, 'h1', { viewport: { width: 1900, height: 1000 } });
  await round(browser, bare, 'h3', { viewport: { width: 1900, height: 1000 } }, false);
  await round(browser, phone, 'h2', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  clearInterval(alive);
});
