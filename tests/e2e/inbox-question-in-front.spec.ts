import { expect, test, type Page } from './inbox-test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { PAGE_OVERLAYS } from '../../packages/inbox/idleClock';
import { HERE_MS } from '../../packages/inbox/personHere';
import { stubPage } from './inbox-shared-events-world';
import { base, binary, computer, link, read, stopComputers, type Computer } from './linked-computers';

const proof = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(__dirname, '../../.local/proof')), 'question-in-front');
const QUIET = { rings: 0, loud: 0, silent: 0 };
const BELL = { rings: 1, loud: 0, silent: 1 };
type Heard = typeof QUIET;

const ask = (prompt: string) => ['One call before I go on.', '', ':::question', prompt, '', '- [ ] Yes', '- [ ] No', ':::'].join('\n');
const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}: the retry worker kept its key and backed off.`).join('\n\n');

async function setFront(page: Page, on: boolean): Promise<void> {
  await page.evaluate((v) => {
    Object.assign(window.__front, { visible: v, focused: v });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event(v ? 'focus' : 'blur'));
  }, on);
}
const count = (page: Page) =>
  page.evaluate(() => {
    const alerts = window.__noticeCalls.filter((n) => n.renotify);
    return { rings: window.__sound.oscillators / 4, loud: alerts.filter((n) => !n.silent).length, silent: alerts.filter((n) => n.silent).length };
  });
async function touch(page: Page): Promise<void> {
  await page.mouse.move(700, 300);
  await page.mouse.move(720, 320);
}

test.afterAll(stopComputers);

test('with the Inbox in front a question or new thread is heard once unless the person sees it arrive, on this computer and a linked one', async ({ browser, browserName }) => {
  test.setTimeout(420_000);
  const studio = await computer('Studio', { project: 'harbor', subject: 'Seed', body: 'Seed.' });
  const laptop = await computer('Laptop', { project: 'quill-docs', subject: 'Seed', body: 'Seed.' });
  await link(studio, laptop);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(stubPage, {});
  const page = await context.newPage();
  await page.goto(studio.url);
  await page.locator('[data-thread-id]').first().waitFor();
  const table: { computer: string; case: string; heard: Heard }[] = [];

  const go = async (hash: string) => {
    await page.evaluate((h) => void (location.hash = h), hash);
    await page.waitForTimeout(800);
  };

  for (const [name, where, project] of [['this computer', studio, 'harbor'], ['linked computer', laptop, 'quill-docs']] as [string, Computer, string][]) {
    const claude = await SimAgent.connect({ binary, env: where.env, name: 'Claude Code', host: 'claude-code' });
    const folder = scratchProject(join(where.root, 'code'), project);
    const send = (body: string, reply_to?: string) => claude.send({ project_path: folder, body, ...(reply_to ? { reply_to } : {}) }) as Promise<{ thread_id: string; message_id: string }>;
    const open = await send(long);
    const other = await send('Another thread.');
    const { example } = (await claude.guideBrief()) as { example: Record<string, unknown> };
    const guide = (await claude.submitGuide({ project_path: folder, ...example, reply_to: open.message_id } as never)) as { message_id: string };
    for (const id of [open.thread_id, other.thread_id]) await expect.poll(async () => (await fetch(`${base(studio)}/api/inbox/threads/${id}?machines=1`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, { timeout: 30_000 }).toBe(200);
    await page.waitForTimeout(1500);

    const run = async (label: string, want: Heard, act: () => Promise<unknown>) => {
      const before = await count(page);
      await act();
      await expect.poll(async () => (await count(page)).rings - before.rings, { timeout: 5_000 }).toBe(1).catch(() => {});
      await page.waitForTimeout(1200);
      const after = await count(page);
      const heard = { rings: after.rings - before.rings, loud: after.loud - before.loud, silent: after.silent - before.silent };
      table.push({ computer: name, case: label, heard });
      expect.soft(heard, `${name}: ${label}`).toEqual(want);
      await setFront(page, false);
    };
    const front = async (hash: string) => {
      await go(hash);
      if (!hash.includes('guide=')) await expect(page.locator(PAGE_OVERLAYS).filter({ visible: true })).toHaveCount(0);
      await setFront(page, true);
    };
    const feed = page.locator('.ib-pbody').first();
    const scroll = (end: boolean) => feed.evaluate((el, e) => void (el.scrollTop = e ? el.scrollHeight : 0), end);
    const inOpen = `thread=${open.thread_id}`;

    await front('');
    await page.locator('.ib-main h1').first().click();
    await run('question, on the list', BELL, () => send(ask('Ship it behind a flag?'), other.message_id));
    await front(inOpen);
    await run('question in another thread', BELL, () => send(ask('Keep the old window?'), other.message_id));
    await front(inOpen);
    await scroll(false);
    await touch(page);
    await run('question in the open thread, scrolled away', BELL, () => send(ask('Rotate the secret?'), open.message_id));
    await front(inOpen);
    await scroll(true);
    await page.waitForTimeout(HERE_MS + 1000);
    await touch(page);
    await run('question in the open thread, seen arriving', QUIET, () => send(ask('Cap the retries at three?'), open.message_id));
    await front(inOpen);
    await scroll(true);
    await page.waitForTimeout(HERE_MS + 1000);
    await run('question in the open thread, nobody at the computer', BELL, () => send(ask('Drop the refunds table?'), open.message_id));
    await front(`${inOpen}&guide=${guide.message_id}`);
    await touch(page);
    await run('question in the open thread, a guided review over it', BELL, () => send(ask('Merge the two workers?'), open.message_id));
    await front(inOpen);
    await scroll(true);
    await page.waitForTimeout(500);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await expect(page.locator('dialog[open]')).toBeVisible();
    await touch(page);
    await run('question in the open thread, search over it', BELL, () => send(ask('Pause the import?'), open.message_id));
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await front(inOpen);
    await touch(page);
    await run('new thread', BELL, () => send('Started on the index rebuild.'));
    await front('');
    const snooze = (ms: number) => page.evaluate(async ({ thread, ms }) => {
      const { serverSession } = await (await fetch('/api/inbox/threads')).json();
      const machine = (await (await fetch('/api/inbox/threads?machines=1')).json()).sections.flatMap((s: { threads: { thread_id: string; machine?: string }[] }) => s.threads).find((r: { thread_id: string }) => r.thread_id === thread)?.machine;
      const self = (await (await fetch('/api/inbox/threads?machines=1')).json()).self;
      const answer = await fetch(`/api/inbox/${machine && machine !== self ? `m/${machine}/` : ''}threads/${thread}/snooze`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serverSession, idempotency_key: `snooze-${thread}`, until: new Date(Date.now() + ms).toISOString() }) });
      if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`);
    }, { thread: other.thread_id, ms });
    await snooze(6_000);
    await page.waitForTimeout(3_000);
    await run('a snooze that ends while the person clicks', BELL, async () => {
      for (let i = 0; i < 6; i++) {
        await page.locator('.ib-main h1').first().click();
        await page.waitForTimeout(900);
      }
    });
    await front('');
    await touch(page);
    await run('plain reply in another thread', QUIET, () => send('Retried once more; same answer.', other.message_id));
    await claude.close();
  }
  const decision = (await read<{ decision_mode?: { on: boolean } }>(studio, '/api/inbox/settings')).decision_mode?.on;
  mkdirSync(proof, { recursive: true });
  writeFileSync(join(proof, `${browserName}.json`), JSON.stringify({ decision, table }, null, 2));
  for (const row of table) console.log(`${browserName} | ${row.computer} | ${row.case} | ${JSON.stringify(row.heard)}`);
  await context.close();
});
