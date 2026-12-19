/**
 * The work log in a coordinator's chat (WorkLog.tsx; inbox-coordinator.md, "The work log"): three quiet lines where the
 * answer will go while it works, one "Worked for" line above the answer once it ends, the turn's stretches and a
 * command's output when opened. Kept by the Inbox: a reload and a restart show the same log. Breaks it on purpose: 60
 * steps (its first ones kept) and 3,000 lines of output (opened at its newest end).
 * WORKLOG_SHOTS=<dir> also writes pictures and the measures.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.WORKLOG_SHOTS ? resolve(process.env.WORKLOG_SHOTS) : null;
const look = { theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] };

const tool = (id: string, toolName: string, args: Record<string, unknown>, waitMs: number) => ({ waitMs, event: { type: 'tool_execution_start', toolCallId: id, toolName, args } });
const done = (id: string, waitMs: number, out = '') => ({ waitMs, event: { type: 'tool_execution_end', toolCallId: id, result: { content: out ? [{ type: 'text', text: out }] : [] }, isError: false } });
const think = (delta: string, waitMs: number) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } } });
const say = (delta: string, waitMs: number) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } } });
const todos = (doing: number) => ['Start agents on signing and the download page', 'Write the 2.4 changelog entry', 'Check the changelog', 'Cut the tag once signing lands']
  .map((content, i) => ({ content, status: i < doing ? 'completed' : i === doing ? 'in_progress' : 'pending' }));
const OUTPUT = Array.from({ length: 3000 }, (_, i) => `✓ entry ${i + 1} links resolve`).join('\n') + '\nchangelog ok in 412 ms';

const STEPS = [
  tool('p0', 'todo_write', { todos: todos(1) }, 150), done('p0', 100),
  think('**Splitting the work.** Signing and the download page do not touch each other, so two agents. ', 400),
  ...Array.from({ length: 56 }, (_, i) => [tool(`r${i}`, 'read', { path: `site/notes/f${i + 1}.md` }, 40), done(`r${i}`, 40)]).flat(),
  tool('p1', 'todo_write', { todos: todos(3) }, 150), done('p1', 100),
  tool('c', 'bash', { command: 'bun run changelog:check' }, 600), done('c', 1600, OUTPUT),
  think('**Waiting on signing.** ', 600),
  tool('w', 'bash', { command: 'sleep 1' }, 400),
  { gate: 'end' },
  done('w', 200),
  say('Two agents are on it, and the 2.4 changelog entry passes the check.', 300),
];
const ANSWER = 'Signing is with its agent; I cut the tag once it lands.';

test.afterAll(async () => removeInboxScratch());

/** Every frame for `ms`: where the live log's top is, and how often each of its lines changed. */
const watchLive = (page: Page, ms: number) =>
  page.evaluate(async (ms) => {
    const live = () => document.querySelector<HTMLElement>('[data-work-log="live"]');
    const tops: number[] = [];
    const lines: string[][] = [];
    const end = performance.now() + ms;
    while (performance.now() < end) {
      await new Promise((r) => requestAnimationFrame(r));
      const el = live();
      if (!el) continue;
      tops.push(Math.round(el.getBoundingClientRect().top));
      lines.push([...el.querySelectorAll('.ib-wl-line')].map((l) => l.textContent ?? ''));
    }
    const changes = (i: number) => lines.filter((l, n) => n > 0 && l[i] !== lines[n - 1]![i]).length;
    return { frames: tops.length, topMoves: tops.filter((v, i) => i > 0 && Math.abs(v - tops[i - 1]!) > 1).length, most: Math.max(0, ...lines.map((l) => l.length)), checklist: changes(0), newest: changes(2) };
  }, ms);

test('a coordinator turn: quiet lines while it works, one line above the answer, kept through a reload and a restart', async ({ browser }) => {
  test.setTimeout(300_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-work-log-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  fake.configure({ steps: STEPS, hold: true, answer: ANSWER });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...look, experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const inbox = (args: string[]) => {
    const ran = spawnSync(binary, args, { env, encoding: 'utf8', timeout: 60_000 });
    expect(ran.status, ran.stderr).toBe(0);
    return ran.stdout.trim();
  };
  const url = inbox(['inbox', '--background']);
  rememberInboxOf(dataDir);
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'harbor is ready.', project_path: harbor, agent_session: 'ses-seed', agent_host: 'pi' } } }),
  });

  const size = { width: 1900, height: 1100 };
  const desk = await browser.newContext({ viewport: size, deviceScaleFactor: shots ? 2 : 1, colorScheme: 'dark' });
  const host = new URL(url).hostname;
  await desk.addCookies([['plannotator-theme', 'dark'], ['plannotator-color-theme', 'plannotator'], ['plannotator-inbox-text-size', '14']].map(([name, value]) => ({ name: name!, value: value!, domain: host, path: '/' })));
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release. Signing and the download page are the open parts. Keep me posted here.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await page.mouse.move(1500, 900);

  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  const live = pane.locator('[data-work-log="live"]');
  await expect(live).toBeVisible({ timeout: 30_000 });
  await expect(live).toContainText(/Working for \d+ s/);
  // It stands for the line above the box.
  await expect(pane.locator('[data-work-strip] [data-run-steps-reel]')).toHaveCount(0);
  await expect(live.locator('.ib-wl-line').first()).toContainText('1 of 4 · Write the 2.4 changelog entry');
  const working = await watchLive(page, 6000);
  if (shots) await page.screenshot({ path: join(shots, '1-mid-turn.png') });
  expect(working.most).toBeLessThanOrEqual(3);
  expect(working.topMoves).toBeLessThanOrEqual(2);
  expect(working.checklist).toBeLessThanOrEqual(2);

  fake.configure({ steps: STEPS, hold: false, open: ['end'], answer: ANSWER });
  const answer = pane.getByText(ANSWER, { exact: false });
  await expect(answer).toBeVisible({ timeout: 60_000 });
  const over = pane.locator('[data-work-log="over"]');
  await expect(over).toHaveCount(1);
  await expect(live).toHaveCount(0);
  await expect(over).toHaveText(/^Worked for \d+ s$/);
  // Above the answer, folded.
  expect((await over.boundingBox())!.y).toBeLessThan((await answer.boundingBox())!.y);
  await expect(over.locator('.ib-wl-body')).toHaveCount(0);
  if (shots) await page.screenshot({ path: join(shots, '2-finished.png') });

  /** Opened, the log has the checklist, its first steps (none cut) and the check's output from its newest end. */
  const opensWhole = async (picture?: string) => {
    const log = pane.locator('[data-work-log="over"]');
    await log.locator('.ib-wl-head').click();
    await expect(log.locator('.ib-wl-body')).toBeVisible();
    await expect(log.locator('[data-wl-row="group"]').first()).toContainText('3 of 4 · Cut the tag once signing lands');
    await expect(log.locator('.ib-wl-earlier')).toHaveCount(0);
    const reads = log.locator('[data-wl-row="group"]').filter({ hasText: /^Read 56 files, ran 1 command/ });
    await reads.locator('> .ib-wl-row').click();
    await expect(reads.getByText('Read f1.md', { exact: true })).toBeVisible();
    await reads.locator('> .ib-wl-row').click();
    if (picture) await page.screenshot({ path: join(shots!, picture) });
    const command = log.locator('[data-wl-row="step"]').filter({ hasText: 'changelog:check' }).first();
    if (!(await command.isVisible())) await log.locator('[data-wl-row="group"]').filter({ hasText: /ran 1 command/i }).first().locator('> .ib-wl-row').click();
    await command.locator('> .ib-wl-row').click();
    const out = command.locator('[data-wl-out]');
    await expect(out).toContainText('changelog ok in 412 ms');
    await expect(command.locator('.ib-wl-cut')).toBeVisible();
    const atEnd = await out.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2);
    expect(atEnd).toBe(true);
    await log.locator('.ib-wl-head').click();
    await expect(log.locator('.ib-wl-body')).toHaveCount(0);
  };
  await opensWhole(shots ? '3-opened.png' : undefined);
  if (shots) {
    const log = pane.locator('[data-work-log="over"]');
    await log.locator('.ib-wl-head').click();
    const command = log.locator('[data-wl-row="step"]').filter({ hasText: 'changelog:check' }).first();
    if (!(await command.isVisible())) await log.locator('[data-wl-row="group"]').filter({ hasText: /ran 1 command/i }).first().locator('> .ib-wl-row').click();
    await command.locator('> .ib-wl-row').click();
    await page.screenshot({ path: join(shots, '4-command-opened.png') });
    await log.locator('.ib-wl-head').click();
    writeFileSync(join(shots, 'measures.json'), JSON.stringify({ working }, null, 2));
  }

  await page.reload();
  await expect(pane.locator('[data-work-log="over"]')).toHaveText(/^Worked for \d+ s$/, { timeout: 30_000 });
  await opensWhole();

  inbox(['inbox', 'restart']);
  await page.reload();
  await expect(pane.locator('[data-work-log="over"]')).toHaveText(/^Worked for \d+ s$/, { timeout: 30_000 });
  await opensWhole();

  expect(errors).toEqual([]);
  fake.stopAll();
  await desk.close();
});
