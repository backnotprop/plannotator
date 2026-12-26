/**
 * A linked computer that is away. What regresses: the open thread's repeated reads take the browser's six connections
 * and hold each for 15 s, so a Save waits in the browser for minutes; or, once it is back, they never start again.
 */
import type { Request } from '@playwright/test';
import { expect, test } from './inbox-test';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inboxEntryOf, mustSignalInbox } from '../helpers/inbox-process';
import { base, binary, computer, link, press, stateOf, stopComputers, type Computer } from './linked-computers';

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

test('the reads an open thread repeats wait for its computer, and start again once it is back', async ({ page }) => {
  test.setTimeout(180_000);
  const project = scratchProject(join(laptop.root, 'code'), 'harbor');
  writeFileSync(join(project, 'worker.ts'), 'export const tries = 5;\n');
  const sent = (await claude.send({ project_path: project, subject: 'The checkout', body: 'Please look.', attachments: ['worker.ts'] })) as unknown as { thread_id: string; message_id: string; attachments: { id: string }[] };
  await press(laptop, '/api/inbox/later', { kind: 'reply', message_id: sent.message_id, request: { words: 'Merge it tomorrow.', questions: [] }, send_at: new Date(Date.now() + 86_400_000).toISOString(), idempotency_key: 'later-1' });
  const asked: { what: string; at: number }[] = [];
  const open = new Map<Request, string>();
  const began = new Map<Request, number>();
  page.on('requestfinished', (r) => void open.delete(r));
  page.on('requestfailed', (r) => void open.delete(r));
  page.on('request', (r) => {
    open.set(r, new URL(r.url()).pathname.replace(/_\w+/g, ''));
    began.set(r, Date.now());
    const what = /\/m\/ibx_\w+\/(?:threads\/[^/]+\/)?(sessions|taggable|later)(\?|$)/.exec(r.url())?.[1];
    if (what) asked.push({ what, at: Date.now() });
  });
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.goto(`${base(studio)}/#thread=${sent.thread_id}&file=${sent.attachments[0]!.id}&view=side`);
  const waiting = page.locator('[data-later-line]');
  await expect(waiting).toContainText('Merge it tomorrow.', { timeout: 30_000 });
  await expect.poll(() => new Set(asked.map((one) => one.what)).size, { timeout: 30_000 }).toBe(3);
  const signal = (name: NodeJS.Signals) => mustSignalInbox(inboxEntryOf(laptop.dataDir), laptop.root, name);
  await signal('SIGSTOP');
  try {
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
    // The window hears it a moment later.
    await page.waitForTimeout(1_000);
    const from = Date.now();
    // Those sent before it was known to be away end by themselves, 15 s after they got a connection.
    await expect.poll(() => [...open.values()].filter((path) => /\/m\//.test(path) && !/\/threads\/[^/]+$/.test(path)), { timeout: 45_000 }).toEqual([]);
    const held = [...open].map(([r, path]) => `${path} ${Date.now() - began.get(r)!} ms`);
    const waits = await page.evaluate(async () => {
      const all: number[] = [];
      for (let i = 0; i < 24; i++) {
        const t = performance.now();
        await fetch(`/api/inbox/health?probe=${i}`).then((r) => r.text());
        all.push(performance.now() - t);
        await new Promise((done) => setTimeout(done, 500));
      }
      return all.map(Math.round);
    });
    expect(asked.filter((one) => one.at >= from)).toEqual([]);
    expect(waits.filter((ms) => ms > 1_000), JSON.stringify({ waits, held })).toEqual([]);
    await expect(waiting).toContainText('Merge it tomorrow.');
  } finally {
    await signal('SIGCONT');
  }
  const back = Date.now();
  await expect.poll(() => new Set(asked.filter((one) => one.at >= back).map((one) => one.what)).size, { timeout: 45_000 }).toBe(3);
  await expect(waiting).toContainText('Merge it tomorrow.');
});
