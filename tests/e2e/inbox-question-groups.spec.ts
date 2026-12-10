/**
 * The grouped question card (#4835: the owner's pick "A · Stakes, then choices"), in a real browser against the
 * compiled binary. Nothing is mocked: the binary runs `plannotator inbox --background` under a temp
 * PLANNOTATOR_DATA_DIR and HOME, and a Claude Code agent asks through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 * What regresses if this fails: a card with Goal, Stakes, Holds up, Assumes, several Shows and Details stops drawing
 * the context right under the question and then its groups (what rides on it, the choices, "Based on"); the Details
 * fold stops opening; picking another choice moves Why away from the recommended one; the badges stop sharing one
 * column on a wide card or stop sitting above their words on a phone; a plain question gains any of the new parts.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const FULL = [
  ':::question',
  "Delete harbor's old preview environments?",
  'Goal: Stop paying for previews nobody opens, without touching staging or production',
  'Stakes: frees 8 preview addresses and ends the $42 a month bill',
  'Holds up: the hosting plan downgrade; the cost report',
  'Reversible: no — a deleted preview database cannot be brought back',
  'Assumes: nobody outside the team still opens a preview link; no preview database holds data worth keeping',
  'Shows: ![Traffic, last 30 days](shots/traffic.png) 0 visits to any old preview',
  'Shows: [preview-envs.log](preview-envs.log) each preview with its last deploy',
  '',
  'The last 30 days show 0 visits to the 8 old previews.',
  '',
  'Details: What would be deleted: 8 previews, 8 databases',
  '- `pr-212-search`: branch merged 41 days ago',
  '- `pr-219-billing-copy`: branch merged 38 days ago',
  '',
  '- [ ] Yes, delete all 8 previews',
  '- [ ] Delete the previews, but keep their databases for a week',
  "- [ ] Don't delete anything yet",
  '',
  'Recommended: Yes, delete all 8 previews',
  'Why: none of them had a visit in 30 days',
  ':::',
].join('\n');

const PLAIN = [':::question', 'Which port should the dev server use?', '', 'The old one clashes with the proxy.', '', '- [ ] 5173', '- [ ] 8080', '', 'Recommended: 5173', ':::'].join('\n');

const NEW_PARTS = '[data-question-group], [data-question-group-caption], [data-question-badge], [data-question-row], [data-question-reasoning], [data-question-details-toggle], [data-question-looks]';

interface World {
  dataDir: string;
  url: string;
  claude: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  project: string;
}

let world: World;

function registry(): { port: number } {
  return JSON.parse(readFileSync(join(world.dataDir, 'inbox', 'inbox.json'), 'utf8'));
}

/** Sends `body` as a new thread and opens it; the card. */
async function open(subject: string, body: string) {
  const sent = await world.claude.send({ project_path: world.project, subject, body }, { wakes: true });
  await world.page.goto(`${world.url}#thread=${sent.thread_id as string}`);
  const card = world.page.locator('section.ib-pane fieldset.question-block');
  await expect(card).toBeVisible();
  return card;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-question-groups-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'shots'), { recursive: true });
  writeFileSync(join(project, 'shots', 'traffic.png'), png(640, 400, [37, 99, 235]));
  writeFileSync(join(project, 'preview-envs.log'), 'pr-212-search merged 41 days ago\n');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world = { dataDir, url, claude, context, page, errors, project };
  await fetch(`http://127.0.0.1:${registry().port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.claude.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('the full card draws its three groups; Details opens; another pick keeps Why under Recommended', async () => {
  const card = await open('Preview cleanup', FULL);

  // 0. The context sentence right under the question (no raw contract line), then 1. what rides on it.
  const nextOf = (selector: string) => card.locator(selector).evaluate((el) => {
    const next = el.nextElementSibling;
    return next?.getAttribute('data-question-part') ?? next?.getAttribute('data-question-group') ?? null;
  });
  expect(await nextOf('[data-question-part="prompt"]')).toBe('context');
  expect(await nextOf('[data-question-part="context"]')).toBe('rides-on');
  await expect(card.locator('[data-question-part="context"]')).toHaveText('The last 30 days show 0 visits to the 8 old previews.');
  const rides = card.locator('[data-question-group="rides-on"]');
  await expect(rides.locator('[data-question-row]')).toHaveCount(3);
  await expect(rides.locator('[data-question-row="goal"]')).toContainText('Stop paying for previews nobody opens');
  await expect(rides.locator('[data-question-row="stakes"] [data-question-irreversible]')).toContainText('Can’t be undone');
  await expect(rides.locator('[data-question-row="holds-up"]')).toContainText('the hosting plan downgrade; the cost report');

  // 2. The choices under "Your options", Why and the two assumptions under the recommended one.
  await expect(card.locator('[data-question-group-caption="options"]')).toHaveText('Your options');
  const reasoning = card.locator('[data-question-reasoning]');
  await expect(reasoning.locator('[data-question-part="why"]')).toContainText('none of them had a visit in 30 days');
  await expect(reasoning.locator('[data-question-assumption]')).toHaveCount(2);
  await expect(reasoning.locator('button[data-question-not-true]')).toHaveCount(2);

  // 3. Based on, last: the two previews and the Details fold (closed), never the context.
  const based = card.locator('[data-question-group="based-on"]');
  await expect(based.locator('[data-question-part="context"]')).toHaveCount(0);
  await expect(based.locator('[data-question-look]')).toHaveCount(2);
  // (The fold's button says "Details: …" to a screen reader, so the raw-line check is on the drawn context only.)
  await expect(card.locator('[data-question-part="context"]')).toHaveCount(1);
  await expect(card).not.toContainText('Shows:');

  const toggle = based.locator('button[data-question-details-toggle]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(based.locator('[data-question-details-body]')).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const body = based.locator('[data-question-details-body]');
  await expect(body).toBeVisible();
  await expect(body).toContainText('pr-212-search');
  await expect(body).toContainText('pr-219-billing-copy');

  // Another choice picked: Why stays under the recommended row.
  const rows = card.locator('label[data-question-option]');
  await rows.nth(1).click();
  await expect(rows.nth(1).locator('input')).toBeChecked();
  const under = await reasoning.evaluate((el) => !!el.previousElementSibling?.querySelector('[data-question-tag="rec"]'));
  expect(under).toBe(true);
  expect(world.errors).toEqual([]);
});

test('badges beside their text on a wide card, above it on a phone; no "Based on" without previews or Details', async () => {
  const card = await open('Backup window', PLAIN.replace('use?\n', 'use?\nStakes: every developer\'s local setup, and the proxy that two teams share\nHolds up: the demo\n'));
  await expect(card.locator('[data-question-group-caption]')).toHaveText(['Your options']);
  // Both boxes are read in one frame: on a phone the thread pane slides in (inbox.css `ib-push`, translateX 28px to 0
  // with a long ease-out tail), so two separate reads a frame apart see the pane at different offsets (2.08 px apart
  // was seen) while the badge and its words share one left edge.
  const boxes = (row: string) =>
    card.evaluate((el, part) => {
      const rect = (selector: string) => {
        const r = el.querySelector(selector)!.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      return { badge: rect(`[data-question-row="${part}"] [data-question-badge]`), words: rect(`[data-question-part="${part}"]`) };
    }, row);
  // Wide: one badge column (both badges as wide as the widest), each badge left of its words.
  const [stakes, holds] = [await boxes('stakes'), await boxes('holds-up')];
  expect(stakes.badge.x + stakes.badge.width).toBeLessThan(stakes.words.x);
  expect(Math.abs(stakes.badge.width - holds.badge.width)).toBeLessThan(1);
  // A phone: each badge on its own line above its words, which start at the badge's left edge.
  // As the other phone checks do (inbox-attachment-stepping, inbox-ask-window): resize, load the thread at that width,
  // and wait for the card to be drawn there before measuring, so a pane laid out for the wide window is never read.
  await world.page.setViewportSize({ width: 390, height: 900 });
  try {
    await world.page.reload();
    await expect(card).toBeVisible();
    await expect(card.locator('[data-question-row="stakes"] [data-question-badge]')).toBeVisible();
    await expect(card.locator('[data-question-part="stakes"]')).toBeVisible();
    const narrow = await boxes('stakes');
    expect(narrow.badge.y + narrow.badge.height).toBeLessThanOrEqual(narrow.words.y);
    expect(Math.abs(narrow.badge.x - narrow.words.x)).toBeLessThan(2);
  } finally {
    await world.page.setViewportSize({ width: 1440, height: 900 });
  }
  expect(world.errors).toEqual([]);
});

test('a plain question draws none of the new parts', async () => {
  const card = await open('Dev server port', PLAIN);
  await expect(card.locator('[data-question-part="context"]')).toHaveText('The old one clashes with the proxy.');
  await expect(card.locator(NEW_PARTS)).toHaveCount(0);
  await expect(card).not.toContainText('Your options');
  await expect(card).not.toContainText('Based on');
  await expect(card.locator('[role="radiogroup"] label[data-question-option]')).toHaveCount(2);
  expect(world.errors).toEqual([]);
});
