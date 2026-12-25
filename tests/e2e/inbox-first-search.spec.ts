/**
 * The first search after a start, its words typed before the palette is in, and words typed while an answer is out:
 * the rows are always those of the words in the field, whatever order the answers come in; rows already shown stay,
 * dimmed and with none lit, until then. Chromium and WebKit. Build the binary first (see inbox.spec.ts).
 */
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { expect, test } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
let url = '';
let agent: SimAgent;

test.beforeAll(async () => {
  const root = inboxScratch('plannotator-first-search-e2e-');
  markTourDecided(join(root, 'data'));
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(root, 'src'), 'billing');
  const threads: [string, string][] = [
    ['Check ledger totals', 'The ledger totals agree for October and November.'],
    ['Ledger export is ready', 'The ledger export has all 1,204 rows.'],
    ['Rollout to everyone', 'The new invoices are on for everyone.'],
    ['Retry policy for webhooks', 'Three tries, then it waits for you.'],
  ];
  for (const [subject, body] of threads) await agent.send({ project_path: project, subject, thread: subject, body });
});
test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

test('letters typed right after opening, and more while an answer is out: the rows are those of the words, the old ones dimmed until then', async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 1000 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('plannotator-inbox-search-tip-seen', '1'));
  let arrive = () => {};
  const arrived = new Promise<void>((done) => { arrive = done; });
  await page.route(/\/SearchPalette-[^/]*\.js$/, async (route) => (await arrived, route.continue()));
  const asked: string[] = [];
  /** Answers to these words wait until let go. */
  const gates = new Map<string, () => void>();
  const hold = (words: string) => { let go!: () => void; const gate = new Promise<void>((done) => { go = done; }); gates.set(words, go); return gate; };
  const waits = new Map([['ledger', hold('ledger')], ['ledger e', hold('ledger e')], ['rollout', hold('rollout')]]);
  await page.route(/\/api\/inbox\/search\?/, async (route) => {
    const words = new URL(route.request().url()).searchParams.get('q') ?? '';
    asked.push(words);
    const answer = await route.fetch();
    await waits.get(words);
    await route.fulfill({ response: answer }).catch(() => {});
  });
  await page.goto(url);
  await expect(page.locator('.ib-listcol [data-thread-id]')).toHaveCount(4);
  if (process.env.FIRST_SEARCH_SHOTS) {
    await page.getByRole('button', { name: 'Hide', exact: true }).click();
    await page.keyboard.press('ControlOrMeta+b');
  }

  const search = page.locator('dialog[data-search-palette][open]');
  const field = search.getByRole('combobox');
  const threads = search.locator('[data-search-group="threads"] .ib-sp-row');
  const list = search.locator('.ib-sp-list');
  await Promise.all(['/', ...'ledger'].map((key) => page.keyboard.press(key)));
  arrive();
  await expect(field).toHaveValue('ledger');
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(new Set(asked)).toEqual(new Set(['ledger']));
  await page.waitForTimeout(300);
  await expect(search.locator('.ib-sp-row')).toHaveCount(0);
  gates.get('ledger')!();
  await expect(threads).toHaveCount(2);
  await expect(list).toContainText('Check ledger totals');
  await expect(list).toContainText('Ledger export is ready');
  await expect(list).not.toHaveAttribute('data-dim');

  const before = await search.locator('.ib-sp-row').allTextContents();
  await page.keyboard.type(' e');
  await expect.poll(() => asked.includes('ledger e')).toBe(true);
  await expect(list).toHaveAttribute('data-dim', '');
  await page.waitForTimeout(700);
  expect(await search.locator('.ib-sp-row').allTextContents()).toEqual(before);
  expect(await search.locator('.ib-sp-row[aria-selected="true"]').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  if (process.env.FIRST_SEARCH_SHOTS) await page.screenshot({ path: join(process.env.FIRST_SEARCH_SHOTS, 'search-dimmed.png') });

  await field.fill('rollout');
  await expect.poll(() => asked.includes('rollout')).toBe(true);
  gates.get('rollout')!();
  await expect(threads).toHaveCount(1);
  await expect(list).toContainText('Rollout to everyone');
  await expect(list).not.toHaveAttribute('data-dim');
  gates.get('ledger e')!();
  await page.waitForTimeout(400);
  await expect(threads).toHaveCount(1);
  await expect(list).toContainText('Rollout to everyone');
});
