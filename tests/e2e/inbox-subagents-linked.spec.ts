/**
 * A Claude Code session's subagents in a thread that lives on a linked computer (docs/agent-guides/inbox-subagents.md,
 * "Linked"), as installed (the switch `subagents` off), in a real browser against two compiled Inboxes linked both ways
 * through the real CLI pairing. Studio and Laptop each own a thread whose session runs subagents; the other computer's
 * window shows what the newest does now after the checklist's step (or in its place), opens to "Subagent · working
 * for …", and drops both when they end. With PLANNOTATOR_E2E_OLDER_BINARY naming a release from before `placed`
 * (v0.29.42), that computer's subagents show nowhere and the window logs no error.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const older = process.env.PLANNOTATOR_E2E_OLDER_BINARY ? resolve(process.env.PLANNOTATOR_E2E_OLDER_BINARY) : null;
const CLOSED = 'http://127.0.0.1:9';
const LONG = 'packages/harbor/src/berths/allocation/very-long-folder-name-for-the-tide-window-planner/BerthMenuAllocationWithTwoShipsAndTideWindows.tsx';

interface Machine { name: string; root: string; dataDir: string; bin: string; env: Record<string, string>; id: string; url: string; folder: string }

function machine(name: string, bin = binary): Machine {
  const root = inboxScratch(`plannotator-subagents-linked-${name.toLowerCase().replace(/\W+/g, '-')}-`);
  const path = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [path, dataDir, join(root, 'claude'), join(root, 'codex'), join(root, 'xdg')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(path, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(path, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const folder = join(root, 'code', 'harbor');
  mkdirSync(folder, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { PATH: '/usr/bin:/bin', HOME: root } });
  return {
    name, root, dataDir, bin, id: '', url: '', folder,
    env: {
      PATH: `${path}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
      PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1', CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), XDG_CONFIG_HOME: join(root, 'xdg'),
      PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(m.bin, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const door = (m: Machine) => JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
const base = (m: Machine) => `http://127.0.0.1:${door(m).port}`;

async function start(m: Machine): Promise<void> {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = ((await (await fetch(`${base(m)}/api/inbox/health`)).json().catch(() => ({}))) as { inbox_id?: string }).inbox_id ?? ''), { timeout: 15_000 }).not.toBe('');
  await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true }, steps: { on: true } }) });
}

function link(from: Machine, to: Machine): void {
  const offered = cli(to, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(from, 'link', offered.out.trim(), '--address', base(to), '--back', base(from));
  expect(linked.status, linked.err).toBe(0);
}

/** An agent's tool on the computer it runs on (its MCP route); the thread id it answers with. */
async function tool(m: Machine, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { agent_host: 'claude-code', ...(name === 'send_message' ? { project_path: m.folder } : {}), ...args } } }),
  });
  const text = await res.text();
  expect(text).not.toContain('"isError":true');
  return /"thread_id\\?":\\?"(msg_[0-9A-Z]{26})/.exec(text)?.[1] ?? '';
}
/** The plugin's connection for a session (its poll, then the subagents event). */
const bridge = (m: Machine, path: 'poll' | 'event', session: string, body: object) =>
  fetch(`${base(m)}/api/inbox/bridge/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${door(m).token}` }, body: JSON.stringify({ session, host: 'claude-code', ...body }) });
const live = (m: Machine, session: string) => bridge(m, 'poll', session, { waitMs: 0, project_path: m.folder, started_at: Date.now(), busy: true });
const told = (m: Machine, session: string, body: object) => bridge(m, 'event', session, { type: 'subagents', ...body });

/** A window of `viewer` on `there`'s thread, opened from its list as a person would. */
async function open(page: Page, viewer: Machine, thread: string): Promise<void> {
  await page.goto(viewer.url);
  const row = page.locator(`.ib-lbody [data-thread-id="${thread}"]`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.locator('section.ib-pane [data-reply-button]').first()).toBeVisible();
}

let studio: Machine;
let laptop: Machine;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  link(studio, laptop);
});

test.afterAll(async () => removeInboxScratch());

for (const [label, ownerOf, viewerOf] of [['Laptop', () => laptop, () => studio], ['Studio', () => studio, () => laptop]] as const) {
  test(`a thread on ${label}, seen from the other computer: the words after the step, the panel, and both gone at the end`, async ({ browser }) => {
    test.setTimeout(120_000);
    const owner = ownerOf();
    const viewer = viewerOf();
    const session = `ses-${label.toLowerCase()}-links`;
    const thread = await tool(owner, 'send_message', { agent_session: session, subject: 'Check the site', body: 'I gave the link check to a subagent.' });
    expect(thread).toMatch(/^msg_/);
    await tool(owner, 'steps', { agent_session: session, thread_id: thread, steps: [{ step: 'Check every link on the site', status: 'doing' }, { step: 'Write the notes', status: 'todo' }] });
    expect((await live(owner, session)).ok).toBe(true);

    const desk = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
    const page = await desk.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    await open(page, viewer, thread);
    const foot = page.locator('section.ib-pane .ib-pfoot').first();
    // The checklist beside Reply; until its subagents work, the session's own working line above carries one too.
    const button = foot.locator('[data-steps-button]:not([data-run-steps-reel])');
    await expect(button).toBeVisible({ timeout: 20_000 });
    const reply = page.locator('section.ib-pane [data-reply-button]').first();
    const before = { reply: (await reply.boundingBox())!, steps: (await button.boundingBox())! };
    await expect(button.locator('.ib-st-also')).toHaveCount(0);

    // One subagent, and one it started: the gray words come after the step, in the other computer's window.
    await told(owner, session, { agents: [{ id: 'a0', name: 'Check every link on the site', type: 'general-purpose', state: 'working' }] });
    await expect(button.locator('.ib-st-also')).toBeVisible({ timeout: 20_000 });
    // The newest, started after, does something with a very long name.
    await new Promise((done) => setTimeout(done, 50));
    await told(owner, session, {
      agents: [
        { id: 'a0', name: 'Check every link on the site', type: 'general-purpose', state: 'working' },
        { id: 'a1', name: 'Read the redirects file', type: 'general-purpose', state: 'working', parent: 'a0' },
      ],
      steps: [{ id: 'a0', events: [{ kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/w/links.md' } }] }],
    });
    // Its action comes after the first's, so it is the newest (two in one event are a tie the roll may give either).
    await expect(button.locator('.ib-st-also')).toContainText('links.md', { timeout: 20_000 });
    await told(owner, session, { steps: [{ id: 'a1', events: [{ kind: 'tool', id: 't2', name: 'Read', input: { file_path: `/w/${LONG}` } }] }] });
    await expect(button.locator('.ib-st-also')).toContainText('BerthMenuAllocation', { timeout: 20_000 });
    expect(await foot.innerText()).not.toMatch(/\d+ subagents?|\d+ s\b/i);
    // Reply and the checklist's start never move; the words are cut with dots, never wrapped.
    expect((await reply.boundingBox())!.x).toBe(before.reply.x);
    expect((await button.boundingBox())!.x).toBe(before.steps.x);
    expect((await button.boundingBox())!.height).toBe(before.steps.height);

    await button.click();
    const panel = page.locator('[data-steps-panel]');
    await expect(panel.locator('.ib-stp-subs')).toContainText('Subagents');
    await expect(panel.locator('.ib-sub-now')).toContainText('Subagent');
    await expect(panel.locator('.ib-sub-now').first()).toContainText(/Subagent of Check every link on the site · working for/);
    // The one a subagent started says whose it is.
    await expect(panel.locator('[data-subagent="a1"]')).toContainText('Check every link on the site');
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    // A phone of the viewing computer: cut, and Reply and the checklist stay on the screen.
    const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
    const small = await phone.newPage();
    small.on('pageerror', (error) => errors.push(error.message));
    await small.goto(`${viewer.url}#thread=${thread}`);
    const smallButton = small.locator('section.ib-pane .ib-pfoot [data-steps-button]:not([data-run-steps-reel])').first();
    // Cut first when the step takes the room (at 360 often to nothing), but there, after the step.
    await expect(smallButton.locator('.ib-st-also')).toContainText('Reading', { timeout: 20_000 });
    for (const el of [smallButton, small.locator('section.ib-pane [data-reply-button]').first()]) expect(await el.evaluate((e) => e.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
    expect(await smallButton.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(60);
    // Cut with dots, never wrapped.
    expect(await smallButton.locator('.ib-st-also').evaluate((e) => e.scrollWidth > e.clientWidth || [...e.querySelectorAll('*')].some((c) => c.scrollWidth > c.clientWidth))).toBe(true);
    await phone.close();

    // Both end on the owning computer: the words go, and nothing of theirs stays in the foot.
    await told(owner, session, { agents: [
      { id: 'a0', name: 'Check every link on the site', type: 'general-purpose', state: 'done' },
      { id: 'a1', name: 'Read the redirects file', type: 'general-purpose', state: 'done', parent: 'a0' },
    ] });
    await expect(button.locator('.ib-st-also')).toHaveCount(0, { timeout: 20_000 });
    await expect(foot.locator('[data-sub-words]')).toHaveCount(0);
    expect((await reply.boundingBox())!.x).toBe(before.reply.x);

    // No checklist: the words stand in its place, and open to the subagent.
    const bare = await tool(owner, 'send_message', { agent_session: `${session}-bare`, subject: 'Tide tables', body: 'A subagent reads the tide tables.' });
    expect((await live(owner, `${session}-bare`)).ok).toBe(true);
    await told(owner, `${session}-bare`, { agents: [{ id: 'b0', name: 'Read the tide tables', type: 'Explore', state: 'working' }], steps: [{ id: 'b0', events: [{ kind: 'tool', id: 't9', name: 'Read', input: { file_path: '/w/tides.csv' } }] }] });
    await open(page, viewer, bare);
    const alone = page.locator('section.ib-pane .ib-pfoot [data-sub-words]').first();
    await expect(alone.locator('.ib-st-also')).toContainText('Reading', { timeout: 20_000 });
    await alone.locator('button').click();
    await expect(page.locator('.ib-sub.ib-rsl-pop .ib-sub-now')).toContainText(/Explore subagent · working for/);
    await page.keyboard.press('Escape');
    await told(owner, `${session}-bare`, { agents: [] });
    await expect(alone).toHaveCount(0, { timeout: 20_000 });
    expect(errors).toEqual([]);
    await desk.close();
  });
}

test('a computer on a release from before `placed`: its subagents show nowhere, and the window logs no error', async ({ browser }) => {
  test.skip(older === null, 'needs PLANNOTATOR_E2E_OLDER_BINARY, a release from before `placed` (v0.29.42)');
  test.setTimeout(120_000);
  const old = machine('Old Laptop', older!);
  await start(old);
  link(studio, old);
  const session = 'ses-old-links';
  const thread = await tool(old, 'send_message', { agent_session: session, subject: 'Old check', body: 'A subagent checks the links.' });
  await tool(old, 'steps', { agent_session: session, thread_id: thread, steps: [{ step: 'Check every link', status: 'doing' }] });
  await live(old, session);
  await told(old, session, { agents: [{ id: 'c0', name: 'Check every link', type: 'general-purpose', state: 'working' }], steps: [{ id: 'c0', events: [{ kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/w/links.md' } }] }] });
  const desk = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  await open(page, studio, thread);
  await page.waitForTimeout(2_500);
  await expect(page.locator('section.ib-pane .ib-pfoot :is([data-sub-words], .ib-st-also)')).toHaveCount(0);
  await expect(page.locator('.ib-sub-marker, .ib-sub-receipt, .ib-sub-sum')).toHaveCount(0);
  expect(errors).toEqual([]);
  await desk.close();
});
