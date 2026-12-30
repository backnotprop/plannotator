/**
 * A thread snoozed in another window while this page is not listening (its live stream is not open yet) leaves its
 * place once the stream is up (App.tsx `settleMissed`). Build the binary first (see inbox.spec.ts).
 */
import { expect, test } from './inbox-test';
import { InboxStore } from '../../packages/shared/inbox/store';
import { computer, stopComputers, type Computer } from './linked-computers';

let studio: Computer;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  studio = await computer('Studio', { project: 'harbor', subject: 'First', body: 'Ready.' }, ({ dataDir }) => {
    const store = InboxStore.open(dataDir);
    const project = store.ensureProject({ name: 'tide', root: '/src/tide' });
    for (let i = 0; i < 12; i++) store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${i}`, name: null }, subject: `Tide ${i}`, body: ':::question\nShip it?\n- Yes\n- No\n:::', reply_to: null, thread: null });
  });
});
test.afterAll(() => stopComputers());

test('a snooze made before the page listens takes the row out of its place', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
  // Without a shared worker the page opens the stream itself, so the test can hold it.
  await context.addInitScript(() => void delete (window as { SharedWorker?: unknown }).SharedWorker);
  const page = await context.newPage();
  let listen = () => {};
  const held = new Promise<void>((resolve) => (listen = resolve));
  let asked = 0;
  await page.route(/\/events\?/, async (route) => {
    asked++;
    await held;
    await route.continue();
  });
  try {
    await page.goto(studio.url);
    const row = page.locator('.ib-listcol [data-row]').filter({ hasText: 'Tide 5' });
    await expect(row).toHaveCount(1);
    await expect.poll(() => asked).toBeGreaterThan(0);
    const id = (await row.getAttribute('data-row'))!;
    const status = await page.evaluate(async (id) => {
      const { serverSession } = await (await fetch('/api/inbox/threads')).json();
      return (await fetch(`/api/inbox/threads/${id}/snooze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, until: new Date(Date.now() + 86_400_000).toISOString(), idempotency_key: crypto.randomUUID() }) })).status;
    }, id);
    expect(status).toBe(200);
    await expect(row).toHaveCount(1);
    listen();
    await expect(row).toHaveCount(0);
  } finally {
    listen();
    await context.close();
  }
});
