/**
 * Several Inboxes over two computers linked both ways: from each window, the other's thread moves and comes back with
 * Undo, and its agent is put in an Inbox; a move made while the other computer is away waits for it. What can regress:
 * a move that works only on this computer's own threads, one drawn as made and never sent, a search of every Inbox
 * that leaves out the other computer's threads, the introduction shown again on each computer, or an only Inbox's name
 * that stays on the computer it was given on.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stopScratchInbox } from './inbox-scratch';
import { base, binary, cli, computer, link, poll, press, read, stateOf, stopComputers, type Computer } from './linked-computers';

test.setTimeout(240_000);
test.use({ actionTimeout: 15_000 });

let studio: Computer;
let laptop: Computer;
let home = '';

const INTRO = '2026-12-01T10:00:00.000Z';
const several = (introduced: boolean) => ({ dataDir }: { dataDir: string }) => {
  const config = join(dataDir, 'config.json');
  const saved = JSON.parse(readFileSync(config, 'utf8'));
  writeFileSync(config, JSON.stringify({ ...saved, inboxMultipleInboxes: true, inboxReveals: { ...saved.inboxReveals, inboxes: introduced ? { shownAt: INTRO } : undefined } }));
};
const introducedOn = (c: Computer): string | undefined =>
  ['config.json', 'state.json'].map((name) => join(c.dataDir, name)).filter((file) => existsSync(file)).map((file) => JSON.parse(readFileSync(file, 'utf8')).inboxReveals?.inboxes?.shownAt).find(Boolean);
const rowOf = async (c: Computer, subject: string) =>
  (await read<{ sections: { threads: { subject: string; inbox?: string }[] }[] }>(c, '/api/inbox/threads')).sections.flatMap((s) => s.threads).find((row) => row.subject === subject);
const row = (page: Page, subject: string) => page.locator('[data-thread-id]').filter({ hasText: subject });
const toast = (page: Page) => page.locator('.ib-tell').first();
async function windowOf(browser: Browser, c: Computer): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 } })).newPage();
  await page.goto(c.url);
  return page;
}
async function moveHome(page: Page, subject: string): Promise<void> {
  await row(page, subject).first().click({ button: 'right' });
  await page.locator('[data-move-inbox-item]').click();
  await page.locator(`[data-move-inbox="${home}"]`).click();
}

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await computer('Studio', { project: 'quill', subject: 'Glossary pass', body: '41 terms.' }, several(true));
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Rollback order', body: 'Ready.' }, several(false));
  expect(introducedOn(laptop)).toBeUndefined();
  await link(studio, laptop);
  await press(studio, '/api/inbox/inboxes', { name: 'Home', colour: 'green' });
  home = (await read<{ inboxes: { id: string; name: string }[] }>(studio, '/api/inbox/inboxes')).inboxes.find((one) => one.name === 'Home')!.id;
  await expect.poll(async () => (await read<{ inboxes?: { id: string }[] }>(laptop, '/api/inbox/threads')).inboxes?.some((one) => one.id === home), { timeout: 30_000 }).toBe(true);
});
test.afterAll(stopComputers);

test('the introduction shown on one computer is shown on both', async () => {
  await expect.poll(() => introducedOn(laptop), { timeout: 30_000 }).toBe(INTRO);
});

test('from each window, the other computer’s thread moves and Undo brings it back', async ({ browser }) => {
  for (const [here, there, subject] of [[studio, laptop, 'Rollback order'], [laptop, studio, 'Glossary pass']] as const) {
    const page = await windowOf(browser, here);
    await moveHome(page, subject);
    await expect(toast(page)).toContainText('Moved to Home');
    await expect(row(page, subject)).toHaveCount(0);
    await expect.poll(async () => (await rowOf(there, subject))?.inbox).toBe(home);
    await toast(page).getByRole('button', { name: /^Undo/ }).click();
    await expect(row(page, subject).first()).toBeVisible();
    await expect.poll(async () => (await rowOf(there, subject))?.inbox).not.toBe(home);
    await page.context().close();
  }
});

test('the other computer’s agent is put in another Inbox', async ({ browser }) => {
  const session = 'ses-several-laptop';
  poll(laptop, { session, host: 'claude-code', project: 'harbor', label: 'Harbor helper' }, 5);
  const page = await windowOf(browser, studio);
  const agent = page.locator('[data-sidebar-agent]').filter({ hasText: 'Harbor helper' });
  await expect(agent).toBeVisible({ timeout: 30_000 });
  await agent.hover();
  await agent.locator('[data-agent-more]').click();
  await page.locator('[data-agent-inboxes]').click();
  await page.locator(`[data-agent-inbox="${home}"]`).click();
  await expect(page.locator(`[data-agent-inbox="${home}"]`)).toHaveAttribute('aria-checked', 'true');
  const inboxes = async () => (await read<{ agents: { agents: { session: string; inboxes?: string[] }[] }[] }>(laptop, '/api/inbox/threads')).agents.flatMap((group) => group.agents).find((one) => one.session === session)?.inboxes;
  await expect.poll(inboxes).toContain(home);
  await page.context().close();
});

test('a move made while the other computer is away waits for it, and is made when it is back', async ({ browser }) => {
  const page = await windowOf(browser, studio);
  await expect(row(page, 'Rollback order').first()).toBeVisible();
  await stopScratchInbox(laptop.dataDir);
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).not.toBe('online');
  await moveHome(page, 'Rollback order');
  await expect(toast(page)).toContainText('when Laptop is back');
  await expect(row(page, 'Rollback order')).toHaveCount(0);
  await page.reload();
  await expect(row(page, 'Glossary pass').first()).toBeVisible();
  await expect(row(page, 'Rollback order')).toHaveCount(0);
  laptop.url = cli(laptop, '--background');
  expect(base(laptop)).toBeTruthy();
  await expect.poll(async () => (await rowOf(laptop, 'Rollback order'))?.inbox, { timeout: 60_000 }).toBe(home);

  // Search here leaves it out, offers every Inbox, says where it is, and opens it there.
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('online');
  await page.keyboard.press('/');
  await page.getByRole('combobox', { name: 'Search threads, messages and files' }).fill('Rollback');
  await page.locator('[data-search-none]').getByRole('button', { name: 'Search all Inboxes' }).click();
  const result = page.locator('[data-result="thread"]').filter({ hasText: 'Rollback order' });
  await expect(result).toContainText('Home');
  await result.click();
  await expect(page.locator('.ib-ibx-head')).toContainText('Home');
  await page.context().close();
});

test('the only Inbox is named from either window, both show it, and an emptied name brings the wordmark back', async ({ browser }) => {
  await press(studio, `/api/inbox/inboxes/${home}`, { deleted: true });
  const pages = [await windowOf(browser, studio), await windowOf(browser, laptop)];
  const name = (page: Page) => page.locator('.ib-side .ib-ibx-one');
  for (const [page, typed, shown] of [[pages[0]!, 'Ramos HQ', 'Ramos HQ'], [pages[1]!, 'Atelier', 'Atelier'], [pages[0]!, '', 'Plannotator']] as const) {
    await name(page).click({ timeout: 30_000 });
    await page.locator('[data-ibx-card] input').fill(typed);
    await page.keyboard.press('Enter');
    await expect(name(page)).toBeFocused();
    for (const one of pages) await expect(name(one)).toHaveText(shown, { timeout: 30_000 });
  }
  expect((await read<{ inboxes: { name: string }[] }>(laptop, '/api/inbox/threads')).inboxes.map((one) => one.name)).toEqual(['Inbox']);
  for (const page of pages) await page.context().close();
});
