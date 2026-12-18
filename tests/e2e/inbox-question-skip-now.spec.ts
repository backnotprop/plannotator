/**
 * Skip on a question card closes that card at once and wakes no one (the owner: "People want to skip … and not tell
 * the agent"), proved in a real browser against the compiled binary under a scratch HOME and PLANNOTATOR_DATA_DIR.
 *
 *  1. Skip on the first of two cards: the card reads skipped ("Skipped · <time>") and stays usable, its button now
 *     Unskip; nothing waits in the reply box (no Edit draft, no draft count); the thread holds no reply of the person's
 *     (no wake), and the question is sent with no reply. The card does not move.
 *  2. Add note on that card: the skip and the note wait for the Send, which carries both.
 *  3. Skip and Unskip on the other card: open again.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const BODY = [
  'Two calls before fern-api ships.',
  '',
  ':::question',
  'Rename the client package?',
  '',
  '- [ ] Yes',
  '- [ ] No',
  ':::',
  '',
  ':::question',
  'Keep the v1 routes for a month?',
  '',
  '- [ ] Yes',
  '- [ ] No',
  ':::',
].join('\n');

let world: { url: string; claude: SimAgent; context: BrowserContext; page: Page; errors: string[]; project: string };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-skip-now-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world = { url: started.stdout.trim(), claude, context, page, errors, project: scratchProject(join(root, 'src'), 'fern-api') };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.claude.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('Skip wakes no one and leaves the card in place; a note on it goes to the agent with the Send; Unskip opens it again', async () => {
  const { page, claude, project } = world;
  const sent = await claude.send({ project_path: project, subject: 'fern-api release', body: BODY });
  const threadId = sent.thread_id as string;
  await page.goto(`${world.url}#thread=${threadId}`);
  const pane = page.locator('section.ib-pane');
  const cards = pane.locator(`[data-message-id="${sent.message_id as string}"] fieldset[data-question-key]`);
  const [first, second] = [cards.nth(0), cards.nth(1)];
  await expect(first).toHaveAttribute('data-question-status', 'open');
  const before = (await first.boundingBox())!;

  // 1 · Skip: skipped at once, nothing in the draft, no reply in the thread, the card where it was.
  await first.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(first).toHaveAttribute('data-question-status', 'skipped');
  await expect(first).toContainText('Skipped ·');
  await expect(first.getByRole('button', { name: 'Unskip', exact: true })).toBeFocused();
  await expect(first.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  await expect(second).toHaveAttribute('data-question-status', 'open');
  await expect(pane.locator('.ib-pfoot').getByRole('button', { name: 'Edit draft', exact: true })).toHaveCount(0);
  await expect(page.locator('.ib-pfoot [data-draft-count]')).toHaveCount(0);
  const read = async () => (await (await page.request.get(new URL(`/api/inbox/threads/${threadId}`, world.url).href)).json()).thread as { messages: { id: string; body: string; author: { kind: string }; questions?: { key: string; state: string; sent_reply_id: string | null }[] }[] };
  const states = async () => (await read()).messages.find((m) => m.id === sent.message_id)!.questions!.map((q) => q.state);
  const replies = async () => (await read()).messages.filter((m) => m.author.kind === 'person');
  await expect.poll(states).toEqual(['sent', 'open']);
  expect(await replies()).toEqual([]);
  expect(Math.abs((await first.boundingBox())!.y - before.y)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(repo, '.local/skip-open/1-skipped.png') });

  // 2 · A note on the skipped card: a draft, sent by the person's Send only.
  await first.getByRole('button', { name: 'Add note', exact: true }).click();
  await first.locator('textarea').last().fill('After the launch, please.');
  await expect.poll(states).toEqual(['picked', 'open']);
  expect(await replies()).toEqual([]);
  await page.screenshot({ path: join(repo, '.local/skip-open/2-note.png') });
  await pane.getByRole('button', { name: 'Send', exact: true }).last().click();
  await expect.poll(async () => (await replies()).length).toBe(1);
  expect((await replies())[0]!.body).toContain('Skipped\nNote: After the launch, please.');
  expect(await states()).toEqual(['sent', 'open']);
  await expect(first.getByRole('button', { name: /^(Unskip|Add note)$/ })).toHaveCount(0);

  // 3 · Skip and Unskip on the other: open again.
  await second.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect.poll(states).toEqual(['sent', 'sent']);
  await second.getByRole('button', { name: 'Unskip', exact: true }).click();
  await expect(second).toHaveAttribute('data-question-status', 'open');
  await expect.poll(states).toEqual(['sent', 'open']);
  expect(world.errors).toEqual([]);
});
