/**
 * A coordinator's box with answers waiting (docs/agent-guides/inbox-coordinator.md, "The box and its line"; the
 * person's pick "Apart", 2026-12-18), in a real browser against two compiled Inboxes linked through the real CLI
 * pairing, the coordinator on Studio running the fake Pi (tests/helpers/fake-pi/). Each test starts with nothing
 * waiting and asks its own questions.
 *
 *  1. A short answer stands whole beside a long question, on a computer and a phone.
 *  2. A pick keeps focus on its choice; a pick and a Send move neither the field nor the slim pill around it.
 *  3. Eight answers are one line, as tall as one answer; it opens on all eight, scrolling in itself, and all eight go.
 *  4. Laptop's window on Studio's coordinator shows the same plate, and Enlarge at a card's top opens and gives focus back.
 *  5. Opened with no name on the line (one agent) and with one, the line stays where it was, inside the box, in Chromium
 *     and WebKit, down to a 320 px phone.
 *
 * Temp HOME and PLANNOTATOR_DATA_DIR for each Inbox, NO_BROWSER: the person's Inbox is never touched. Build the
 * binary first (see inbox.spec.ts).
 */
import { devices, expect, test, webkit, type Browser, type BrowserContext, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi, type FakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));

interface Machine { name: string; env: Record<string, string>; home: string; project: string; fake: FakePi; base: string; url: string; id: string; chat: string; session: string }
let studio: Machine;
let laptop: Machine;
const contexts: BrowserContext[] = [];

const LONG = 'Ship the berth planner replay page as shown: one list of every delay report, with the pilot’s own words in full under each one and the berths it moved into?';
const EIGHT: [string, string][] = [
  ['How long should a failed webhook delivery keep retrying?', 'Six hours'],
  ['What should a client with an expired cursor get?', 'Start over'],
  ['Weigh titles twice in docs search?', 'Weigh titles twice'],
  ['Check the quickstart samples nightly or on every push?', 'Nightly'],
  ['Which format for the crane schedule export?', 'CSV'],
  ['Drop the second pilot report or keep the newer?', 'Drop the second'],
  ['Backfill the February tide table now?', 'Yes'],
  ['Keep the old harbor map link?', 'Keep the link'],
];

const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.home, encoding: 'utf8', timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};

async function tell(m: Machine, args: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${m.base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: m.project, agent_host: 'pi', ...args } } }),
  });
  expect(res.status, await res.text()).toBe(200);
}
const ask = (m: Machine, qs: [string, string[]][]) =>
  tell(m, { reply_to: m.chat, agent_session: m.session, body: ['One thing for you.', '', ...qs.flatMap(([q, opts]) => [':::question', q, '', ...opts.map((o) => `- [ ] ${o}`), ':::', ''])].join('\n') });

async function start(name: string): Promise<Machine> {
  const root = inboxScratch(`plannotator-box-answers-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  // Under the test sandbox an Inbox finds agents only in this home and on PLANNOTATOR_TEST_LAUNCH_PATH.
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home: join(dataDir, 'agents-home') });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({
    experimental: { coordinator: true }, inboxLaunch: { enabled: true }, inboxReveals: { ...E2E_GROUP_TIP_SEEN },
    theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14,
  }));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_TEST_LAUNCH_PATH: `${bin}:/usr/bin:/bin`,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const project = join(home, 'harbor');
  mkdirSync(project, { recursive: true });
  const m: Machine = { name, env, home, project, fake, base: '', url: '', id: '', chat: '', session: '' };
  m.url = cli(m, '--background');
  rememberInboxOf(dataDir);
  m.base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  m.id = ((await (await fetch(`${m.base}/api/inbox/health`)).json()) as { inbox_id: string }).inbox_id;
  await fetch(`${m.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  await tell(m, { body: `The harbor app builds on ${name}.`, agent_session: 'ses-seed' });
  return m;
}

async function open(browser: Browser, phone = false): Promise<Page> {
  const { defaultBrowserType: _, ...iphone } = devices['iPhone 15']!;
  const context = await browser.newContext({ ...(phone ? { ...iphone, viewport: { width: 390, height: 844 } } : { viewport: { width: 1900, height: 1000 } }), colorScheme: 'dark' });
  contexts.push(context);
  await context.route('**/voice/status*', (route) => route.fulfill({ json: { state: 'ready', plan: null } }));
  return context.newPage();
}

const paneOf = (page: Page) => page.locator('section.ib-pane[data-co-chat]').first();
const fieldOf = (pane: Locator) => pane.locator('.ib-pfoot .ib-rbox textarea').first();
const rowsOf = (pane: Locator) => pane.locator('.ib-pfoot [data-reply-answer]');
const lineOf = (pane: Locator) => pane.locator('.ib-pfoot [data-reply-answers] .ib-ranswers-line');
const fieldTop = async (pane: Locator) => Math.round((await fieldOf(pane).boundingBox())!.y * 10) / 10;

async function chatIn(browser: Browser, here: Machine, phone = false): Promise<{ page: Page; pane: Locator }> {
  const page = await open(browser, phone);
  await page.goto(`${here.url}#thread=${studio.chat}`);
  const pane = paneOf(page);
  await expect(pane.locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  await expect(fieldOf(pane)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(700);
  return { page, pane };
}

/** The ground the field sits on: the nearest box around it that paints. */
const pillOf = (pane: Locator) => fieldOf(pane).evaluate((field) => {
  for (let el = field.parentElement; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.boxShadow !== 'none') {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top * 10) / 10, height: Math.round(r.height * 10) / 10 };
    }
  }
  return null;
});

/** Nothing waits in Studio's coordinator chat. */
async function clear(browser: Browser): Promise<void> {
  const { page, pane } = await chatIn(browser, studio);
  if ((await rowsOf(pane).count()) > 0) {
    await pane.locator('.ib-pfoot .ib-chat-main').click();
    await expect(rowsOf(pane)).toHaveCount(0, { timeout: 20_000 });
  }
  await page.context().close();
}

async function pick(page: Page, pane: Locator, label: string): Promise<void> {
  const option = pane.locator('label[data-question-option]', { hasText: label }).first();
  await option.scrollIntoViewIfNeeded();
  await option.click();
  await page.waitForTimeout(400);
}

/** Every answer row's answer shows all its words. */
const answersWhole = (pane: Locator) =>
  pane.locator('.ib-pfoot .ib-ranswer-a').evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetParent).map((el) => ({ words: el.textContent, cut: el.scrollWidth > el.clientWidth + 1 })));

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  studio = await start('Studio');
  laptop = await start('Laptop');
  studio.fake.configure({ workMs: 200, answer: 'On it.' });
  const page = await open(browser);
  await page.goto(studio.url);
  await page.locator('[data-coordinator-new]').first().click();
  const d = page.locator('dialog[data-compose]');
  await d.locator('[data-compose-to]').click();
  await d.locator('[data-compose-start="pi"]').click();
  await d.getByRole('textbox', { name: 'Message' }).fill('Look after the work on harbor. Tell me here when something needs me.');
  await d.getByRole('textbox', { name: 'Thread name' }).fill('Studio desk');
  await d.locator('[data-compose-send]').click();
  await expect(d).toHaveCount(0);
  const pane = paneOf(page);
  await expect(pane.locator('article.ib-message:not([data-co-first])')).toHaveCount(2, { timeout: 40_000 });
  studio.chat = (await pane.getAttribute('data-thread-id'))!;
  const argv = studio.fake.starts()[0]!.argv;
  studio.session = argv[argv.indexOf('--session-id') + 1]!;
  await page.context().close();
  cli(studio, 'link', cli(laptop, 'link', '--offer'), '--address', laptop.base, '--back', studio.base);
  await expect
    .poll(async () => ((await (await fetch(`${laptop.base}/api/inbox/machines`)).json()) as { machines: { id: string; state: string }[] }).machines.find((x) => x.id === studio.id)?.state, { timeout: 45_000 })
    .toBe('online');
});

test.afterAll(async () => {
  try {
    for (const m of [studio, laptop]) m?.fake.stopAll();
    for (const context of contexts) await context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test('a short answer stands whole beside a long question, on a computer and a phone', async ({ browser }) => {
  test.setTimeout(120_000);
  await clear(browser);
  await ask(studio, [[LONG, ['Ship it', 'Hold until Bob Tully has read it']]]);
  const desk = await chatIn(browser, studio);
  await pick(desk.page, desk.pane, 'Ship it');
  await expect(rowsOf(desk.pane)).toHaveCount(1);
  expect(await answersWhole(desk.pane)).toEqual([{ words: 'Ship it', cut: false }]);
  const phone = await chatIn(browser, studio, true);
  await expect(rowsOf(phone.pane)).toHaveCount(1, { timeout: 20_000 });
  expect(await answersWhole(phone.pane)).toEqual([{ words: 'Ship it', cut: false }]);
  for (const { page } of [desk, phone]) await page.context().close();
});

test('a pick keeps focus on its choice, and neither it nor Send moves the field or the pill around it', async ({ browser }) => {
  test.setTimeout(120_000);
  await clear(browser);
  await ask(studio, [['Which day should the crane schedule go out?', ['Tuesday morning', 'Thursday']]]);
  const { page, pane } = await chatIn(browser, studio);
  await expect(pane.locator('label[data-question-option]', { hasText: 'Tuesday morning' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(fieldOf(pane)).toHaveValue('');
  await expect(pane.locator('.ib-pfoot .ib-rfiles')).toHaveCount(0);
  await pane.locator('.ib-pbody').first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(300);
  const before = { field: await fieldTop(pane), pill: await pillOf(pane) };
  await pick(page, pane, 'Tuesday morning');
  await expect(rowsOf(pane)).toHaveCount(1);
  // As in an ordinary thread: the plate coming does not take focus from the card.
  await expect(pane.locator('label[data-question-option]', { hasText: 'Tuesday morning' }).first().locator('input')).toBeFocused();
  await page.waitForTimeout(400);
  expect({ field: await fieldTop(pane), pill: await pillOf(pane) }, 'after the pick').toEqual(before);
  await pane.locator('.ib-pfoot .ib-chat-main').click();
  await expect(rowsOf(pane)).toHaveCount(0, { timeout: 20_000 });
  await expect(pane.locator('.ib-pfoot .ib-chat-context')).toHaveCount(0);
  await page.waitForTimeout(600);
  expect({ field: await fieldTop(pane), pill: await pillOf(pane) }, 'after Send').toEqual(before);
  await page.context().close();
});

test('many answers are one line that opens on every one of them, and Send takes them all', async ({ browser }) => {
  test.setTimeout(150_000);
  await clear(browser);
  await ask(studio, EIGHT.map(([q, a]) => [q, [a, 'Not yet']]));
  const { page, pane } = await chatIn(browser, studio);
  const plate = pane.locator('.ib-pfoot .ib-chat-context');
  const height = async () => Math.round((await plate.boundingBox())!.height);
  await pick(page, pane, EIGHT[0]![1]);
  const one = await height();
  for (const [, a] of EIGHT.slice(1)) await pick(page, pane, a);
  const group = pane.locator('.ib-pfoot [data-reply-answers]');
  await expect(group).toHaveAttribute('aria-label', '8 answers ready to send');
  const line = lineOf(pane);
  await expect(line).toHaveText('8 answers');
  await expect(rowsOf(pane).filter({ visible: true })).toHaveCount(0);
  expect(await height()).toBe(one);
  const field = await fieldTop(pane);
  await line.focus();
  await page.keyboard.press('Enter');
  await expect(rowsOf(pane).filter({ visible: true })).toHaveCount(8);
  await expect(line).toBeFocused();
  expect(await fieldTop(pane)).toBe(field);
  expect(await height()).toBeLessThan(200);
  await rowsOf(pane).last().scrollIntoViewIfNeeded();
  await expect(rowsOf(pane).last()).toBeInViewport();
  await line.click();
  await expect(rowsOf(pane).filter({ visible: true })).toHaveCount(0);
  await pane.locator('.ib-pfoot .ib-chat-main').click();
  await expect(rowsOf(pane)).toHaveCount(0, { timeout: 20_000 });
  for (const [q] of EIGHT) await expect(pane.locator('fieldset', { hasText: q }).locator('[data-question-status-word]')).toHaveText('Answered', { timeout: 20_000 });
  await page.context().close();
});

test('Laptop’s window on Studio’s coordinator shows the same plate', async ({ browser }) => {
  test.setTimeout(120_000);
  await clear(browser);
  await ask(studio, [['Pin the harbor tide widget to the top?', ['Pin it', 'Leave it']], ['Rename the berth planner page?', ['Keep the name', 'Rename it']]]);
  const desk = await chatIn(browser, studio);
  await pick(desk.page, desk.pane, 'Pin it');
  await pick(desk.page, desk.pane, 'Keep the name');
  await expect(rowsOf(desk.pane)).toHaveCount(2);
  await desk.page.context().close();
  const { page, pane } = await chatIn(browser, laptop);
  await expect(lineOf(pane)).toHaveText('2 answers', { timeout: 30_000 });
  const look = await pane.locator('.ib-pfoot .ib-rbox').evaluate((box) => {
    const plate = box.querySelector('.ib-chat-context')!.getBoundingClientRect();
    const pill = box.querySelector('.ib-chatbar')!;
    return { ground: getComputedStyle(box).backgroundColor === getComputedStyle(box.closest('.ib-pane')!.querySelector('.ib-pbody')!).backgroundColor, pill: getComputedStyle(pill).borderRadius, gap: Math.round(pill.getBoundingClientRect().top - plate.bottom) };
  });
  // The messages run under the box: its gap has the page's ground.
  expect(look).toEqual({ ground: true, pill: '12px', gap: 6 });
  await lineOf(pane).click();
  expect(await answersWhole(pane)).toEqual([{ words: 'Pin it', cut: false }, { words: 'Keep the name', cut: false }]);
  const enlarge = pane.locator('fieldset', { hasText: 'Rename the berth planner page?' }).getByRole('button', { name: 'Enlarge' });
  await enlarge.click();
  await expect(page.locator('[data-question-enlarged][data-shown] fieldset')).toContainText('Rename the berth planner page?');
  // Its state stands clear of the close button.
  await expect(page.locator('[data-question-enlarged] [data-question-status-word]')).toHaveText('Picked');
  const gap = await page.locator('[data-question-enlarged] [role="dialog"]').evaluate((d) => d.querySelector('[data-question-enlarged-close]')!.getBoundingClientRect().left - Math.max(...[...d.querySelectorAll('[data-question-status-line] > span')].map((el) => el.getBoundingClientRect().right)));
  expect(gap).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-question-enlarged]')).toHaveCount(0);
  await expect(enlarge).toBeFocused();
});

test('opened, the line stays where it was and inside the box: one agent and no name, then two, in Chromium and WebKit', async ({ browser }) => {
  test.setTimeout(240_000);
  await clear(browser);
  await ask(studio, [['Move the pilot roster to Tuesday?', ['Move it', 'Leave it there']], ['Print the tide table in colour?', ['In colour', 'Black and white']]]);
  const first = await chatIn(browser, studio);
  await pick(first.page, first.pane, 'Move it');
  await pick(first.page, first.pane, 'In colour');
  await expect(rowsOf(first.pane)).toHaveCount(2);
  await first.page.context().close();
  const apple = await webkit.launch({ args: [] });
  try {
    for (const named of [false, true]) {
      if (named) await tell(studio, { reply_to: studio.chat, agent_session: 'ses-quill', agent_host: 'claude-code', body: 'The roster page is ready.' });
      for (const engine of [browser, apple]) {
        for (const width of [1900, 320]) {
          const { page, pane } = await chatIn(engine, studio, width === 320);
          if (width === 320) await page.setViewportSize({ width: 320, height: 640 });
          const line = lineOf(pane);
          await expect(line).toHaveText('2 answers', { timeout: 30_000 });
          await expect(pane.locator('.ib-pfoot .ib-chat-context :is([data-recipient], .ib-apill)')).toHaveCount(named ? 1 : 0);
          // The plate rises 6 px as it comes: a slow start may not have drawn that yet.
          await expect.poll(() => pane.locator('.ib-pfoot').evaluate((foot) => foot.getAnimations({ subtree: true }).length)).toBe(0);
          const before = (await line.boundingBox())!;
          await line.click();
          await expect(rowsOf(pane).filter({ visible: true })).toHaveCount(2);
          await page.waitForTimeout(300);
          const at = `${engine.browserType().name()} ${width} ${named ? 'named' : 'no name'}`;
          const after = (await line.boundingBox())!;
          for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(after[side] - before[side]), `${at}: ${side}`).toBeLessThanOrEqual(1);
          const plate = (await pane.locator('.ib-pfoot .ib-chat-context').boundingBox())!;
          const arrow = (await line.locator('.ib-ic').last().boundingBox())!;
          expect(arrow.x + arrow.width, `${at}: the arrow inside the box`).toBeLessThanOrEqual(plate.x + plate.width);
          await page.context().close();
        }
      }
    }
  } finally {
    await apple.close();
  }
});
