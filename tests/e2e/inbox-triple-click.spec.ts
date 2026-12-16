/**
 * A triple-click on a line of a thread message selects the whole line, proved
 * in a real browser against the compiled binary, with an agent writing through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 * The browser ends a triple-click on a message's LAST block at the start of
 * whatever follows the text. After every message that is an empty layer (the
 * picture buttons, reuse.tsx), a boundary the comment highlighter could not
 * serialize, so the selection was dropped and only the word of the
 * double-click before it stayed highlighted. A one-paragraph message is all
 * last block, so most messages were hit.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const LINE = 'The harbor gateway moves on Friday morning, after the old pool drains.';

test('Inbox thread message: a triple-click selects the whole line, as a drag over it does', async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-triple-click-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  let claude: SimAgent | null = null;
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const url = started.stdout.trim();
    claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    const sent = await claude.send({ project_path: scratchProject(join(root, 'src'), 'harbor'), subject: 'Harbor gateway move', thread: 'harbor-move', body: LINE });
    const id = sent.message_id as string;

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    await page.goto(`${url}#thread=${sent.thread_id}`);
    const line = page.locator(`[data-message-id="${id}"] p`, { hasText: 'harbor gateway' });
    await expect(line).toBeVisible();

    // On "gateway": the browser selects the word on the second press and the line on the third.
    await line.click({ clickCount: 3, position: { x: 100, y: 10 } });
    await expect(page.locator('.annotation-toolbar')).toBeVisible();
    await expect.poll(() => line.evaluate((p) => [...p.querySelectorAll('mark.annotation-highlight')].map((m) => m.textContent).join(''))).toBe(LINE);
    await context.close();
  } finally {
    await claude?.close().catch(() => {});
    await removeInboxScratch();
  }
});
