/**
 * The Inbox was updated under an open window, so it refuses the window's pick: the pick is there after the reload and
 * saved. One answered from another window meanwhile keeps that answer. The same for a linked computer's thread, that
 * computer reachable at the reload or away.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Page } from './inbox-test';
import { binary, cli, computer, link, press, read, stateOf, stopComputers, type Computer } from './linked-computers';

let studio: Computer;
let laptop: Computer;
let agent: SimAgent;
let far: SimAgent;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'Harbor is ready.', body: 'Nothing to do.' });
  laptop = await computer('Laptop', { project: 'quay', subject: 'Quay is ready.', body: 'Nothing to do.' });
  await link(studio, laptop);
  agent = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code' });
  far = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});
test.afterAll(async () => {
  await agent?.close();
  await far?.close();
  await stopComputers();
});

const card = (page: Page) => page.locator('section.ib-pane fieldset[data-question-key]').first();
const option = (page: Page, name: string) => card(page).getByRole('radio', { name });
const question = async (id: string, on = studio) => (await read<{ thread: { messages: { questions: { key: string; revision: number; prompt: string; answer: { selected: string[] } | null }[] }[] } }>(on, `/api/inbox/threads/${id}`)).thread.messages[0]!.questions[0]!;

/** A thread's question picked in a window the Inbox refuses for its age. */
async function refused(page: Page, subject: string, on = studio): Promise<string> {
  const { thread_id: id } = (await (on === studio ? agent : far).send({ project_path: scratchProject(join(on.root, 'code'), 'orders'), subject, body: ':::question\nShip today?\n\n- [ ] Yes\n- [ ] No\n:::' })) as { thread_id: string };
  await page.goto(`${studio.url}#thread=${id}`);
  await page.route('**/picks', (route) => route.fulfill({ status: 409, json: { code: 'session_mismatch', error: 'This Inbox page is out of date. Reload the page to see it; nothing was saved.' } }));
  await option(page, 'Yes').click();
  await expect(page.locator('section.ib-pane')).toContainText('Your pick is kept: reload the page to save it.');
  await expect(page.locator('section.ib-pane')).not.toContainText('nothing was saved');
  expect((await question(id, on)).answer).toBe(null);
  await page.unroute('**/picks');
  return id;
}

test('a pick refused after an update is back and saved after the reload', async ({ page }) => {
  const id = await refused(page, 'Refused, then reloaded');
  await page.reload();
  await expect(option(page, 'Yes')).toBeChecked();
  await expect.poll(async () => (await question(id)).answer?.selected).toEqual(['Yes']);
  expect((await question(id)).revision).toBe(1);
});

test('picked otherwise in another window meanwhile: that answer stands', async ({ page }) => {
  const id = await refused(page, 'Refused, then answered elsewhere');
  const q = await question(id);
  await press(studio, `/api/inbox/messages/${id}/picks`, { questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['No'] } }] });
  await page.reload();
  await expect(option(page, 'No')).toBeChecked();
  await page.waitForTimeout(1500);
  expect((await question(id)).answer?.selected).toEqual(['No']);
  await expect(option(page, 'No')).toBeChecked();
});

test("a linked computer's thread: kept over the reload, and saved once there", async ({ page }) => {
  const id = await refused(page, 'Refused on Laptop', laptop);
  await page.reload();
  await expect.poll(async () => (await question(id, laptop)).answer?.selected).toEqual(['Yes']);
  await expect(option(page, 'Yes')).toBeChecked();
  await page.waitForTimeout(1500);
  expect((await question(id, laptop)).revision).toBe(1);
});

test('the linked computer away at the reload: the pick waits for it, and is saved once as it is back', async ({ page }) => {
  test.setTimeout(150_000);
  const id = await refused(page, 'Refused, then Laptop away', laptop);
  const waiting = async () => ((await read<{ waiting: { route: string }[] }>(studio, '/api/inbox/outbox')).waiting).filter((w) => w.route === `messages/${id}/picks`).length;
  cli(laptop, 'stop');
  await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).not.toBe('online');
  await page.reload();
  await expect.poll(waiting).toBe(1);
  await page.reload();
  await page.waitForTimeout(1500);
  expect(await waiting()).toBe(1);
  const up = spawnSync(binary, ['inbox', '--background'], { env: laptop.env, cwd: laptop.root, encoding: 'utf8', timeout: 60_000 });
  expect(up.status, up.stderr).toBe(0);
  // The first read after a restart may meet the closed connection of the Inbox before it.
  await expect.poll(async () => (await question(id, laptop).catch(() => null))?.answer?.selected, { timeout: 60_000 }).toEqual(['Yes']);
  await expect.poll(waiting).toBe(0);
  await expect(option(page, 'Yes')).toBeChecked({ timeout: 30_000 });
  expect((await question(id, laptop)).revision).toBe(1);
});
