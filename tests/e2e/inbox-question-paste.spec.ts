/**
 * A picture pasted into a question card's answer (the owner, 2026-12-14: a picture pasted while writing a card's Other
 * went to the reply box), proved in a real browser against the compiled binary under a scratch HOME and
 * PLANNOTATOR_DATA_DIR. A real ClipboardEvent carries a PNG (a screenshot of the window).
 *
 *  1. Pasted into a single-choice card's Other: one tile in that card, none in the reply box, the Other words kept.
 *  2. Pasted into the reply box: it still goes to the reply.
 *  3. A reload keeps the card's tile, and its picture loads.
 *  4. Send: the reply carries one attachment, and the agent reads `**Attached images:**` with its path inside the
 *     data folder; the sent card's tile loads from the attachment.
 *  5. The same in decision mode.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const ask = (prompt: string) => ['The landing page is drafted.', '', ':::question', prompt, '', '- [ ] Dunes', '- [ ] Harbor at dusk', ':::'].join('\n');

interface World {
  url: string;
  dataDir: string;
  claude: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  harbor: string;
}

let world: World;

/** A real ClipboardEvent on the focused element, carrying a PNG as a screenshot arrives (image.png, no text). */
async function pastePng(page: Page, png: Buffer): Promise<void> {
  await page.evaluate((b64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, png.toString('base64'));
}

const loaded = (img: ReturnType<Page['locator']>) => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0);

/** What the agent read: one attachment, named under its question by its path inside the data folder. */
async function expectAgentGotIt(threadId: string): Promise<void> {
  const answer = await world.claude.nextReply(threadId, 20);
  const attachments = (answer.attachments ?? []) as { name: string; kind: string; path: string }[];
  expect(attachments.map((a) => a.kind)).toEqual(['image']);
  const line = /\*\*Attached images:\*\*\n- \[[^\]]+\] `([^`]+)`/.exec(answer.body as string);
  expect(line?.[1]).toBe(attachments[0]!.path);
  expect(realpathSync(line![1]!).startsWith(realpathSync(world.dataDir))).toBe(true);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-question-paste-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world = { url: started.stdout.trim(), dataDir, claude, context, page, errors, harbor: scratchProject(join(root, 'src'), 'harbor') };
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

test('a picture pasted into Other goes with that answer, stays after a reload, and Send gives it to the agent by its path', async () => {
  const { page, claude, harbor } = world;
  const sent = await claude.send({ project_path: harbor, subject: 'Hero image', body: ask('Which hero image for the landing page?') });
  const threadId = sent.thread_id as string;
  await page.goto(`${world.url}#thread=${threadId}`);
  const pane = page.locator('section.ib-pane');
  const cardOf = () => pane.locator(`[data-message-id="${sent.message_id as string}"] fieldset[data-question-key]`);
  const other = cardOf().locator('textarea[data-question-other]');
  await other.fill('This one, cropped');
  const png = await page.screenshot({ type: 'png' });

  // 1 · Into Other: the card's tile, none in the reply box, the words as typed.
  await other.focus();
  await pastePng(page, png);
  const cardTiles = cardOf().locator('[data-question-files] [data-compose-file]');
  await expect(cardTiles).toHaveCount(1);
  await expect(cardTiles.first()).toHaveAttribute('data-compose-file', 'done');
  await expect(page.locator('.ib-rbox [data-compose-file]')).toHaveCount(0);
  await expect(other).toHaveValue('This one, cropped');

  // 2 · Into the reply box: it goes to the reply, as before.
  await pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ }).first().click();
  const box = page.locator('.ib-rbox textarea').first();
  await box.focus();
  await pastePng(page, png);
  await expect(page.locator('.ib-rbox [data-compose-file]')).toHaveCount(1);
  await expect(cardTiles).toHaveCount(1);
  await page.locator('.ib-rbox .ib-cp-fx').first().click();
  await expect(page.locator('.ib-rbox [data-compose-file]')).toHaveCount(0);

  // 3 · A reload keeps the tile, and its picture loads.
  await page.reload();
  await expect(cardTiles).toHaveCount(1);
  await expect.poll(() => loaded(cardTiles.first().locator('img'))).toBe(true);

  // 4 · Send: one attachment, its path in what the agent reads; the sent card shows it from the attachment.
  await pane.locator('.ib-pfoot').getByRole('button', { name: /^Reply$|Edit draft$/ }).first().click();
  await page.locator('.ib-rbox textarea').first().fill('The cropped one, please.');
  await pane.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.ib-rbox')).toHaveCount(0);
  await expectAgentGotIt(threadId);
  const sentTile = cardOf().locator('[data-question-files] img');
  await expect(sentTile).toHaveAttribute('src', /\/attachments\/att_[^/]+\/image/);
  await expect.poll(() => loaded(sentTile)).toBe(true);
  expect(world.errors).toEqual([]);
});

test('decision mode: a picture pasted into Other goes with that answer and Send gives it to the agent', async () => {
  const { page, claude, harbor } = world;
  const sent = await claude.send({ project_path: harbor, subject: 'Footer image', body: ask('Which footer image?') }, { wakes: true });
  const threadId = sent.thread_id as string;
  await page.goto(`${world.url}#thread=${threadId}`);
  await expect(page.locator('section.ib-pane [data-open-questions]')).toBeVisible();
  if (!(await page.locator('[data-open-questions-list]').isVisible())) await page.locator('section.ib-pane [data-open-questions]').click();
  await page.locator('[data-thread-decide]').click();
  const dialog = page.locator('[data-decision-mode]');
  const card = dialog.locator('[data-decision-card]');
  const other = card.locator('textarea[data-question-other]');
  await other.fill('The harbor one');
  await other.focus();
  await pastePng(page, await page.screenshot({ type: 'png' }));
  const tiles = card.locator('[data-question-files] [data-compose-file]');
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAttribute('data-compose-file', 'done');
  await expect(other).toHaveValue('The harbor one');
  await dialog.locator('[data-decision-send]').click();
  await expectAgentGotIt(threadId);
  expect(world.errors).toEqual([]);
});
