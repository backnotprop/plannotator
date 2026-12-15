/** The same worker from two real Inboxes. Each owns a session, answers its bridge polls here
 * and starts again from disk. No external agents, network services or user data. */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch, stopScratchInbox } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const shots = process.env.SUBAGENT_SHOTS;
const worker = { id: 'links', name: 'Check download links' };
const children = ['mac', 'windows'].map(id => ({ id, parent: worker.id, name: 'Check ' + id + ' installers' }));
const others = [{ id: 'notes', name: 'Review release notes', state: 'working' }, { id: 'done', name: 'Sign build', state: 'done', parent: worker.id }];

function inbox(name: string) {
  const root = inboxScratch('plannotator-worker-' + name + '-');
  const dir = join(root, 'data');
  mkdirSync(dir, { recursive: true });
  markTourDecided(dir);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ experimental: { subagents: true }, inboxReveals: E2E_GROUP_TIP_SEEN }));
  const env = {
    HOME: root, PATH: '/usr/bin:/bin', PLANNOTATOR_DATA_DIR: dir, PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1',
  };
  function cli(...args: string[]) {
    const call = spawnSync(binary, ['inbox', ...args], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
    expect(call.status, call.stderr).toBe(0);
    return call.stdout.trim();
  }
  let url = '', base = '', token = '', thread = '';
  const session = 'ses-' + name;
  const since = Date.now();
  async function start() {
    url = cli('--background');
    rememberInboxOf(dir);
    const info = JSON.parse(readFileSync(join(dir, 'inbox', 'inbox.json'), 'utf8'));
    token = info.token;
    base = 'http://127.0.0.1:' + info.port;
    await fetch(base + '/api/inbox/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  }
  async function bridge(path: string, data: object) {
    const response = await fetch(base + '/api/inbox/bridge/' + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ session, host: 'claude-code', ...data }) });
    expect(response.ok).toBe(true);
    return response.json() as Promise<{ commands: { id: string; body: string; subagent?: { id: string } }[]; subagents_do?: { id: string; op: string }[] }>;
  }
  const poll = () => bridge('poll', { waitMs: 0, project_path: root, started_at: since, busy: true, subagents_do: true });
  async function say(body: string, who?: typeof worker) {
    const res = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message',
        arguments: { project_path: root, agent_session: session, agent_host: 'claude-code', body, ...(!who ? { thread: 'Release ' + name } : {}) },
        ...(who ? { _meta: { 'ai.plannotator/subagent': who } } : {}) } }) });
    expect(res.ok).toBe(true);
    expect(await res.text()).not.toContain('"isError":true');
  }
  const update = (state: string, nested = false) => bridge('event', { type: 'subagents', agents: [
    { ...worker, state }, ...others, ...(nested ? children.map(c => ({ ...c, state })) : []),
  ] });
  const read = async (path: string) => (await fetch(base + '/api/inbox/' + path)).json();
  async function seed() {
    await start();
    await say('Prepare the release.');
    thread = (await read('threads')).sections.flatMap((s: { threads: { thread_id: string }[] }) => s.threads)[0].thread_id;
    await poll();
    await update('working');
    await say('The download page still links to the old installer.', worker);
    const workers = (await read('threads/' + thread + '/subagents')).subagents;
    const draft: string = workers.find((s: { id: string }) => s.id === worker.id).draft_id;
    const sibling: string = workers.find((s: { id: string }) => s.id === 'notes').draft_id;
    return { draft, sibling };
  }
  return { name, dir, cli, poll, bridge, say, start, update, read, seed, get base() { return base; }, get thread() { return thread; }, get url() { return url; } };
}

async function enter(page: Page, id: string) {
  await page.locator('[data-work-strip] .ib-sub-sum').click();
  await page.locator('.ib-sub [data-subagent="' + id + '"] .ib-co-row').click();
  const pane = page.locator('[data-subagent-thread]');
  await expect(pane).toBeVisible();
  return pane;
}

test.afterAll(async () => removeInboxScratch());

test('worker drafts survive restart and a linked reply, answer, wake and Stop go to the chosen worker only', async ({ browser, browserName }) => {
  test.setTimeout(180_000);
  const studio = inbox('Studio'), laptop = inbox('Laptop');
  const keys = new Map<string, { draft: string; sibling: string }>();
  const errors: string[] = [];
  for (const owner of [studio, laptop]) {
    const ids = await owner.seed();
    keys.set(owner.name, ids);
    const page = await browser.newPage();
    await page.goto(owner.url + '#thread=' + owner.thread);
    const view = await enter(page, worker.id);
    await view.locator('[data-reply-button]').click();
    await view.locator('.ib-pfoot textarea:visible').last().fill('Check the email too.');
    await expect.poll(async () => (await owner.read('threads/' + ids.draft + '/draft')).draft?.body).toBe('Check the email too.');
    await page.close();
    await stopScratchInbox(owner.dir);
    await owner.start();
    expect((await owner.read('threads/' + ids.draft + '/draft')).draft.body).toBe('Check the email too.');
    expect((await owner.read('threads/' + owner.thread + '/subagents')).subagents.map((s: { id: string }) => s.id)).toContain(worker.id);
    await owner.poll();
    await owner.update('working');
  }
  studio.cli('link', laptop.cli('link', '--offer'), '--address', laptop.base, '--back', studio.base);
  for (const [here, owner] of [[studio, laptop], [laptop, studio]] as const) {
    const phone = here === laptop;
    const page = await browser.newPage(phone ? { viewport: { width: 360, height: 790 }, hasTouch: true, isMobile: true, colorScheme: 'dark' } : { viewport: { width: 1400, height: 840 } });
    page.on('pageerror', e => errors.push(e.message));
    const capture = async (name: string) => {
      if (shots) await page.screenshot({ path: join(shots, browserName, here.name + '-' + name + '.png') });
    };
    await expect.poll(async () => (await here.read('machines')).machines.some((m: { self: boolean; state: string }) => !m.self && m.state === 'online'), { timeout: 45_000 }).toBe(true);
    await page.goto(here.url + '#thread=' + owner.thread);
    const ids = keys.get(owner.name)!;
    const words = async (id: string) => (await owner.read('threads/' + id + '/draft')).draft?.body ?? null;
    const other = await enter(page, 'notes');
    await expect(other).not.toContainText('Prepare the release.');
    await other.locator('[data-reply-button]').click();
    await other.locator('.ib-pfoot textarea:visible').last().fill('Keep this separate.');
    await expect.poll(() => words(ids.sibling)).toBe('Keep this separate.');
    await other.getByRole('button', { name: 'Back to thread' }).click();
    const view = await enter(page, worker.id);
    const field = view.locator('.ib-pfoot textarea:visible').last();
    await expect(field).toHaveValue('Check the email too.');
    await expect(view).toContainText('The download page still links');
    await capture('restored');
    const send = async (words: string) => {
      await view.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
      let command: Awaited<ReturnType<typeof owner.poll>>['commands'][number] | undefined;
      await expect.poll(async () => (command = (await owner.poll()).commands[0])?.subagent?.id).toBe(worker.id);
      expect(command?.body).toContain(words);
      await owner.bridge('event', { type: 'delivered', id: command!.id });
    };
    await send('Check the email too.');
    await expect.poll(() => words(ids.draft)).toBeNull();
    expect(await words(ids.sibling)).toBe('Keep this separate.');
    expect(await words(owner.thread)).toBeNull();
    await owner.say(':::question\nWhere should the email link go?\n\n- [ ] Download page\n- [ ] Direct installer\n:::', worker);
    await owner.update('waiting');
    await view.getByText('Download page', { exact: true }).first().click();
    await capture('question');
    await send('Download page');
    await owner.update('done');
    await expect(view.locator('[data-worker-state="done"]')).toBeVisible();
    await view.locator('[data-reply-button]').click();
    await field.fill('Check the French version too.');
    await capture('continue');
    await send('Check the French version too.');
    await owner.update('working', true);
    const stop = view.getByRole('button', { name: 'Stop all 3' });
    await expect(stop).toBeVisible();
    await capture('stop');
    await stop.click();
    await expect(view.locator('[data-run-stop]')).toBeDisabled();
    await expect.poll(async () => (await owner.poll()).subagents_do?.filter(c => c.op === 'stop').map(c => c.id).sort()).toEqual(['links', 'mac', 'windows']);
    await owner.update('stopped', true);
    await expect(view.locator('[data-worker-state="stopped"]')).toContainText('Stopped all 3');
    await capture('stopped');
    await page.close();
  }
  expect(errors).toEqual([]);
});
