/**
 * Settings → Archived with a linked computer, each way round: the other computer's archived threads are listed under
 * their project with its name, one archived there while the page is open comes in, Unarchive goes to the computer that
 * holds the thread, and while that computer is away its rows stay, greyed under its line, and an Unarchive waits for it.
 * Two compiled Inboxes: build the binary first (see inbox.spec.ts). PLANNOTATOR_ARCHIVED_SHOTS: also writes pictures.
 */
import { expect, test, type Page } from './inbox-test';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { binary, cli, computer, link, press, read, stateOf, stopComputers, type Computer } from './linked-computers';
import { rememberInboxOf, stopScratchInbox } from './inbox-scratch';

const shots = process.env.PLANNOTATOR_ARCHIVED_SHOTS;
let studio: Computer;
let laptop: Computer;
const threads = new Map<string, string[]>();

test.beforeAll(async () => {
  test.setTimeout(240_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'Berth plan', body: 'Fixed.' });
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Crane plan', body: 'Fixed.' });
  await link(studio, laptop);
  for (const c of [studio, laptop]) {
    const agent = await SimAgent.connect({ binary, env: c.env, name: 'Claude Code', host: 'claude-code' });
    const ids: string[] = [];
    for (const n of [1, 2, 3]) ids.push((await agent.send({ project_path: scratchProject(join(c.root, 'code'), 'harbor'), subject: `${c.name} note ${n}`, body: 'Done.' })).thread_id as string);
    await agent.close();
    threads.set(c.name, ids);
    for (const id of ids.slice(0, 2)) await press(c, `/api/inbox/messages/${id}/resolve`, { resolved: true });
  }
});
test.afterAll(() => stopComputers());

const archivedOn = async (c: Computer) => ((await read(c, '/api/inbox/threads/archived')).threads as { thread_id: string }[]).map((row) => row.thread_id);
const shot = (page: Page, name: string) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null);

for (const from of ['Studio', 'Laptop'] as const) test(`on ${from}, the other computer's archived threads`, async ({ browser }) => {
  test.setTimeout(180_000);
  const [here, there] = from === 'Studio' ? [studio, laptop] : [laptop, studio];
  const [first, second, third] = threads.get(there.name)!;
  const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' })).newPage();
  const settings = new URL('#settings/archived', here.url).href;
  const block = page.locator('[data-settings-archived]');
  const row = (id: string) => block.locator(`[data-archived-thread="${id}"]`);
  const group = block.locator('[data-archived-group]').filter({ hasText: `harbor · ${there.name}` });
  await page.goto(settings);

  await expect(group.locator('h3')).toHaveText(`harbor · ${there.name} · 2`);
  await expect(group.locator('[data-archived-thread]')).toHaveCount(2);
  const own = (await archivedOn(here)).length;
  await expect(block.locator('[data-archived-count]')).toHaveText(`${own + 2} archived threads`);
  await expect(block.locator('[data-archived-group]').filter({ hasText: `harbor · ${here.name}` })).toHaveCount(0);

  await press(there, `/api/inbox/messages/${third}/resolve`, { resolved: true });
  await expect(row(third!)).toBeVisible();
  await shot(page, `${from}-online`);

  await row(third!).getByRole('button').click();
  await expect(page).toHaveURL(new RegExp(`thread=${third}`));
  await expect(page.locator('[data-inbox-toast]')).toContainText('Back in your Inbox');
  expect(await archivedOn(there)).not.toContain(third);

  await page.goto(settings);
  await page.reload();
  await expect(group.locator('[data-archived-thread]')).toHaveCount(2);
  await stopScratchInbox(there.dataDir);
  await expect(block.locator('[data-machine-away]')).toContainText(`${there.name} asleep since`, { timeout: 40_000 });
  await expect(row(first!)).toHaveAttribute('data-away', '');
  await expect(row(second!)).toHaveAttribute('data-away', '');
  await shot(page, `${from}-away`);

  await row(second!).getByRole('button').click();
  await expect(page.locator('[data-inbox-toast]')).toContainText(there.name);
  await expect(page).toHaveURL(/#settings\/archived$/);
  await expect(row(second!)).toHaveCount(0);
  await expect(block.locator('[data-archived-count]')).toHaveText(`${own + 1} archived threads`);
  await expect(page.locator('.ib-scount')).toHaveText(String(own + 1));
  await shot(page, `${from}-held`);

  cli(there, '--background');
  rememberInboxOf(there.dataDir);
  await expect.poll(() => stateOf(here, there), { timeout: 60_000 }).toBe('online');
  await expect.poll(() => archivedOn(there), { timeout: 30_000 }).toEqual([first]);
  await expect(block.locator('[data-machine-away]')).toHaveCount(0);
  await expect(row(second!)).toHaveCount(0);
  await expect(row(first!)).not.toHaveAttribute('data-away', '');
  await press(there, `/api/inbox/messages/${second}/resolve`, { resolved: true });
  await page.context().close();
});
