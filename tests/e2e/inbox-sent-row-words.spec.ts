/**
 * A sent reply's row in the list keeps its own title and height, every frame from Send until the list has read it again:
 * never "Saved for Claude Code…" for the moment between the live draft event and that read. In a thread of this computer
 * and of a linked one, wide and on a phone. The list's reads are held 700 ms after Send, so that moment is always there;
 * and once more in this computer's as it is without that, where the event stream brings the list and none is read.
 */
import { expect, test, type Page } from './inbox-test';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { join } from 'node:path';
import { listByReads } from './list-by-reads';
import { binary, computer, link, read, stopComputers, type Computer } from './linked-computers';

const HOLD_MS = 700;
let studio: Computer;
let laptop: Computer;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'Harbor is ready.', body: 'Nothing to do.' });
  laptop = await computer('Laptop', { project: 'fern-api', subject: 'Fern is ready.', body: 'Nothing to do.' });
  await link(studio, laptop);
});
test.afterAll(stopComputers);

async function asked(on: Computer, subject: string): Promise<string> {
  const agent = await SimAgent.connect({ binary: binary, env: on.env, name: 'Claude Code', host: 'claude-code' });
  const project_path = scratchProject(join(on.root, 'code'), 'orders');
  // Two messages, so the row has its preview line before Send too.
  const first = (await agent.send({ project_path, subject, body: 'The move is ready.' })) as { thread_id: string };
  await agent.send({ project_path, reply_to: first.thread_id, body: 'Which day suits you for the move?' });
  await agent.close();
  let id: string | undefined;
  await expect.poll(async () => {
    const { sections } = await read<{ sections: { threads: { thread_id: string; subject: string }[] }[] }>(studio, '/api/inbox/threads?machines=1');
    return (id = sections.flatMap((s) => s.threads).find((r) => r.subject === subject)?.thread_id);
  }, { timeout: 20_000 }).toBeTruthy();
  return id!;
}

const watchRow = (page: Page, id: string) =>
  page.evaluate((thread) => {
    const seen: { title: string; height: number }[] = [];
    (window as unknown as { __row: typeof seen }).__row = seen;
    const look = () => {
      const row = document.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${thread}"]`);
      const height = row?.getBoundingClientRect().height ?? 0;
      const title = row?.querySelector('.ib-title, .ib-m2')?.textContent?.trim();
      if (height && title) seen.push({ title, height });
      requestAnimationFrame(look);
    };
    look();
  }, id);

for (const [size, viewport] of [['wide', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  for (const where of ['this computer', 'this computer, the list read', 'a linked computer'] as const) {
    test(`${size}, a thread of ${where}: the row keeps its title and height through Send`, async ({ browser }) => {
      test.setTimeout(90_000);
      const subject = `Move ${size === 'phone' ? 'P' : 'W'}${where === 'this computer' ? '1' : where === 'a linked computer' ? '2' : '3'}`;
      const id = await asked(where === 'a linked computer' ? laptop : studio, subject);
      const context = await browser.newContext({ viewport, ...(size === 'phone' ? { isMobile: true, hasTouch: true } : {}) });
      try {
        const page = await context.newPage();
        if (where === 'this computer, the list read') await listByReads(page);
        await page.goto(studio.url);
        const row = page.locator(`.ib-lbody [data-thread-id="${id}"]`);
        await row.click();
        const pane = page.locator(`section.ib-pane[data-thread-id="${id}"]`);
        await pane.locator('.ib-pfoot').getByRole('button', { name: 'Reply' }).click();
        await pane.locator('textarea').fill('Thursday suits me.');
        await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/drafts')).includes('Thursday suits me.')).toBe(true);
        let heldReads = 0;
        let answered = 0;
        await page.route((url) => url.pathname === '/api/inbox/threads', async (route) => {
          heldReads += 1;
          await new Promise((done) => setTimeout(done, HOLD_MS));
          await route.continue();
          answered += 1;
        });
        await watchRow(page, id);
        await pane.locator('[data-reply-send]').click();
        if (size === 'phone') await pane.getByRole('button', { name: 'Back to Inbox' }).tap();
        if (where === 'this computer') {
          await expect.poll(async () => JSON.stringify(await read(studio, `/api/inbox/threads/${id}`)).includes('Thursday suits me.'), { timeout: 15_000 }).toBe(true);
        } else {
          await expect.poll(() => answered, { timeout: 15_000 }).toBeGreaterThan(0);
        }
        await page.waitForTimeout(HOLD_MS + 500);
        if (where !== 'this computer') expect(heldReads).toBeGreaterThan(0);
        const seen = await page.evaluate(() => (window as unknown as { __row: { title: string; height: number }[] }).__row);
        expect(seen.length).toBeGreaterThan(20);
        expect([...new Set(seen.map((one) => one.title))]).toEqual([subject]);
        const heights = seen.map((one) => one.height);
        expect(Math.max(...heights) - Math.min(...heights), JSON.stringify([...new Set(heights)])).toBeLessThanOrEqual(2);
        await page.unrouteAll({ behavior: 'wait' });
      } finally {
        await context.close();
      }
    });
  }
}
