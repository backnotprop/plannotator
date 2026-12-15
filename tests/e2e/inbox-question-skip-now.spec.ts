/**
 * Skip on a question card closes that card at once and wakes no one (the owner: "People want to skip … and not tell
 * the agent"), proved in a real browser against the compiled binary under a scratch HOME and PLANNOTATOR_DATA_DIR.
 *
 *  1. Skip on the first of two cards: the card draws skipped and read-only ("Skipped · <time>", Undo in its foot) with
 *     no Send; nothing waits in the reply box (no Edit draft, no draft count); the thread holds no reply of the person's
 *     (no wake), and the question is sent with no reply. The card below moves up by what the fold took, no more.
 *  2. Undo: the card is open again, Skip back on it.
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

test('Skip closes the card at once with no Send and no wake; Undo opens it again', async () => {
  const { page, claude, project } = world;
  const sent = await claude.send({ project_path: project, subject: 'fern-api release', body: BODY });
  const threadId = sent.thread_id as string;
  await page.goto(`${world.url}#thread=${threadId}`);
  const pane = page.locator('section.ib-pane');
  const cards = pane.locator(`[data-message-id="${sent.message_id as string}"] fieldset[data-question-key]`);
  const [first, second] = [cards.nth(0), cards.nth(1)];
  await expect(first).toHaveAttribute('data-question-status', 'open');
  const firstBefore = (await first.boundingBox())!;
  const secondBefore = (await second.boundingBox())!;

  // 1 · Skip: skipped and read-only at once, nothing in the draft, no reply in the thread.
  await first.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(first).toHaveAttribute('data-question-status', 'skipped');
  await expect(first.getByRole('button', { name: /^(Skip|Unskip)$/ })).toHaveCount(0);
  await expect(first).toContainText('Skipped ·');
  await expect(first.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(second).toHaveAttribute('data-question-status', 'open');
  await expect(pane.locator('.ib-pfoot').getByRole('button', { name: 'Edit draft', exact: true })).toHaveCount(0);
  await expect(page.locator('.ib-pfoot [data-draft-count]')).toHaveCount(0);
  const read = async () => (await (await page.request.get(new URL(`/api/inbox/threads/${threadId}`, world.url).href)).json()).thread as { messages: { id: string; author: { kind: string }; questions?: { key: string; state: string; sent_reply_id: string | null }[] }[] };
  const thread = await read();
  expect(thread.messages.filter((m) => m.author.kind === 'person')).toEqual([]);
  expect(thread.messages.find((m) => m.id === sent.message_id)!.questions!.map((q) => [q.state, q.sent_reply_id])).toEqual([['sent', null], ['open', null]]);
  // The card below moves up by what the fold took, no more.
  const firstAfter = (await first.boundingBox())!;
  const secondAfter = (await second.boundingBox())!;
  expect(Math.abs(secondBefore.y - secondAfter.y - (firstBefore.height - firstAfter.height))).toBeLessThanOrEqual(1);

  // 2 · Undo: open again, Skip back on it.
  await first.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(first).toHaveAttribute('data-question-status', 'open');
  await expect(first.getByRole('button', { name: 'Skip', exact: true })).toBeVisible();
  expect((await read()).messages.find((m) => m.id === sent.message_id)!.questions!.map((q) => q.state)).toEqual(['open', 'open']);
  expect(world.errors).toEqual([]);
});
