/**
 * A long thread being read keeps drawing: the thread links in its messages are drawn again as they leave the view and
 * come back (packages/inbox/messageArming.tsx), beside words that carry a comment, had one, or were only selected. In a
 * real browser on the compiled binary, on 270 messages of mixed content, with a search and new messages meanwhile.
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, binary, computer, stopComputers, type Computer } from './linked-computers';

const COUNT = 270;
const LINE = 'the docs site rebuild waits on review, and the release notes need one more pass before they ship.';
let studio: Computer;
let thread = '';
let other = '';
const ids: string[] = [];

function body(i: number): string {
  const parts = [`Step ${i}: ${LINE}`];
  if (i % 2 === 0) parts.push(`Held by [the release](#thread=${other}) until number ${i} is signed off, then it goes out.`);
  if (i % 3 === 0) parts.push(`- one, in \`src/part-${i}.ts:12\` as before\n- two, with [a link](https://example.com/${i}) and more words`);
  if (i % 5 === 0) parts.push(`\`\`\`ts\nexport const step${i} = await run(${i});\n\`\`\``);
  if (i % 7 === 0) parts.push(`| File | Lines |\n| --- | --- |\n| one-${i}.ts | ${i} |`);
  if (i % 60 === 0) parts.push('```mermaid\nflowchart LR\n  A[Draft] --> B[Review] --> C[Ship]\n```');
  parts.push(`Next after ${i}: ${LINE} ${LINE}`);
  return parts.join('\n\n');
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await computer('Studio', { project: 'quill', subject: 'Ready', body: 'Ready when you are.' }, ({ root, dataDir }) => {
    let clock = Date.now() - 86_400_000;
    const store = InboxStore.open(dataDir, { now: () => new Date((clock += 5_000)) });
    const project = store.ensureProject({ name: 'harbor', root: scratchProject(join(root, 'code'), 'harbor') });
    const author = { kind: 'agent' as const, host: 'claude-code', session: 'ses-log', name: null };
    other = store.sendMessage({ project_id: project.id, author, subject: 'The release', body: 'Out on Friday.', reply_to: null }).message.id;
    for (let i = 1; i <= COUNT; i += 1) {
      ids.push(store.sendMessage({ project_id: project.id, author, subject: i === 1 ? 'Release log' : null, body: body(i), reply_to: ids.at(-1) ?? null }).message.id);
    }
    thread = ids[0]!;
    store.markSeen(thread);
  });
});
test.afterAll(stopComputers);

async function arrive(words: string): Promise<void> {
  const res = await fetch(`${base(studio)}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: join(studio.root, 'code', 'harbor'), agent_host: 'claude-code', agent_session: 'ses-log', reply_to: thread, body: words } } }),
  });
  expect(await res.text()).toContain('thread msg_');
}

const messageOf = (page: Page, i: number) => page.locator(`[data-message-id="${ids[i - 1]}"]`);

/** Drags from the start of `from` to the end of `to` in message `i`. */
async function drag(page: Page, i: number, from: string, to: string): Promise<void> {
  await messageOf(page, i).getByText('signed off').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const at = await messageOf(page, i).evaluate(
    (root, [a, b]) => {
      const nodes: Text[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
      const whole = nodes.map((n) => n.data).join('');
      const boxOf = (offset: number) => {
        let left = offset;
        const node = nodes.find((n) => left < n.data.length || ((left -= n.data.length), false))!;
        const range = document.createRange();
        range.setStart(node, left);
        range.setEnd(node, left + 1);
        return range.getBoundingClientRect();
      };
      const start = whole.indexOf(a!);
      const first = boxOf(start);
      const last = boxOf(whole.indexOf(b!, start) + b!.length - 1);
      return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 };
    },
    [from, to],
  );
  await page.mouse.move(at.x1, at.y1);
  await page.mouse.down();
  await page.mouse.move(at.x2, at.y2, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.annotation-toolbar')).toBeVisible();
}

async function comment(page: Page, i: number, from: string, to: string): Promise<void> {
  await drag(page, i, from, to);
  await page.locator('.annotation-toolbar').getByRole('button', { name: 'Comment' }).click();
  const composer = page.locator('[data-comment-popover] textarea');
  await composer.fill('Who signs it off?');
  await composer.press('ControlOrMeta+Enter');
  await expect(page.locator('[data-comment-popover]')).toHaveCount(0);
}

const pane = (page: Page) => page.locator('.ib-pbody').first();
const scrollTo = async (page: Page, share: number) => {
  await pane(page).evaluate((el, at) => void (el.scrollTop = at * (el.scrollHeight - el.clientHeight)), share);
  await page.waitForTimeout(700);
};
async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`));
  await page.goto(`${studio.url}#thread=${thread}`);
  // The messages an earlier test sent are new: the older ones may be folded away behind them.
  await expect(page.locator('.ib-pbody [data-message-article]').last()).toBeVisible({ timeout: 60_000 });
  await page.locator('[data-expand-all]').first().click();
  await expect.poll(() => page.locator('.ib-pbody [data-message-article] .ib-body').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(COUNT);
  await scrollTo(page, 1);
  return errors;
}
const stillDrawn = async (page: Page, errors: string[], after: string) => {
  expect(errors, after).toEqual([]);
  await expect(page.locator('[data-region-failed]'), after).toHaveCount(0);
};

const CASES: { what: string; act: (page: Page) => Promise<unknown> }[] = [
  { what: 'nothing marked', act: async () => {} },
  { what: 'a comment across a thread link', act: (page) => comment(page, 264, 'Held by', 'signed off') },
  {
    what: 'words after a thread link selected and let go',
    act: async (page) => {
      await drag(page, 264, 'number', 'signed');
      await page.keyboard.press('Escape');
      await expect(page.locator('.annotation-toolbar')).toHaveCount(0);
    },
  },
];
for (const { what, act } of CASES) {
  test(`${what}: ${COUNT} messages scrolled away and back, searched, and written to stay on screen`, async ({ page }) => {
    test.setTimeout(240_000);
    const errors = await open(page);
    await act(page);
    await stillDrawn(page, errors, 'marked');
    await scrollTo(page, 0.5);
    await stillDrawn(page, errors, 'scrolled away');
    await scrollTo(page, 1);
    await stillDrawn(page, errors, 'scrolled back');
    await expect(messageOf(page, 264)).toContainText('Held by the release');
    await expect(messageOf(page, 264)).toContainText('until number 264 is signed off, then it goes out.');
    for (const share of [0.7, 0.3, 0, 0.6, 1]) await scrollTo(page, share);
    await stillDrawn(page, errors, 'the whole thread scrolled');
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('number 120 ');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
    await page.keyboard.press('Escape');
    await stillDrawn(page, errors, 'searched');
    for (const n of [1, 2, 3]) await arrive(`One more, ${n}, for [the release](#thread=${other}) and what follows it.`);
    await page.waitForTimeout(3_000);
    await stillDrawn(page, errors, 'written to');
    await scrollTo(page, 1);
    await expect(pane(page)).toContainText('One more, 3', { timeout: 30_000 });
    await scrollTo(page, 0.4);
    await scrollTo(page, 1);
    await stillDrawn(page, errors, 'scrolled after new messages');
  });
}
