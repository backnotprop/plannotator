/**
 * A thread's title and the project beside it never come, go or move on a computer once the header is drawn: opening a
 * thread, switching to another and the agent changing its picture. Every animation frame from the first load is read, the agents' pictures held back two seconds.
 * TITLE_FACE_LOADS sets the loads (proof runs use 20). Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const LOADS = Number(process.env.TITLE_FACE_LOADS ?? 1);
const PICTURES = /\/(api\/inbox\/agent-faces|icon-sets\/|api\/inbox\/own-icons?\/)|\.(png|webp|svg)(\?|$)/;
const SHORT = 'Tide check';
const LONG = 'Visual QA for the checkout drawer redesign and the pinned summary on the narrowest phones';

interface Inbox { url: string; threads: Record<string, string>; agent: SimAgent }
let inboxOff: Inbox;

test.describe.configure({ mode: 'parallel' });

async function inbox(): Promise<Inbox> {
  const root = inboxScratch('plannotator-title-face-frames-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_EXPERIMENTAL: '-thread-pane' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'notes'), { recursive: true });
  const files = [1, 2, 3].map((i) => {
    writeFileSync(join(project, `notes/part-${i}.md`), `# Part ${i}\n`);
    return `notes/part-${i}.md`;
  });
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const threads: Record<string, string> = {};
  for (const art of [true, false]) {
    for (const title of [SHORT, LONG]) {
      const name = `${art ? 'art' : 'plain'}-${title === SHORT ? 'short' : 'long'}`;
      const first = await agent.send({ project_path: project, subject: title, thread: name, body: 'The berth list fix is in and tested.', ...(art ? { attachments: files } : {}) });
      await agent.send({ project_path: project, thread: name, body: 'The other four ship next.' });
      threads[name] = String(first.thread_id);
    }
  }
  return { url: started.stdout.trim(), threads, agent };
}

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  inboxOff = await inbox();
});

test.afterAll(async () => {
  try {
    await inboxOff?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

/** Each frame: the open thread, the project's box (or "-"), the title's left edge; from the document's start. */
async function record(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: string[] = [];
    (window as unknown as { __frames: string[] }).__frames = frames;
    const tick = () => {
      const head = document.querySelector('section.ib-pane .ib-phead');
      const h2 = head?.querySelector('h2.ib-phsubj');
      if (head && h2) {
        const r = (el: Element) => (({ x, y, width, height }) => `${Math.round(x)},${Math.round(y)},${Math.round(width)},${Math.round(height)}`)(el.getBoundingClientRect());
        const project = head.querySelector(':scope > [data-header-project]');
        const shown = project && project.getClientRects().length > 0 && getComputedStyle(project).visibility !== 'hidden';
        frames.push(`${head.closest('section')?.getAttribute('data-thread-id')}|${shown ? r(project) : '-'}|${Math.round(h2.getBoundingClientRect().x)}`);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __frames: string[] }).__frames.slice());
const changes = (frames: readonly string[]) => frames.filter((f, i) => i > 0 && f !== frames[i - 1]);

test('a computer: opening, switching threads and a new picture move neither the title nor its project', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000 + LOADS * 30_000);
  const { url, threads } = inboxOff;
  for (let load = 0; load < LOADS; load++) {
    const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
    try {
      const page = await context.newPage();
      let hold = true;
      await page.route(PICTURES, async (route) => {
        if (hold) await new Promise((done) => setTimeout(done, 2000));
        await route.continue().catch(() => {});
      });
      await record(page);
      const a = threads['art-long']!, b = threads['plain-short']!;
      await page.goto(url);
      // Opening a thread over the list, then switching to another (by their links: a read thread may leave the list's first group), the pictures still held back.
      await expect(page.locator('.ib-lbody')).toBeVisible();
      await page.evaluate((id) => (location.hash = `thread=${id}`), a);
      await expect(page.locator(`section.ib-pane[data-thread-id="${a}"] .ib-phead [data-header-project]`)).toBeVisible();
      await page.waitForTimeout(1200);
      await page.evaluate((id) => (location.hash = `thread=${id}`), b);
      await expect(page.locator(`section.ib-pane[data-thread-id="${b}"] .ib-phead [data-header-project]`)).toBeVisible();
      await page.waitForTimeout(2200);
      hold = false;
      // The one agent of this Inbox.
      const session = /"session":"([^"]+)"/.exec(await (await fetch(new URL('/api/inbox/threads', url))).text())?.[1];
      expect(session).toBeTruthy();
      const before = await page.locator('section.ib-pane [data-message-article] .ib-fline .ib-mk').first().innerHTML();
      const saved = await fetch(new URL('/api/inbox/agent-faces', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: session, face: load % 2 ? 'transparent' : 'totman' }) });
      expect(saved.status, await saved.clone().text()).toBe(200);
      await expect.poll(() => page.locator('section.ib-pane [data-message-article] .ib-fline .ib-mk').first().innerHTML(), { timeout: 10_000 }).not.toBe(before);
      await page.waitForTimeout(800);
      const frames = await framesOf(page);
      for (const id of [a, b]) {
        const own = frames.filter((f) => f.startsWith(`${id}|`));
        expect(own.length, `load ${load}: ${id} frames`).toBeGreaterThan(20);
        expect(own[0], `load ${load}: the project from the first frame`).not.toContain('|-|');
        expect(changes(own), `load ${load}: first ${own[0]}`).toEqual([]);
      }
    } finally {
      await context.close();
    }
  }
  console.log(`FRAMES ${browser.browserType().name()} computer: ${LOADS} loads, open, switch and new picture, changes 0`);
});
