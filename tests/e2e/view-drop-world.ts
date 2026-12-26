/**
 * The world of the view-after-drop specs: an Inbox with one thread holding a Markdown, a code and a video file
 * (made-up), and the dropped line: once a page has the file pane's own chunk, the first chunk the pane imports is cut off
 * mid-load as a lost connection, and the line stays down 3.5 s. Once per page load.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, type BrowserContext, type Page } from './inbox-test';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

export const VIEWS = [
  { name: 'NOTES.md', drawn: (p: Page) => p.locator('[data-attachment-pane]').getByText('per-account totals').first() },
  { name: 'app.ts', drawn: (p: Page) => p.locator('[data-attachment-pane]').getByText('Adds two numbers').first() },
  { name: 'clip.webm', drawn: (p: Page) => p.locator('[data-attachment-pane] video, [data-attachment-pane] [data-video-unplayable]').first() },
];

export const world = { url: '', threadId: '' };
let claude: SimAgent | undefined;

export async function startWorld(): Promise<void> {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-view-after-drop-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  world.url = started.stdout.trim().replace(/\/+$/, '');
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'docs'), { recursive: true });
  writeFileSync(join(project, 'docs', 'NOTES.md'), '# Notes\n\nThe per-account totals are in.\n');
  writeFileSync(join(project, 'docs', 'app.ts'), '/** Adds two numbers. */\nexport const add = (a: number, b: number) => a + b;\n');
  // An EBML header naming DocType "webm": the Inbox takes it for a video (shared/inbox/video.ts); without the DocType it is a
  // download, and its tile never opens a view.
  writeFileSync(join(project, 'docs', 'clip.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x87, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await claude.send({ project_path: project, subject: 'Harbor files', thread: 'harbor', body: 'The files.', attachments: VIEWS.map((v) => join(project, 'docs', v.name)) });
  world.threadId = (sent as { thread_id: string }).thread_id;
}

export async function stopWorld(): Promise<void> {
  try {
    await claude?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
}

/**
 * The dropped line on `page`, on its first load only, or on every load (`everyLoad`: the module stuck again after the
 * reload). `only`: that chunk is cut instead of the pane's import. `cuts`: how many times it was cut; `loads`: how many times the page was loaded.
 */
export async function dropLine(context: BrowserContext, page: Page, everyLoad = false, only?: RegExp): Promise<{ cuts: () => number; loads: () => number }> {
  // Not the next script after the pane's chunk: on the reload the window's own start-up chunks are still arriving, and
  // cutting one of those (canvasApi) dropped the whole window, not the pane (main run 50577055237).
  let imports: Promise<Set<string>> | null = null;
  let cut = false;
  let down = false;
  let cuts = 0;
  let loads = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      loads++;
      if (everyLoad) {
        imports = null;
        cut = false;
      }
    }
  });
  await page.route(/\/assets\/[^/?#]+\.js(?:[?#].*)?$/, async (route) => {
    if (down) return route.abort('internetdisconnected');
    const name = route.request().url().split('/').pop()!.replace(/[?#].*$/, '');
    if (!only && /^AttachmentPane-/.test(name)) {
      // Its imports are preloaded beside it: each waits here for the list, so none slips past before it is read.
      const fetched = route.fetch().then(async (response) => ({ response, body: await response.text() }));
      imports = fetched.then(({ body }) => new Set([...body.matchAll(/["'](?:\.\/|\/assets\/)([^"'/]+\.js)["']/g)].map((m) => m[1]!)));
      return route.fulfill(await fetched);
    }
    const pane = imports && (await imports);
    if (down) return route.abort('internetdisconnected');
    if ((only ? only.test(name) : pane?.has(name)) && !cut) {
      cut = down = true;
      cuts++;
      await context.setOffline(true);
      setTimeout(() => {
        down = false;
        void context.setOffline(false).catch(() => {});
      }, 3_500);
      return route.abort('internetdisconnected');
    }
    return route.continue();
  });
  return { cuts: () => cuts, loads: () => loads };
}

/** The window's entry script answered 200 again: the line is back, and the window has asked for the failed part once more. */
export const lineBack = (page: Page) => page.waitForResponse((response) => response.request().method() === 'HEAD' && response.status() === 200, { timeout: 30_000 });

export async function openThread(page: Page): Promise<void> {
  await page.goto(`${world.url}/#thread=${world.threadId}`);
  await page.locator('[data-attachment-name]').first().waitFor();
  const keep = page.getByRole('button', { name: 'Keep it on' });
  if (await keep.isVisible().catch(() => false)) await keep.click();
}

export const tile = (page: Page, name: string) => page.locator(`[data-attachment-name="${name}"]`).first();
export const replyBox = (page: Page) => page.locator('section.ib-pane textarea').first();
export const failed = (page: Page) => page.locator('[data-lazy-load-failed]');

export async function writeReply(page: Page, words: string): Promise<void> {
  await page.locator('section.ib-pane .ib-pfoot').getByRole('button', { name: 'Reply' }).click();
  await replyBox(page).fill(words);
  // The person puts the keyboard away: typing holds the reload (the typing case in the WebKit spec).
  await replyBox(page).evaluate((box) => (box as HTMLTextAreaElement).blur());
}
