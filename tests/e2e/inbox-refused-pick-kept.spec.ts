/**
 * The Inbox was updated under an open window, so it refuses the window's pick: the pick is there after the reload and
 * saved. One answered from another window meanwhile keeps that answer.
 */
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Page } from './inbox-test';
import { binary, computer, press, read, stopComputers, type Computer } from './linked-computers';

let studio: Computer;
let agent: SimAgent;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'Harbor is ready.', body: 'Nothing to do.' });
  agent = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code' });
});
test.afterAll(async () => {
  await agent?.close();
  await stopComputers();
});

const card = (page: Page) => page.locator('section.ib-pane fieldset[data-question-key]').first();
const option = (page: Page, name: string) => card(page).getByRole('radio', { name });
const question = async (id: string) => (await read<{ thread: { messages: { questions: { key: string; revision: number; prompt: string; answer: { selected: string[] } | null }[] }[] } }>(studio, `/api/inbox/threads/${id}`)).thread.messages[0]!.questions[0]!;

/** A thread's question picked in a window the Inbox refuses for its age. */
async function refused(page: Page, subject: string): Promise<string> {
  const { thread_id: id } = (await agent.send({ project_path: scratchProject(join(studio.root, 'code'), 'orders'), subject, body: ':::question\nShip today?\n\n- [ ] Yes\n- [ ] No\n:::' })) as { thread_id: string };
  await page.goto(`${studio.url}#thread=${id}`);
  await page.route('**/picks', (route) => route.fulfill({ status: 409, json: { code: 'session_mismatch', error: 'This Inbox page is out of date. Reload the page to see it; nothing was saved.' } }));
  await option(page, 'Yes').click();
  await expect(page.locator('section.ib-pane')).toContainText('Your pick is kept: reload the page to save it.');
  await expect(page.locator('section.ib-pane')).not.toContainText('nothing was saved');
  expect((await question(id)).answer).toBe(null);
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
