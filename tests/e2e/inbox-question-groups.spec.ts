/**
 * The Inbox Ledger question card, in a real browser against the
 * compiled binary. Nothing is mocked: the binary runs `plannotator inbox --background` under a temp
 * PLANNOTATOR_DATA_DIR and HOME, and a Claude Code agent asks through `plannotator inbox mcp` (scripts/inbox-sim.ts).
 *
 * What regresses if this fails: a card with Goal, Stakes, Holds up, Assumes, several Shows and Details stops drawing
 * the context right under the question and then its groups (what rides on it, the choices, "Based on"); the Details
 * fold stops opening; picking another choice moves Why away from the recommended one; the labels stop sharing one
 * column on desktop or phone; a plain question gains any of the new parts. A fold's chevron (FoldChev) shows at rest,
 * or away from its words, or never for a keyboard on a touch screen.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { refuseRealDataDir } from '../helpers/real-data-dir';
import { createInboxCoordinators } from '../../packages/server/inbox-coordinators';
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

/** A short Details label beside Trade-offs, in a wide card. */
const FOLDS = [':::question', 'Where should a losing edit go?', '', 'Two devices edited the same note.', '', 'Details: Costs', '- `local`: free', '', '- [ ] Nowhere', '    Pros: simple', '    Cons: silent loss', '- [ ] Local only', '    Pros: works offline', '    Cons: other devices never see it', '', 'Recommended: Local only', ':::'].join('\n');

const NEW_PARTS = '[data-question-group], [data-question-group-caption], [data-question-badge], [data-question-row], [data-question-reasoning], [data-question-details-toggle], [data-question-looks]';

interface World {
  dataDir: string;
  url: string;
  claude: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
  project: string;
  chat: string;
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

// The Inbox reads its coordinator store on startup. Seed a real passed-up question before the binary opens it.
function seedCoordinator(dataDir: string, root: string) {
  refuseRealDataDir(dataDir, 'tests/e2e/inbox-question-groups.spec.ts');
  const inbox = InboxStore.open(dataDir);
  const project = inbox.ensureProject({ name: 'harbor', root });
  const send = (subject: string, body: string) => inbox.sendMessage({
    project_id: project.id, subject, body, reply_to: null, thread: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_flag', name: null },
  }).message;
  const prompt = 'Which port should the dev server use for the staging preview after the release?';
  const work = send('Development server', PLAIN.replace('Which port should the dev server use?', prompt));
  const chat = send('Launch review', 'One question from the team.');
  const store = createInboxCoordinators(dataDir);
  const coordinator = store.make({ thread_id: chat.thread_id, name: 'Launch review' });
  store.add(coordinator.id, { thread_id: work.thread_id, how: 'started', from_message_id: chat.id });
  store.passUp(coordinator.id, work.thread_id, [{
    id: work.id + '/' + inbox.questionsOf(work.id)[0]!.key, kind: 'question', prompt,
    why: 'The old one clashes with the proxy.', from_message_id: chat.id,
  }]);
  return chat.thread_id;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-question-groups-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_EXPERIMENTAL: 'coordinator' };
  const project = scratchProject(join(root, 'src'), 'harbor');
  const chat = seedCoordinator(dataDir, project);
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  mkdirSync(join(project, 'shots'), { recursive: true });
  writeFileSync(join(project, 'shots', 'traffic.png'), png(640, 400, [37, 99, 235]));
  writeFileSync(join(project, 'preview-envs.log'), 'pr-212-search merged 41 days ago\n');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  world = { dataDir, url, claude, context, page, errors, project, chat };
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

  // 0. The context sentence right under the question (no raw contract line), then its picture, then 1. what rides on it.
  const nextOf = (selector: string) => card.locator(selector).evaluate((el) => {
    const next = el.nextElementSibling;
    if (next?.hasAttribute('data-question-seen')) return 'seen';
    return next?.getAttribute('data-question-part') ?? next?.getAttribute('data-question-group') ?? null;
  });
  expect(await nextOf('[data-question-heading]')).toBe('context');
  expect(await nextOf('[data-question-part="context"]')).toBe('seen');
  expect(await nextOf('[data-question-seen]')).toBe('rides-on');
  await expect(card.locator('[data-question-seen] img')).toHaveAttribute('alt', 'Traffic, last 30 days');
  await expect(card.locator('[data-question-part="context"]')).toHaveText('The last 30 days show 0 visits to the 8 old previews.');
  const rides = card.locator('[data-question-group="rides-on"]');
  await expect(rides.locator('[data-question-row]')).toHaveCount(3);
  await expect(rides.locator('[data-question-row="goal"]')).toContainText('Stop paying for previews nobody opens');
  await expect(rides.locator('[data-question-row="stakes"] [data-question-irreversible]')).toContainText('Can’t be undone');
  await expect(rides.locator('[data-question-row="holds-up"]')).toContainText('the hosting plan downgrade; the cost report');

  // 2. Room leads into the choices. The recommendation and its explanation are one description.
  await expect(card.locator('[data-question-group-caption="options"]')).toHaveCount(0);
  await expect(card.locator('[data-question-divider]')).toHaveCount(1);
  const above = (await rides.boundingBox())!;
  expect((await card.locator('label[data-question-option]').first().boundingBox())!.y - above.y - above.height).toBeGreaterThanOrEqual(16);
  const recommended = card.getByRole('radio', { name: 'Yes, delete all 8 previews', exact: true });
  await expect(recommended).toHaveAccessibleDescription(/Recommended.*none of them had a visit in 30 days/);
  await expect(card.getByRole('radio').nth(1)).toHaveAccessibleDescription('');
  const reasoning = card.locator('[data-question-reasoning]');
  await expect(reasoning.locator('[data-question-part="why"]')).toContainText('none of them had a visit in 30 days');
  await expect(reasoning.locator('[data-question-assumption]')).toHaveCount(2);
  await expect(reasoning.locator('button[data-question-not-true]')).toHaveCount(2);

  // 3. Based on, last: the log and the Details fold (closed), never the context or the picture.
  const based = card.locator('[data-question-group="based-on"]');
  await expect(based.locator('[data-question-part="context"]')).toHaveCount(0);
  await expect(based.locator('[data-question-look]')).toHaveCount(1);
  await expect(based.locator('[data-question-look]')).toContainText('preview-envs.log');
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
  await expect(reasoning.locator('[data-question-recommendation]')).toBeVisible();
  await expect(recommended).not.toBeChecked();
  expect(await reasoning.evaluate((el) => el.previousElementSibling?.querySelector('input')?.getAttribute('aria-describedby')))
    .toBe(await reasoning.locator('[data-question-part="why"]').getAttribute('id'));
  expect(world.errors).toEqual([]);
});

test('flat labels beside their text on desktop and phone; no "Based on" without previews or Details', async () => {
  const card = await open('Backup window', PLAIN.replace('use?\n', 'use?\nStakes: every developer\'s local setup, and the proxy that two teams share\nHolds up: the demo\n'));
  await expect(card.locator('[data-question-group-caption]')).toHaveCount(0);
  // Read the two columns in one frame, even during the phone's pane transition.
  const checkColumns = async () => {
    const rows = await card.locator('[data-question-row]').evaluateAll((rows) => rows.map((row) => {
      const label = row.querySelector('[data-question-badge]')!;
      const badge = label.getBoundingClientRect();
      const words = row.querySelector('[data-question-part]')!.getClientRects()[0]!;
      const style = getComputedStyle(label);
      return { right: badge.right, x: words.x, baseline: Math.abs(badge.y - words.y), shadow: style.boxShadow, fill: style.backgroundImage };
    }));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.shadow).toBe('none');
      expect(row.fill).toBe('none');
      expect(row.right).toBeLessThan(row.x);
      expect(row.baseline).toBeLessThan(5);
      expect(row.x).toBeCloseTo(rows[0]!.x, 0);
    }
  };
  await checkColumns();
  await world.page.setViewportSize({ width: 414, height: 896 });
  try {
    await world.page.reload();
    await expect(card.locator('[data-question-part="stakes"]')).toBeVisible();
    await checkColumns();
    // Below phone width (e.g. a split pane), the label moves up to leave the words a full line.
    await world.page.setViewportSize({ width: 320, height: 740 });
    await expect.poll(() => card.locator('[data-question-row="stakes"]').evaluate((row) =>
      row.querySelector('[data-question-badge]')!.getBoundingClientRect().bottom <=
      row.querySelector('[data-question-part]')!.getBoundingClientRect().top,
    )).toBe(true);
  } finally {
    await world.page.setViewportSize({ width: 1440, height: 900 });
  }
  expect(world.errors).toEqual([]);
});

test('Stakes alone leaves no empty space for a longer label on desktop or phone', async () => {
  const card = await open('Local setup', PLAIN.replace('use?\n', 'use?\nStakes: every developer’s local setup\n'));
  const row = card.locator('[data-question-row="stakes"]');
  try {
    for (const width of [1440, 414]) {
      await world.page.setViewportSize({ width, height: 900 });
      await expect(row).toBeVisible();
      // Measure the end of the word. The badge itself stretches to fill the label column.
      const gap = await row.evaluate((el) => {
        const label = el.querySelector('[data-question-badge]')!.lastElementChild!;
        const words = el.querySelector('[data-question-part]')!.getClientRects()[0]!;
        return (words.left - label.getBoundingClientRect().right) / parseFloat(getComputedStyle(label).fontSize);
      });
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(1);
    }
  } finally {
    await world.page.setViewportSize({ width: 1440, height: 900 });
  }
});

test("a fold's chevron sits right after its words, and shows only while pointed at or on a keyboard's focus", async () => {
  const { page } = world;
  const card = await open('Losing edits', FOLDS);
  const folds = [card.locator('button[data-question-details-toggle]'), card.locator('button[data-question-tradeoffs-toggle]')];
  for (const fold of folds) {
    const chev = fold.locator('.ib-fold-chev');
    await page.mouse.move(1, 1);
    await expect(chev).toBeHidden();
    await fold.hover();
    await expect(chev).toBeVisible();
    // Right after the last word, never left of it nor at the card's far edge.
    const gap = await fold.evaluate((el) => {
      const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let right = 0;
      while (words.nextNode()) {
        if (!words.currentNode.textContent?.trim() || words.currentNode.parentElement?.closest('.sr-only')) continue;
        const range = document.createRange();
        range.selectNodeContents(words.currentNode);
        right = range.getBoundingClientRect().right;
      }
      return el.querySelector('.ib-fold-chev')!.getBoundingClientRect().left - right;
    });
    expect(gap).toBeGreaterThanOrEqual(-1);
    expect(gap).toBeLessThanOrEqual(10);
    await page.mouse.move(1, 1);
    await expect(chev).toBeHidden();
  }
  await folds[0]!.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(folds[0]!).toBeFocused();
  await expect(folds[0]!.locator('.ib-fold-chev')).toBeVisible();
  expect(world.errors).toEqual([]);
});

test('a touch screen: a closed fold shows no chevron, an open one does, and a keyboard shows it on a closed one', async () => {
  const context = await world.context.browser()!.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const sent = await world.claude.send({ project_path: world.project, subject: 'Losing edits, by touch', body: FOLDS }, { wakes: true });
    await page.goto(`${world.url}#thread=${sent.thread_id as string}`);
    const fold = page.locator('section.ib-pane button[data-question-tradeoffs-toggle]');
    const chev = fold.locator('.ib-fold-chev');
    await expect(fold).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    await expect(chev).toBeHidden();
    await fold.tap();
    await expect(chev).toBeVisible();
    await fold.tap();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');

    // A folded review thread, on a line and on a file, keeps no room for the chevron until a keyboard is on it: its own
    // styles (pulls/pullThread.css) on its own classes (pulls/LineThreads.tsx), since this Inbox has no pull request.
    await page.addStyleTag({ path: join(repo, 'packages/inbox/pulls/pullThread.css') });
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;top:0;left:0;z-index:9999';
      for (const kind of ['ib-lt ib-lt-fold', 'ib-lt ib-lt-fold ib-ft']) {
        const button = document.createElement('button');
        button.className = kind;
        button.dataset.foldRow = '';
        button.dataset.probe = '';
        button.innerHTML = 'Alice Moreno<span class="ib-fold-chev"><svg class="ib-ic" viewBox="0 0 24 24"></svg></span>';
        box.append(button);
      }
      document.querySelector('.pn-inbox')!.prepend(box);
    });
    const threads = page.locator('[data-probe]');
    for (const i of [0, 1]) await expect(threads.nth(i).locator('.ib-fold-chev')).toBeHidden();
    await threads.nth(0).focus();
    await page.keyboard.press('Tab');
    await expect(threads.nth(1)).toBeFocused();
    await expect(threads.nth(1).locator('.ib-fold-chev')).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(threads.nth(0).locator('.ib-fold-chev')).toBeVisible();
    await expect(threads.nth(1).locator('.ib-fold-chev')).toBeHidden();
  } finally {
    await context.close();
  }
});

test('a plain question draws none of the new parts', async () => {
  const card = await open('Dev server port', PLAIN);
  await expect(card.locator('[data-question-part="context"]')).toHaveText('The old one clashes with the proxy.');
  await expect(card.locator(NEW_PARTS)).toHaveCount(0);
  await expect(card.locator('[data-question-divider]')).toHaveCount(0);
  await expect(card).not.toContainText('Your options');
  await expect(card).not.toContainText('Based on');
  await expect(card.locator('[role="radiogroup"] label[data-question-option]')).toHaveCount(2);
  expect(world.errors).toEqual([]);
});

test('at 414px a passed-up question leaves its words readable above a full-size Send', async () => {
  const page = await world.context.newPage();
  try {
    await page.setViewportSize({ width: 414, height: 896 });
    await page.goto(world.url + '#thread=' + world.chat);
    // Exercise the card under its chat message. A loose one above the conversation has different space.
    const card = page.locator('[data-co-chat] article[data-message-article] [data-co-under] [data-co-passed-up-question]');
    await expect(card).toBeVisible();
    // Send is the thread's foot's: there once something waits in the draft.
    await card.locator('label[data-question-option]').first().click();
    await expect(card.locator('[data-co-passed-up-send]')).toBeVisible();
    const fits = await card.evaluate((el) => {
      const words = el.querySelector<HTMLElement>('fieldset.question-block')!;
      const send = el.querySelector<HTMLElement>('[data-co-passed-up-send]')!.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      return words.scrollWidth <= words.clientWidth && send.y >= words.getBoundingClientRect().bottom && send.height >= 44 && send.right <= rect.right;
    });
    expect(fits).toBe(true);
  } finally {
    await page.close();
  }
});
