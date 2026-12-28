/** The card on a row's checklist, for a thread that lives on a linked computer: hover, keyboard focus, and a tap that opens it instead of the thread. */
import { devices, expect, test } from './inbox-test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, computer, link, poll, read, stopComputers, type Computer, type Session } from './linked-computers';

const AGENT: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };
const STEPS = [
  { step: 'Read the callers', status: 'done' },
  { step: 'Write the note', status: 'todo' },
  { step: 'Pick the limit', status: 'waiting' },
  { step: 'Count a 409 as a retry', status: 'doing', note: 'Two of three callers moved' },
];

async function send(c: Computer, args: Record<string, unknown>): Promise<{ thread_id: string }> {
  const { port } = JSON.parse(readFileSync(join(c.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { agent_host: AGENT.host, agent_session: AGENT.session, project_path: scratchProject(join(c.root, 'code'), AGENT.project), ...args } } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const { result } = JSON.parse(line ? line.slice(5) : text) as { result?: { isError?: boolean; structuredContent: { thread_id: string } } };
  expect(result?.isError ?? !result, text).toBe(false);
  return result!.structuredContent;
}

test("a linked computer's row opens its checklist's card on hover, on focus and on a tap", async ({ browser }) => {
  test.setTimeout(300_000);
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Which slot wins', body: 'The first claim.' });
    const laptop = await computer('Laptop', { project: 'harbor', subject: 'The tide tables are in', body: 'Nothing to do.' });
    await link(studio, laptop);
    poll(laptop, AGENT, 40);
    const { thread_id } = await send(laptop, { subject: 'Retry after a 409', body: 'A 409 counts as a retry now.', steps: STEPS });
    await expect
      .poll(async () => JSON.stringify(((await read(studio, '/api/inbox/threads?machines=1')) as { sections: { threads: { thread_id: string; steps_count?: unknown }[] }[] }).sections.flatMap((s) => s.threads).find((r) => r.thread_id === thread_id)?.steps_count), { timeout: 30_000 })
      .toBe(JSON.stringify({ done: 1, total: 4, doing: true }));
    const inOrder = ['Count a 409 as a retry', 'Pick the limit', 'Write the note', 'Read the callers'];

    const desk = await (await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' })).newPage();
    await desk.goto(base(studio));
    const row = desk.locator(`.ib-lbody [data-thread-id="${thread_id}"]`);
    const card = desk.locator('[data-steps-card]');
    await row.locator('[data-steps-count]').hover();
    await expect(card.locator('.ib-scard-t')).toHaveText(inOrder);
    await expect(card).toContainText('Two of three callers moved');
    await desk.mouse.move(5, 995);
    await expect(card).toHaveCount(0);
    await row.focus();
    await desk.keyboard.press('ArrowDown');
    await desk.keyboard.press('ArrowUp');
    await expect(card.locator('.ib-scard-t')).toHaveText(inOrder);
    await desk.context().close();

    const { defaultBrowserType: _, ...phone } = devices['iPhone 15'];
    const hand = await (await browser.newContext({ ...phone, colorScheme: 'light' })).newPage();
    await hand.goto(base(studio));
    const at = hand.url();
    await hand.locator(`[data-thread-id="${thread_id}"] [data-steps-count]`).tap();
    await expect(hand.locator('[data-sheet] .ib-scard-t')).toHaveText(inOrder);
    expect(hand.url()).toBe(at);
    await hand.context().close();
  } finally {
    await stopComputers();
  }
});
