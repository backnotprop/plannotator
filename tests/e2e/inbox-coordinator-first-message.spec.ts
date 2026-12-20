/**
 * A coordinator's first message (docs/agent-guides/inbox-coordinator.md, "The first message"), in a real browser
 * against compiled Inboxes. The person, 2026-12-15: "I wanted the onboarding component inside the first message after
 * the component is launched."
 *
 *  1. Desktop and phone, with and without a goal: New coordinator has one text box; its chat opens with the card as
 *     the coordinator's first message; the chat's one Send answers it; the agent gets the words once.
 *  2. Two Inboxes linked both ways: an agent that was already at work is made a coordinator on one computer, and the
 *     person answers its card from the other. Its record and its chat have the answer; both windows show it settled.
 *
 * Pictures, the whole window: .local/proof/coordinator-first-message (PLANNOTATOR_FIRST_MESSAGE_SHOTS).
 * Made-up projects and people only. Build the binary first (see inbox.spec.ts).
 */
import { devices, expect, test, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { installFakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_FIRST_MESSAGE_SHOTS ?? join(__dirname, '../../.local/proof/coordinator-first-message'));
const CLOSED = 'http://127.0.0.1:9';
const RULES = 'Never let CI be the bottleneck.';

function inbox(name: string) {
  const root = realpathSync(inboxScratch(`plannotator-first-message-${name.toLowerCase()}-`));
  const [bin, dataDir, claude] = [join(root, 'bin'), join(root, 'data'), refuseRealClaudeConfig(join(root, 'claude'), 'inbox-coordinator-first-message.spec')];
  // A sandboxed Inbox reads its agents' settings here, never in HOME.
  const agents = join(dataDir, 'agents-home');
  for (const dir of [bin, dataDir, claude, join(agents, '.claude')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true, fullPermissions: false }, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const folder = scratchProject(join(root, 'code'), 'harbor');
  for (const dir of [claude, join(agents, '.claude')]) writeFileSync(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  const trusted = JSON.stringify({ projects: { [folder]: { hasTrustDialogAccepted: true } } });
  for (const dir of [claude, root, agents, join(agents, '.claude')]) writeFileSync(join(dir, '.claude.json'), trusted);
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300 } });
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: root, SHELL: fake.shell, CLAUDE_CONFIG_DIR: claude, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
    PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
  };
  const cli = (...args: string[]) => {
    const run = spawnSync(binary, ['inbox', ...args], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    return run.stdout.trim();
  };
  const url = cli('--background');
  rememberInboxOf(dataDir);
  const base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const read = async (path: string) => (await (await fetch(`${base}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as Record<string, any>;
  const press = async (path: string, body: Record<string, unknown>) => {
    const { serverSession } = await read('/api/inbox/health');
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, ...body }) });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as Record<string, any>;
  };
  /** An agent writes (its `send_message`). */
  const say = async (session: string, args: Record<string, unknown>) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
    });
    const text = await res.text();
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
  };
  const coordinators = async () => (await read('/api/inbox/coordinators')).coordinators as Record<string, any>[];
  const messages = async (thread: string) => (await read(`/api/inbox/threads/${thread}`)).thread.messages as Record<string, any>[];
  return { name, url, base, cli, read, press, say, coordinators, messages, fake };
}

const pane = (page: Page) => page.locator('section.ib-pane[data-co-chat]').first();
/** Every message drawn in the chat, the card too, top to bottom. */
const feed = (page: Page) => pane(page).locator('article.ib-message').evaluateAll((all) => all.map((one) => (one.hasAttribute('data-co-first') ? 'card' : (one as HTMLElement).dataset.author)));
const card = (page: Page): Locator => pane(page).locator('[data-co-first]');
const quiet = (on: ReturnType<typeof inbox>) => on.press('/api/inbox/settings', { notifications: { dismissed: true } });

/** The person's look: a computer's picture with the sidebar closed (none while a dialog is open over it). */
async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  const open = page.locator('[data-coordinator-new]:visible');
  if (!name.startsWith('phone') && (await open.count()) && !(await page.locator('dialog[open]').count())) {
    await page.locator('[data-sidebar="trigger"]:visible').first().click();
    await expect(open).toHaveCount(0);
  }
  await page.mouse.move(1250, 800).catch(() => {});
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

test.afterAll(async () => removeInboxScratch());

async function newCoordinator(page: Page) {
  const entry = page.locator('[data-coordinator-new]:visible').first();
  if (!(await entry.count())) await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await entry.click();
  const dialog = page.locator('dialog[data-compose]');
  await expect(dialog.locator('[data-compose-coordinator]')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('textarea')).toHaveCount(1);
  return dialog;
}

for (const phone of [false, true]) {
  for (const goal of ['', 'Get the Harbor release out this week.']) {
    test(`${phone ? 'phone' : 'desktop'}, ${goal ? 'with' : 'without'} a goal: the card is the first message and the chat's Send answers it`, async ({ browser }) => {
      test.setTimeout(120_000);
      const on = inbox('Studio');
      await quiet(on);
      await on.say('ses-other', { subject: 'Search keeps its place', body: 'It does now.' });
      const context = await browser.newContext(phone ? { ...devices['iPhone 15'], colorScheme: 'dark' as const } : { viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' as const });
      const page = await context.newPage();
      const name = `${phone ? 'phone' : 'desktop'}-${goal ? 'goal' : 'no-goal'}`;
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(on.url);
      await page.locator('[data-thread-id]').first().waitFor();
      if (!phone && goal) await shot(page, 'desktop-0-list');
      const dialog = await newCoordinator(page);
      if (goal) await dialog.locator('textarea').fill(goal);
      await shot(page, `${name}-1-new-message`);
      on.fake.configure(goal ? { workMs: 300, body: 'On it.' } : { workMs: 300, silent: true });
      await dialog.locator('[data-compose-send]').click();
      await expect(card(page)).toBeVisible({ timeout: 30_000 });
      await expect(card(page).getByRole('checkbox').first()).toBeVisible({ timeout: 30_000 });
      if (goal) await expect(pane(page).getByText('On it.')).toBeVisible({ timeout: 40_000 });
      expect(await feed(page)).toEqual(goal ? ['person', 'card', 'agent'] : ['card']);
      await shot(page, `${name}-2-first-message`);
      const { id, thread_id } = (await on.coordinators())[0]!;
      // The words an agent is started with are never drawn as the person's, in the chat or the list.
      const start = (await on.messages(thread_id))[0]!;
      if (!goal) await expect(page.getByText(String(start.body).slice(0, 30))).toHaveCount(0);

      await card(page).locator('textarea').fill(RULES);
      on.fake.configure({ workMs: 300, silent: false, body: 'Got it.' });
      // Enter in the empty box is the same Send (a computer only: a phone's Enter is a new line).
      if (goal && !phone) await pane(page).locator('.ib-rbox textarea').first().press('Enter');
      else await pane(page).locator('[data-reply-send]').click();
      await expect(pane(page).getByText('Got it.')).toBeVisible({ timeout: 40_000 });
      await expect(card(page).locator('[data-co-welcome]')).toHaveAttribute('data-co-welcome', 'settled');
      expect(await feed(page)).toEqual([...(goal ? ['person', 'card', 'agent'] : ['card']), 'person', 'agent']);
      expect((await on.coordinators()).find((c) => c.id === id)).toMatchObject({ welcome: 'done', instructions: { text: RULES } });
      expect((await on.messages(thread_id)).filter((m) => m.author.kind === 'person' && m.body === RULES)).toHaveLength(1);
      await shot(page, `${name}-3-answered`);
      await page.reload();
      await expect(card(page).locator('[data-welcome-open]')).toBeVisible({ timeout: 30_000 });
      expect(errors).toEqual([]);
      await context.close();
    });
  }
}

test('an agent already at work, made a coordinator on one computer, is answered from the other, both ways', async ({ browser }) => {
  test.setTimeout(240_000);
  const [studio, laptop] = [inbox('Studio'), inbox('Laptop')];
  for (const on of [studio, laptop]) await quiet(on);
  studio.cli('link', laptop.cli('link', '--offer'), '--address', laptop.base, '--back', studio.base);
  for (const [owner, reader, phone] of [[laptop, studio, false], [studio, laptop, true]] as const) {
    const session = `ses-${owner.name.toLowerCase()}`;
    const { thread_id: chat, message_id } = await owner.say(session, { subject: 'Harbor spaces', body: 'The first part is in.' });
    await owner.say(session, { reply_to: message_id, body: 'So is the second.' });
    const made = (await owner.press('/api/inbox/coordinators', { thread_id: chat })).coordinator;
    expect(made.welcome).toBe('pending');
    await owner.say(session, { reply_to: message_id, body: 'Going on with the third.' });
    const context = await browser.newContext(phone ? { ...devices['iPhone 15'], colorScheme: 'dark' as const } : { viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' as const });
    const page = await context.newPage();
    await page.goto(reader.url);
    await page.locator(`.ib-lbody [data-thread-id="${chat}"]`).click({ timeout: 40_000 });
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    // Where it became a coordinator: after what was said before, above what came since.
    expect(await feed(page)).toEqual(['agent', 'agent', 'card', 'agent']);
    await card(page).locator('textarea').fill(RULES);
    await shot(page, `${phone ? 'phone' : 'desktop'}-linked-running-agent`);
    await pane(page).locator('[data-reply-send]').click();
    await expect(card(page).locator('[data-co-welcome]')).toHaveAttribute('data-co-welcome', 'settled', { timeout: 30_000 });
    await expect.poll(async () => (await owner.messages(chat)).filter((m) => m.author.kind === 'person' && m.body === RULES).length, { timeout: 30_000 }).toBe(1);
    expect((await owner.coordinators()).find((c) => c.id === made.id)).toMatchObject({ welcome: 'done', instructions: { text: RULES } });
    // The computer it lives on shows the same.
    await page.goto(`${owner.url.split('#')[0]}#thread=${chat}`);
    await expect(card(page).locator('[data-welcome-open]')).toBeVisible({ timeout: 30_000 });
    await context.close();
  }
});
