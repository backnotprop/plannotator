/**
 * An agent's own name on another computer's thread, seen from this one: after the project in its row, first on its
 * message, a subagent's name before it. The last to write leads; an older Inbox does not say which session that was.
 * Their tools' logos end the row.
 * PLANNOTATOR_LINKED_NAMES_SHOTS: also writes pictures, 1900 wide.
 */
import { expect, test } from './inbox-test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, computer, link, poll, press, read, stopComputers, type Computer, type Session } from './linked-computers';

const shots = process.env.PLANNOTATOR_LINKED_NAMES_SHOTS;
const FIRST: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };
const LAST: Session = { session: 'ses-laptop-2', host: 'codex', project: 'fern-api', label: 'release-bot' };

async function send(c: Computer, one: Session, args: Record<string, unknown>, subagent?: { id: string; name: string }): Promise<{ thread_id: string; message_id: string }> {
  const { port } = JSON.parse(readFileSync(join(c.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { agent_host: one.host, agent_session: one.session, project_path: scratchProject(join(c.root, 'code'), one.project), ...args }, ...(subagent ? { _meta: { 'ai.plannotator/subagent': subagent } } : {}) } }),
  });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const { result } = JSON.parse(line ? line.slice(5) : text) as { result?: { isError?: boolean; structuredContent: { thread_id: string; message_id: string } } };
  expect(result?.isError ?? !result, text).toBe(false);
  return result!.structuredContent;
}

/** A subagent's name is kept only with its switch on. */
function subagents({ dataDir }: { dataDir: string }) {
  const config = join(dataDir, 'config.json');
  writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>), experimental: { subagents: true } }));
}

test("a linked computer's row and messages say their agents' own names, from an older Inbox too", async ({ browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light' });
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Which slot wins', body: 'The first claim.' });
    const laptop = await computer('Laptop', { project: 'harbor', subject: 'The tide tables are in', body: 'Nothing to do.' }, subagents);
    for (const c of [studio, laptop]) await press(c, '/api/inbox/settings', { rows: ['smallNames', 'titleFirst', 'projectPicture'] });
    await link(studio, laptop);
    poll(laptop, FIRST, 40);
    poll(laptop, LAST, 20);
    const asked = await send(laptop, FIRST, { subject: 'Retry after a 409', body: 'A 409 counts as a retry now.' });
    const worker = await send(laptop, FIRST, { reply_to: asked.message_id, body: 'Three callers relied on the old count.' }, { id: 'sub-1', name: 'Explorer' });
    await send(laptop, LAST, { reply_to: worker.message_id, body: 'It is in the next release.' });
    await expect.poll(async () => JSON.stringify((await read(studio, '/api/inbox/threads?machines=1')).session_labels ?? {}), { timeout: 30_000 }).toContain(LAST.label);

    for (const older of [false, true]) {
      const page = await context.newPage();
      if (older) {
        await page.route(/\/api\/inbox\/threads\?/, async (route) => {
          const answer = await route.fetch();
          await route.fulfill({ response: answer, body: (await answer.text()).replace(new RegExp(`("last_agent":\\{[^}]*?),"session":"${LAST.session}"`, 'g'), '$1') });
        });
      }
      await page.goto(base(studio));
      const row = page.locator(`.ib-lbody [data-thread-id="${asked.thread_id}"]`);
      await expect(row.locator('.ib-place-name')).toHaveText('Laptop');
      await expect(row.locator('.ib-row-who')).toHaveText(`${LAST.label}, ${FIRST.label}`);
      const order = await row.evaluate((el) => ['.ib-p', '.ib-place-name', '.ib-row-who'].map((part) => el.querySelector(part)!.getBoundingClientRect().left));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      // One logo for each kind of agent, the last to write over the others at the end, from the older Inbox's host alone too.
      await expect(row.locator('.ib-row-logos > .ib-mk')).toHaveCount(2);
      await expect(row.locator('.ib-row-logos > .ib-mk').last().locator('[data-mark="codex"]')).toHaveCount(1);
      expect(await row.locator('.ib-from [data-row-agents]').getAttribute('aria-label')).toMatch(new RegExp(`^${LAST.label} .* and ${FIRST.label} `));
      const ends = await page.locator('.ib-lbody .ib-row-logos').evaluateAll((all) => all.map((el) => el.lastElementChild!.getBoundingClientRect().right));
      expect(ends.length).toBeGreaterThan(1);
      expect(Math.max(...ends) - Math.min(...ends), 'the logos end at one x down the list').toBeLessThanOrEqual(0.5);
      for (const part of ['.ib-p', '.ib-row-logos']) {
        await row.locator(part).hover();
        await expect(page.locator('[data-agent-tip-card] .ib-agtip-t')).toHaveText([LAST.label, FIRST.label]);
        await page.mouse.move(5, 995);
        await expect(page.locator('[data-agent-tip-card]')).toHaveCount(0);
      }
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `row${older ? '-older' : ''}.png`) });
      }
      await row.click();
      // Beside the thread: under the time.
      expect(await row.evaluate((el) => Math.abs(el.querySelector('.ib-row-logos')!.getBoundingClientRect().right - el.querySelector('.ib-t')!.getBoundingClientRect().right))).toBeLessThanOrEqual(0.5);
      const heads = page.locator('section.ib-pane [data-message-article] .ib-fl-nm');
      await expect(heads).toHaveCount(3);
      const said = await heads.evaluateAll((all) => all.map((el) => [el.querySelector('.ib-fl-agent')?.textContent, el.querySelector('[data-author-label]')?.textContent]));
      expect(said).toEqual([[FIRST.label, 'Claude Code'], ['Explorer', FIRST.label], [LAST.label, 'Codex']]);
      if (shots) await page.screenshot({ path: join(shots, `thread${older ? '-older' : ''}.png`) });
      await page.close();
    }
  } finally {
    await context.close();
    await stopComputers();
  }
});
