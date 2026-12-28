/**
 * A New message the person sends in one window is in every other window's open list at once, on this computer and on a
 * linked one, each way round: to a running agent, a start, and a start that fails. An agent's own new thread waits
 * behind "N new · Show" there. The regression: the held list neither drew the person's thread nor said it waited, so
 * only a reload showed it. Two compiled Inboxes: build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { binary, computer, link, poll, read, starting, stopComputers, type Computer } from './linked-computers';

let studio: Computer;
let laptop: Computer;
const sessionOf = (c: Computer) => `ses-${c.name.toLowerCase()}-running`;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'Berth scheduler', body: 'Fixed.' });
  laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Fixed.' });
  await link(studio, laptop);
  for (const c of [studio, laptop]) {
    // A row is found by the words sent, which its preview line shows.
    const { serverSession } = (await (await fetch(new URL('/api/inbox/health', c.url))).json()) as { serverSession: string };
    const look = await fetch(new URL('/api/inbox/settings', c.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], serverSession }) });
    expect(look.ok).toBe(true);
    await starting(c, true);
    poll(c, { session: sessionOf(c), host: 'claude-code', project: c === studio ? 'harbor' : 'fern-api', label: 'Running here' }, 20);
    await expect.poll(async () => JSON.stringify(await read(c, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(sessionOf(c));
  }
});
test.afterAll(async () => {
  for (const c of [studio, laptop]) c?.fake.stopAll();
  await stopComputers();
});

async function newMessage(page: Page, to: string, words: string): Promise<void> {
  await page.getByRole('button', { name: 'New message', exact: true }).first().click();
  const dialog = page.locator('dialog[data-compose]');
  await dialog.locator('button[data-compose-to]').click();
  await dialog.locator(to).first().click();
  await dialog.getByRole('textbox', { name: 'Message' }).fill(words);
  await dialog.locator('[data-compose-send]').click();
  await expect(dialog).toBeHidden();
}
const row = (page: Page, words: string) => page.locator('.ib-lbody [data-thread-id]').filter({ hasText: words });

for (const from of ['Laptop', 'Studio'] as const) test(`started on ${from}: in the other windows' open lists`, async ({ browser }) => {
  test.setTimeout(180_000);
  const [own, other] = from === 'Laptop' ? [laptop, studio] : [studio, laptop];
  const open = async (c: Computer) => {
    const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 } })).newPage();
    await page.goto(c.url);
    await expect(row(page, 'Berth scheduler')).toBeVisible();
    await expect(row(page, 'Retry queue')).toBeVisible();
    return page;
  };
  const sender = await open(own);
  const watching = { 'the linked computer': await open(other), 'a second window': await open(own) };
  const inEach = async (what: string, words: string) => {
    for (const [where, page] of Object.entries(watching)) await expect.soft(row(page, words), `${what}, ${where}`).toBeVisible({ timeout: 10_000 });
  };

  await newMessage(sender, `[data-compose-session="${sessionOf(own)}"]`, `Check the tides from ${from}`);
  await inEach('to a running agent', `Check the tides from ${from}`);

  own.fake.configure({ startDelayMs: 2_500, hold: true });
  await newMessage(sender, '[data-compose-start="claude-code"]', `Fix the scorer from ${from}`);
  await inEach('a start', `Fix the scorer from ${from}`);

  own.fake.configure({ fault: 'untrusted' });
  await newMessage(sender, '[data-compose-start="claude-code"]', `Tidy the notes from ${from}`);
  await inEach('a start that fails', `Tidy the notes from ${from}`);

  const agent = await SimAgent.connect({ binary, env: own.env, name: 'Claude Code', host: 'claude-code' });
  await agent.send({ project_path: scratchProject(join(own.root, 'code'), 'quay'), subject: `Quay is ready from ${from}`, body: 'Ready.' });
  await agent.close();
  for (const [where, page] of Object.entries(watching)) {
    await expect.soft(page.locator('#ib-list').getByRole('button', { name: / Show$/ }), `an agent's own, ${where}`).toBeVisible({ timeout: 10_000 });
    await expect.soft(row(page, `Quay is ready from ${from}`), `an agent's own, ${where}`).toHaveCount(0);
  }
  for (const page of [sender, ...Object.values(watching)]) await page.context().close();
});
