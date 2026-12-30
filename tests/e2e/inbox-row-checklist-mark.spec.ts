/** A row's checklist mark and its card, on this computer's thread and on a linked one's, seen from both: hover, keyboard focus, and a tap that opens the card instead of the thread. */
import { devices, expect, test } from './inbox-test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, computer, link, poll, read, stopComputers, type Computer, type Session } from './linked-computers';

const WAITS: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };
const STARTS: Session = { session: 'ses-studio-1', host: 'claude-code', project: 'fern-api', label: 'Release notes' };
const STEPS = [
  { step: 'Read the callers', status: 'done' },
  { step: 'Write the note', status: 'todo' },
  { step: 'Pick the limit', status: 'waiting' },
  { step: 'Count a 409 as a retry', status: 'doing', note: 'Two of three callers moved' },
];

async function send(c: Computer, one: Session, args: Record<string, unknown>): Promise<{ thread_id: string }> {
  const { port } = JSON.parse(readFileSync(join(c.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { agent_host: one.host, agent_session: one.session, project_path: scratchProject(join(c.root, 'code'), one.project), ...args } } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const { result } = JSON.parse(line ? line.slice(5) : text) as { result?: { isError?: boolean; structuredContent: { thread_id: string } } };
  expect(result?.isError ?? !result, text).toBe(false);
  return result!.structuredContent;
}

test('a checklist shows as a pie or a pause with its count, and its card opens on hover, on focus and on a tap, from either computer', async ({ browser }) => {
  test.setTimeout(300_000);
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Which slot wins', body: 'The first claim.' });
    const laptop = await computer('Laptop', { project: 'harbor', subject: 'The tide tables are in', body: 'Nothing to do.' });
    await link(studio, laptop);
    poll(laptop, WAITS, 40);
    poll(studio, STARTS, 40);
    const waits = (await send(laptop, WAITS, { subject: 'Retry after a 409', body: 'A 409 counts as a retry now.', steps: STEPS })).thread_id;
    const starts = (await send(studio, STARTS, { subject: 'Notes for the release', body: 'I start with the list.', steps: STEPS.map(({ step }) => ({ step, status: 'todo' })) })).thread_id;
    const inOrder = ['Count a 409 as a retry', 'Pick the limit', 'Write the note', 'Read the callers'];

    for (const seenFrom of [studio, laptop]) {
      await expect.poll(async () => JSON.stringify(await read(seenFrom, '/api/inbox/threads?machines=1')).match(/"steps_count"/g)?.length, { timeout: 30_000 }).toBe(2);
      const desk = await (await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' })).newPage();
      let reads = 0;
      desk.on('request', (request) => void (/\/steps(\?|$)/.test(request.url()) && reads++));
      await desk.goto(base(seenFrom));
      const rowOf = (id: string) => desk.locator(`.ib-lbody [data-thread-id="${id}"]`);
      const mark = rowOf(waits).locator('[data-steps-mark]');
      await expect(mark).toHaveText('1 of 4 steps done, a step waits on you 1/4');
      await expect(mark.locator('[data-steps-pie]')).toHaveCount(0);
      await expect(rowOf(starts).locator('[data-steps-mark] [data-steps-pie="0/4"]')).toBeVisible();
      expect(reads).toBe(0);

      const card = desk.locator('[data-steps-card]');
      await mark.hover();
      await expect(card.locator('.ib-scard-t')).toHaveText(inOrder);
      await expect(card).toContainText('Two of three callers moved');
      expect(reads).toBe(1);
      await desk.mouse.move(5, 995);
      await expect(card).toHaveCount(0);
      await rowOf(waits).focus();
      await desk.keyboard.press('ArrowDown');
      await desk.keyboard.press('ArrowUp');
      await expect(card.locator('.ib-scard-t').first()).toHaveText(inOrder[0]!);
      await desk.context().close();

      const { defaultBrowserType: _, ...phone } = devices['iPhone 15'];
      const hand = await (await browser.newContext({ ...phone, colorScheme: 'light' })).newPage();
      await hand.goto(base(seenFrom));
      const at = hand.url();
      await hand.locator(`[data-thread-id="${waits}"] [data-steps-mark]`).tap();
      await expect(hand.locator('[data-sheet] .ib-scard-t')).toHaveText(inOrder);
      expect(hand.url()).toBe(at);
      await hand.context().close();
    }
  } finally {
    await stopComputers();
  }
});
