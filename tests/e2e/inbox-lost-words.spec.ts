/**
 * Four ways typed reply words were lost (a fresh reader's report, 2026-12-15), in a real browser against two linked
 * Inboxes. Each case runs on this computer's own thread and on one that lives on the other computer.
 *
 *  1. A Send that is refused while another window wrote: both texts are kept, the choice shown.
 *  2. Typing with no pause: the words are on disk before the typing stops.
 *  3. A reply longer than a draft holds, and the tab crashes: a new tab has the whole reply (IndexedDB).
 *  4. A guide's Write the reply, the reply box open with words just typed: every word is still there.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { FIXTURE_V1_LOCAL } from '../../packages/core/guide-format-fixtures';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string; agent: SimAgent }
let studio: Machine;
let macbook: Machine;
let context: BrowserContext;

function inbox(m: Pick<Machine, 'env' | 'root'>, ...args: string[]): string {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, at: string): Promise<T> => (await (await fetch(`${base(m)}${at}`)).json()) as T;

async function machine(name: string): Promise<Machine> {
  const root = inboxScratch(`plannotator-lost-words-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0',
    NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
  };
  const url = inbox({ env, root }, '--background');
  rememberInboxOf(dataDir);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code', cwd: root });
  const m = { name, root, dataDir, env, url, id: '', agent };
  m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health')).inbox_id;
  return m;
}

const pane = (p: Page) => p.locator('section.ib-pane');
const box = (p: Page) => pane(p).locator('.ib-rbox textarea');
/** The thread's reply draft on its own computer's disk. */
const onDisk = (m: Machine, id: string): string | null => {
  const file = join(m.dataDir, 'inbox', 'reply-drafts', `${id}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { body: string }).body : null;
};
const project = (m: Machine) => scratchProject(join(m.root, 'code'), 'billing-svc');
async function asked(m: Machine, subject: string): Promise<string> {
  return (await m.agent.send({ project_path: project(m), subject, body: `${subject} What should change?` })).thread_id as string;
}
/** The thread in Studio's window, its reply box open: by Reply, or by itself when it holds a draft (`drafted`). */
async function visit(p: Page, id: string, drafted = false): Promise<void> {
  await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/threads?machines=1')).includes(id), { timeout: 15_000 }).toBe(true);
  await p.goto(`${studio.url}#thread=${id}`);
  await expect(pane(p).locator('.ib-pfoot')).toBeVisible();
  await expect(pane(p)).toContainText('What should change?');
  if (!drafted) await pane(p).locator('.ib-pfoot [data-reply-button]').click();
  await expect(box(p)).toBeVisible();
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await machine('Studio');
  macbook = await machine('MacBook');
  inbox(studio, 'link', inbox(macbook, 'link', '--offer'), '--address', base(macbook), '--back', base(studio));
  await expect.poll(async () => (await read<{ machines: { id: string; marks?: string[] }[] }>(studio, '/api/inbox/machines')).machines.find((m) => m.id === macbook.id)?.marks?.includes('reply-drafts') ?? false, { timeout: 30_000 }).toBe(true);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
});

test.afterAll(async () => {
  try {
    for (const m of [studio, macbook]) await m?.agent.close().catch(() => {});
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

for (const where of ['this computer', 'the linked computer'] as const) {
  const owner = () => (where === 'this computer' ? studio : macbook);

  test(`1. ${where}: a refused Send while another window wrote keeps both texts`, async () => {
    const id = await asked(owner(), `Refund rules, ${where}.`);
    const page = await context.newPage();
    const other = await context.newPage();
    let refuse!: () => void;
    const gate = new Promise<void>((done) => (refuse = done));
    try {
      await visit(page, id);
      await box(page).fill('Words of the first window.');
      await expect.poll(() => onDisk(owner(), id), { timeout: 15_000 }).toBe('Words of the first window.');
      await visit(other, id, true);
      await page.route('**/messages/*/reply', async (route) => {
        await gate;
        await route.fulfill({ status: 400, json: { error: 'Not accepted.', code: 'validation_error' } });
      });
      await pane(page).getByRole('button', { name: 'Send', exact: true }).click();
      await box(other).fill('Words of the second window.');
      await expect.poll(() => onDisk(owner(), id), { timeout: 15_000 }).toBe('Words of the second window.');
      refuse();
      await expect(page.locator('[data-draft-conflict]')).toBeVisible({ timeout: 15_000 });
      await expect(box(page)).toHaveValue('Words of the first window.');
      await page.waitForTimeout(1500);
      expect(onDisk(owner(), id)).toBe('Words of the second window.');
    } finally {
      refuse();
      await page.close();
      await other.close();
    }
  });

  test(`2. ${where}: typing with no pause is saved along the way`, async () => {
    const id = await asked(owner(), `Typing on, ${where}.`);
    const page = await context.newPage();
    let saves = 0;
    page.on('request', (request) => (saves += request.method() === 'POST' && request.url().endsWith(`/threads/${id}/draft`) ? 1 : 0));
    try {
      await visit(page, id);
      let typing = true;
      let kept: string | null = null;
      const look = (async () => {
        while (typing) {
          kept = onDisk(owner(), id) ?? kept;
          await new Promise((done) => setTimeout(done, 50));
        }
      })();
      await box(page).pressSequentially('keep going '.repeat(8), { delay: 80 });
      typing = false;
      await look;
      expect(kept, 'words on disk while the keys still came').toMatch(/^keep going/);
      // About 7 s of keys: a save every 3 s, not one for each key.
      expect(saves).toBeLessThanOrEqual(4);
    } finally {
      await page.close();
    }
  });

  test(`3. ${where}: a reply longer than a draft holds outlives a crashed tab`, async () => {
    test.setTimeout(90_000);
    const id = await asked(owner(), `A long log, ${where}.`);
    const page = await context.newPage();
    const long = `The whole log. ${'x'.repeat(1_000_000)} The end.`;
    await visit(page, id);
    await box(page).fill('Short.');
    await expect.poll(() => onDisk(owner(), id), { timeout: 15_000 }).toBe('Short.');
    await box(page).fill(long);
    await expect(page.locator('[data-draft-too-long]')).toBeVisible();
    await page.waitForTimeout(1500);
    const cdp = await context.newCDPSession(page);
    void cdp.send('Page.crash').catch(() => {});
    await page.waitForEvent('crash');
    const next = await context.newPage();
    try {
      await visit(next, id, true);
      await expect.poll(async () => (await box(next).inputValue()) === long, { timeout: 30_000 }).toBe(true);
      await expect(next.locator('[data-draft-too-long]')).toBeVisible();
    } finally {
      await next.close();
      await page.close().catch(() => {});
    }
  });

  test(`4. ${where}: a guide's Write the reply keeps words just typed in the open box`, async () => {
    const m = owner();
    const sent = await m.agent.submitGuide({ project_path: project(m), snapshot: FIXTURE_V1_LOCAL, thread: 'lost-words-guide', subject: 'A guide to answer.', body: 'What should change?' });
    const page = await context.newPage();
    try {
      await visit(page, sent.thread_id as string);
      await box(page).fill('First.');
      await expect.poll(() => onDisk(m, sent.thread_id as string), { timeout: 15_000 }).toBe('First.');
      await box(page).press('End');
      await box(page).pressSequentially(' Then a line typed just now.');
      await page.evaluate((hash) => void (location.hash = hash), `#thread=${sent.thread_id}&guide=${sent.message_id}`);
      await page.locator('[data-review-write-reply]').click();
      await expect(page.locator('[data-review-write-reply]')).toHaveCount(0);
      await expect(box(page)).toHaveValue('First. Then a line typed just now.');
      await expect(box(page)).toBeFocused();
    } finally {
      await page.close();
    }
  });
}
