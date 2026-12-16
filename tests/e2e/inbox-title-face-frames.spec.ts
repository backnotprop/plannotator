/**
 * The agent's face beside a thread's title never comes, goes or moves once the header is drawn (thread/phoneFace.ts:
 * a phone decides before the first paint; thread/TitleFace.tsx: the face's box is fixed). Every animation frame from
 * the first load is read, the agents' pictures held back two seconds.
 *
 *  - A phone at 320, 360, 390 and 430 px, Work and decisions on and off (two Inboxes), a thread with and without
 *    artifacts, its title short and long: in every frame the face is where it was in the first (or absent in all),
 *    and so is the title.
 *  - A computer: opening a thread, switching to another, and the agent changing its picture: the same.
 *
 * TITLE_FACE_LOADS sets the loads per case (proof runs use 20). Build the binary first (see inbox.spec.ts).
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

interface Inbox { url: string; threads: Record<string, string>; agent: SimAgent; others: SimAgent[] }
const ASK = ['Before I tag the release:', '', ':::question', 'Which rounding rule wins?', '', '- [ ] Half even', '- [ ] Half up', ':::'].join('\n');
const inboxes: Record<'on' | 'off', Inbox> = {} as never;

test.describe.configure({ mode: 'parallel' });

async function inbox(pane: boolean): Promise<Inbox> {
  const root = inboxScratch(`plannotator-title-face-frames-${pane ? 'on' : 'off'}-`);
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_EXPERIMENTAL: pane ? 'thread-pane' : '-thread-pane' };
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
  // The two usual threads: one agent's with files, questions and pull requests (three buttons in the bar), and three agents'.
  const busy = await agent.send({ project_path: project, subject: 'Harbor berth list fix and rollout', thread: 'busy', body: 'The berth list fix is in and tested.', attachments: files });
  await agent.send({ project_path: project, thread: 'busy', body: ASK });
  const pulls = await fetch(new URL(`/api/inbox/threads/${busy.thread_id}/pulls`, started.stdout.trim()), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ add: ['acme/harbor#12', 'acme/harbor#13'] }) });
  expect(pulls.status, await pulls.clone().text()).toBe(200);
  threads.busy = String(busy.thread_id);
  const others = [await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' }), await SimAgent.connect({ binary, env, name: 'Pi', host: 'pi' })];
  const three = await agent.send({ project_path: project, subject: 'Tide feed index rebuild', thread: 'three', body: 'I took two of the six myself.' });
  for (const other of others) await other.send({ project_path: project, reply_to: String(three.message_id), body: 'The index now weights the last edit.' });
  threads.three = String(three.thread_id);
  return { url: started.stdout.trim(), threads, agent, others };
}

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  inboxes.on = await inbox(true);
  inboxes.off = await inbox(false);
});

test.afterAll(async () => {
  try {
    for (const i of Object.values(inboxes)) for (const a of [i.agent, ...i.others]) await a.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

/** Each frame: the open thread, the face's box (or "-"), the title's left edge; from the document's start. */
async function record(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: string[] = [];
    (window as unknown as { __frames: string[] }).__frames = frames;
    const tick = () => {
      const head = document.querySelector('section.ib-pane .ib-phead');
      const h2 = head?.querySelector('h2.ib-phsubj');
      if (head && h2) {
        const r = (el: Element) => (({ x, y, width, height }) => `${Math.round(x)},${Math.round(y)},${Math.round(width)},${Math.round(height)}`)(el.getBoundingClientRect());
        const face = head.querySelector(':scope > [data-title-face] .ib-mk');
        const shown = face && face.getClientRects().length > 0 && getComputedStyle(face).visibility !== 'hidden';
        frames.push(`${head.closest('section')?.getAttribute('data-thread-id')}|${shown ? r(face) : '-'}|${Math.round(h2.getBoundingClientRect().x)}`);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __frames: string[] }).__frames.slice());
const changes = (frames: readonly string[]) => frames.filter((f, i) => i > 0 && f !== frames[i - 1]);

for (const width of [320, 360, 390, 430]) {
  for (const pane of ['on', 'off'] as const) {
    for (const art of ['art', 'plain']) {
      for (const title of ['short', 'long']) {
        test(`${width} px, Work and decisions ${pane}, ${art === 'art' ? 'artifacts' : 'no artifacts'}, ${title} title: the face and the title hold from the first frame`, async ({ browser }: { browser: Browser }) => {
          test.setTimeout(60_000 + LOADS * 15_000);
          const { url, threads } = inboxes[pane];
          const id = threads[`${art}-${title}`]!;
          // Each load twice: a browser new to this Inbox, then the same browser again (it keeps what the last read said).
          const withFace = { first: 0, again: 0 };
          for (let load = 0; load < LOADS; load++) {
            const context = await browser.newContext({ viewport: { width, height: 760 }, isMobile: browser.browserType().name() !== 'firefox', hasTouch: true, deviceScaleFactor: 2, colorScheme: 'dark', reducedMotion: 'reduce' });
            try {
              for (const visit of ['first', 'again'] as const) {
                const page = await context.newPage();
                await page.route(PICTURES, async (route) => {
                  await new Promise((done) => setTimeout(done, 2000));
                  await route.continue().catch(() => {});
                });
                await record(page);
                await page.goto(`${url}#thread=${id}`);
                await expect(page.locator('[data-phone-back]')).toBeVisible();
                await page.waitForTimeout(2800);
                const frames = (await framesOf(page)).filter((f) => f.startsWith(`${id}|`));
                expect(frames.length, `load ${load} ${visit}: frames`).toBeGreaterThan(40);
                expect(changes(frames), `load ${load} ${visit}: first ${frames[0]}`).toEqual([]);
                if (!frames[0]!.includes('|-|')) withFace[visit]++;
                await page.close();
              }
            } finally {
              await context.close();
            }
          }
          console.log(`FRAMES ${browser.browserType().name()} ${width} pane-${pane} ${art} ${title}: ${LOADS} loads x2, face first visit ${withFace.first}, again ${withFace.again}, changes 0`);
          // The same answer every load.
          expect([0, LOADS]).toContain(withFace.first);
          expect([0, LOADS]).toContain(withFace.again);
        });
      }
    }
  }
}

// The two usual threads on a phone: the face from the first frame at 390 and 430 px, and nothing comes, goes or moves,
// also when a canvas comes to the thread after the first paint (its button takes the title's room, never the face's place).
for (const width of [360, 390, 430]) {
  for (const name of ['busy', 'three']) {
    for (const canvas of name === 'busy' ? [false, true] : [false]) {
      test(`${width} px, ${name === 'busy' ? 'one agent with files, questions and PRs' : 'three agents'}${canvas ? ', a canvas coming later' : ''}: the face and the title hold from the first frame`, async ({ browser }: { browser: Browser }) => {
        test.setTimeout(60_000 + LOADS * 15_000);
        const { url, threads } = inboxes.off;
        const id = threads[name]!;
        let withFace = 0;
        for (let load = 0; load < LOADS; load++) {
          const context = await browser.newContext({ viewport: { width, height: 760 }, isMobile: browser.browserType().name() !== 'firefox', hasTouch: true, deviceScaleFactor: 2, colorScheme: 'dark', reducedMotion: 'reduce' });
          try {
            const page = await context.newPage();
            await page.route(PICTURES, async (route) => {
              await new Promise((done) => setTimeout(done, 2000));
              await route.continue().catch(() => {});
            });
            if (canvas) {
              await page.route((u) => u.pathname === '/api/inbox/canvases', async (route) => {
                await new Promise((done) => setTimeout(done, 1500));
                await route.fulfill({ json: { canvases: [{ thread_id: id, rev: 1, changed: false }] } }).catch(() => {});
              });
            }
            await record(page);
            await page.goto(`${url}#thread=${id}`);
            await expect(page.locator('[data-phone-back]')).toBeVisible();
            if (canvas) await expect(page.locator('.ib-phead [data-thread-sketch]')).toBeVisible({ timeout: 10_000 });
            await page.waitForTimeout(2800);
            const frames = (await framesOf(page)).filter((f) => f.startsWith(`${id}|`));
            expect(frames.length, `load ${load}: frames`).toBeGreaterThan(40);
            expect(changes(frames), `load ${load}: first ${frames[0]}`).toEqual([]);
            if (!frames[0]!.includes('|-|')) withFace++;
          } finally {
            await context.close();
          }
        }
        console.log(`FRAMES ${browser.browserType().name()} ${width} ${name}${canvas ? ' canvas-later' : ''}: ${LOADS} loads, face ${withFace}, changes 0`);
        expect(withFace).toBe(width >= 390 ? LOADS : withFace === 0 ? 0 : LOADS);
      });
    }
  }
}

test('a computer: opening, switching threads and a new picture move neither the face nor the title', async ({ browser }: { browser: Browser }) => {
  test.setTimeout(120_000 + LOADS * 30_000);
  const { url, threads } = inboxes.off;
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
      await expect(page.locator(`section.ib-pane[data-thread-id="${a}"] .ib-phead [data-title-face]`)).toBeVisible();
      await page.waitForTimeout(1200);
      await page.evaluate((id) => (location.hash = `thread=${id}`), b);
      await expect(page.locator(`section.ib-pane[data-thread-id="${b}"] .ib-phead [data-title-face]`)).toBeVisible();
      await page.waitForTimeout(2200);
      hold = false;
      // The one agent of this Inbox.
      const session = /"session":"([^"]+)"/.exec(await (await fetch(new URL('/api/inbox/threads', url))).text())?.[1];
      expect(session).toBeTruthy();
      const before = await page.locator('.ib-phead [data-title-face] .ib-mk').innerHTML();
      const saved = await fetch(new URL('/api/inbox/agent-faces', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: session, face: load % 2 ? 'transparent' : 'totman' }) });
      expect(saved.status, await saved.clone().text()).toBe(200);
      await expect.poll(() => page.locator('.ib-phead [data-title-face] .ib-mk').innerHTML(), { timeout: 10_000 }).not.toBe(before);
      await page.waitForTimeout(800);
      const frames = await framesOf(page);
      for (const id of [a, b]) {
        const own = frames.filter((f) => f.startsWith(`${id}|`));
        expect(own.length, `load ${load}: ${id} frames`).toBeGreaterThan(20);
        expect(own[0], `load ${load}: a face from the first frame`).not.toContain('|-|');
        expect(changes(own), `load ${load}: first ${own[0]}`).toEqual([]);
      }
    } finally {
      await context.close();
    }
  }
  console.log(`FRAMES ${browser.browserType().name()} computer: ${LOADS} loads, open, switch and new picture, changes 0`);
});
