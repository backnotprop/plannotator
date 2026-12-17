/**
 * LOOKS (not for merge): pictures of a coordinator chat in the owner's look. Shares the probe's world; what changes a coordinator chat's height after its first draw, and where a person who scrolls
 * to the end right away ends up. Copied as -webkit.spec.ts for the WebKit project.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installFakePi } from '../helpers/fake-pi';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const TRIES = Number(process.env.PROBE_TRIES ?? 10);

let url = '';
let pi: ReturnType<typeof installFakePi>;
let call: (args: Record<string, unknown>) => Promise<string>;
let folder = '';

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('inbox-chat-end-probe-');
  const [home, dataDir, bin] = [join(root, 'home'), join(root, 'data'), join(root, 'bin')];
  const agentsHome = join(dataDir, 'agents-home');
  for (const dir of [home, dataDir, bin, agentsHome]) mkdirSync(dir, { recursive: true });
  pi = installFakePi({ bin, state: join(root, 'fake-pi'), home: agentsHome });
  pi.configure({ steps: [], hold: true, answer: 'Done.' });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxLaunch: { enabled: true }, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'], inboxRowsDefaults: 2, favicon: 'glass' }));
  markTourDecided(dataDir);
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: realpathSync(home),
    SHELL: pi.shell,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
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
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  mkdirSync(join(home, 'harbor'), { recursive: true });
  folder = realpathSync(join(home, 'harbor'));
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  writeFileSync(join(folder, 'plan.md'), '# Plan\n\nThree threads.\n');
  call = async (args) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', ...args } } }),
    });
    const text = await res.text();
    const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6);
    return (JSON.parse(json) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  };
});

test.afterAll(async () => {
  pi?.stopAll();
  await removeInboxScratch();
});

const QUESTIONS = 'Three threads are moving.\n\n:::question\nShip the docs tonight?\n\n- [ ] Yes\n- [ ] No\n:::\n\n:::question\nWhich release name?\n\n- [ ] Harbor\n- [ ] Quill\n:::';
const LONG = Array.from({ length: 14 }, (_, i) => `Thread ${i + 1}: the docs site rebuild is waiting on review, and the release notes draft needs one more pass before it ships.`).join('\n\n');
const BODIES = [
  'Short update: the docs build is green.',
  LONG,
  '## Status\n\n- Docs: ready\n- Notes: one more pass\n- Site: waiting on review\n\n```ts\nexport const ready = true;\n```',
  'The release notes now list every merged change since last week, grouped by area, with the risky ones first.',
];
const pane = (page: Page, chat: string) => page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);

/** kind new: a chat made a coordinator at its start. long: made a coordinator, then 60 more messages after it. */
async function makeChat(page: Page, session: string, kind: 'new' | 'long'): Promise<string> {
  const chat = await call({ agent_session: session, subject: `Release week ${session}`, body: kind === 'new' ? QUESTIONS : LONG, attachments: [join(folder, 'plan.md')] });
  await page.goto(`${url}#thread=${chat}`);
  await expect(pane(page, chat)).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async (thread) => {
    const { serverSession } = (await (await fetch('/api/inbox/coordinators')).json()) as { serverSession: string };
    await fetch('/api/inbox/coordinators', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread_id: thread, serverSession }) });
  }, chat);
  if (kind === 'long') for (let i = 0; i < 60; i++) await call({ agent_session: session, reply_to: chat, body: `${i + 1}. ${BODIES[i % BODIES.length]}` });
  return chat;
}

const firstDraw = (page: Page, chat: string) => expect(pane(page, chat).locator(':scope > .ib-pbody > *').first()).toBeAttached({ timeout: 30_000 });

const SHOTS = resolve(process.env.PROBE_SHOTS ?? join(repo, 'shots'));
async function ownerContext(browser: Browser, phone: boolean) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' }
    : { viewport: { width: 1900, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'reduce' });
  const origin = new URL(url).origin;
  await context.addCookies(['plannotator-theme=dark', 'plannotator-light-theme=plannotator', 'plannotator-dark-theme=plannotator', 'plannotator-inbox-sidebar-open=false']
    .map((c) => ({ name: c.split('=')[0]!, value: c.split('=')[1]!, url: origin })));
  return context;
}

for (const phone of [false, true]) {
  const name = phone ? 'phone' : '1900';
  test(`looks ${name}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const context = await ownerContext(browser, phone);
    const page = await context.newPage();
    try {
      mkdirSync(SHOTS, { recursive: true });
      for (const kind of ['new', 'long'] as const) {
        const chat = await makeChat(page, `ses-look-${name}-${kind}`, kind);
        await page.reload();
        await firstDraw(page, chat);
        await page.waitForTimeout(2500);
        const body = pane(page, chat).locator(':scope > .ib-pbody');
        if (kind === 'long') await body.evaluate((b) => void (b.scrollTop = b.scrollHeight));
        await page.mouse.move(phone ? 380 : 1700, phone ? 400 : 820).catch(() => undefined);
        await page.waitForTimeout(600);
        await page.screenshot({ path: join(SHOTS, `${name}-${kind}${kind === 'long' ? '-end' : ''}.png`) });
        if (kind === 'new') {
          await pane(page, chat).locator('[data-co-first]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await page.waitForTimeout(600);
          await page.screenshot({ path: join(SHOTS, `welcome-bubble-${name}.png`) });
        }
        if (kind === 'long') {
          await body.evaluate((b) => void (b.scrollTop = 0));
          await page.waitForTimeout(600);
          await page.screenshot({ path: join(SHOTS, `${name}-long-top.png`) });
        }
      }
    } finally {
      await context.close();
    }
  });
}
