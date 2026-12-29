/**
 * An agent writes while the person reads further up: the view stays where it is, also when they got there with no
 * scroll (Expand all, one long message opened, a message growing as its picture arrives). At the end it comes into view.
 */
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Page } from './inbox-test';
import { binary, computer, press, stopComputers, type Computer } from './linked-computers';

const LONG = Array.from({ length: 9 }, (_, i) => `Paragraph ${i + 1}. The retry worker keeps the key and backs off, and the queue view lists what still conflicts.`).join('\n\n');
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

const feed = (page: Page) => page.locator('section.ib-pane .ib-pbody');
const top = (page: Page) => feed(page).evaluate((el) => Math.round(el.scrollTop));

/** A thread of `count` long messages, read once so the earlier ones fold, open again at the size given. */
async function opened(page: Page, subject: string, count: number) {
  const project_path = scratchProject(join(studio.root, 'code'), 'orders');
  const first = (await agent.send({ project_path, subject, body: `Message 1. ${LONG}` })) as { thread_id: string };
  for (let i = 2; i <= count; i += 1) await agent.send({ project_path, reply_to: first.thread_id, body: i === count ? `Message ${i}, short.` : `Message ${i}. ${LONG}` });
  const id = first.thread_id;
  await press(studio, `/api/inbox/threads/${id}/read`, { read: true });
  await page.goto(`${studio.url}#thread=${id}`);
  await page.locator('section.ib-pane [data-message-article][data-folded]').first().waitFor();
  await page.waitForTimeout(500);
  const writes = async () => {
    await agent.send({ project_path, reply_to: id, body: `The newest one. ${LONG}` });
    await page.locator('section.ib-pane [data-message-article]', { hasText: 'The newest one.' }).waitFor({ state: 'attached' });
    await page.waitForTimeout(900);
  };
  return { writes };
}

test.use({ viewport: { width: 1440, height: 900 } });

for (const [name, grow] of [
  ['Expand all', (page: Page) => page.locator('[data-expand-all]').click()],
  ['one long message opened', (page: Page) => page.locator('section.ib-pane [data-message-article][data-folded] [data-fold-head]').first().click()],
  ['a message grows as its picture arrives', (page: Page) => page.locator('section.ib-pane [data-message-article]').first().evaluate((el) => void (el.style.paddingBottom = '1200px'))],
] as const) {
  test(`${name}, then the agent writes: the view stays`, async ({ page }) => {
    const { writes } = await opened(page, `Kept place, ${name}`, 5);
    await grow(page);
    await page.waitForTimeout(900);
    const at = await top(page);
    expect(await feed(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), 'the reader is well above the end').toBeGreaterThan(60);
    await writes();
    expect(await top(page)).toBe(at);
  });
}

for (const box of [false, true]) {
  test(`at the end${box ? ', with the reply box opened since' : ''}, the new message comes into view`, async ({ page }) => {
    const { writes } = await opened(page, `At the end ${box}`, 5);
    await page.locator('[data-expand-all]').click();
    await page.waitForTimeout(900);
    await feed(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await page.waitForTimeout(200);
    if (box) await page.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
    await page.waitForTimeout(500);
    const at = await top(page);
    await writes();
    expect(await top(page)).toBeGreaterThan(at);
    await expect(page.locator('section.ib-pane [data-message-article]', { hasText: 'The newest one.' }).getByText('Paragraph 1.')).toBeInViewport();
  });
}
