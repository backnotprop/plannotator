/**
 * Decision mode's keys act with one press from wherever focus is (the card's title after it appears, a choice, blank
 * space, the next card after an answer), a field keeps its digits and Enter, and the title focused for screen readers
 * never draws a focus ring, in Chromium and WebKit. In a thread, landing on a card from the open-questions list puts
 * focus on the card with no ring, and Tab still rings the choice it reaches. Against the compiled binary, sandboxed.
 * With PLANNOTATOR_KEYS_SHOTS set: whole-window pictures and a recording into that folder.
 */

import { chromium, webkit, expect, test, type Browser, type BrowserType, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { E2E_GROUP_TIP_SEEN, inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.PLANNOTATOR_KEYS_SHOTS ? resolve(process.env.PLANNOTATOR_KEYS_SHOTS) : null;

const Q1 = 'Ship the whole-prompt key and the prompt picker as shown?';
const Q2 = 'Keep the night shift rule at two hours?';
const BODY = [
  'Two calls before the reply box change ships. Charlie Dunn tried both on Studio; Bob Tully on Laptop.',
  '',
  ':::question',
  Q1,
  '',
  'Where: The reply box in every thread',
  'Before: The prompt is typed again each time',
  'After: One key sends the whole prompt; the picker lists the last ten',
  '',
  '- [ ] Yes, ship both',
  '- [ ] Ship the key only',
  "- [ ] Wait for Bob Tully's review",
  '',
  'Recommended: Yes, ship both',
  ':::',
  '',
  ':::question',
  Q2,
  '',
  '- [ ] Yes, two hours',
  '- [ ] Three hours between 02:00 and 05:00',
  '',
  'Recommended: Three hours between 02:00 and 05:00',
  ':::',
].join('\n');

let url = '';
let base = '';
let harbor = '';
let agent: SimAgent;
let n = 0;

type Wire = { prompt: string; state: string; answer: { selected: string[] } | null };
const questions = async (thread: string): Promise<Wire[]> =>
  ((await (await fetch(`${base}/api/inbox/threads/${thread}`)).json()) as { thread: { messages: { questions?: Wire[] }[] } }).thread.messages.flatMap((m) => m.questions ?? []);
const stateOf = async (thread: string, prompt: string) => (await questions(thread)).find((q) => q.prompt === prompt)?.state ?? null;

const seed = async (): Promise<string> => String((await agent.send({ project_path: harbor, subject: `Reply box: the prompt key, round ${++n}`, body: BODY, agent_session: `ses_keys_${n}` } as never)).thread_id);

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  if (shots) mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-decision-keys-');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN }, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const env = {
    HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_MACHINE_NAME: 'Studio',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_UPDATE_CHECK: '0',
    NO_ANON_PING: '1', PLANNOTATOR_TEST_SANDBOX: root,
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/$/, '');
  base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  await fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  harbor = scratchProject(join(root, 'src'), 'harbor');
  for (const [p, subject] of [['fern-api', 'Partner API rate limits: per key, per route'], ['quill-docs', 'Docs search ranks guides above the API pages'], ['fern-api', 'Webhook signer: the new key format'], ['quill-docs', 'Broken links after the move to versioned docs']] as const) {
    await agent.send({ project_path: scratchProject(join(root, 'src'), p), subject, body: `${subject}. Bob Tully checked it on Laptop.` } as never);
  }
});

test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

async function desk(engine: BrowserType, video?: string): Promise<{ page: Page; done: () => Promise<void> }> {
  const browser: Browser = engine === webkit ? await webkit.launch({ args: [] }) : await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, deviceScaleFactor: video ? 1 : 2, colorScheme: 'dark', reducedMotion: 'reduce', ...(video ? { recordVideo: { dir: video, size: { width: 1900, height: 1000 } } } : {}) });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, done: async () => { await context.close(); await browser.close(); expect(errors).toEqual([]); } };
}

const dialog = (page: Page) => page.locator('[data-decision-mode]');
const prompt = (page: Page) => dialog(page).locator('[data-decision-card] [data-decision-question] [data-question-part="prompt"]');
const ringOnTitle = (page: Page) => prompt(page).evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none');

/** Into decision mode by keyboard, as a person working from the keys does: the card's title takes focus. */
async function openDecideByKeys(page: Page, thread: string): Promise<void> {
  await page.goto(`${url}/#thread=${thread}`);
  const button = page.locator('section.ib-pane [data-open-questions]');
  await expect(button).toBeVisible();
  await button.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-thread-decide]').focus();
  await page.keyboard.press('Enter');
  await expect(prompt(page)).toHaveText(Q1);
  await expect.poll(() => prompt(page).evaluate((el) => document.activeElement === el)).toBe(true);
}

for (const engine of [chromium, webkit]) {
  test(`decision mode, ${engine.name()}: 1–9 and Enter act with one press from every place focus can be`, async () => {
    const { page, done } = await desk(engine);

    // (a) The card just appeared, its title focused for screen readers: no ring, and 2 picks at once.
    let thread = await seed();
    await openDecideByKeys(page, thread);
    expect(await ringOnTitle(page)).toBe(false);
    const checked = () => dialog(page).locator('[data-decision-question] [data-question-control]:checked');
    await page.keyboard.press('2');
    await expect(checked()).toHaveCount(1);
    await expect(dialog(page).locator('[data-decision-question] [data-question-control]').nth(1)).toBeChecked();
    await page.keyboard.press('Enter');
    await expect.poll(() => stateOf(thread, Q1), { timeout: 15_000 }).toBe('sent');
    // (e) The next card took the sent one's place: its title has focus for screen readers, with no ring. Enter takes
    // its Accept recommended while nothing is picked, and the next Enter sends.
    await expect(prompt(page)).toHaveText(Q2);
    await expect.poll(() => prompt(page).evaluate((el) => document.activeElement === el)).toBe(true);
    expect(await ringOnTitle(page)).toBe(false);
    await page.keyboard.press('Enter');
    await expect(checked()).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect.poll(() => stateOf(thread, Q2), { timeout: 15_000 }).toBe('sent');
    const sent = await questions(thread);
    expect(sent.find((q) => q.prompt === Q1)?.answer?.selected).toEqual(['Ship the key only']);
    expect(sent.find((q) => q.prompt === Q2)?.answer?.selected).toEqual(['Three hours between 02:00 and 05:00']);

    // (b) A field has focus: digits and Enter are its own; nothing is picked.
    thread = await seed();
    await openDecideByKeys(page, thread);
    await dialog(page).getByRole('button', { name: 'Add note' }).first().click();
    const note = dialog(page).locator('[data-decision-question] textarea').first();
    await expect(note).toBeFocused();
    await page.keyboard.type('12');
    await page.keyboard.press('Enter');
    await expect(note).toHaveValue('12\n');
    await expect(prompt(page)).toHaveText(Q1);
    await expect(dialog(page).locator('[data-decision-question] [data-question-control]:checked')).toHaveCount(0);

    // (c) A choice has focus (reached by Tab, so it rings): 3 picks the third.
    await note.fill('');
    await page.keyboard.press('Escape');
    await dialog(page).locator('[data-decision-question] [data-question-control]').first().focus();
    await page.keyboard.press('3');
    await expect(dialog(page).locator('[data-decision-question] [data-question-control]').nth(2)).toBeChecked();

    // (d) A click on blank space in the card: 1 picks.
    await dialog(page).locator('[data-decision-card]').click({ position: { x: 6, y: 6 } });
    await page.keyboard.press('1');
    await expect.poll(async () => (await questions(thread)).find((q) => q.prompt === Q1)?.answer?.selected ?? null, { timeout: 15_000 }).toEqual(['Yes, ship both']);
    await done();
  });
}

test('a thread: landing on a card by keys focuses it with no ring; Tab rings the choice it reaches, Space picks', async () => {
  const { page, done } = await desk(chromium);
  const thread = await seed();
  await page.goto(`${url}/#thread=${thread}`);
  const button = page.locator('section.ib-pane [data-open-questions]');
  await button.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-open-questions-list] .ib-oq-row', { hasText: Q1 }).focus();
  await page.keyboard.press('Enter');
  // The list lands focus on the card (its fieldset, named by its title) for screen readers: no ring.
  const landed = page.locator('section.ib-pane fieldset[data-question-key]', { hasText: Q1 });
  await expect.poll(() => landed.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  expect(await page.evaluate(() => { const a = document.activeElement!; return a.matches(':focus-visible') && getComputedStyle(a).outlineStyle !== 'none'; })).toBe(false);
  await page.keyboard.press('Tab');
  const choice = page.locator('section.ib-pane fieldset[data-question-key]', { hasText: Q1 }).locator('[data-question-control]').first();
  await expect(choice).toBeFocused();
  expect(await choice.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none')).toBe(true);
  await page.keyboard.press('Space');
  await expect(choice).toBeChecked();
  await done();
});

test('the recording: 1 then Enter, twice, answers two questions in a row', async () => {
  test.skip(!shots, 'pictures only');
  const { page, done } = await desk(chromium, join(shots!, 'video'));
  const thread = await seed();
  await openDecideByKeys(page, thread);
  await page.waitForTimeout(900);
  for (const next of [Q2, null]) {
    await page.keyboard.press('1');
    await page.waitForTimeout(900);
    await page.keyboard.press('Enter');
    if (next) await expect(prompt(page)).toHaveText(next);
    await page.waitForTimeout(1100);
  }
  await expect.poll(() => stateOf(thread, Q2), { timeout: 15_000 }).toBe('sent');
  await page.waitForTimeout(1500);
  await done();
});
