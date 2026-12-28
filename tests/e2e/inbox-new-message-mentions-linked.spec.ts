/**
 * `[[` in New message (issue #6622) between two linked computers, both ways: the thread mentioned is on one computer
 * and the agent in To on the other. What the agent is handed names the thread and how to read it, and an agent there
 * can open it with that id. A draft that mentions one keeps the mention through Delete and Undo.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { existsSync } from 'node:fs';
import { SimAgent } from '../../scripts/inbox-sim';
import { binary, computer, link, poll, read, stopComputers, type Computer, type Session } from './linked-computers';

const dialog = (page: Page) => page.locator('dialog[data-compose]');
const words = (page: Page) => dialog(page).locator('[data-compose-text] textarea');
const mention = (page: Page) => dialog(page).locator('[data-skill-ref-token^="ib-mention:"]');

async function openNewMessage(page: Page, c: Computer): Promise<void> {
  await page.goto(c.url);
  await page.locator('.ib-lbody [data-thread-id]').first().waitFor();
  await page.getByRole('button', { name: 'New message', exact: true }).first().click();
  await expect(dialog(page)).toBeVisible();
}

/** `[[query` typed at the caret, its one thread picked: the id its mention holds. */
async function pickThread(page: Page, before: string, query: string, title: string): Promise<string> {
  await words(page).click();
  await page.keyboard.type(`${before}[[${query}`);
  await expect(page.locator('[data-thread-picker] [data-thread-pick-part="title"]')).toHaveText([title]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(words(page)).toHaveValue(new RegExp(`^${before}${title}`));
  await expect(mention(page)).toHaveCount(1);
  return (await mention(page).getAttribute('data-skill-ref-token'))!.slice('ib-mention:'.length);
}

test('a thread on either computer, mentioned to an agent on the other one: it is told how to read it, and can', async ({ browser }) => {
  test.setTimeout(240_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const agents: SimAgent[] = [];
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Berth scheduler holds two ships', body: 'Fixed, with a test for each case.' });
    const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue backs off twice', body: 'Fixed, with a test for each case.' });
    await link(studio, laptop);
    const here: Session = { session: 'ses-studio-1', host: 'claude-code', project: 'harbor', label: 'Tide tables' };
    const there: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Webhook retries' };
    const heard = { studio: poll(studio, here, 20), laptop: poll(laptop, there, 20) };
    await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(here.session);
    await expect.poll(async () => JSON.stringify(await read(laptop, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(there.session);

    const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' })).newPage();
    page.setDefaultTimeout(30_000);
    // The window's computer, the agent's, the thread's.
    const ways = [
      { window: studio, to: laptop, session: there, got: heard.laptop.got, query: 'berth', title: 'Berth scheduler holds two ships' },
      { window: laptop, to: studio, session: here, got: heard.studio.got, query: 'retry queue', title: 'Retry queue backs off twice' },
      { window: studio, to: studio, session: here, got: heard.studio.got, query: 'retry queue', title: 'Retry queue backs off twice' },
    ];
    for (const [i, way] of ways.entries()) {
      await openNewMessage(page, way.window);
      const id = await pickThread(page, `Way ${i + 1}, do what `, way.query, way.title);
      await page.keyboard.type('did.');
      await dialog(page).locator('button[data-compose-to]').click();
      const other = dialog(page).locator(`[data-compose-switch="${way.to.id}"]`);
      const row = dialog(page).locator(`[data-compose-session="${way.session.session}"]`);
      await expect(row.or(other).first()).toBeVisible();
      if (!(await row.isVisible())) await other.click();
      await row.click();
      await expect(dialog(page).locator('[data-mention-unreadable]')).toHaveCount(0);
      await expect(mention(page)).toHaveCount(1);
      await dialog(page).getByRole('button', { name: /^Send$/ }).first().click();
      await expect(dialog(page)).toHaveCount(0);
      const handed = () => [...way.got.values()].find((body) => body.includes(`Way ${i + 1}, do what [thread 1: ${id}]`)) ?? '';
      await expect.poll(handed, { timeout: 30_000 }).toContain(`Read it with read_thread, thread_id ${id}.`);
      const agent = await SimAgent.connect({ binary, env: way.to.env, name: 'Claude Code', host: 'claude-code', cwd: way.to.root });
      agents.push(agent);
      expect(JSON.stringify(await agent.readThread(id))).toContain('Fixed, with a test for each case.');
    }

    await openNewMessage(page, studio);
    await pickThread(page, 'Later, compare ', 'retry queue', 'Retry queue backs off twice');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await page.goto(`${new URL(studio.url).origin}/#drafts`);
    await page.locator('[data-draft-delete]').click();
    await expect(page.locator('[data-draft-delete]')).toHaveCount(0);
    await page.locator('[data-toast-undo]').click();
    await page.locator('.ib-draft-open').click();
    await expect(mention(page)).toHaveCount(1);
    await page.context().close();
  } finally {
    for (const agent of agents) await agent.close().catch(() => {});
    await stopComputers();
  }
});
