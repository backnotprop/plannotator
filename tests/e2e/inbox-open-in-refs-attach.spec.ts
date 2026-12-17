/**
 * The person's comment on a file an agent's message names attaches it, wherever it is on this computer: in the
 * project, outside it, and a saved plan. Proved in a real browser against the compiled binary: the window's own press
 * (its page Origin and session) is the person's, so the limits a command's or a bare call's attach has (only a file the
 * message names inside the project) never reach it. `plannotator inbox --background` runs under a temp
 * PLANNOTATOR_DATA_DIR and HOME; an agent sends through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

/** Drag-select `text` in the open referenced file with the real mouse. */
async function selectText(page: Page, text: string): Promise<void> {
  const box = await page.evaluate((needle) => {
    const root = document.querySelector('[data-referenced-file] .ib-docscroll');
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(needle) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      const rects = [...range.getClientRects()];
      const first = rects[0]!;
      const last = rects[rects.length - 1]!;
      return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 };
    }
    return null;
  }, text);
  expect(box, `"${text}" is on screen`).not.toBeNull();
  await page.mouse.move(box!.x1, box!.y1);
  await page.mouse.down();
  await page.mouse.move((box!.x1 + box!.x2) / 2, (box!.y1 + box!.y2) / 2, { steps: 6 });
  await page.mouse.move(box!.x2, box!.y2, { steps: 6 });
  await page.mouse.up();
}

test('a comment on a file the message names attaches it: in the project, outside it and a saved plan', async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-refs-attach-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'shop');
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  mkdirSync(join(dataDir, 'plans'), { recursive: true });
  writeFileSync(join(project, 'notes.md'), '# Notes\n\nThe cache warms on start.\n');
  writeFileSync(join(elsewhere, 'run.md'), '# Run\n\nThe worker stalled twice.\n');
  writeFileSync(join(dataDir, 'plans', 'saved.md'), '# Saved plan\n\nShip the retry first.\n');
  const files = [
    { link: 'my notes', path: 'notes.md', words: 'The cache warms on start.' },
    { link: 'the run log', path: join(elsewhere, 'run.md'), words: 'The worker stalled twice.' },
    { link: 'the saved plan', path: join(dataDir, 'plans', 'saved.md'), words: 'Ship the retry first.' },
  ];
  const agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const sent = await agent.send({ project_path: project, subject: 'Worker stalls', body: files.map((f) => `See [${f.link}](${f.path}).`).join('\n\n') });
    const page = await context.newPage();
    await page.goto(`${url}#thread=${sent.thread_id}`);
    const body = page.locator(`[data-message-id="${sent.message_id}"]`);
    for (const file of files) {
      const link = body.getByRole('link', { name: file.link });
      await expect(link).toHaveAttribute('data-local-link', 'open');
      await link.click();
      await expect(page.locator(`[data-referenced-file="${file.path}"]`)).toBeVisible();
      await selectText(page, file.words);
      await page.locator('.annotation-toolbar button[aria-label="Comment"]').click();
      const popover = page.getByRole('dialog', { name: /^Comment on / });
      await expect(popover.getByRole('textbox')).toBeFocused();
      await page.keyboard.type(`About ${file.link}.`);
      await expect(popover.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled();
      const attach = page.waitForResponse((r) => r.url().endsWith('/api/inbox/open-in/file/attach'));
      await popover.getByRole('button', { name: 'Comment', exact: true }).click();
      const answer = await attach;
      // The window's own request: the page's Origin and session, answered as the person's.
      const request = answer.request();
      expect(request.headers().origin).toBe(new URL(url).origin);
      expect(JSON.parse(request.postData() ?? '{}')).toMatchObject({ path: file.path, serverSession: expect.any(String) });
      expect(answer.status(), `${file.path}: ${await answer.text()}`).toBe(200);
      // It is an attachment of the message now, open in the referenced view's place.
      await expect(page.locator('[data-attachment-pane]')).toBeVisible();
      await page.getByRole('button', { name: `Close ${basename(file.path)}` }).click();
      await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
    }
    const read = (await (await fetch(new URL(`/api/inbox/threads/${sent.thread_id}`, url))).json()) as { thread: { messages: { id: string; attachments?: { name: string }[] }[] } };
    const names = read.thread.messages.find((m) => m.id === sent.message_id)?.attachments?.map((a) => a.name);
    expect(names?.sort()).toEqual(['notes.md', 'run.md', 'saved.md']);
  } finally {
    await agent.close().catch(() => {});
    await context.close().catch(() => {});
    await removeInboxScratch(root);
  }
});
