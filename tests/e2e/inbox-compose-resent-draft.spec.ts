/**
 * New message's Send got no answer (the Inbox restarted, the connection dropped) and the page was reloaded: the draft
 * that waits is the same message, so sending it never makes a second thread, here or on a linked computer. One that
 * arrived is no draft any more; one whose words changed since is a new message.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { base, computer, link, poll, press, read, stopComputers, type Computer, type Session } from './linked-computers';

const HERE: Session = { session: 'ses-studio-1', host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix' };
const THERE: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'quill', label: 'Retry queue backoff' };
let studio: Computer;
let laptop: Computer;

test.describe.configure({ mode: 'default' });
test.setTimeout(120_000);

test.beforeAll(async () => {
  studio = await computer('Studio', { project: 'harbor', subject: 'Berth scheduler', body: 'Ready.' });
  laptop = await computer('Laptop', { project: 'quill', subject: 'Retry queue', body: 'Ready.' });
  await link(studio, laptop);
  poll(studio, HERE, 20);
  poll(laptop, THERE, 30);
  await expect.poll(async () => JSON.stringify(await read(laptop, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(THERE.session);
});
test.afterAll(stopComputers);

const draftsOf = async (words: string) => (await read<{ drafts: { id: string; body: string }[] }>(studio, '/api/inbox/drafts')).drafts.filter((d) => d.body.includes(words));
const drafts = async (words: string) => (await draftsOf(words)).length;
const threads = async (c: Computer, words: string) => {
  const list = await read<{ sections: { threads: { thread_id: string }[] }[] }>(c, '/api/inbox/threads');
  const ids = [...new Set(list.sections.flatMap((s) => s.threads.map((t) => t.thread_id)))];
  const read1 = (id: string) => read<{ thread?: { messages: { author: { kind: string }; body: string }[] } }>(c, `/api/inbox/threads/${id}`).catch(() => null);
  return (await Promise.all(ids.map(read1))).filter((t) => t?.thread?.messages.some((m) => m.author.kind === 'person' && m.body.includes(words))).length;
};

/** New message to `one`, sent; its answer never comes, and the Send itself gets there only when `arrives`. */
async function sendUnanswered(page: Page, one: Session, words: string, how: { arrives: boolean; savedBefore?: boolean }): Promise<{ path: string; body: Record<string, unknown> }> {
  await page.goto(studio.url);
  await page.getByRole('button', { name: 'New message', exact: true }).first().click();
  const dialog = page.locator('dialog[data-compose]');
  const to = dialog.locator('button[data-compose-to]');
  await expect(to).not.toHaveAttribute('data-loading', /.*/);
  await to.click();
  if (one === THERE) {
    const other = dialog.locator(`[data-compose-switch="${laptop.id}"]`);
    await other.waitFor({ timeout: 5_000 }).catch(() => {});
    if (await other.count()) await other.click();
  }
  await dialog.locator(`[data-compose-session="${one.session}"]`).click();
  let sent: { path: string; body: Record<string, unknown> } | null = null;
  const isSend = (url: URL) => /\/api\/inbox\/(m\/[^/]+\/)?messages$/.test(url.pathname);
  await page.route(isSend, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sent = { path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() };
    if (how.arrives) await route.fetch();
    await route.abort();
  });
  await dialog.getByRole('textbox', { name: 'Message' }).fill(words);
  if (how.savedBefore) await expect.poll(() => drafts(words)).toBe(1);
  await dialog.locator('[data-compose-send]').click();
  await expect(dialog.locator('[data-compose-error]')).toBeVisible();
  // The pause that keeps the words as a draft has passed, and the page goes.
  await page.waitForTimeout(1_500);
  await page.unroute(isSend);
  await page.goto('about:blank');
  return sent!;
}

/** The Drafts page after the reload: the draft with these words opened, and sent (with other words added, when given). False: no such draft. */
async function sendTheDraft(page: Page, words: string, more = ''): Promise<boolean> {
  await page.goto(`${studio.url.split('#')[0]}#drafts`);
  await expect(page.locator('[data-drafts-page]')).toBeVisible();
  const draft = (await draftsOf(words))[0];
  if (!draft) return false;
  await page.locator(`[data-draft-id="${draft.id}"] .ib-draft-open`).click();
  const dialog = page.locator('dialog[data-compose]');
  await expect(dialog.locator('button[data-compose-to]')).not.toHaveAttribute('data-loading', /.*/);
  if (more) await dialog.getByRole('textbox', { name: 'Message' }).fill(`${words} ${more}`);
  await expect(dialog.locator('[data-compose-send]')).not.toHaveAttribute('aria-disabled', 'true');
  await dialog.locator('[data-compose-send]').click();
  await expect(dialog).toHaveCount(0);
  return true;
}

async function withPage(browser: Browser, run: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(studio) }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('dialog', (dialog) => void dialog.accept());
  try {
    await run(page);
  } finally {
    await context.close();
  }
}

for (const where of ['here', 'on a linked computer'] as const) {
  const one = where === 'here' ? HERE : THERE;
  const on = () => (where === 'here' ? studio : laptop);

  test(`${where}: a message that arrived is one thread after a reload, and its draft is gone`, async ({ browser }) => {
    await withPage(browser, async (page) => {
      const words = `Keep the retry key, ${where}.`;
      await sendUnanswered(page, one, words, { arrives: true });
      await expect.poll(() => threads(on(), words)).toBe(1);
      const offered = await sendTheDraft(page, words);
      expect({ threads: await threads(on(), words), drafts: await drafts(words), offered }).toEqual({ threads: 1, drafts: 0, offered: false });
    });
  });

  test(`${where}: the draft sent while the first Send is still on its way is the same message; with other words it is a new one`, async ({ browser }) => {
    await withPage(browser, async (page) => {
      const words = `Move the berth list, ${where}.`;
      const late = await sendUnanswered(page, one, words, { arrives: false });
      expect(await sendTheDraft(page, words)).toBe(true);
      await expect.poll(() => threads(on(), words)).toBe(1);
      await press(studio, late.path, late.body);
      await page.waitForTimeout(1_000);
      expect({ threads: await threads(on(), words), drafts: await drafts(words) }).toEqual({ threads: 1, drafts: 0 });

      const first = `Name the export, ${where}.`;
      const lateFirst = await sendUnanswered(page, one, first, { arrives: false });
      expect(await sendTheDraft(page, first, 'By month.')).toBe(true);
      await press(studio, lateFirst.path, lateFirst.body);
      await expect.poll(() => threads(on(), first)).toBe(2);
    });
  });
}

test('on a linked computer: a draft saved before its Send is gone after a reload too', async ({ browser }) => {
  await withPage(browser, async (page) => {
    const words = 'Count the retries per queue.';
    await sendUnanswered(page, THERE, words, { arrives: true, savedBefore: true });
    await expect.poll(() => threads(laptop, words)).toBe(1);
    const offered = await sendTheDraft(page, words);
    expect({ threads: await threads(laptop, words), drafts: await drafts(words), offered }).toEqual({ threads: 1, drafts: 0, offered: false });
  });
});
