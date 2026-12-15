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

async function feedShape(pane: Locator) {
  return pane.evaluate((section) => {
    const body = section.querySelector<HTMLElement>('.ib-pbody')!;
    const articles = [...body.querySelectorAll<HTMLElement>('article.ib-message')];
    const box = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
    const lastOf = (who: string) => [...articles].reverse().find((a) => a.dataset.author === who) ?? null;
    const person = box(lastOf('person')?.querySelector('.ib-body') ?? null);
    const agent = box(lastOf('agent')?.querySelector('.ib-body') ?? null);
    const foot = body.querySelector('[data-co-run-foot]');
    const lastArticle = articles.at(-1) ?? null;
    return {
      folded: body.querySelectorAll('article.ib-folded').length,
      runsInMessages: body.querySelectorAll('article.ib-message .ib-run').length,
      footWorking: !!foot?.querySelector('.ib-run[data-run="working"]'),
      footAfterEveryMessage: !!foot && !!lastArticle && !!(lastArticle.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING),
      footIsLast: !!foot && [...body.children].filter((c) => (c as HTMLElement).offsetHeight > 1 && !c.matches('[data-fold-room], .ib-sr, .ib-npill-wrap')).at(-1) === foot,
      person: person && { left: person.left, right: person.right },
      agent: agent && { left: agent.left, right: agent.right },
    };
  });
}

async function replyIn(pane: Locator, words: string) {
  const write = pane.locator('[data-reply-button]');
  if (await write.isVisible()) await write.click();
  await pane.getByRole('textbox', { name: /^(Reply|Message)/ }).fill(words);
  await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
}

test.afterAll(async () => removeInboxScratch());

test('PROBE webkit: a tap on the coordinator chat box with picks', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-coordinator-feed-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'inbox-coordinator-feed.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: "On it. I'll start a thread for each repo and tell you here when something needs you." } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ experimental: { coordinator: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const harbor = join(home, 'code', 'harbor');
  mkdirSync(harbor, { recursive: true });
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: harbor, env: { PATH: '/usr/bin:/bin', HOME: home } });
  const picture = join(harbor, 'download-page.png');
  const art = await browser.newPage({ viewport: { width: 390, height: 640 } });
  await art.setContent('<body style="margin:0;display:grid;place-items:center;height:100vh;background:#f4f4f5;font:600 28px system-ui">Download Harbor 2.4</body>');
  await art.screenshot({ path: picture });
  await art.close();
  const mcp = async (args: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: harbor, ...args } } }),
    });
    const text = await res.text();
    return JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } };
  };
  await mcp({ body: 'harbor is ready.', agent_session: 'ses-harbor-seed', agent_host: 'claude-code' });

  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await desk.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(started.stdout.trim());
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the 2.4 release across our repos. Keep me posted here.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  const session = first.sessionId;
  const chatPane = page.locator('section.ib-pane[data-co-chat]').first();
  await expect(chatPane.locator('article[data-author="agent"]').first()).toBeVisible({ timeout: 30_000 });
  // Its chat opens in place and says itself that the agent starts: no "Starting …" toast over its reply box.
  await expect(page.getByText(/^Starting Claude Code/)).toHaveCount(0);
  const chat = (await chatPane.getAttribute('data-thread-id'))!;
  const as = (args: Record<string, unknown>) => mcp({ reply_to: first.id, agent_session: session, agent_host: 'claude-code', ...args });
  const settle = async (n: number) => expect(chatPane.locator('article.ib-message')).toHaveCount(n, { timeout: 30_000 });

  await as({
    body: "Here's the plan for 2.4. Three threads are going: the changelog, the download page and the signing fix.",
    steps: [
      { step: 'Changelog', status: 'done' },
      { step: 'Download page', status: 'doing' },
      { step: 'Signing fix', status: 'waiting', note: 'Waits on Apple notarization' },
      { step: 'Tag and publish', status: 'todo' },
    ],
  });
  await settle(3);

  const reply = (words: string) => replyIn(chatPane, words);
  fake.configure({ body: "The signing fix is waiting on Apple's notary service. I'll check it again within the hour." });
  await reply('How is the signing fix going?');
  await settle(5);
  await as({ body: `The download page is done. This is how it looks on a phone:\n\n![The new download page](${picture})`, attachments: [picture] });
  await as({
    body: [
      'Two of the three are ready. One thing needs you.',
      '',
      ':::question',
      'Ship 2.4 on Friday, or wait for the signing fix?',
      '',
      'The changelog and download page are ready. Signing waits on Apple, usually a day.',
      '',
      '- [ ] Ship Friday without the signing fix',
      '- [ ] Wait for the signing fix',
      '',
      'Recommended: Wait for the signing fix',
      ':::',
    ].join('\n'),
  });

  const { defaultBrowserType: _b, ...iphone } = devices['iPhone 15'];
  const phoneCtx = await browser.newContext({ ...iphone, colorScheme: 'light' });
  const phone = await phoneCtx.newPage();
  const seen: string[] = [];
  phone.on('filechooser', () => seen.push('filechooser'));
  phone.on('pageerror', (error) => seen.push(`error: ${error.message}`));
  await phone.goto(`${started.stdout.trim()}#thread=${chat}`);
  const phonePane = phone.locator('section.ib-pane[data-co-chat]').first();
  await expect(phonePane.locator('article.ib-message').first()).toBeVisible({ timeout: 30_000 });
  await phone.waitForTimeout(1500);
  const card = phonePane.getByText('Wait for the signing fix', { exact: true }).first();
  await card.scrollIntoViewIfNeeded();
  await card.tap();
  await phone.waitForTimeout(1200);
  const dir = join(repo, '.local/proof');
  mkdirSync(dir, { recursive: true });
  await phone.screenshot({ path: join(dir, 'probe-webkit-0-picked.png') });
  const write = phonePane.locator('[data-reply-button]').first();
  console.log('PROBE write text', JSON.stringify(await write.textContent()));
  const pb = (await write.boundingBox())!;
  for (const [label, x] of [['words', pb.x + 40], ['picks', pb.x + pb.width - 30]] as const) {
    const at = { x, y: pb.y + pb.height / 2 };
    const hit = await phone.evaluate(({ x, y }) => {
      const out: string[] = [];
      for (let e = document.elementFromPoint(x, y) as HTMLElement | null; e && out.length < 5; e = e.parentElement) out.push(`${e.tagName.toLowerCase()}.${String(e.className).split(' ').slice(0, 2).join('.')}`);
      return out.join(' < ');
    }, at);
    console.log('PROBE', label, JSON.stringify(at), 'hit', hit);
  }
  const at = { x: pb.x + 40, y: pb.y + pb.height / 2 };
  await phone.touchscreen.tap(at.x, at.y);
  await phone.waitForTimeout(1000);
  const after = await phone.evaluate(() => ({ active: `${document.activeElement?.tagName}.${String((document.activeElement as HTMLElement)?.className).slice(0, 60)}`, rbox: !!document.querySelector('section.ib-pane[data-co-chat] .ib-rbox'), pane: !!document.querySelector('[data-attachment-pane]'), dialogs: [...document.querySelectorAll('dialog[open]')].map((d) => d.className).join('|'), hash: location.hash }));
  console.log('PROBE after', JSON.stringify(after), seen.join(','));
  await phone.screenshot({ path: join(dir, 'probe-webkit-1-after-tap.png') });
  await phoneCtx.close();
  fake.stopAll();
  await desk.close();
});
