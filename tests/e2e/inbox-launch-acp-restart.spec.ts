/**
 * An Inbox killed during a launched ACP agent's turn (the fake Copilot CLI, tests/helpers/fake-acp-cli-launch.ts):
 * after the restart the thread says once that the restart stopped it, the go-on runs (its last words are held out), and a reply
 * reaches the agent once. Real compiled binary, scratch data dir, no network. Build the binary first (see
 * inbox.spec.ts). RESTART_SHOTS_DIR: the thread after the restart, dark, 1900 wide.
 */
import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { FAKE_ACP_CLIS, installFakeAcpCliLaunch } from '../helpers/fake-acp-cli-launch';
import { inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const binary = resolve(__dirname, '../../.local/plannotator');
const NOTE = 'Copilot CLI stopped when the Inbox restarted. It goes on where it left off.';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.afterAll(async () => removeInboxScratch());

test('killed mid-turn: after the restart the thread says so once, the go-on runs, and a reply arrives once', async ({ browser }) => {
  const root = inboxScratch('plannotator-acp-restart-');
  const home = join(root, 'home');
  const dataDir = join(root, 'data');
  const folder = join(home, 'harbor');
  for (const dir of [home, dataDir, folder]) mkdirSync(dir, { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxLaunch: { enabled: true }, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const fake = installFakeAcpCliLaunch(join(root, 'fake'), FAKE_ACP_CLIS.copilot);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  chmodSync(bin, 0o755);
  const path = [bin, fake.bin, '/usr/bin', '/bin'].join(':');
  const env: Record<string, string> = {
    PATH: path,
    HOME: realpathSync(home),
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    NO_ANON_PING: '1',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_LAUNCH_PATH: path,
  };
  const start = async () => {
    const run = spawnSync(binary, ['inbox', '--background'], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
    rememberInboxOf(dataDir);
    expect(run.status, run.stderr).toBe(0);
    return run.stdout.trim();
  };
  const base = () => `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const threadOf = async (id: string) => (await (await fetch(`${base()}/api/inbox/threads/${id}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as { thread: { messages: { body: string; author: { kind: string }; launch_note?: boolean }[] } };
  const prompts = (words: string) => fake.promptTexts().filter((text: string) => text.includes(words)).length;

  let url = await start();
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'dark' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: new URL(url).origin }]);
  const page = await context.newPage();
  // A project from an agent's message: a folder under the temp dir is refused as a new folder, not as a project.
  await fetch(`${base()}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { agent_host: 'claude-code', project_path: realpathSync(folder), agent_session: 'ses-harbor', subject: 'Harbor', body: 'Harbor notes.' } } }),
  });
  await page.goto(url);
  const launched = await page.evaluate(async () => {
    const { serverSession } = await (await fetch('/api/inbox/health')).json();
    const listed = (await (await fetch('/api/inbox/projects')).json()) as { projects?: { id: string; name: string }[] };
    const project_id = (JSON.stringify(listed).match(/"id":"(prj_[^"]+)","name":"harbor"/) ?? [])[1] ?? listed.projects?.find((p) => p.name === 'harbor')?.id;
    const body = (words: string) => JSON.stringify({ to: { launch: { agent: 'copilot', project_id } }, body: words, idempotency_key: crypto.randomUUID(), uploads: [], thread_name: 'Fern sweep', thread_name_auto: false, serverSession });
    const r = await fetch('/api/inbox/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body('A SLOW sweep of fern-api.') });
    return { status: r.status, json: (await r.json()) as { thread_id?: string; error?: string } };
  });
  expect(launched.status, JSON.stringify(launched.json)).toBe(200);
  const id = launched.json.thread_id!;
  await expect.poll(() => prompts('A SLOW sweep of fern-api.'), { timeout: 30_000 }).toBe(1);

  await stopScratchInbox(dataDir, 'SIGKILL');
  url = await start();
  await page.goto(`${url}#thread=${id}`);
  const pane = page.locator('section.ib-pane');
  await expect(pane.getByText(NOTE)).toHaveCount(1, { timeout: 30_000 });
  await expect(pane.locator('[data-run]')).toHaveCount(0, { timeout: 30_000 });
  // The go-on's last words are held out of 0.29.48: it posts nothing of its own.
  expect((await threadOf(id)).thread.messages.filter((m) => m.author.kind === 'agent' && !m.launch_note)).toHaveLength(0);
  if (process.env.RESTART_SHOTS_DIR) {
    mkdirSync(process.env.RESTART_SHOTS_DIR, { recursive: true });
    await page.mouse.move(1890, 550);
    await page.screenshot({ path: join(process.env.RESTART_SHOTS_DIR, 'after.png') });
  }

  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
  await pane.getByRole('textbox', { name: /^Reply to / }).fill('After the restart: carry on.');
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => prompts('After the restart: carry on.'), { timeout: 30_000 }).toBe(1);
  await page.waitForTimeout(2_000);
  expect([prompts('After the restart: carry on.'), prompts('A SLOW sweep of fern-api.')]).toEqual([1, 1]);
  expect((await threadOf(id)).thread.messages.filter((m) => m.body === NOTE)).toHaveLength(1);
  for (const s of fake.starts()) if (fake.alive(s.pid)) process.kill(s.pid, 'SIGKILL'); // inbox-guard: own child (the fake agent)
  await context.close();
});
