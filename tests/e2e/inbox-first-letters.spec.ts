/**
 * A key that opens a field, and the letters typed straight after it: each is in the field, once and in order, and none
 * is a shortcut, also while the field's code is still on its way (Search and New message load on first use) and with
 * the page kept busy. Chromium and WebKit. Build the binary first (see inbox.spec.ts).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
/** C opens New message and E archives, were they shortcuts. */
const WORDS = 'check ledger';
const PARTS = { search: /\/SearchPalette-[^/]*\.js$/, compose: /\/ComposeDialog-[^/]*\.js$/ };

let url = '';
let thread = '';
let agent: SimAgent;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-first-letters-e2e-');
  markTourDecided(join(root, 'data'));
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(root, 'src'), 'billing');
  const first = await agent.send({ project_path: project, subject: 'Check ledger totals', thread: 'ledger', body: 'The ledger totals agree.' });
  thread = first.thread_id as string;
  await agent.send({ project_path: project, reply_to: first.message_id as string, body: 'Still agreeing.' });
  await agent.send({ project_path: project, subject: 'Rollout', thread: 'rollout', body: 'It is on for everyone.' });
});

test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

const search = (page: Page) => page.locator('dialog[data-search-palette][open]');
const searchField = (page: Page) => search(page).getByRole('combobox');
const compose = (page: Page) => page.locator('dialog[data-compose]');

/** The list, drawn. `held`: that part's code waits for the returned function. */
async function open(page: Page, hash = '', held?: keyof typeof PARTS): Promise<() => void> {
  let arrive = () => {};
  const arrived = new Promise<void>((done) => { arrive = done; });
  if (held) {
    await page.route(PARTS[held], async (route) => {
      await arrived;
      await route.continue();
    });
  }
  await page.addInitScript(() => localStorage.setItem('plannotator-inbox-search-tip-seen', '1'));
  await page.goto(url + hash);
  await expect(page.locator('.ib-listcol [data-thread-id]').first()).toBeVisible();
  if (hash.startsWith('#thread')) await expect(page.locator('[data-message-id]').first()).toBeVisible();
  return arrive;
}

/** The page's own work takes nine tenths of its time. */
const keepBusy = (page: Page) =>
  page.evaluate(() => {
    setInterval(() => {
      const until = performance.now() + 90;
      while (performance.now() < until);
    }, 100);
  });

/** Every press is sent before the first has been answered; a chord's modifier is let go before the letters. */
async function noGap(page: Page, ...keys: string[]): Promise<void> {
  const { keyboard } = page;
  await Promise.all(
    keys.flatMap((key) => {
      if (key === WORDS) return [...key].map((letter) => keyboard.press(letter === ' ' ? 'Space' : letter));
      const [modifier, main] = key.split('+');
      if (!main) return [keyboard.press(key === ' ' ? 'Space' : key)];
      return [keyboard.down(modifier!), keyboard.down(main), keyboard.up(main), keyboard.up(modifier!)];
    }),
  );
}

for (const busy of [false, true]) {
  for (const key of ['/', 'ControlOrMeta+k']) {
    test(`${key}, search still on its way${busy ? ', the page busy' : ''}: every letter is in search`, async ({ page }) => {
      const arrive = await open(page, `#thread=${thread}`, 'search');
      if (busy) await keepBusy(page);
      await noGap(page, key, WORDS);
      await expect(search(page)).toHaveCount(0);
      arrive();
      await expect(searchField(page)).toBeFocused();
      await expect(searchField(page)).toHaveValue(WORDS);
      await noGap(page, 's');
      await expect(searchField(page)).toHaveValue(`${WORDS}s`);
      await expect(compose(page)).toHaveCount(0);
    });
  }

  test(`/ with search in, time after time${busy ? ', the page busy' : ''}: every letter is in search`, async ({ page }) => {
    await open(page);
    await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/SearchPalette-/.test(e.name) && (e as PerformanceResourceTiming).responseEnd > 0));
    if (busy) await keepBusy(page);
    for (let i = 0; i < 4; i++) {
      await noGap(page, '/', WORDS);
      await expect(searchField(page)).toHaveValue(WORDS);
      await expect(search(page).locator('[data-search-group="threads"]')).toContainText('Check ledger totals');
      await page.keyboard.press('Escape');
      await expect(search(page)).toHaveCount(0);
    }
  });

  test(`find in a thread${busy ? ', the page busy' : ''}: every letter is in its field`, async ({ page }) => {
    await open(page, `#thread=${thread}`);
    await expect(page.locator('[data-thread-more]')).toBeVisible();
    if (busy) await keepBusy(page);
    await noGap(page, 'ControlOrMeta+f', WORDS);
    await expect(page.locator('[data-thread-find] input')).toHaveValue(WORDS);
  });

  test(`C, New message still on its way${busy ? ', the page busy' : ''}: no letter is a shortcut`, async ({ page }) => {
    const arrive = await open(page, `#thread=${thread}`, 'compose');
    if (busy) await keepBusy(page);
    await noGap(page, 'c', '/', WORDS);
    arrive();
    await expect(compose(page)).toBeVisible();
    await expect(search(page)).toHaveCount(0);
    expect(page.url()).toContain(`thread=${thread}`);
    await expect(page.locator(`.ib-listcol [data-thread-id="${thread}"]`).first()).toBeVisible();
  });
}

test('Backspace, Enter and Escape typed before search is in', async ({ page, context }) => {
  const arrive = await open(page, '', 'search');
  await noGap(page, '/', WORDS, 'x', 'Backspace', 'Enter');
  arrive();
  await expect(page).toHaveURL(new RegExp(`thread=${thread}`));
  await expect(search(page)).toHaveCount(0);
  await expect(compose(page)).toHaveCount(0);

  const left = await context.newPage();
  const late = await open(left, '', 'search');
  await noGap(left, '/', 'a', 'b', 'Escape');
  late();
  await left.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/SearchPalette-/.test(e.name) && (e as PerformanceResourceTiming).responseEnd > 0));
  await expect(search(left)).toHaveCount(0);
  await noGap(left, '/', WORDS);
  await expect(searchField(left)).toHaveValue(WORDS);

  // Nothing typed: Enter opens nothing the person has not seen.
  const empty = await context.newPage();
  const last = await open(empty, '', 'search');
  await noGap(empty, '/', 'Enter');
  last();
  await expect(search(empty).getByRole('option').first()).toBeVisible();
  await expect(compose(empty)).toHaveCount(0);
});

test('a word an input method is composing when search arrives is finished, then in search', async ({ page, browserName }) => {
  const arrive = await open(page, '', 'search');
  await page.keyboard.press('/');
  await expect(page.locator('[data-key-hold]')).toBeFocused();
  await page.keyboard.type('ab ');
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send('Input.imeSetComposition', { text: 'すし', selectionStart: 2, selectionEnd: 2 });
  else await page.evaluate(() => document.activeElement!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  arrive();
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/SearchPalette-/.test(e.name) && (e as PerformanceResourceTiming).responseEnd > 0));
  await page.waitForTimeout(300);
  await expect(search(page)).toHaveCount(0);
  if (cdp) await cdp.send('Input.insertText', { text: '寿司' });
  else {
    await page.keyboard.insertText('寿司');
    await page.evaluate(() => document.activeElement!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  }
  await expect(searchField(page)).toHaveValue('ab 寿司');
  await expect(searchField(page)).toBeFocused();
});

test('a draft opened while New message is on its way: the letters go after its words', async ({ page }) => {
  const saved = await fetch(new URL('/api/inbox/drafts/drf_01M4XZ7Q2V8D9C1X5RZ3N0AB4T', url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: 'Idea', to: { host: 'claude-code', session: 'ses_letters', project_root: null, project_name: null, started_at: null }, project: null, files: [], base: null }),
  });
  expect(saved.ok, await saved.text()).toBe(true);
  const arrive = await open(page, '', 'compose');
  await page.locator('[data-drafts-nav]').click();
  await page.locator('[data-draft-id] .ib-draft-open').first().click();
  await noGap(page, ' ', WORDS);
  arrive();
  const text = compose(page).getByRole('textbox', { name: 'Message' });
  await expect(text).toHaveValue(`Idea ${WORDS}`);
  await expect(text).toBeFocused();
  await page.keyboard.type('!');
  await expect(text).toHaveValue(`Idea ${WORDS}!`);
});
