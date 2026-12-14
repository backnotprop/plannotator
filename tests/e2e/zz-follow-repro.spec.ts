/** The coordinator chat as a message feed (approval "coordinator-chat-feed"). FEED_SHOTS=<dir> also writes pictures. */
import { expect, test, devices, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { installFakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.FEED_SHOTS ? resolve(process.env.FEED_SHOTS) : null;

test.afterAll(async () => removeInboxScratch());

test('repro: the coordinator chat follows the person\'s send (QA flow)', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-feed-pi-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  fake.configure({ workMs: 1500, answer: 'Done.' });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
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

  const videoDir = shots ? join(shots, 'video') : undefined;
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', ...(videoDir ? { recordVideo: { dir: videoDir, size: { width: 1440, height: 900 } } } : {}) });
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

  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  await expect(pane.locator('article[data-author="agent"]').first()).toBeVisible({ timeout: 60_000 });
  await expect(pane.locator('[data-co-run-foot]')).toHaveCount(0, { timeout: 60_000 });
  const chat = (await pane.getAttribute('data-thread-id'))!;
  const firstAgent = (await pane.locator('article[data-author="agent"]').first().getAttribute('data-message-article'))!;
  const wire = await page.evaluate(() => fetch('/api/inbox/coordinators').then((r) => r.json())) as { coordinators?: { thread_id: string; chat_agent?: { session: string } }[] };
  const session = wire.coordinators?.find((c) => c.thread_id === chat)?.chat_agent?.session ?? '';
  expect(session, JSON.stringify(wire).slice(0, 400)).not.toBe('');
  const log: unknown[] = [{ chat, firstAgent, session }];
  for (const name of ['Changelog for 2.4', 'Signing fix']) {
    const r = spawnSync(binary, ['inbox', 'coordinator', 'start', '--session', session, '--agent', 'pi', '--project', 'harbor', '--name', name, '--body', `${name}: get it ready for 2.4.`], { env, encoding: 'utf8', timeout: 60_000 });
    log.push({ start: name, status: r.status, out: r.stdout.slice(0, 200), err: r.stderr.slice(0, 300) });
  }
  const mcp = (args: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { reply_to: firstAgent, agent_session: session, agent_host: 'pi', ...args } } }) }).then((r) => r.text());
  log.push({ plan: (await mcp({ body: 'Here is the plan for 2.4. Two threads are going: the changelog and the signing fix.', steps: [{ step: 'Changelog', status: 'doing' }, { step: 'Signing fix', status: 'doing' }, { step: 'Tag and publish', status: 'todo' }] })).slice(0, 200) });
  log.push({ question: (await mcp({ body: ['One thing needs you.', '', ':::question', 'Ship 2.4 on Friday, or wait for the signing fix?', '', 'Signing waits on Apple, usually a day.', '', '- [ ] Ship Friday without the signing fix', '- [ ] Wait for the signing fix', '', 'Recommended: Wait for the signing fix', ':::'].join('\n') })).slice(0, 200) });
  await page.goto(url);
  await page.waitForTimeout(2000);
  const row = page.locator(`[data-thread-id="${chat}"]`).first();
  log.push({ rowInList: await row.count() });
  if (await row.count()) await row.click(); else await page.locator('[data-coordinator-nav]').first().click();
  await expect(pane.locator('article').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  const dir = shots ?? join(repo, '.local/proof/coordinator-chat-feed');
  mkdirSync(dir, { recursive: true });
  const sample = () => page.evaluate(() => {
    const pane = document.querySelector('section.ib-pane[data-co-chat]')!;
    const b = pane.querySelector('.ib-pbody') as HTMLElement;
    const r = b.getBoundingClientRect();
    const foot = pane.querySelector('[data-co-run-foot]')?.getBoundingClientRect();
    const arts = [...pane.querySelectorAll('article.ib-message')];
    const last = arts[arts.length - 1]?.getBoundingClientRect();
    const end = Math.max(...arts.map((a) => a.getBoundingClientRect().bottom));
    const pill = [...pane.querySelectorAll('.ib-npill-wrap')].map((w) => (w.textContent || '').trim()).filter(Boolean).join('|');
    return { top: Math.round(b.scrollTop), max: b.scrollHeight - b.clientHeight, client: b.clientHeight, room: Math.round(r.bottom - end), foot: foot ? Math.round(foot.bottom - r.bottom) : null, lastTop: last ? Math.round(last.top - r.bottom) : null, n: arts.length, pill };
  });
  const send = async (words: string, tag: string) => {
    log.push({ tag, before: await sample() });
    await page.screenshot({ path: join(dir, `${tag}-0-before.png`) });
    await pane.locator('[data-reply-button]').click();
    await pane.getByRole('textbox', { name: /^(Reply|Message)/ }).fill(words);
    await page.keyboard.press('ControlOrMeta+Enter');
    const t0 = Date.now();
    for (let i = 0; i < 48; i++) {
      log.push({ tag, ms: Date.now() - t0, ...(await sample()) });
      if (i === 4) await page.screenshot({ path: join(dir, `${tag}-1-working.png`) });
      await page.waitForTimeout(250);
    }
    await page.screenshot({ path: join(dir, `${tag}-2-after.png`) });
  };
  await send('How is the signing fix going?', 'a-natural');
  const now = await sample();
  if (now.max === 0 && now.room > 20) {
    await page.setViewportSize({ width: 1440, height: Math.round(900 - now.room + 20) });
    await page.waitForTimeout(800);
  }
  await send('Thanks. Tell me when the changelog is done.', 'b-tight');
  writeFileSync(join(dir, 'repro-log.json'), JSON.stringify(log, null, 1));
  expect(errors).toEqual([]);
  fake.stopAll();
});
