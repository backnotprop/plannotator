/**
 * Rows Refresh brought in above the view stay behind the list's "N new" pill until the person goes there, whatever a
 * later Refresh brings (showLight.ts). Build the binary first (see inbox.spec.ts).
 */
import { expect, test } from './inbox-test';
import type { Request } from '@playwright/test';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { binary, computer, stopComputers, type Computer } from './linked-computers';

const QUESTION = ':::question\nShip it?\n- Yes\n- No\n:::';
const isListRead = (request: Request) => request.method() === 'GET' && new URL(request.url()).pathname === '/api/inbox/threads';
let studio: Computer;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'First', body: 'Ready.' }, ({ dataDir }) => {
    const store = InboxStore.open(dataDir);
    const project = store.ensureProject({ name: 'tide', root: '/src/tide' });
    for (let i = 0; i < 120; i++) store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${i}`, name: null }, subject: `Tide ${i}`, body: QUESTION, reply_to: null, thread: null });
  });
});
test.afterAll(() => stopComputers());

test('the pill counts every row not reached yet, over three Refreshes, and leads to them', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const agent = await SimAgent.connect({ binary, env: studio.env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(studio.root, 'code'), 'live');
  const body = page.locator('.ib-listcol .ib-lbody');
  const bar = page.locator('[data-inbox-notice]');
  const pill = page.locator('[data-list-new-pill]');
  try {
    await page.goto(studio.url);
    await expect(body.getByText('Tide 119', { exact: true })).toBeVisible();
    await body.evaluate((el) => void (el.scrollTop = el.scrollHeight / 2));
    await page.waitForTimeout(400);
    for (const n of [1, 2, 3]) {
      await agent.send({ project_path: project, subject: `Pilot ${n}`, body: `Ready.\n\n${QUESTION}` });
      await expect(bar).toHaveCount(1);
      // A read asked for after the click has answered before the next thread is sent, else it can bring that one in too.
      // Any such read: a newer one can take the first one's place, and that one then never finishes.
      const asked = new Set<Request>();
      const note = (request: Request) => void (isListRead(request) && asked.add(request));
      page.on('request', note);
      const read = page.waitForEvent('requestfinished', { predicate: (request) => asked.has(request), timeout: 30_000 });
      await page.locator('.ib-side [data-inbox-nav]').click();
      await read;
      page.off('request', note);
      await expect(bar).toHaveCount(0);
      await expect(pill).toHaveText(`${n} new`);
    }
    await pill.click();
    await expect(body.getByText('Pilot 1', { exact: true })).toBeInViewport();
  } finally {
    await agent.close().catch(() => {});
    await context.close();
  }
});
