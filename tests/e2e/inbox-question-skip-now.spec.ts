/**
 * Skip on a question card closes that card at once and wakes no one (the owner: "People want to skip … and not tell
 * the agent"), proved in a real browser against the compiled binary under a scratch HOME and PLANNOTATOR_DATA_DIR.
 *
 *  1. Skip on the first of two cards: the card reads "Skipped" and when, small, the keyboard on the arrow that opens it
 *     whole, its button now Unskip; nothing waits in the reply box (no Edit draft, no draft count); the thread holds no reply of the person's
 *     (no wake), and the question is sent with no reply. The card does not move.
 *  2. Add note on that card: the skip and the note wait for the Send, which carries both.
 *  3. Skip and Unskip on the other card: open again.
 *  4. A pick on a phone, and a card its agent closes on screen, leave what is under them in place.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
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
  await expect(first.locator('[data-question-status-line]').filter({ hasText: /^Skipped\s*\d{1,2}:\d{2} [AP]M$/ })).toBeVisible();
  const whole = (card: typeof first) => card.getByRole('button', { name: 'Show the whole question' });
  await expect(whole(first)).toBeFocused();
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
  await whole(first).click();
  await expect(first.getByRole('button', { name: 'Unskip', exact: true })).toBeVisible();
  await first.getByRole('button', { name: 'Add note', exact: true }).click();
  await first.locator('textarea').last().fill('After the launch, please.');
  await expect.poll(states).toEqual(['picked', 'open']);
  expect(await replies()).toEqual([]);
  await page.screenshot({ path: join(repo, '.local/skip-open/2-note.png') });
  await pane.getByRole('button', { name: 'Send', exact: true }).last().click();
  await expect.poll(async () => (await replies()).length).toBe(1);
  expect((await replies())[0]!.body).toContain('Skipped\nNote: After the launch, please.');
  expect(await states()).toEqual(['sent', 'open']);
  // Sent, it takes no more, opened whole too.
  if (await whole(first).isVisible()) await whole(first).click();
  await expect(first.getByRole('button', { name: 'Show only the answer' })).toBeVisible();
  await expect(first.getByRole('button', { name: /^(Unskip|Add note)$/ })).toHaveCount(0);
  await expect(first.locator('input:enabled, textarea:enabled')).toHaveCount(0);

  // 3 · Skip and Unskip on the other: open again.
  await second.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect.poll(states).toEqual(['sent', 'sent']);
  await whole(second).click();
  await second.getByRole('button', { name: 'Unskip', exact: true }).click();
  await expect(second).toHaveAttribute('data-question-status', 'open');
  await expect.poll(states).toEqual(['sent', 'open']);
  expect(world.errors).toEqual([]);
});

const places = (page: Page) => page.evaluate(() => [...document.querySelectorAll('section.ib-pane [data-question-key]')].map((card) => {
  const top = (el: Element | null) => (el ? el.getBoundingClientRect().top : null);
  return { card: top(card), option: top(card.querySelector('[data-question-option]')) };
}));

for (const width of [390, 375, 360]) {
  test(`a phone, ${width} wide: a pick and a note move nothing under the card's first line`, async ({ browser }) => {
    const sent = await world.claude.send({ project_path: world.project, subject: `Phone ${width}`, body: BODY });
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${sent.thread_id as string}`);
    const card = page.locator('section.ib-pane fieldset[data-question-key]').first();
    await expect(card).toBeVisible();
    await page.waitForTimeout(500);
    const before = await places(page);
    await card.locator('[data-question-option]').first().click();
    await expect(card.locator('[data-question-status-line]')).toHaveText(/^Picked\s*\d{1,2}:\d{2} [AP]M$/);
    await page.waitForTimeout(300);
    const after = await places(page);
    for (const [i, at] of before.entries()) {
      expect(Math.abs(after[i]!.card! - at.card!), `card ${i}`).toBeLessThanOrEqual(1);
      expect(Math.abs(after[i]!.option! - at.option!), `choices of ${i}`).toBeLessThanOrEqual(1);
    }
    await context.close();
  });
}

for (const how of ['answered_in_reply', 'supersedes'] as const) {
  for (const [width, height, phone] of [[1280, 900, false], [1280, 1000, false], [390, 844, true]] as const) {
    test(`a card its agent closes on screen (${how}), ${width}x${height}: the next question stays where it is`, async ({ browser }) => {
      const { claude, project } = world;
      const sent = await claude.send({ project_path: project, subject: `Closed ${how} ${width}x${height}`, body: BODY });
      const threadId = sent.thread_id as string;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: 'light' });
      const page = await context.newPage();
      await page.goto(`${world.url}#thread=${threadId}`);
      await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
      await page.getByRole('textbox', { name: 'Reply to Claude Code' }).fill('Yes, rename it.');
      await page.locator('.ib-pfoot').getByRole('button', { name: 'Send', exact: true }).click();
      const reply = await claude.nextReply(threadId, 20);
      await page.waitForTimeout(1_500);
      const next = page.locator('section.ib-pane [data-question-key]').nth(1);
      const gap = () => next.evaluate((el) => {
        const first = document.querySelector('section.ib-pane [data-question-key]')!;
        return el.getBoundingClientRect().top - first.getBoundingClientRect().top;
      });
      const before = await gap();
      const ref = `${sent.message_id as string}/${(sent.questions as { key: string }[])[0]!.key}`;
      await claude.send({ project_path: project, reply_to: how === 'supersedes' ? (sent.message_id as string) : String(reply.id), body: 'Got it.', [how]: how === 'supersedes' ? [ref] : [{ question: ref }] });
      const closed = page.locator('section.ib-pane [data-question-key]').first();
      await expect(closed).toHaveAttribute('data-question-state', how === 'supersedes' ? 'superseded' : 'answered_in_reply');
      await page.waitForTimeout(500);
      expect(Math.abs((await gap()) - before)).toBeLessThanOrEqual(1);
      if (how === 'supersedes') await expect(closed.locator('[data-replaced-row]')).toContainText('Claude Code');
      mkdirSync(join(repo, '.local/t/shots'), { recursive: true });
      await page.screenshot({ path: join(repo, `.local/t/shots/closed-${how}-${width}x${height}.png`) });
      // Its arrow makes it its question and answer.
      await closed.locator('[data-question-fold]').click();
      await expect(closed).toHaveAttribute('data-question-folded', '');
      await context.close();
    });
  }
}
