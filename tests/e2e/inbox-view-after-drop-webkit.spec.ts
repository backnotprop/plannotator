/**
 * A file's view whose first load is cut off by a dropped line comes back by itself once the line is back, in WebKit
 * (Safari, every iPhone browser), on a phone. WebKit keeps a module failed for the life of the page once a file it
 * imports did not arrive: asking for the same chunk again fails with no request. What regresses: the Markdown, code or
 * video view stays on "Couldn't load this view · Reload" after the line is back (QA 0.29.43, round 2).
 *
 * The line is cut on the first other script asked for once the file pane's own chunk is asked for: a chunk the pane
 * imports, cut off mid-load (aborted as a lost connection), and the line stays down 3.5 s. Made-up files. Build the
 * binary first (see inbox.spec.ts). VIEW_DROP_RUNS repeats each case; every case runs, whatever the one before did.
 */

import { devices, expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const RUNS = Number(process.env.VIEW_DROP_RUNS ?? 1);

const CASES = [
  { name: 'NOTES.md', drawn: (p: Page) => p.locator('[data-attachment-pane]').getByText('per-account totals').first() },
  { name: 'app.ts', drawn: (p: Page) => p.locator('[data-attachment-pane]').getByText('Adds two numbers').first() },
  { name: 'clip.webm', drawn: (p: Page) => p.locator('[data-attachment-pane] video, [data-attachment-pane] [data-video-unplayable]').first() },
];

let url = '';
let threadId = '';
let claude: SimAgent;


test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-view-after-drop-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/+$/, '');
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'docs'), { recursive: true });
  writeFileSync(join(project, 'docs', 'NOTES.md'), '# Notes\n\nThe per-account totals are in.\n');
  writeFileSync(join(project, 'docs', 'app.ts'), '/** Adds two numbers. */\nexport const add = (a: number, b: number) => a + b;\n');
  writeFileSync(join(project, 'docs', 'clip.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]));
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await claude.send({ project_path: project, subject: 'Harbor files', thread: 'harbor', body: 'The files.', attachments: CASES.map((c) => join(project, 'docs', c.name)) });
  threadId = (sent as { thread_id: string }).thread_id;
});

test.afterAll(async () => {
  try {
    await claude?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

for (const view of CASES) {
  for (let run = 1; run <= RUNS; run++) {
    test(`${view.name} cut off on its first load comes back by itself (${run})`, async ({ browser }) => {
      test.setTimeout(90_000);
      const context = await browser.newContext({ ...devices['iPhone 13'] });
      const page = await context.newPage();
      try {
        // Once the pane's own chunk is asked for, the next script asked for (a chunk it imports) is cut off mid-load.
        let asked = false;
        let cut = false;
        let down = false;
        await page.route(/\/assets\/[^/?#]+\.js(?:[?#].*)?$/, async (route) => {
          if (down) return route.abort('internetdisconnected');
          if (/\/AttachmentPane-[^/]+\.js/.test(route.request().url())) asked = true;
          else if (asked && !cut) {
            cut = down = true;
            await context.setOffline(true);
            setTimeout(() => {
              down = false;
              void context.setOffline(false).catch(() => {});
            }, 3_500);
            return route.abort('internetdisconnected');
          }
          return route.continue();
        });
        await page.goto(`${url}/#thread=${threadId}`);
        const tile = page.locator(`[data-attachment-name="${view.name}"]`).first();
        await tile.waitFor();
        const keep = page.getByRole('button', { name: 'Keep it on' });
        if (await keep.isVisible().catch(() => false)) await keep.click();
        await tile.click();
        await expect.poll(() => cut, { timeout: 10_000 }).toBe(true);
        // Once the line is back, with no further press.
        await expect(view.drawn(page)).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('[data-lazy-load-failed]')).toHaveCount(0);
      } finally {
        await context.close().catch(() => {});
      }
    });
  }
}
