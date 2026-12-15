/**
 * Giving a coordinator to another agent (docs/agent-guides/inbox-coordinator.md, "Switching agents"), in a real browser
 * against the compiled binary. Nothing in the Inbox is mocked: a running Pi session that polls the bridge runs the
 * coordinator, and the new one is started through the launch engine (the fake `claude` of tests/helpers/fake-claude).
 * Temp HOME and PLANNOTATOR_DATA_DIR; the person's Inbox and agents are never touched.
 *
 * - The chat's "…" → Switch agent… opens the page with its Agent menu: running agents, then the ones it can start.
 * - A new agent: its model first, then "Starting…" with the former agent still in charge, over a reload too; once it took
 *   the note, one line in the chat, its answer under the coordinator's name, and the page names it.
 * - A start that cannot be (an untrusted folder) leaves the chat as it was, with Cancel.
 * - Back to the running agent, at once.
 *
 * - The Threads panel: its left edge resizes it, as the sidebar's does, and a worker row's drop-down.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_SWITCH_SHOTS (default .local/proof/coordinator-switch); the Threads panel's in
 * .local/test-results/coordinator-threads-panel (the same step runs on an older build, for its "before" pictures).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installFakeClaude, type FakeClaude } from '../helpers/fake-claude';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_SWITCH_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'coordinator-switch'));
const PI = 'ses-pi-release';

let fake: FakeClaude;
let context: BrowserContext;
let page: Page;
let url = '';
let port = 0;
let token = '';
let folder = '';
let chat = '';
const errors: string[] = [];
const stops: (() => void)[] = [];

async function tool(args: Record<string, unknown>): Promise<{ thread_id: string; message_id: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, ...args } } }),
  });
  const text = await res.text();
  return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
}

/** A running session, as its connection keeps it: polls the bridge and takes what it is handed. */
function holdSession(session: string, host: string, label: string): void {
  const controller = new AbortController();
  let stopped = false;
  const bridge = (path: string, body: Record<string, unknown>) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
  void (async () => {
    while (!stopped) {
      const answer = (await bridge('/api/inbox/bridge/poll', { session, host, label, project_path: folder, started_at: Date.now() - 40 * 60_000, busy: false, waitMs: 5_000, tags: true }).then(
        (r) => r.json(),
        () => null,
      )) as { commands?: { id: string }[] } | null;
      for (const command of answer?.commands ?? []) await bridge('/api/inbox/bridge/event', { session, host, type: 'delivered', id: command.id }).catch(() => null);
      if (!answer) await new Promise((r) => setTimeout(r, 200));
    }
  })();
  stops.push(() => {
    stopped = true;
    controller.abort();
  });
}

async function shot(name: string, dir = shots, schemes: readonly ('light' | 'dark')[] = ['light', 'dark']): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const scheme of schemes) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(dir, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

const pane = () => page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);
const setup = () => page.locator(`[data-coordinator-page="${chat}"]`);
const menu = () => page.locator('[data-co-agent-menu]');
const switching = (at: 'chat' | 'page') => (at === 'chat' ? pane() : setup()).locator('[data-co-switching]');
const switched = () => pane().locator('[data-thread-move="switch"]');

async function openSwitch(): Promise<void> {
  await pane().locator('[data-thread-more]').click();
  await page.getByRole('menuitem', { name: 'Switch agent…' }).click();
  await expect(setup()).toBeVisible();
  await expect(menu()).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-switch-e2e-');
  const [home, bin, dataDir] = [join(root, 'home'), join(root, 'bin'), join(root, 'data')];
  // A sandboxed Inbox reads its agents' settings here, never in HOME.
  const claudeHome = join(dataDir, 'agents-home', '.claude');
  for (const dir of [home, claudeHome, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  fake = installFakeClaude({ bin, state: join(root, 'fake-claude') });
  markTourDecided(dataDir);
  const file = join(dataDir, 'config.json');
  writeFileSync(file, JSON.stringify({ ...(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}), inboxLaunch: { enabled: true } }));
  const started = spawnSync(binary, ['inbox', '--background'], {
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      SHELL: fake.shell,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_TEST_SANDBOX: root,
      // A sandboxed Inbox finds agents only here: the fake claude.
      PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
      PLANNOTATOR_EXPERIMENTAL: 'coordinator',
      PLANNOTATOR_BROWSER: NO_BROWSER,
      NO_BROWSER,
      PLANNOTATOR_INBOX_CONNECT: '0',
      PLANNOTATOR_INBOX_TAILSCALE: '0',
      PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0',
      PLANNOTATOR_UPDATE_CHECK: '0',
      PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  ({ port, token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string });
  url = started.stdout.trim();
  mkdirSync(join(home, 'harbor'), { recursive: true });
  folder = realpathSync(join(home, 'harbor'));
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { PATH: '/usr/bin:/bin', PLANNOTATOR_TEST_SANDBOX: root, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

  // Pi runs the coordinator; another Pi session works beside it.
  ({ thread_id: chat } = await tool({ subject: 'Release week', body: 'Three threads are moving: the changelog, the download page and the signing fix. The signing fix waits on you.', agent_host: 'pi', agent_session: PI }));
  await tool({ subject: 'Docs search', body: 'The docs search index is half the size now.', agent_host: 'pi', agent_session: 'ses-pi-docs' });
  holdSession(PI, 'pi', 'Release desk');
  holdSession('ses-pi-docs', 'pi', 'Docs search');

  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}#thread=${chat}`);
  await pane().locator('[data-thread-more]').click();
  await page.getByRole('menuitem', { name: 'Make this a coordinator' }).click();
  await expect(page.locator('[data-coordinator-nav]')).toBeVisible();
});

test.afterAll(async () => {
  try {
    for (const stop of stops) stop();
    fake?.stopAll();
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('the coordinator and agent headings fold independently and retain the chat portrait across reloads', async () => {
  const crew = page.locator('[data-sidebar-section="coordinators"]');
  const agents = page.locator('[data-sidebar-section="agents"]');
  const row = page.locator('[data-coordinator-nav]');
  const face = row.locator('img');
  await expect(face).toBeVisible();
  await expect.poll(() => face.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const portrait = await face.getAttribute('src');
  await expect(pane().locator('[data-co-head] img')).toHaveAttribute('src', portrait!);
  await crew.click();
  await expect(row).toHaveCount(0);
  await expect(agents).toHaveAttribute('aria-expanded', 'true');
  await page.reload();
  await expect(crew).toHaveAttribute('aria-expanded', 'false');
  await agents.click();
  await crew.click();
  await expect(agents).toHaveAttribute('aria-expanded', 'false');
  await expect(face).toHaveAttribute('src', portrait!);
  await expect(row).toHaveAttribute('aria-current', 'page');
  await agents.click();
});

test('a new agent: picked from the chat\'s "…" with its model, Pi stays in charge while it starts, then it has the chat', async () => {
  // Slow enough to see the start, and to reload in the middle of it.
  fake.configure({ startDelayMs: 6_000, workMs: 300, body: 'I have taken over. The changelog and the download page are moving. The signing fix waits on you.' });
  await openSwitch();
  await expect(menu().locator('[data-co-agent-running="ses-pi-docs"]')).toBeVisible();
  // Its own agent is not offered to itself.
  await expect(menu().locator(`[data-co-agent-running="${PI}"]`)).toHaveCount(0);
  await shot('01-menu');
  await menu().locator('[data-co-agent-start="claude-code"]').click();
  const fresh = setup().locator('[data-co-agent-new="claude-code"]');
  await expect(fresh).toBeVisible();
  await fresh.locator('[data-compose-choice]').click();
  await shot('02-model');
  await page.keyboard.press('Escape');
  await fresh.locator('[data-co-agent-go]').click();
  await expect(switching('page')).toContainText('Starting Claude Code…');
  await expect(switching('page')).toContainText('Pi still runs this coordinator.');
  await shot('03-starting-page');
  await setup().locator('[data-co-back]').click();
  await expect(switching('chat')).toContainText('Starting Claude Code…');
  await expect(switched()).toHaveCount(0);
  await shot('04-starting-chat');
  await page.reload();
  await expect(switching('chat')).toContainText('Pi still runs this coordinator.');

  await expect(switched()).toHaveText(/^Switched from Pi to Claude Code · /, { timeout: 30_000 });
  await expect(page.locator('[data-co-switching]')).toHaveCount(0);
  const answer = pane().locator('article[data-message-article]').filter({ hasText: 'I have taken over.' });
  await expect(answer).toBeVisible({ timeout: 20_000 });
  // Both agents' messages carry the coordinator's name.
  await expect(answer).toContainText('Release week');
  await shot('05-switched-chat');
  await openSwitch();
  await expect(setup().locator('[data-co-agent]')).toHaveAttribute('data-co-agent', 'claude-code');
  await expect(menu().locator(`[data-co-agent-running="${PI}"]`)).toBeVisible();
  await page.keyboard.press('Escape');
  await shot('06-switched-page');
  await setup().locator('[data-co-back]').click();
});

test('back to the running agent, at once; a start that fails leaves it there until Cancel', async () => {
  await openSwitch();
  await menu().locator(`[data-co-agent-running="${PI}"]`).click();
  await expect(setup().locator('[data-co-agent]')).toHaveAttribute('data-co-agent', 'pi');
  await setup().locator('[data-co-back]').click();
  await expect(switched().last()).toHaveText(/^Switched from Claude Code to Pi · /);

  fake.configure({ startDelayMs: 0, fault: 'untrusted' });
  await openSwitch();
  await menu().locator('[data-co-agent-start="claude-code"]').click();
  await setup().locator('[data-co-agent-go]').click();
  await setup().locator('[data-co-back]').click();
  await expect(switching('chat')).toHaveAttribute('data-over', '', { timeout: 20_000 });
  await expect(switching('chat')).toContainText('Pi still runs this coordinator.');
  await shot('07-failed-start');
  await switching('chat').locator('[data-co-switch-cancel]').click();
  await expect(switching('chat')).toHaveCount(0);
  await expect(switched()).toHaveCount(2);
});

test('a phone: the same menu as a sheet', async () => {
  fake.configure({ fault: null });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await openSwitch();
  await expect(menu().locator('[data-co-agent-start="claude-code"]')).toBeVisible();
  await shot('08-phone-menu');
  // The new agent's models fill the phone's screen, as New message's do.
  await menu().locator('[data-co-agent-start="claude-code"]').click();
  await setup().locator('[data-co-agent-new="claude-code"] [data-compose-choice]').click();
  const picker = setup().locator('.ib-cp-picker[data-phone]');
  await expect(picker).toBeVisible();
  expect(await picker.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await shot('09-phone-models');
  expect(errors).toEqual([]);
});

test('the coordinator can quiet a worker after a switch and its pending question stays answerable in place', async () => {
  const { thread_id: worker } = await tool({
    thread: 'Build number', agent_host: 'pi', agent_session: 'ses-pi-docs',
    body: 'Both builds are signed.\n\n:::question\nWhich build should we publish?\n\n- [ ] Build 41\n- [ ] Build 42\n:::',
  });
  for (const verb of ['adopt', 'quiet']) {
    const result = await fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verb, thread: worker, by: { host: 'pi', session: PI } }),
    });
    expect(result.status, await result.text()).toBe(200);
  }
  const question = async () => {
    const result = await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${worker}`);
    const data = await result.json() as { thread: { messages: { questions?: { state: string; answer?: { selected: string[] } }[] }[] } };
    return data.thread.messages.flatMap((m) => m.questions ?? [])[0];
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await page.locator('[data-co-inbox] .ib-co-inbox-head button').last().click();
  await page.locator('[data-co-phone-toggle]').click();
  const panel = page.locator('[data-coordinator-list]');
  const row = panel.locator(`[data-co-row="${worker}"]`);
  await row.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await row.press('Space');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.click();
  await panel.locator('[data-co-decide]').click();
  const mode = page.locator('[data-decision-mode]');
  await mode.locator('[data-question-option]').filter({ hasText: 'Build 42' }).click();
  await expect.poll(async () => (await question())?.state).toBe('picked');
  await expect(panel.locator('.ib-co-question [data-pending]')).toContainText('Build 42');
  await expect(panel.locator(`[data-co-group-of="needs_you"] [data-co-row="${worker}"]`)).toHaveCount(1);
  await mode.locator('[data-decision-send]').click();
  await expect.poll(question).toMatchObject({ state: 'sent', answer: { selected: ['Build 42'] } });
  await mode.locator('[data-decision-back]').click();
  await expect(page).toHaveURL(new RegExp(chat));
  await panel.locator('[data-co-group-of="quiet"] button').click();
  await expect(panel.locator(`[data-co-row="${worker}"]`)).toBeVisible();
  expect(errors).toEqual([]);
});

test('the Threads panel: its left edge resizes it, and a worker row shows its checklist and open question', async () => {
  const panelShots = join(repo, '.local/test-results/coordinator-threads-panel');
  const adopt = async (thread: string) => {
    const result = await fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verb: 'adopt', thread, by: { host: 'pi', session: PI } }),
    });
    expect(result.status, await result.text()).toBe(200);
  };
  // Workers with titles of a usual length.
  for (const subject of ['Download page links for the 0.29 installers', 'Changelog entries for the signing and notarization fix', 'Release notes draft for the website and the blog']) {
    await adopt((await tool({ subject, body: 'On it.', agent_host: 'pi', agent_session: 'ses-pi-docs' })).thread_id);
  }
  // A worker with an answered question, its checklist, and a new open question.
  const { thread_id: worker } = await tool({ subject: 'Publish the signed build', agent_host: 'pi', agent_session: 'ses-pi-docs',
    body: 'Both builds are signed.\n\n:::question\nWhich build should we publish?\n\n- [ ] Build 41\n- [ ] Build 42\n:::' });
  await adopt(worker);
  const sent = await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${worker}`);
  const asked = ((await sent.json()) as { thread: { messages: { id: string; questions?: { key: string; revision: number }[] }[] } }).thread.messages[0]!;
  const q = asked.questions![0]!;
  const window = { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' };
  const health = (await (await fetch(`http://127.0.0.1:${port}/api/inbox/health`)).json()) as { serverSession: string };
  const picked = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${asked.id}/picks`, { method: 'POST', headers: window,
    body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: 'panel-pick', unsent_only: true, questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: 'single', prompt: 'Which build should we publish?', selected: ['Build 42'] } }] }) });
  expect(picked.status, await picked.text()).toBe(200);
  const seen = ((await (await fetch(`http://127.0.0.1:${port}/api/inbox/threads/${worker}`)).json()) as { cursor: number }).cursor;
  const replied = await fetch(`http://127.0.0.1:${port}/api/inbox/messages/${asked.id}/reply`, { method: 'POST', headers: window,
    body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: 'panel-send', words: '', seen_through_seq: seen, questions: [{ key: q.key, revision: q.revision + 1 }] }) });
  expect(replied.status, await replied.text()).toBe(200);
  await tool({ reply_to: asked.id, agent_host: 'pi', agent_session: 'ses-pi-docs',
    body: 'Build 42 is uploading.\n\n:::question\nPost the release notes now or after the upload?\n\n- [ ] Now\n- [ ] After the upload\n:::',
    steps: [{ step: 'Sign build 42', status: 'done' }, { step: 'Upload build 42 to the download page', status: 'doing' }, { step: 'Post the release notes', status: 'todo' }] });

  // Desktop: the panel at its default width, light and dark.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${url}#thread=${chat}`);
  const dock = page.locator('.ib-co-dock');
  const row = dock.locator(`[data-co-row="${worker}"]`);
  await expect(row).toBeVisible();
  await shot('01-default', panelShots);

  // A worker row expanded: its checklist and its open question, and Open thread.
  await row.click();
  await expect(dock.locator(`[data-co-peek="${worker}"] .ib-co-open-thread`)).toBeVisible();
  await expect(dock.locator(`[data-co-peek="${worker}"]`)).toContainText('Post the release notes now or after the upload?');
  await expect(dock.locator(`[data-co-peek="${worker}"]`)).toContainText('Upload build 42 to the download page');
  await shot('02-row-expanded', panelShots, ['light']);
  await row.click();

  // Dragged wider from its left edge (an older build has no edge: the picture is the same width).
  const edge = dock.locator('[role="separator"]');
  if (await edge.count()) {
    const before = (await dock.boundingBox())!.width;
    const box = (await edge.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 100, box.y + box.height / 2, { steps: 5 });
    await page.mouse.move(box.x - 196, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await dock.boundingBox())!.width).toBeGreaterThan(before + 150);
    // A click on the edge leaves the panel where it is, at its width.
    const dragged = (await dock.boundingBox())!.width;
    const at = (await edge.boundingBox())!;
    await page.mouse.click(at.x + 4, at.y + at.height / 2);
    await expect(dock).toBeVisible();
    expect((await dock.boundingBox())!.width).toBe(dragged);
    // Kept across a reload.
    const wide = (await dock.boundingBox())!.width;
    await page.reload();
    await expect(row).toBeVisible();
    await expect.poll(async () => Math.round((await dock.boundingBox())!.width)).toBe(Math.round(wide));
  }
  await shot('03-dragged-wider', panelShots);

  // A phone: the panel is the whole screen's sheet, unchanged, with no edge.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.locator('[data-co-phone-toggle]').click();
  await expect(page.locator('[data-coordinator-list]')).toBeVisible();
  await expect(dock.locator('[role="separator"]')).toHaveCount(0);
  await shot('04-phone-sheet', panelShots, ['light']);
  expect(errors).toEqual([]);
});
