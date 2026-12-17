/** Scratch: pictures of a coordinator's chat for the owner. FEED_SHOTS=<dir>. Not for main. */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealClaudeConfig } from '../helpers/real-data-dir';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakeClaude } from '../helpers/fake-claude';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.FEED_SHOTS ?? join(repo, 'shots'));

test.afterAll(async () => removeInboxScratch());

test('owner pictures', async ({ browser }) => {
  test.setTimeout(300_000);
  const root = inboxScratch('plannotator-owner-pictures-');
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  const configDir = refuseRealClaudeConfig(join(root, 'claude-config'), 'zz-owner-pictures.spec');
  for (const dir of [join(root, 'home'), bin, dataDir, configDir, shots]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'plannotator@plannotator': true } }));
  writeFileSync(join(configDir, '.claude.json'), '{}');
  const fake = installFakeClaude({ bin, state: join(root, 'fake-claude'), config: { workMs: 300, body: 'On it. I am starting with harbor\'s release branch, then fern-api and quill-docs.' } });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    experimental: { coordinator: true }, inboxLaunch: { enabled: true, fullPermissions: false }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'],
  }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, CLAUDE_CONFIG_DIR: configDir, PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const project = (name: string) => {
    const dir = join(home, 'code', name);
    mkdirSync(dir, { recursive: true });
    spawnSync('/usr/bin/git', ['init', '-q'], { cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: home } });
    return dir;
  };
  const harbor = project('harbor');
  const fern = project('fern-api');
  const quill = project('quill-docs');
  const chart = join(harbor, 'installs-since-beta.png');
  const art = await browser.newPage({ viewport: { width: 1080, height: 410 } });
  const bars = [['Mac, Apple silicon', 412, 530], ['Mac, Intel', 133, 290], ['Windows', 248, 310], ['Linux', 96, 120], ['From the old page', 41, 160]];
  await art.setContent(`<body style="margin:0;padding:30px 32px;background:#fff;font:20px system-ui;color:#222">
    <div style="font-weight:650;font-size:21px;margin-bottom:14px">Installs per day since the 2.4 beta, and how many opened without a warning</div>
    <div style="display:flex;gap:22px;margin-bottom:22px;font-size:17px"><span><b style="display:inline-block;width:14px;height:14px;background:#2f74d0"></b> Opened cleanly</span><span><b style="display:inline-block;width:14px;height:14px;background:#d0d0d0"></b> Warned or failed</span></div>
    ${bars.map(([n, a, b]) => `<div style="display:flex;align-items:center;margin:10px 0"><span style="width:230px">${n}</span><span style="display:inline-block;height:20px;width:${(a as number) * 0.9}px;background:#2f74d0"></span><span style="display:inline-block;height:20px;width:${((b as number) - (a as number)) * 0.9}px;background:#d0d0d0;margin-left:2px"></span><span style="margin-left:12px">${a} of ${b}</span></div>`).join('')}
  </body>`);
  await art.screenshot({ path: chart });
  await art.close();
  const mcp = async (dir: string, args: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: dir, ...args } } }),
    });
    const text = await res.text();
    expect(res.ok, text).toBe(true);
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string; questions?: { key: string }[] } } }).result.structuredContent;
  };
  await mcp(harbor, { body: 'harbor is ready.', agent_session: 'ses-harbor-seed', agent_host: 'claude-code' });

  const desk = await browser.newContext({ viewport: { width: 1900, height: 1100 }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce' });
  const page = await desk.newPage();
  await page.goto(url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.getByRole('textbox', { name: 'Message' }).fill('Get harbor 2.4 out this week, with fern-api\'s rate limits and quill-docs\' install steps in step with it. Tell me here what needs me.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Release desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => fake.wakes().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const first = fake.wakes()[0]!;
  const pane = page.locator('section.ib-pane[data-co-chat]').first();
  const articles = pane.locator('article.ib-message:not([data-co-first])');
  await expect(articles).toHaveCount(2, { timeout: 30_000 });
  fake.configure({ silent: true });
  const chat = (await pane.getAttribute('data-thread-id'))!;
  const chatId = () => chat;
  const as = (body: string, more: Record<string, unknown> = {}) => mcp(harbor, { reply_to: chatId(), agent_session: first.sessionId, agent_host: 'claude-code', body, ...more });
  const verb = async (body: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'claude-code', session: first.sessionId }, ...body }) });
    expect(res.ok, await res.text()).toBe(true);
  };

  // Its threads: one in each project.
  const rates = await mcp(fern, { agent_session: 'ses-fern', agent_host: 'claude-code', subject: 'Rate limits for free accounts',
    body: 'The limits are in and the checks pass, except two that assume the old numbers.\n\n:::question\nShould free accounts get 60 or 120 requests a minute?\n\n- [ ] 60 a minute, as today\n- [ ] 120 a minute, as the pricing page says\n:::' });
  const steps = await mcp(quill, { agent_session: 'ses-quill', agent_host: 'codex', subject: 'Install steps for 2.4', body: 'The install page now says what 2.4 asks for. One read by a person before it goes live.' });
  const page2 = await mcp(harbor, { agent_session: 'ses-site', agent_host: 'claude-code', subject: 'New download page', body: 'The download page offers the right build for the computer it is opened on.' });
  for (const t of [rates, steps, page2]) await verb({ verb: 'adopt', thread: t.thread_id });

  const send = async (words: string) => {
    await pane.getByRole('textbox', { name: /^(Reply|Message)/ }).fill(words);
    await pane.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
    await expect(pane.locator('article[data-author="person"]:not([data-sending])').filter({ hasText: words.slice(0, 40) })).toHaveCount(1, { timeout: 30_000 });
    await expect(pane.locator('article[data-sending]')).toHaveCount(0, { timeout: 30_000 });
  };
  const youOne = 'I have been reading the harbor release notes and I think we are trying to ship too much at once. The signing fix and the new download page feel fine to me, but the fern-api rate limits feel rushed, and quill-docs still points people at the old install steps. Before we tag anything, can you check where each of them really stands and tell me plainly what is blocking, and what you would do?';
  await send(youOne);
  await as('**Checking all three now:** harbor\'s release branch, fern-api\'s rate limits and quill-docs\' install page. One summary when I have it.');
  await send('Also, Charlie Dunn asked whether the download page can wait a week. I would rather not hold the whole release for it, but if the new page breaks the installer on older Macs we should keep it out. Bob Tully knows the installer best, so ask him if you need to.');
  await as(`**Harbor can ship on Thursday; fern-api should wait a week.** Two of the three are ready, and the third waits on one decision from you. Bob Tully tried the installer on an older Intel Mac this morning and it opened without a warning.

## Where each project stands

| Project | Branch | Checks | What is left before it ships |
| --- | --- | --- | --- |
| harbor | release/2.4 | green | Apple signs the build |
| fern-api | rate-limits | 2 failing | The limit for free accounts |
| quill-docs | install-steps | green | One read by you |

![Installs per day since the 2.4 beta](${chart})

## What I would do

- **Ship harbor on Thursday.** The signing fix is in, and the build goes to Apple tonight.
- **Keep the download page in.** It does not touch the installer, so Charlie Dunn's worry does not apply to it.
- **Hold fern-api for a week.** Its limits change what customers see, so the question below is yours.`);
  const under = await as('One question from fern-api needs you before it can go on.');
  await verb({ verb: 'pass-up', item: `${rates.message_id}/${rates.questions![0]!.key}`, why: 'It changes what customers on the free plan see.' });
  await expect(articles).toHaveCount(7, { timeout: 30_000 });
  void under;
  // Read once, then open again: the pictures show a chat already read.
  await page.waitForTimeout(2500);
  await page.goto('about:blank');
  await page.goto(`${url.split('#')[0]}#thread=${chat}`);
  await expect(pane.locator('article.ib-message').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 5 && await pane.locator('[data-fold-step]').count(); i++) await pane.locator('[data-fold-step]').first().click();
  await expect(articles).toHaveCount(7, { timeout: 30_000 });

  const quiet = async (p: Page) => {
    const side = p.locator('.ib-side').first();
    if (await side.isVisible().catch(() => false)) await p.locator('.ib-co-navtoggle').first().click().catch(() => {});
    await p.mouse.move(900, 12);
    await expect.poll(() => p.locator('section.ib-pane[data-co-chat] .ib-body img').evaluateAll((all) => all.every((img) => (img as HTMLImageElement).naturalWidth > 0)), { timeout: 20_000 }).toBe(true);
    await p.waitForTimeout(900);
  };
  const top = async (p: Page, text: string) => {
    await p.locator('section.ib-pane[data-co-chat] article.ib-message').filter({ hasText: text }).first().evaluate((el) => {
      const feed = el.closest('.ib-pbody') as HTMLElement;
      feed.scrollTop += el.getBoundingClientRect().top - feed.getBoundingClientRect().top - 24;
    });
    await p.waitForTimeout(600);
  };
  const shoot = (p: Page, name: string) => p.screenshot({ path: join(shots, `${name}.png`) });

  await quiet(page);
  const hide = pane.getByRole('button', { name: 'Hide Threads' });
  const hideable = await hide.isVisible().catch(() => false);
  if (hideable) {
    await hide.click();
    await expect(page.locator('.ib-co-dock')).toBeHidden();
  }
  await quiet(page);
  await top(page, youOne.slice(0, 40));
  await shoot(page, hideable ? '1-chat-threads-closed' : '1-chat');
  await top(page, 'One question from fern-api');
  await shoot(page, hideable ? '1b-question-threads-closed' : '1b-question');
  if (hideable) {
    await pane.getByRole('button', { name: 'Show Threads' }).click();
    await expect(page.locator('.ib-co-dock')).toBeVisible();
    await quiet(page);
    await top(page, youOne.slice(0, 40));
    await shoot(page, '2-chat-threads-open');
    await pane.getByRole('button', { name: 'Hide Threads' }).click();
    await quiet(page);
  }
  await pane.locator('.ib-pbody').evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(600);
  await shoot(page, '3-welcome-goal');
  const sideways = await pane.locator('.ib-pbody').evaluate((el) => el.scrollWidth - el.clientWidth);
  writeFileSync(join(shots, 'facts.json'), JSON.stringify({ sideways, hideable }));

  const phoneCtx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' });
  const phone = await phoneCtx.newPage();
  await phone.goto(`${url}#thread=${chat}`);
  const phonePane = phone.locator('section.ib-pane[data-co-chat]').first();
  await expect(phonePane.locator('article.ib-message').first()).toBeVisible({ timeout: 30_000 });
  const step = phonePane.locator('[data-fold-step]');
  while (await step.count()) await step.first().click();
  await phone.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await phone.waitForTimeout(1200);
  await top(phone, youOne.slice(0, 40));
  await shoot(phone, '5-phone-chat');
  await top(phone, 'One question from fern-api');
  await shoot(phone, '6-phone-question');
  fake.stopAll();
  await phoneCtx.close();
  await desk.close();
});
