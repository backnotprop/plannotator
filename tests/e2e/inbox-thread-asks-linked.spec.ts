/**
 * A thread's asks in the window, for a thread the other linked computer keeps, both ways, on a computer and a phone.
 * A real browser: only layout shows a foot that jumps. What regresses: Reply moving as asks arrive, a row moving under
 * the pointer as another ask lands, a mark that stays on this computer, and an ask that does not go to its message.
 */
import { expect, test, type Page } from './inbox-test';
import { join } from 'node:path';
import { base, computer, link, read, stopComputers, type Computer } from './linked-computers';
import { scratchProject } from '../../scripts/inbox-sim';

test.afterAll(stopComputers);

const agent = { agent_session: 'ses_harbor', agent_host: 'claude-code', agent_name: 'Claude Code' };
const tool = async (c: Computer, name: string, args: object) => {
  const answer = await fetch(`${base(c)}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...agent, ...args } } }) });
  return answer.text();
};
const reply = async (c: Computer, thread: string, words: string) => {
  const { serverSession } = await read<{ serverSession: string }>(c, '/api/inbox/health');
  const answer = await fetch(`${base(c)}/api/inbox/messages/${thread}/reply`, { method: 'POST', headers: { Origin: base(c), 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession, idempotency_key: words, words }) });
  const text = await answer.text();
  expect(answer.ok, text).toBe(true);
  return text.match(/msg_[0-9A-Z]{26}/g)!.find((id) => id !== thread)!;
};
const box = async (page: Page, selector: string) => { const r = (await page.locator(selector).first().boundingBox())!; return [Math.round(r.x), Math.round(r.y)]; };

test('asks on the other computer: they arrive in place, go to their message, and take the person’s mark', async ({ browser }) => {
  test.setTimeout(300_000);
  const [studio, laptop] = [await computer('Studio', { project: 'harbor', subject: 'Berths', body: 'All berths are lit.' }), await computer('Laptop', { project: 'quay', subject: 'Cranes', body: 'Both cranes are up.' })];
  await link(studio, laptop);
  for (const [here, there, phone] of [[studio, laptop, false], [laptop, studio, true]] as const) {
    const started = await tool(there, 'send_message', { subject: 'Harbor map', body: 'The map is up.\n\n' + 'Every berth shows who is in it.\n\n'.repeat(30), project_path: scratchProject(join(there.root, 'code'), 'harbor') });
    const thread = /"thread_id\\?":\\?"(msg_[0-9A-Z]{26})/.exec(started)![1]!;
    const asked = await reply(there, thread, 'Print it on one page, please.');
    expect(await tool(there, 'send_message', { reply_to: asked, body: 'On it.', asks: [{ key: 'print', name: 'Print the map on one page', state: 'in-progress' }] })).toContain('Asks saved');
    const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: test.info().project.name === 'chromium', hasTouch: true } : { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${here.url}#thread=${thread}`);
    await expect(page.locator('[data-reply-button]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-asks-line]')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    const before = [await box(page, '[data-reply-button]'), await box(page, `[data-message-article="${asked}"]`)];
    await tool(there, 'steps', { thread_id: thread, asks: [{ key: 'names', name: 'Say on the map who holds a berth' }] });
    const line = page.locator('[data-asks-line]');
    await expect(line).toBeVisible({ timeout: 15_000 });
    expect([await box(page, '[data-reply-button]'), await box(page, `[data-message-article="${asked}"]`)]).toEqual(before);

    await line.click();
    const row = (key: string) => page.locator(`[data-ask="${key}"]`);
    await expect(row('print')).toBeVisible();
    await page.waitForTimeout(500);
    const place = await box(page, '[data-ask="names"]');
    await tool(there, 'steps', { thread_id: thread, asks: [{ key: 'tides', name: 'Larger tide table' }] });
    await expect(row('tides')).toBeVisible({ timeout: 15_000 });
    expect(await box(page, '[data-ask="names"]')).toEqual(place);

    await row('names').locator('.ib-ask-mark').click();
    await expect(row('names')).toHaveAttribute('data-ask-state', 'complete');
    await expect.poll(async () => (await read<{ asks: { key: string; state: string }[] }>(there, `/api/inbox/threads/${thread}/steps`)).asks.find((ask) => ask.key === 'names')!.state).toBe('complete');
    expect(await box(page, '[data-ask="names"]')).toEqual(place);

    await row('print').locator('.ib-ask-name').click();
    await expect(page.locator('[data-asks-pop]')).toHaveCount(0);
    await expect(page.locator(`[data-message-article="${asked}"]`)).toBeFocused();
    await context.close();
  }
});
