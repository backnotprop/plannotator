// A card closed while its thread is open keeps its size: picture tiles, text choices and its Shows picture.
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const q = (...lines: string[]) => [':::question', ...lines, ':::'].join('\n');
const BODY = [
  'Charlie Dunn asked for the berth plan before Friday.',
  '',
  q('Which berth map should the harbor page show?', 'Shows: ![Both maps side by side](shots/both.png)', '', '- [ ] A · Quays by colour — ![Map A](shots/map-a.png) matches the printed chart', '- [ ] B · Quays by depth — ![Map B](shots/map-b.png) pilots asked for depth first', '', 'Recommended: B · Quays by depth'),
  '',
  q('Should fern-api keep the v1 tide endpoint for another release?', '', '- [ ] Keep it one more release', '- [ ] Remove it now'),
  '',
  q('Is the tide chart ready to print?', 'Shows: ![Tide chart](shots/both.png)', '', '- [ ] Print it', '- [ ] Wait for the survey'),
].join('\n');

let world: { url: string; claude: SimAgent; project: string };

test.beforeAll(async () => {
  const root = inboxScratch('plannotator-closed-card-');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const had = existsSync(join(dataDir, 'config.json')) ? JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')) : {};
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...had, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', NO_ANON_PING: '1' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'shots'), { recursive: true });
  writeFileSync(join(project, 'shots', 'map-a.png'), png(640, 480, [37, 99, 235]));
  writeFileSync(join(project, 'shots', 'map-b.png'), png(640, 480, [22, 163, 74]));
  writeFileSync(join(project, 'shots', 'both.png'), png(960, 400, [217, 119, 6]));
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const port = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')).port;
  await fetch(`http://127.0.0.1:${port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  world = { url, claude, project };
});

test.afterAll(async () => {
  try { await world?.claude.close().catch(() => {}); } finally { await removeInboxScratch(); }
});

const COOKIES = (u: string) => [{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: new URL(u).origin }, { name: 'plannotator-inbox-coordinator-panel-open', value: '0', url: new URL(u).origin }];

const sizes = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.question-block')].map((card) => ({
  tiles: [...card.querySelectorAll('[data-question-tile]')].map((t) => t.getBoundingClientRect().height),
  pictures: [...card.querySelectorAll<HTMLImageElement>('[data-question-tile] img')].map((m) => ({ h: m.getBoundingClientRect().height, loaded: m.complete && m.naturalWidth > 0 })),
  // The two choices; a locked card drops its Other row.
  rows: card.querySelector('[data-question-tiles]') ? [] : [...card.querySelectorAll('[data-question-option]')].slice(0, 2).map((r) => r.getBoundingClientRect().height),
  shows: [...card.querySelectorAll('img:not([data-question-tile] img)')].map((m) => m.getBoundingClientRect().height),
})));

test('a card that closes while its thread is open keeps its tiles, rows and Shows picture at their size', async ({ browser }) => {
  test.setTimeout(120_000);
  const { url, claude, project } = world;
  const sent = await claude.send({ project_path: project, subject: 'Berth plan for Friday', thread: 'Berth plan for Friday', body: BODY }, { wakes: true });
  const desk = await browser.newContext({ viewport: { width: 1900, height: 1100 }, colorScheme: 'dark' });
  await desk.addCookies(COOKIES(url));
  const page = await desk.newPage();
  await page.goto(`${url}#thread=${sent.thread_id}`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const cards = page.locator('.question-block');
  await expect(cards).toHaveCount(3, { timeout: 15_000 });
  await expect.poll(async () => (await sizes(page))[0]!.pictures.every((p) => p.loaded && p.h > 100), { timeout: 10_000 }).toBe(true);
  const open = await sizes(page);
  expect(open[0]!.tiles).toHaveLength(2);
  expect(open[1]!.rows).toHaveLength(2);
  expect(open[2]!.shows).toHaveLength(1);
  // OPEN-SHOT
  const brief = await claude.send({ project_path: project, subject: 'Morning brief', thread: 'Morning brief', body: `Everything from the berth plan, in one place.\n\n${q('Which quay takes the harbor ferry?', '', '- [ ] South quay', '- [ ] East pier')}` }, { wakes: true });
  await claude.resolve(sent.thread_id as string, brief.thread_id as string);
  await expect(cards.first().locator('[data-question-tiles] input:disabled')).toHaveCount(2, { timeout: 15_000 });
  for (const wait of [0, 1000]) {
    await page.waitForTimeout(wait);
    const closed = await sizes(page);
    for (const [i, card] of open.entries()) {
      for (const key of ['tiles', 'rows', 'shows'] as const) {
        expect(closed[i]![key].length, `card ${i} ${key}`).toBe(card[key].length);
        card[key].forEach((h, j) => expect(Math.abs(closed[i]![key][j]! - h), `card ${i} ${key} ${j} after ${wait} ms`).toBeLessThanOrEqual(2));
      }
    }
    expect(closed[0]!.pictures.every((p) => p.loaded && p.h > 100)).toBe(true);
  }
  // CLOSED-SHOT
  await desk.close();
});
