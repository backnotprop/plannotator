/**
 * The person's comment on a file an agent's message names attaches it, wherever it is on this computer: in the
 * project, outside it, and a saved plan. Proved in a real browser against the compiled binary: the window's own press
 * (its page Origin and session) is the person's, so the limits a command's or a bare call's attach has (only a file the
 * message names inside the project) never reach it. `plannotator inbox --background` runs under a temp
 * PLANNOTATOR_DATA_DIR and HOME; an agent sends through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

test('the window opens a file the message names and its comment attaches it: in the project, outside it and a saved plan', async ({ browser }) => {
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
      await expect(page.locator(`[data-referenced-file="${file.path}"] .ib-docscroll`)).toContainText(file.words);
      // The comment's attach, as the window's post sends it (api.ts attachReferencedFile): the page adds its Origin.
      const answer = await page.evaluate(
        async ({ thread, message, path }) => {
          const { serverSession } = (await (await fetch('/api/inbox/health')).json()) as { serverSession: string };
          const res = await fetch('/api/inbox/open-in/file/attach', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ thread, message, path, idempotency_key: crypto.randomUUID(), serverSession }) });
          return { status: res.status, text: await res.text() };
        },
        { thread: sent.thread_id as string, message: sent.message_id as string, path: file.path },
      );
      expect(answer, file.path).toMatchObject({ status: 200 });
      await page.getByRole('button', { name: `Close ${basename(file.path)}` }).click();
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
