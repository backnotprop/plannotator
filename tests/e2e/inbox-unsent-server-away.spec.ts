/**
 * What a person wrote and has not sent outlives the Inbox going away: its server is stopped, a save or Send is tried,
 * the page is reloaded with nothing answering, the server starts again. On the thread's own computer and on a linked one.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { rememberInboxOf, stopScratchInbox } from './inbox-scratch';
import { base, binary, cli, computer, link, read, stateOf, stopComputers, type Computer } from './linked-computers';

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(240_000);
test.use({ actionTimeout: 15_000 });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  writeFileSync(join(project, 'SCOPE.md'), '# Scope\n\nPayment retries stop after five attempts.\n');
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

type Sent = { thread_id: string; message_id: string; attachments: { id: string; name: string }[] };
interface At { page: Page; sent: Sent; on: Computer; open: (file?: boolean) => Promise<void> }

async function thread(browser: Browser, on: Computer): Promise<At> {
  const sent = (await claude.send({ project_path: project, subject: 'The checkout', body: 'Partial refunds stay out of the first version.', attachments: ['SCOPE.md'] })) as unknown as Sent;
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
  const page = await context.newPage();
  const open = async (file = false) => {
    await page.goto(`${on.url.split('#')[0]}#thread=${sent.thread_id}${file ? `&file=${sent.attachments[0]!.id}&view=side` : ''}`);
    await expect(message(page, sent)).toBeVisible({ timeout: 30_000 });
    if (file) await expect(filePane(page).getByText('Payment retries stop')).toBeVisible({ timeout: 30_000 });
  };
  return { page, sent, on, open };
}

const message = (page: Page, sent: Sent) => page.locator(`[data-message-id="${sent.message_id}"]`).getByText('Partial refunds stay');
const filePane = (page: Page) => page.locator('[data-attachment-pane]');
const popover = (page: Page) => page.locator('[data-comment-popover] textarea');
const reply = (page: Page) => page.locator('section.ib-pane [data-reply-row] textarea, section.ib-pane .ib-pfoot textarea').first();

async function comment(page: Page, on: ReturnType<typeof message>, words: string): Promise<void> {
  await on.dblclick({ position: { x: 20, y: 10 } });
  await page.locator('.annotation-toolbar button[aria-label="Comment"]').click();
  await popover(page).fill(words);
}

/** The Inbox is back on its address, and the page, reloaded while nothing answered, is loaded again. */
async function away(at: At, during: () => Promise<void>): Promise<void> {
  await stopScratchInbox(at.on.dataDir);
  try {
    await during();
    await at.page.reload().catch(() => {});
  } finally {
    const url = cli(at.on, '--background');
    rememberInboxOf(at.on.dataDir);
    expect(new URL(url).origin).toBe(base(at.on));
  }
  if (at.on === studio) await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
}

const mine = async (sent: Sent): Promise<string[]> => {
  const found = await read<{ thread: { messages: { author: { kind: string }; body: string }[] } }>(laptop, `/api/inbox/threads/${sent.thread_id}`);
  return found.thread.messages.filter((one) => one.author.kind === 'person').map((one) => one.body);
};
const saved = async (sent: Sent): Promise<string[]> => {
  const found = await read<{ annotations: { annotation: { text?: string }; removed_at: string | null }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
  return found.annotations.filter((one) => !one.removed_at).map((one) => one.annotation.text ?? '');
};

for (const where of ['its own computer', 'a linked computer'] as const) {
  const on = () => (where === 'its own computer' ? laptop : studio);

  test(`${where}: reply words typed and sent while it is away are back, and go once`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { page, sent } = at;
    await at.open();
    if (!(await reply(page).isVisible())) await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Reply' }).click();
    await reply(page).fill('Ship it on');
    await page.waitForTimeout(1_000);
    await away(at, async () => {
      await reply(page).fill('Ship it on Friday.');
      await page.locator('section.ib-pane').getByRole('button', { name: 'Send', exact: true }).click();
      await page.waitForTimeout(2_000);
    });
    await at.open();
    await expect(reply(page)).toHaveValue('Ship it on Friday.');
    expect(await mine(sent)).toEqual([]);
    await page.locator('section.ib-pane').getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => mine(sent), { timeout: 30_000 }).toEqual(['Ship it on Friday.']);
    await page.reload();
    await page.waitForTimeout(3_000);
    expect(await mine(sent)).toEqual(['Ship it on Friday.']);
    await page.context().close();
  });

  for (const place of ['a message', 'a file'] as const) {
    const target = (at: At) => (place === 'a file' ? filePane(at.page).getByText('Payment retries stop') : message(at.page, at.sent));

    test(`${where}, ${place}: a comment pressed while it is away is kept, and saved once`, async ({ browser }) => {
      const at = await thread(browser, on());
      const { page, sent } = at;
      await at.open(place === 'a file');
      await away(at, async () => {
        await comment(page, target(at), 'Say why in the docs.');
        await popover(page).press('ControlOrMeta+Enter');
        await page.waitForTimeout(2_000);
        await page.screenshot({ path: test.info().outputPath('away.png') });
        await expect.soft(page.getByText('Say why in the docs.').or(popover(page)).first(), 'before the reload').toBeVisible();
      });
      await at.open(place === 'a file');
      await page.waitForTimeout(1_500);
      await page.screenshot({ path: test.info().outputPath('back.png') });
      const held = await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)) + [...document.querySelectorAll('textarea')].map((area) => area.value).join('|'));
      expect(held, 'after the reload').toContain('Say why in the docs.');
      expect((await saved(sent)).length).toBeLessThanOrEqual(1);
      await page.context().close();
    });

    test(`${where}, ${place}: a half-written comment is kept`, async ({ browser }) => {
      const at = await thread(browser, on());
      const { page } = at;
      await at.open(place === 'a file');
      await comment(page, target(at), 'Half a thought');
      await away(at, async () => popover(page).fill('Half a thought about refunds'));
      await at.open(place === 'a file');
      await page.waitForTimeout(1_500);
      const held = await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)) + [...document.querySelectorAll('textarea')].map((area) => area.value).join('|'));
      expect(held).toContain('Half a thought about refunds');
      await page.context().close();
    });
  }
}
