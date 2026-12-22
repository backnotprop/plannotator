/**
 * A Board card goes to the agent the person picks on its line, on this computer or a linked one: that agent and nobody
 * else gets it, once, and the card says who has it. PLANNOTATOR_CARD_AGENT_SHOTS: also writes pictures, 1900 wide.
 */
import { devices, expect, test, type Page } from './inbox-test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, computer, link, poll, press, read, starting, stopComputers, type Computer, type Session } from './linked-computers';

const shots = process.env.PLANNOTATOR_CARD_AGENT_SHOTS;
const IMPORT: Session = { session: 'ses-studio-import', host: 'claude-code', project: 'ledger', label: 'Import page' };
const TOTALS: Session = { session: 'ses-studio-totals', host: 'codex', project: 'ledger', label: 'Statement totals' };
const BERTH: Session = { session: 'ses-studio-berth', host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix' };
const RETRY: Session = { session: 'ses-laptop-retry', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };
const TIDES: Session = { session: 'ses-laptop-tides', host: 'codex', project: 'fern-api', label: 'Tide tables import' };

interface Card { id: string; title: string; notes: string | null; column: string; threads: string[]; machine?: string; route?: unknown; sent?: { thread_id: string; to: { session?: string } } | null }
interface Seed { title: string; project: string; notes?: string; by?: Session }

const cards = async (c: Computer) => (await read<{ cards: Card[] }>(c, '/api/inbox/cards?machines=1')).cards;
const titled = async (c: Computer, title: string) => (await cards(c)).filter((one) => one.title === title);
type Agent = ReturnType<typeof poll>;
/** How many messages about `title` each agent was given. */
const given = (title: string, agents: Agent[]) => agents.map((agent) => [...agent.got.values()].filter((body) => body.includes(title)).length);

const board = (seeds: Seed[]) => (c: { root: string; dataDir: string }) => {
  const store = InboxStore.open(c.dataDir, { now: () => new Date(Date.now() - 3 * 3600_000) });
  for (const seed of seeds) {
    const project = store.ensureProject({ name: seed.project, root: scratchProject(join(c.root, 'code'), seed.project) });
    const by = seed.by ? { kind: 'agent' as const, host: seed.by.host, session: seed.by.session, name: seed.by.host === 'codex' ? 'Codex' : 'Claude Code' } : { kind: 'person' as const };
    store.createCard({ project_id: project.id, by, title: seed.title, column: 'todo', ...(seed.notes ? { notes: seed.notes } : {}) });
  }
};

const panel = (page: Page) => page.locator('[data-card-panel]');
const line = (page: Page) => panel(page).locator('[data-card-agent]');
const picker = (page: Page) => page.locator('[data-compose-picker]');
const session = (page: Page, one: Session) => picker(page).locator(`[data-compose-session="${one.session}"]`);
const start = (page: Page) => panel(page).locator('[data-card-start]');

async function open(page: Page, c: Computer, title: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`${base(c)}/#board`);
  await page.locator('.ib-bcard', { hasText: title }).locator('[data-card-open]').first().click();
  await expect(panel(page)).toBeVisible();
}

async function choose(page: Page, one: Session, machine?: Computer): Promise<void> {
  await line(page).click();
  await expect(picker(page)).toBeVisible();
  const tab = machine && page.locator(`[data-compose-switch="${machine.id}"]`);
  if (tab && (await tab.waitFor({ timeout: 5_000 }).then(() => true, () => false))) await tab.click();
  await session(page, one).click();
  await expect(line(page)).toHaveAttribute('data-compose-to', one.session);
}

async function ready(...on: Computer[]): Promise<void> {
  for (const c of on) {
    await press(c, '/api/inbox/settings', { board: { on: true } });
    await press(c, '/api/inbox/board/intro', {});
  }
}
const listed = (c: Computer, one: Session) => expect.poll(async () => JSON.stringify(await read(c, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(one.session);

test.afterEach(stopComputers);

const picture = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

const wide = async (browser: import('@playwright/test').Browser) => {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  await context.addInitScript(() => {
    document.cookie = 'plannotator-inbox-sidebar-open=false; path=/';
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return page;
};

test('the card’s line, from choosing to who has it', async ({ browser }) => {
  test.setTimeout(400_000);
  const COLUMNS = 'Keep the column order on the import page';
  const LONG = 'Statement totals drift by a cent when a refund and its fee land on two sides of midnight in different time zones';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page keeps its filters', body: 'Done, with a test.' }, board([
    { title: COLUMNS, project: 'ledger', notes: 'The file’s own order wins. See https://github.com/acme/ledger/pull/212 for the parser.', by: IMPORT },
    { title: 'Step list for the first import', project: 'ledger', notes: 'Five steps, one line each.' },
    { title: LONG, project: 'ledger', by: { ...TOTALS, session: 'ses-gone' } },
    { title: 'Berths by tide window', project: 'harbor', by: BERTH },
  ]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue backs off twice after a 409', body: 'Fixed, with a test for each case.' });
  await ready(studio, laptop);
  await starting(studio, true);
  await starting(laptop, true);
  await link(studio, laptop);
  const importPage = poll(studio, IMPORT, 20);
  poll(studio, TOTALS, 35);
  poll(studio, BERTH, 50);
  poll(laptop, RETRY, 40);
  poll(laptop, TIDES, 15);
  for (const [c, one] of [[studio, IMPORT], [studio, TOTALS], [studio, BERTH], [laptop, RETRY], [laptop, TIDES]] as const) await listed(c, one);

  const page = await wide(browser);
  await page.goto(studio.url);
  await open(page, studio, COLUMNS);
  await expect(line(page)).toHaveAttribute('data-compose-to', IMPORT.session, { timeout: 30_000 });
  await picture(page, '01-own-agent-menu-closed');
  await line(page).click();
  await expect(picker(page)).toBeVisible();
  await picture(page, '02-menu-open');
  await page.keyboard.press('Escape');

  // Nobody of its own: two run in the project, so the person is asked, by the line and by Start alike.
  await open(page, studio, 'Step list for the first import');
  await expect(line(page)).toHaveAttribute('data-compose-to', 'choose');
  await picture(page, '03-choose-an-agent');
  await start(page).click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await line(page).click();
  const fresh = picker(page).locator('[data-compose-start="claude-code"]').first();
  await fresh.click();
  await expect(line(page)).toHaveAttribute('data-compose-to', 'start');
  await picture(page, '04-start-new');
  const model = panel(page).locator('[data-compose-choice]');
  await model.click();
  await expect(page.locator('[data-compose-choices]')).toBeVisible();
  await picture(page, '05-start-new-model');
  await page.keyboard.press('Escape');
  await choose(page, RETRY, laptop);
  await picture(page, '06-chosen-on-another-computer');
  await page.reload();
  await expect(line(page)).toHaveAttribute('data-compose-to', RETRY.session, { timeout: 30_000 });

  await open(page, studio, COLUMNS);
  await expect(line(page)).toHaveAttribute('data-compose-to', IMPORT.session, { timeout: 30_000 });
  await start(page).click();
  await expect(panel(page).locator('[data-card-holder]')).toBeVisible();
  await picture(page, '07-started-waiting');
  const [sent] = await titled(studio, COLUMNS);
  importPage.now.busy = true;
  expect(await importPage.deliver(sent!.sent!.thread_id)).toBe(200);
  await page.waitForTimeout(3_000);
  await picture(page, '08-started-working');
  await panel(page).locator('[data-card-close]').click();
  await picture(page, '09-board-after');

  await open(page, studio, LONG);
  await picture(page, '10-long-names');

  // Its agent goes before it takes the card: the line is a menu again.
  await open(page, studio, 'Berths by tide window');
  await expect(line(page)).toHaveAttribute('data-compose-to', BERTH.session, { timeout: 30_000 });

  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'] as (typeof devices)['Pixel 7'] & { defaultBrowserType?: string };
  const small = await (await browser.newContext({ ...pixel, viewport: { width: 390, height: 844 }, colorScheme: 'dark' })).newPage();
  await open(small, studio, 'Step list for the first import');
  await picture(small, '11-phone');
  await line(small).click();
  await expect(picker(small)).toBeVisible();
  await picture(small, '12-phone-menu');
});

test('a card goes to an agent on another computer, both ways, and to nobody else', async ({ browser }) => {
  test.setTimeout(400_000);
  const seeds = (project: string): Seed[] => [true, false].map((on) => ({ title: `Cap the retries, ${project}, starting ${on ? 'on' : 'off'}`, project, notes: 'Three at most.' }));
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board(seeds('ledger')));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' }, board(seeds('fern-api')));
  await ready(studio, laptop);
  await link(studio, laptop);
  const agents: Agent[] = [];
  for (const [c, one] of [[studio, IMPORT], [studio, TOTALS], [laptop, RETRY], [laptop, TIDES]] as const) {
    agents.push(poll(c, one, 20));
    await listed(c, one);
  }
  const page = await wide(browser);
  for (const [from, to, one, project, only] of [[studio, laptop, RETRY, 'ledger', [0, 0, 1, 0]], [laptop, studio, IMPORT, 'fern-api', [1, 0, 0, 0]]] as const) {
    await page.goto(from.url);
    for (const on of [true, false]) {
      await starting(from, on);
      await starting(to, on);
      const title = `Cap the retries, ${project}, starting ${on ? 'on' : 'off'}`;
      const [was] = await titled(from, title);
      await open(page, from, title);
      await choose(page, one, to);
      await start(page).dblclick();
      await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', one.session, { timeout: 30_000 });
      if (on) await picture(page, `13-on-${to.name.toLowerCase()}`);
      const [there, ...more] = await titled(to, title);
      expect(more).toEqual([]);
      expect({ notes: there!.notes, column: there!.column }).toEqual({ notes: 'Three at most.', column: 'todo' });
      expect(await titled(from, title)).toHaveLength(1);
      await expect.poll(() => given(title, agents)).toEqual(only);
      // The old address opens the card where it is now.
      await page.goto('about:blank');
      await page.goto(`${base(from)}/#board&card=${was!.id}`);
      await expect(panel(page)).toContainText(title);
      await expect(page.locator('.ib-bcard', { hasText: title })).toHaveCount(1);
    }
  }
});

test('its agent went before it took the card: Start takes the message back, and the second agent alone gets it', async ({ browser }) => {
  test.setTimeout(400_000);
  const LATE = 'Berths by tide window';
  const RACE = 'Berths by draught';
  const studio = await computer('Studio', { project: 'harbor', subject: 'Berths', body: 'Done.' }, board([{ title: LATE, project: 'harbor', by: BERTH }, { title: RACE, project: 'harbor', by: BERTH }]));
  await ready(studio);
  const first = poll(studio, BERTH, 50);
  const second = poll(studio, IMPORT, 20);
  await listed(studio, BERTH);
  await listed(studio, IMPORT);
  const page = await wide(browser);
  await page.goto(studio.url);
  const ids: string[] = [];
  for (const title of [LATE, RACE]) {
    await open(page, studio, title);
    await expect(line(page)).toHaveAttribute('data-compose-to', BERTH.session, { timeout: 30_000 });
    await start(page).click();
    await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', BERTH.session);
    await expect(start(page)).toHaveCount(0);
    ids.push((await titled(studio, title))[0]!.sent!.thread_id);
  }
  await first.stop();
  await open(page, studio, LATE);
  await expect(start(page)).toBeVisible({ timeout: 90_000 });
  await picture(page, '14-its-agent-is-gone');
  await choose(page, IMPORT);
  await start(page).click();
  await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', IMPORT.session);
  await expect.poll(() => given(LATE, [second])).toEqual([1]);

  // The first one is back and takes the other card while the person sends it on: one of the two has it, never both.
  await open(page, studio, RACE);
  await choose(page, IMPORT);
  const back = poll(studio, BERTH, 1);
  await Promise.all([start(page).click(), back.deliver(ids[1]!)]);
  await expect(start(page)).toHaveCount(0, { timeout: 20_000 });
  const holder = (await titled(studio, RACE))[0]!.sent?.to.session;
  const { thread } = await read<{ thread?: { messages: { id: string; delivery?: unknown; taken_back_at?: string | null }[] } }>(studio, `/api/inbox/threads/${ids[1]}`);
  const message = thread?.messages.find((m) => m.id === ids[1]);
  console.log('the race went to', holder);
  expect({ first: !!message?.delivery && !message.taken_back_at, second: holder === IMPORT.session }).toEqual({ first: holder === BERTH.session, second: holder !== BERTH.session });
  await page.waitForTimeout(3_000);
  expect(given(RACE, [second])).toEqual([holder === IMPORT.session ? 1 : 0]);
  // Back for good, it is never given the card that went on without it.
  expect(given(LATE, [back])).toEqual([0]);
});

test('nobody runs: Start opens the menu, and a new session with a model gets the card once', async ({ browser }) => {
  test.setTimeout(400_000);
  const TITLE = 'Berths by draught';
  const studio = await computer('Studio', { project: 'harbor', subject: 'Berths', body: 'Done.' }, board([{ title: TITLE, project: 'harbor', notes: 'Deepest first.' }]));
  await ready(studio);
  await starting(studio, true);
  const page = await wide(browser);
  await page.goto(studio.url);
  await open(page, studio, TITLE);
  await expect(line(page)).toHaveAttribute('data-compose-to', 'choose');
  await start(page).click();
  await picker(page).locator('[data-compose-start="claude-code"]').first().click();
  await panel(page).locator('[data-compose-choice]').click();
  await page.locator('[data-compose-choices] [data-compose-choice-value="opus"]').click();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(panel(page).locator('[data-compose-choice]')).toContainText(/opus/i, { timeout: 30_000 });
  await start(page).dblclick();
  await expect(panel(page).locator('[data-card-holder]')).toBeVisible({ timeout: 60_000 });
  await picture(page, '15-new-session-starting');
  await expect(panel(page).locator('[data-card-holder]')).not.toHaveAttribute('data-card-holder', /^launch:/, { timeout: 60_000 });
  await picture(page, '16-new-session-has-it');
  const begun = studio.fake.calls().filter((call) => call.argv.includes('--bg'));
  expect(begun).toHaveLength(1);
  expect(begun[0]!.argv.join(' ')).toContain('--model opus');
});

test('on its way to another computer: a change is carried, a failed send leaves it there to start, and it can come back', async ({ browser }) => {
  test.setTimeout(400_000);
  const TITLE = 'Cap the retries';
  const LATER = 'Cap the retries at three';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board([{ title: TITLE, project: 'ledger' }]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' });
  await ready(studio, laptop);
  await link(studio, laptop);
  const here = poll(studio, IMPORT, 20);
  const there = poll(laptop, RETRY, 20);
  await listed(studio, IMPORT);
  await listed(laptop, RETRY);
  const [was] = await titled(studio, TITLE);
  const page = await wide(browser);
  await page.goto(studio.url);
  await open(page, studio, TITLE);
  await choose(page, RETRY, laptop);

  // Another window renames it once the copy is made there, before it is let go here; then the message cannot be sent.
  await page.route(`**/api/inbox/m/${laptop.id}/cards`, async (route) => {
    const response = await route.fetch();
    if ((await titled(studio, TITLE)).length > 0) await press(studio, `/api/inbox/cards/${was!.id}`, { op: 'edit', title: LATER });
    await route.fulfill({ response });
  });
  await page.route(`**/api/inbox/m/${laptop.id}/messages`, (route) => route.abort());
  await start(page).click();
  await expect(panel(page).locator('[data-card-start-error]')).toBeVisible({ timeout: 30_000 });
  await picture(page, '17-send-failed-after-the-move');
  const all = (await cards(studio)).filter((c) => c.title.startsWith(TITLE));
  expect(all.map((c) => [c.title, c.machine, c.sent ?? null])).toEqual([[LATER, laptop.id, null]]);
  await expect(line(page)).toHaveAttribute('data-compose-to', RETRY.session);
  await expect(start(page)).toBeEnabled();
  expect(given(TITLE, [here, there])).toEqual([0, 0]);

  // Not sent yet, so it can go back: here again, and the first address still opens it.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await choose(page, IMPORT, studio);
  await start(page).click();
  await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', IMPORT.session, { timeout: 30_000 });
  await expect.poll(() => given(LATER, [here, there])).toEqual([1, 0]);
  expect((await cards(studio)).filter((c) => c.title === LATER).map((c) => c.machine ?? null)).toEqual([null]);
  await page.goto('about:blank');
  await page.goto(`${base(studio)}/#board&card=${was!.id}`);
  await expect(panel(page)).toContainText(LATER);
});
