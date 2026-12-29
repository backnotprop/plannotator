/**
 * Decision mode's keys act with one press from the card's title focused when it appears and when the next card takes
 * its place, from a choice and after a click on blank space, never from the note field, and that title never draws a
 * focus ring, in Chromium and WebKit, and on a touch phone with a hardware keyboard. In a thread, landing on a card from
 * the open-questions list puts focus on the card with no ring, and Tab still rings the choice it reaches. Against the
 * compiled binary, sandboxed. With PLANNOTATOR_KEYS_SHOTS set: whole-window pictures and a recording into that folder.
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

async function desk(engine: BrowserType, video?: string, phone = false): Promise<{ page: Page; done: () => Promise<void> }> {
  const browser: Browser = engine === webkit ? await webkit.launch({ args: [] }) : await chromium.launch();
  const size = phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 };
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: video ? 1 : 2, colorScheme: 'dark', reducedMotion: 'reduce', ...(phone ? { hasTouch: true, isMobile: true } : {}), ...(video ? { recordVideo: { dir: video, size } } : {}) });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, done: async () => { await context.close(); await browser.close(); expect(errors).toEqual([]); } };
}

const dialog = (page: Page) => page.locator('[data-decision-mode]');
const prompt = (page: Page) => dialog(page).locator('[data-decision-card] [data-decision-question] [data-question-part="prompt"]');
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const choices = (page: Page) => dialog(page).locator('[data-decision-question] [data-question-control]');
const ringOnTitle = (page: Page) => prompt(page).evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none');

/** Into decision mode by keyboard, as a person working from the keys does: the card's title takes focus. */
async function openDecideByKeys(page: Page, thread: string): Promise<void> {
  await page.goto(`${url}/#thread=${thread}`);
  const button = page.locator('section.ib-pane [data-open-questions]');
  await expect(button).toBeVisible();
  if (!(await page.locator('[data-open-questions-list]').isVisible())) {
    await button.focus();
    await page.keyboard.press('Enter');
  }
  await page.locator('[data-thread-decide]').focus();
  await page.keyboard.press('Enter');
  await expect(prompt(page)).toHaveText(Q1);
  await expect.poll(() => prompt(page).evaluate((el) => document.activeElement === el)).toBe(true);
}

for (const engine of [chromium, webkit]) {
  test(`decision mode, ${engine.name()}: 1–9 and Enter act with one press from the title focused when a card appears`, async () => {
    const { page, done } = await desk(engine);

    // (a) The card just appeared, its title focused for screen readers: no ring, and 2 picks at once.
    const thread = await seed();
    const pictures = engine === chromium;
    await openDecideByKeys(page, thread);
    expect(await ringOnTitle(page)).toBe(false);
    if (pictures) await shot(page, '1-decide-opened');
    const checked = () => dialog(page).locator('[data-decision-question] [data-question-control]:checked');
    await page.keyboard.press('2');
    await expect(checked()).toHaveCount(1);
    await expect(dialog(page).locator('[data-decision-question] [data-question-control]').nth(1)).toBeChecked();
    if (pictures) await shot(page, '2-after-key-2');
    await page.keyboard.press('Enter');
    await expect.poll(() => stateOf(thread, Q1), { timeout: 15_000 }).toBe('sent');
    // (e) The next card took the sent one's place: its title has focus for screen readers, with no ring. Enter takes
    // its Accept recommended while nothing is picked, and the next Enter sends.
    await expect(prompt(page)).toHaveText(Q2);
    await expect.poll(() => prompt(page).evaluate((el) => document.activeElement === el)).toBe(true);
    expect(await ringOnTitle(page)).toBe(false);
    if (pictures) await shot(page, '3-after-enter-next-card');
    await page.keyboard.press('Enter');
    await expect(checked()).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect.poll(() => stateOf(thread, Q2), { timeout: 15_000 }).toBe('sent');
    const sent = await questions(thread);
    expect(sent.find((q) => q.prompt === Q1)?.answer?.selected).toEqual(['Ship the key only']);
    expect(sent.find((q) => q.prompt === Q2)?.answer?.selected).toEqual(['Three hours between 02:00 and 05:00']);

    await done();
  });
}

for (const engine of [chromium, webkit]) {
  test(`decision mode, ${engine.name()}: the note field keeps digits and Enter as text; keys act from a choice and after a click on blank space`, async () => {
    const { page, done } = await desk(engine);
    const thread = await seed();
    await openDecideByKeys(page, thread);
    // The note field: digits and Enter are its text; nothing is picked or sent.
    await dialog(page).getByRole('button', { name: 'Add note' }).click();
    const note = dialog(page).getByPlaceholder('Context for the agent…');
    await expect(note).toBeFocused();
    for (const key of ['1', '9', 'Enter', '2']) await page.keyboard.press(key);
    await expect(note).toHaveValue('19\n2');
    expect(await choices(page).evaluateAll((els) => els.filter((el) => (el as HTMLInputElement).checked).length)).toBe(0);
    expect(await stateOf(thread, Q1)).not.toBe('sent');
    // Focus on a choice (Tab from the title, past Enlarge): 3 picks the third, the focused one stays as it is.
    await prompt(page).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(choices(page).first()).toBeFocused();
    await page.keyboard.press('3');
    await expect(choices(page).nth(2)).toBeChecked();
    // A click on blank space in the card: the keys still act, once.
    await dialog(page).locator('[data-decision-card]').click({ position: { x: 6, y: 6 } });
    await page.keyboard.press('1');
    await expect(choices(page).first()).toBeChecked();
    await expect(choices(page).nth(2)).not.toBeChecked();
    await page.keyboard.press('Enter');
    await expect.poll(() => stateOf(thread, Q1), { timeout: 15_000 }).toBe('sent');
    expect((await questions(thread)).find((q) => q.prompt === Q1)?.answer?.selected).toEqual(['Yes, ship both']);
    await expect(prompt(page)).toHaveText(Q2);
    await done();
  });
}

for (const engine of [chromium, webkit]) {
  test(`decision mode, ${engine.name()}: Enlarge opens over Decide; its keys rest, a pick stays there, and Escape closes it alone`, async () => {
    const { page, done } = await desk(engine);
    const thread = await seed();
    await openDecideByKeys(page, thread);
    const enlarge = dialog(page).locator('[data-decision-question] [data-question-enlarge]');
    const large = page.locator('[data-question-enlarged] [role="dialog"]');
    await enlarge.click();
    await expect(large).toBeVisible();
    await expect(large.locator('[data-question-enlarge]')).toHaveCount(0);
    // Drawn over the modal, not behind it: its Close is what a press there reaches.
    expect(await large.locator('[data-question-enlarged-close]').evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
    await page.keyboard.press('2');
    await expect(large.locator('[data-question-control]:checked')).toHaveCount(0);
    await large.locator('label[data-question-option]').nth(1).click();
    await expect(large.locator('[data-question-control]').nth(1)).toBeChecked();
    await page.waitForTimeout(800);
    await expect(large).toContainText(Q1);
    await page.keyboard.press('Escape');
    await expect(large).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
    await expect(prompt(page)).toHaveText(Q1);
    await expect(choices(page).nth(1)).toBeChecked();
    await expect(enlarge).toBeFocused();
    await done();
  });
}

test('decision mode on a touch phone (WebKit, 390 wide) with a hardware keyboard: 2 picks, Enter sends', async () => {
  const { page, done } = await desk(webkit, undefined, true);
  const thread = await seed();
  await openDecideByKeys(page, thread);
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  expect(await ringOnTitle(page)).toBe(false);
  await page.keyboard.press('2');
  await expect(choices(page).nth(1)).toBeChecked();
  await page.keyboard.press('Enter');
  await expect.poll(() => stateOf(thread, Q1), { timeout: 15_000 }).toBe('sent');
  await expect(prompt(page)).toHaveText(Q2);
  await done();
});

test('the ? map lists the decision keys', async () => {
  const { page, done } = await desk(chromium);
  const thread = await seed();
  await page.goto(`${url}/#thread=${thread}`);
  await expect(page.locator('section.ib-pane [data-open-questions]')).toBeVisible();
  await page.locator('section.ib-pane h2.ib-subject').focus();
  await page.keyboard.press('Shift+?');
  const map = page.locator('[data-dialog="shortcut-map"]');
  await expect(map.locator('[data-map-row="inbox-decision.pick"]')).toContainText('Pick a choice');
  expect(await map.locator('[data-map-row="inbox-decision.pick"] kbd').allInnerTexts()).toEqual(['1', '9']);
  await expect(map.locator('[data-map-row="inbox-decision.accept"]')).toContainText('Accept or send');
  await shot(page, '4-shortcut-map');
  await done();
});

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
  await page.keyboard.press('Tab');
  const choice = page.locator('section.ib-pane fieldset[data-question-key]', { hasText: Q1 }).locator('[data-question-control]').first();
  await expect(choice).toBeFocused();
  expect(await choice.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none')).toBe(true);
  await page.keyboard.press('Space');
  await expect(choice).toBeChecked();
  await done();
});

test('the recording: 1, Enter, 2, Enter answers two questions in a row', async () => {
  test.skip(!shots, 'pictures only');
  const { page, done } = await desk(chromium, join(shots!, 'video'));
  const thread = await seed();
  await openDecideByKeys(page, thread);
  await page.waitForTimeout(900);
  for (const [key, next] of [['1', Q2], ['2', null]] as const) {
    await page.keyboard.press(key);
    await page.waitForTimeout(900);
    await page.keyboard.press('Enter');
    if (next) await expect(prompt(page)).toHaveText(next);
    await page.waitForTimeout(1100);
  }
  await expect.poll(() => stateOf(thread, Q2), { timeout: 15_000 }).toBe('sent');
  await page.waitForTimeout(1500);
  await done();
});
