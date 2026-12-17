/**
 * PROBE (not for merge): what changes a coordinator chat's height after its first draw, and where a person who scrolls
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
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxLaunch: { enabled: true } }));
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

/** Every frame for 5 s after the chat's first draw: the scroller's numbers and each child's height, changes only. */
const RECORD = () => {
  const w = window as unknown as { __rec: string[]; __t0: number };
  w.__rec = [];
  w.__t0 = -1;
  let prev = new Map<string, number>();
  let prevView = '';
  const keyOf = (el: Element, i: number) => {
    const data = [...el.attributes].filter((a) => a.name.startsWith('data-') && !/sighted|follow|seen/.test(a.name)).slice(0, 3).map((a) => `[${a.name}${a.value ? '=' + a.value.slice(0, 14) : ''}]`).join('');
    return `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className || '').split(/\s+/).slice(0, 2).join('.')}${data}#${i}`;
  };
  const tick = () => {
    const body = document.querySelector<HTMLElement>('section.ib-pane[data-thread-id]:not(.ib-co-page) > .ib-pbody');
    const now = performance.now();
    if (body && body.children.length > 0) {
      if (w.__t0 < 0) w.__t0 = now;
      const t = Math.round(now - w.__t0);
      if (t > 5000) return;
      const next = new Map<string, number>();
      [...body.children].forEach((el, i) => next.set(keyOf(el, i), Math.round((el as HTMLElement).offsetHeight)));
      const changes: string[] = [];
      for (const [k, h] of next) if (!prev.has(k)) changes.push(`+${k}=${h}`); else if (prev.get(k) !== h) changes.push(`~${k} ${prev.get(k)}->${h}`);
      for (const [k, h] of prev) if (!next.has(k)) changes.push(`-${k}(${h})`);
      const view = `st=${Math.round(body.scrollTop)} sh=${body.scrollHeight} ch=${body.clientHeight}`;
      if (changes.length || view !== prevView) w.__rec.push(`${t} ${view} left=${Math.round(body.scrollHeight - body.clientHeight - body.scrollTop)} ${prev.size === 0 ? `FIRST n=${next.size}` : changes.join(' ')}`);
      prev = next;
      prevView = view;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

async function contextOf(browser: Browser, phone: boolean) {
  return browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1900, height: 1000 }, deviceScaleFactor: 1 });
}

const firstDraw = (page: Page, chat: string) => expect(pane(page, chat).locator(':scope > .ib-pbody > *').first()).toBeAttached({ timeout: 30_000 });

for (const phone of [true, false]) {
  const name = phone ? 'phone' : 'desktop';
  for (const kind of ['new', 'long'] as const) {
    test(`record ${name} ${kind}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const context = await contextOf(browser, phone);
      const page = await context.newPage();
      try {
        const chat = await makeChat(page, `ses-rec-${name}-${kind}`, kind);
        await page.addInitScript(RECORD);
        for (let rep = 1; rep <= 2; rep++) {
          await page.reload();
          await firstDraw(page, chat);
          await page.waitForTimeout(5300);
          const rec = await page.evaluate(() => (window as unknown as { __rec: string[] }).__rec);
          for (const line of rec) console.log(`[rec ${name} ${kind} ${rep}] ${line}`);
        }
      } finally {
        await context.close();
      }
    });
    for (const wait of [0, 300, 1000]) {
      test(`person ${name} ${kind} ${wait}`, async ({ browser }) => {
        test.setTimeout(300_000);
        const context = await contextOf(browser, phone);
        const page = await context.newPage();
        try {
          const chat = await makeChat(page, `ses-p-${name}-${kind}-${wait}`, kind);
          const body = pane(page, chat).locator(':scope > .ib-pbody');
          const lefts: number[] = [];
          for (let i = 0; i < TRIES; i++) {
            await page.reload();
            await firstDraw(page, chat);
            if (wait) await page.waitForTimeout(wait);
            if (phone) {
              // A flick: the finger's moves, then the view runs on to the end.
              await body.evaluate((b) => {
                b.dispatchEvent(new Event('touchstart', { bubbles: true }));
                b.dispatchEvent(new Event('touchmove', { bubbles: true }));
                b.scrollTop = b.scrollHeight;
                b.dispatchEvent(new Event('touchend', { bubbles: true }));
              });
            } else {
              const box = (await body.boundingBox())!;
              await page.mouse.move(box.x + box.width / 2, box.y + 200);
              await page.mouse.wheel(0, 200_000);
            }
            await page.waitForTimeout(3000);
            lefts.push(await body.evaluate((b) => Math.round(b.scrollHeight - b.clientHeight - b.scrollTop)));
          }
          const short = lefts.filter((l) => l > 2);
          console.log(`[person ${name} ${kind} ${wait}ms] short ${short.length}/${lefts.length} lefts=${lefts.join(',')}`);
        } finally {
          await context.close();
        }
      });
    }
  }
}
