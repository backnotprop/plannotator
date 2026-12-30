/**
 * What opens on a press of the work line above a coordinator's box, while steps stream in and as the turn ends (the
 * owner, 2026-12-19: "clicking on that thing is very fucking chaotic and disappears once you're finished working").
 * POPOVER_SHOTS=<dir> also writes pictures, a recording and the measures.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.POPOVER_SHOTS ? resolve(process.env.POPOVER_SHOTS) : null;
const look = { theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] };

const tool = (id: string, toolName: string, args: Record<string, unknown>, waitMs: number) => ({ waitMs, event: { type: 'tool_execution_start', toolCallId: id, toolName, args } });
const done = (id: string, waitMs: number) => ({ waitMs, event: { type: 'tool_execution_end', toolCallId: id, result: { content: [] }, isError: false } });
const say = (delta: string, waitMs: number) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } } });
const think = (delta: string, waitMs: number) => ({ waitMs, event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta } } });

/** A coordinator's turn at its real pace: quick commands, reads and its words written in pieces. */
const STEPS = [
  think('Look at the three release threads. ', 200),
  ...Array.from({ length: 7 }, (_, i) => [
    tool(`b${i}`, 'bash', { command: `cd /tmp; plannotator inbox coordinator tell msg_${i} - <<'EOF'\nThe signing fix waits on Apple's notary service. Check it again within the hour and say here when it lands.\nEOF` }, 350),
    done(`b${i}`, 500 + (i % 3) * 300),
    tool(`r${i}`, 'read', { path: `site/download/page-${i}.html` }, 250),
    done(`r${i}`, 300),
    say(i % 2 ? 'The changelog is merged, and the download page is live on desktop and phone. ' : 'Signing still waits on Apple; ', 400),
  ]).flat(),
  { gate: 'end' },
  say('Done for now.', 300),
];

test.afterAll(async () => removeInboxScratch());

/** Every frame for `ms`: where the open panel's top edge and its "Now" heading are, and how often its words change. */
const watchPanel = (page: Page, ms: number) =>
  page.evaluate(async (ms) => {
    const popup = () => document.querySelector<HTMLElement>('.ib-cwpop');
    const tops: number[] = [];
    const heads: number[] = [];
    const heights: number[] = [];
    let changes = 0;
    let pending = false;
    const observer = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      changes++;
      requestAnimationFrame(() => (pending = false));
    });
    const first = popup();
    if (first) observer.observe(first, { subtree: true, childList: true, characterData: true });
    const end = performance.now() + ms;
    let closed = 0;
    while (performance.now() < end) {
      await new Promise((r) => requestAnimationFrame(r));
      const el = popup();
      if (!el) { closed++; continue; }
      const box = el.getBoundingClientRect();
      tops.push(Math.round(box.top));
      heights.push(Math.round(box.height));
      heads.push(Math.round(el.querySelector('h4')?.getBoundingClientRect().top ?? -1));
    }
    observer.disconnect();
    const moves = (list: number[]) => list.filter((v, i) => i > 0 && Math.abs(v - list[i - 1]!) > 1).length;
    return { frames: tops.length, closed, changes, topMoves: moves(tops), headMoves: moves(heads), heightMoves: moves(heights), shrinks: heights.filter((v, i) => i > 0 && v < heights[i - 1]! - 1).length };
  }, ms);

test('the coordinator work line opens a calm panel that stays open once the turn ends', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-work-popover-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  fake.configure({ steps: STEPS, hold: true, answer: 'The changelog and download page are ready; signing waits on Apple.' });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...look, experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { body: 'harbor is ready.', project_path: harbor, agent_session: 'ses-seed', agent_host: 'pi' } } }),
  });

  const size = { width: 1900, height: 1000 };
  const desk = await browser.newContext({ viewport: size, deviceScaleFactor: shots ? 2 : 1, colorScheme: 'dark', ...(shots ? { recordVideo: { dir: join(shots, 'video'), size } } : {}) });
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
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos. Keep me posted here.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  // The sidebar closed, as the person keeps it.
  await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await page.mouse.move(1200, 300);

  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  const line = pane.locator('[data-work-strip] [data-run-steps-reel]');
  await expect(line).toBeVisible({ timeout: 30_000 });
  await expect(pane.locator('[data-work-strip] .ib-work-current')).toHaveText(/./, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  await line.click();
  const panel = page.locator('.ib-cwpop');
  await expect(panel).toBeVisible();
  await page.waitForTimeout(600);
  if (shots) await page.screenshot({ path: join(shots, 'streaming-1.png') });
  const streaming = await watchPanel(page, 9000);
  if (shots) await page.screenshot({ path: join(shots, 'streaming-2.png') });

  fake.configure({ steps: STEPS, hold: false, open: ['end'], answer: 'The changelog and download page are ready; signing waits on Apple.' });
  await expect(pane.getByText('The changelog and download page are ready', { exact: false })).toBeVisible({ timeout: 60_000 });
  const ended = await watchPanel(page, 2500);
  if (shots) {
    await page.screenshot({ path: join(shots, 'ended.png') });
    writeFileSync(join(shots, 'measures.json'), JSON.stringify({ streaming, ended }, null, 2));
  }
  console.log(JSON.stringify({ streaming, ended }));

  // While steps stream in: the panel never shrinks back and its top stays put but for a rare growth; its words change
  // at the line's pace, never each frame.
  expect(streaming.closed).toBe(0);
  expect(streaming.shrinks).toBe(0);
  expect(streaming.headMoves).toBeLessThanOrEqual(3);
  expect(streaming.changes).toBeLessThanOrEqual(12);
  // The turn over, it stays open as the finished summary until the person closes it.
  expect(ended.closed).toBe(0);
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(/Worked for \d+ (s|min)/);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(pane.locator('[data-work-strip]')).toHaveCount(0);

  expect(errors).toEqual([]);
  fake.stopAll();
  const video = page.video();
  await desk.close();
  if (video && shots) renameSync(await video.path(), join(shots, 'popover.webm'));
});
