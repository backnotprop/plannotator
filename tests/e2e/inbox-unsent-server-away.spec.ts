/**
 * What a person wrote and has not sent outlives the Inbox going away: its server is stopped, a save or Send is tried,
 * the page is reloaded with nothing answering, the server starts again. So it does the tab being closed. On the thread's
 * own computer and on a linked one.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxEntryOf, mustSignalInbox } from '../helpers/inbox-process';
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

type Sent = { thread_id: string; message_id: string; attachments: { id: string }[] };
interface At { page: Page; sent: Sent; on: Computer; open: () => Promise<void> }

async function thread(browser: Browser, on: Computer, attachments: string[] = []): Promise<At> {
  const sent = (await claude.send({ project_path: project, subject: 'The checkout', body: 'Partial refunds stay out of the first version.', attachments })) as unknown as Sent;
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
  const page = await context.newPage();
  const open = async () => {
    await page.goto('about:blank');
    await page.goto(`${on.url.split('#')[0]}#thread=${sent.thread_id}`);
    await expect(message(page, sent)).toBeVisible({ timeout: 30_000 });
  };
  return { page, sent, on, open };
}

const message = (page: Page, sent: Sent) => page.locator(`[data-message-id="${sent.message_id}"]`).getByText('Partial refunds stay');
const popover = (page: Page) => page.locator('[data-comment-popover] textarea');
const reply = (page: Page) => page.locator('section.ib-pane [data-reply-row] textarea, section.ib-pane .ib-pfoot textarea').first();

async function comment(page: Page, on: ReturnType<typeof message>, words: string, x = 20): Promise<void> {
  await on.dblclick({ position: { x, y: 10 } });
  await page.locator('.annotation-toolbar button[aria-label="Comment"]').click();
  // Set as one paste would be: Playwright's fill takes over 20 s for the longest text here.
  await popover(page).evaluate((field, value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, words);
}

/** The person closes the tab. */
async function closeTab(page: Page): Promise<void> {
  page.on('dialog', (dialog) => void dialog.accept());
  // WebKit's own way of closing a tab never ends here: the page goes the same way, then the tab.
  await page.goto('about:blank');
  await page.close();
}
/** Another tab of the same browser, on the thread. */
async function newTab(at: At, more = ''): Promise<Page> {
  const page = await at.page.context().newPage();
  await page.goto(`${at.on.url.split('#')[0]}#thread=${at.sent.thread_id}${more}`);
  await expect(message(page, at.sent)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** The Inbox is back on its address, and the page, reloaded while nothing answered, is loaded again. */
async function away(at: At, during: () => Promise<void>): Promise<void> {
  await stopScratchInbox(at.on.dataDir);
  try {
    await during();
    await at.page.reload().catch(() => {});
    await at.page.waitForURL(/chrome-error/, { timeout: 5_000 }).catch(() => {});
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

  test(`${where}: a comment on a message's words, pressed while it is away, is saved once by itself when it is back`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { page, sent } = at;
    const list = async () => {
      await page.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
      return page.locator('[data-comments-list]');
    };
    await at.open();
    await comment(page, message(page, sent), 'Say why in the docs.');
    await away(at, async () => {
      await popover(page).press('ControlOrMeta+Enter');
      await expect(page.locator('section.ib-pane').getByText(/^The comment on “\S+” was not saved\.$/)).toBeVisible();
    });
    await at.open();
    await expect(page.locator(`[data-message-id="${sent.message_id}"] mark.annotation-highlight`)).toBeVisible();
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
    await expect(await list()).toContainText('Say why in the docs.');
    if (process.env.PLANNOTATOR_UNSENT_SHOTS) await page.screenshot({ path: join(process.env.PLANNOTATOR_UNSENT_SHOTS, `${on().name}.png`) });
    await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
    await at.open();
    await expect(await list()).toContainText('Say why in the docs.');
    await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
    expect(await saved(sent)).toEqual(['Say why in the docs.']);
    await page.context().close();
  });

  test(`${where}: a half-written comment on a message is back on its words after a reload`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { page, sent } = at;
    await at.open();
    await comment(page, message(page, sent), 'Half a thought');
    await away(at, async () => popover(page).fill('Half a thought about refunds'));
    await at.open();
    await page.locator('[data-comment-draft-badge]').click();
    await expect(popover(page)).toHaveValue('Half a thought about refunds');
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Half a thought about refunds']);
    await page.reload();
    await expect(message(page, sent)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
    await expect(page.locator('[data-comment-draft-badge]')).toHaveCount(0);
    await page.context().close();
  });

  test(`${where}: a comment that was saved, its answer lost, is never there or sent twice`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { page, sent } = at;
    await at.open();
    const isSave = (url: URL) => url.pathname.endsWith(`/messages/${sent.message_id}/annotations`);
    await page.route(isSave, async (route) => {
      await route.fetch();
      await route.abort();
    });
    await comment(page, message(page, sent), 'Say why in the docs.');
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
    await page.waitForTimeout(1_000);
    await page.unroute(isSave);
    await page.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
    const again = page.locator('[data-comment-try-again]');
    if (await again.count()) await again.click();
    await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
    await expect(page.locator('[data-annotation-row]')).toHaveCount(1);
    expect(await saved(sent)).toEqual(['Say why in the docs.']);
    await page.keyboard.press('Escape');
    await page.locator('section.ib-pane').getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(async () => (await mine(sent)).length, { timeout: 30_000 }).toBe(1);
    await page.reload();
    await expect(page.locator('section.ib-pane').getByText('Say why in the docs.')).toHaveCount(1, { timeout: 30_000 });
    await page.waitForTimeout(1_500);
    expect((await mine(sent)).length).toBe(1);
    await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
    await page.context().close();
  });

  test(`${where}: a comment on a file, pressed while it is away, is saved once by itself when it is back`, async ({ browser }) => {
    const at = await thread(browser, on(), ['SCOPE.md']);
    const { page, sent } = at;
    await at.open();
    await page.evaluate((id) => void (location.hash += `&file=${id}&view=side`), sent.attachments[0]!.id);
    await comment(page, page.locator('[data-attachment-pane]').getByText('Payment retries stop'), 'Why five?');
    await away(at, async () => {
      await popover(page).press('ControlOrMeta+Enter');
      await page.waitForTimeout(1_500);
    });
    await at.open();
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Why five?']);
    await page.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
    await expect(page.locator('[data-comments-list]')).toContainText('Why five?');
    await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
    expect(await saved(sent)).toEqual(['Why five?']);
    await page.context().close();
  });

  test(`${where}: a comment removed while no answer comes stays removed`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { page, sent } = at;
    await at.open();
    const isSave = (url: URL) => url.pathname.endsWith(`/messages/${sent.message_id}/annotations`);
    const isRemoval = (url: URL) => /\/annotations\/[^/]+\/remove$/.test(url.pathname);
    await page.route(isSave, async (route) => {
      await route.fetch();
      await route.abort();
    });
    await page.route(isRemoval, (route) => route.abort());
    await page.route((url) => url.pathname.endsWith(`/threads/${sent.thread_id}/attachments`), (route) => route.abort());
    await comment(page, message(page, sent), 'Say why in the docs.');
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
    await page.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
    await page.locator('[data-comments-list]').getByRole('button', { name: 'Remove' }).click();
    await expect(page.locator(`[data-message-id="${sent.message_id}"] mark.annotation-highlight`)).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(await saved(sent)).toEqual(['Say why in the docs.']);
    await page.unrouteAll();
    let refused = 0;
    await page.route(isRemoval, (route) => (refused++ === 0 ? route.fulfill({ status: 409, json: { code: 'session_mismatch', error: 'The Inbox restarted.' } }) : route.continue()));
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual([]);
    expect(refused).toBeGreaterThan(1);
    await at.open();
    await page.waitForTimeout(1_500);
    await expect(page.locator(`[data-message-id="${sent.message_id}"] mark.annotation-highlight`)).toHaveCount(0);
    await page.context().close();
  });

  test(`${where}: a comment not saved outlives its closed tab, and a new one saves it once by itself`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { sent } = at;
    await at.open();
    await comment(at.page, message(at.page, sent), 'Say why in the docs.');
    await stopScratchInbox(at.on.dataDir);
    try {
      await popover(at.page).press('ControlOrMeta+Enter');
      await expect(at.page.locator('section.ib-pane').getByText(/^The comment on “\S+” was not saved\.$/)).toBeVisible();
      await closeTab(at.page);
    } finally {
      cli(at.on, '--background');
      rememberInboxOf(at.on.dataDir);
    }
    if (at.on === studio) await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
    const page = await newTab(at);
    await page.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
    await expect(page.locator('[data-comments-list]')).toContainText('Say why in the docs.');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
    await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
    await closeTab(page);
    const last = await newTab(at);
    await last.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
    await expect(last.locator('[data-annotation-row]')).toHaveCount(1);
    await expect(last.locator('[data-comment-not-saved]')).toHaveCount(0);
    await last.context().close();
  });

  test(`${where}: a half-written comment stays in its open tab, is in another once that tab is closed, and is not back once saved`, async ({ browser }) => {
    const at = await thread(browser, on());
    const { sent } = at;
    await at.open();
    await comment(at.page, message(at.page, sent), 'Half a thought');
    const other = await newTab(at);
    await other.waitForTimeout(1_500);
    await expect(other.locator('[data-comment-draft-badge]')).toHaveCount(0);
    await closeTab(at.page);
    await other.reload();
    await other.locator('[data-comment-draft-badge]').click({ timeout: 30_000 });
    await expect(popover(other)).toHaveValue('Half a thought');
    await popover(other).press('ControlOrMeta+Enter');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Half a thought']);
    await closeTab(other);
    const last = await newTab(at);
    await last.waitForTimeout(1_500);
    await expect(last.locator('[data-comment-draft-badge]')).toHaveCount(0);
    expect(await saved(sent)).toEqual(['Half a thought']);
    await last.context().close();
  });

  test(`${where}: a half-written comment on a file is back in its box in a new tab`, async ({ browser }) => {
    const at = await thread(browser, on(), ['SCOPE.md']);
    const { sent } = at;
    const file = `&file=${sent.attachments[0]!.id}&view=side`;
    await at.open();
    await at.page.evaluate((more) => void (location.hash += more), file);
    await comment(at.page, at.page.locator('[data-attachment-pane]').getByText('Payment retries stop'), 'Why five?');
    await closeTab(at.page);
    const page = await newTab(at, file);
    await expect(popover(page)).toHaveValue('Why five?', { timeout: 30_000 });
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Why five?']);
    await page.context().close();
  });
}

test('a Send pressed while its comment waits for a linked computer that stopped answering says the comment waits', async ({ browser }) => {
  const at = await thread(browser, studio);
  const { page, sent } = at;
  await at.open();
  if (!(await reply(page).isVisible())) await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await reply(page).fill('Ship it on Friday.');
  await comment(page, message(page, sent), 'Say why in the docs.');
  const paused = await mustSignalInbox(inboxEntryOf(laptop.dataDir), laptop.root, 'SIGSTOP');
  try {
    await popover(page).press('ControlOrMeta+Enter');
    await page.locator('section.ib-pane').getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForTimeout(12_000);
  } finally {
    await mustSignalInbox(paused, laptop.root, 'SIGCONT');
  }
  await expect.poll(() => mine(sent), { timeout: 60_000 }).toEqual(['Ship it on Friday.']);
  await expect(page.locator('section.ib-pane .ib-dl-text').getByText('1 comment waits for your next reply')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
  await page.context().close();
});

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: a refused comment stops a Send by key at that comment in the list, with why; removed, the same key sends the rest`, async ({ browser }) => {
    const { page, sent, open } = await thread(browser, where === 'its own computer' ? laptop : studio);
    await open();
    await comment(page, message(page, sent), 'Say why in the docs.');
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
    // A linked computer refuses a text past what is held for it; its own computer takes any length, so it is made to refuse.
    const linked = where === 'a linked computer';
    const why = linked ? '256 KB' : 'No room for this comment.';
    if (!linked) await page.route((url) => url.pathname.endsWith('/annotations'), (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 422, json: { code: 'validation_error', error: why } }) : route.continue()));
    await comment(page, message(page, sent), `See the crash report.${'\n0  libskia.dylib  SkFont::textToGlyphs + 12'.repeat(linked ? 6_500 : 1)}`, 200);
    await popover(page).press('ControlOrMeta+Enter');
    await expect(page.locator('section.ib-pane .ib-pfoot .ib-error')).toContainText(why);
    await page.keyboard.press('ControlOrMeta+Enter');
    const stoppedAt = page.locator('[data-comments-list] [data-annotation-row][aria-current]');
    await expect(stoppedAt).toContainText('See the crash report.');
    await expect(stoppedAt.locator('.ib-awhy')).toContainText(why);
    await expect(stoppedAt.locator('.ib-awhy')).toBeInViewport();
    expect(await mine(sent)).toEqual([]);
    await stoppedAt.getByRole('button', { name: 'Remove' }).click();
    await expect(page.locator('section.ib-pane .ib-error')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(async () => (await mine(sent)).length, { timeout: 30_000 }).toBe(1);
    expect((await mine(sent))[0]).toContain('Say why in the docs.');
    expect((await mine(sent))[0]).not.toContain('See the crash report.');
    await page.context().close();
  });
}

test('why a comment was refused goes once Try again saves it', async ({ browser }) => {
  const at = await thread(browser, laptop);
  const { page, sent } = at;
  await at.open();
  const isSave = (url: URL) => url.pathname.endsWith(`/messages/${sent.message_id}/annotations`);
  await page.route(isSave, (route) => route.fulfill({ status: 422, json: { code: 'validation_error', error: 'No room for this comment.' } }));
  await comment(page, message(page, sent), 'Say why in the docs.');
  await popover(page).press('ControlOrMeta+Enter');
  const why = page.locator('section.ib-pane .ib-pfoot').getByText('No room for this comment.');
  await expect(why).toBeVisible();
  await page.unroute(isSave);
  await page.locator('section.ib-pane').getByText('1 comment', { exact: true }).click();
  await page.locator('[data-comment-try-again]').click();
  await expect.poll(() => saved(sent), { timeout: 30_000 }).toEqual(['Say why in the docs.']);
  await expect(why).toHaveCount(0);
  await page.context().close();
});
