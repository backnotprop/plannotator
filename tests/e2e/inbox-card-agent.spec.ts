/**
 * A Board card goes to the agent the person picks on its line, on this computer or a linked one: that agent and nobody
 * else gets it, once, and the card says who has it. PLANNOTATOR_CARD_AGENT_SHOTS: also writes pictures, 1900 wide.
 */
import { devices, expect, test, type Page } from './inbox-test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { installFakeOpenCodeLaunch } from '../helpers/fake-opencode-launch';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, computer, link, poll, press, read, cli, starting, stopComputers, type Computer, type Session } from './linked-computers';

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
  const tab = machine && page.locator(`[data-compose-switch="${base(machine) === new URL(page.url()).origin ? 'here' : machine.id}"]`);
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

const windows: Page[] = [];
test.afterEach(async () => {
  for (const page of windows.splice(0)) await page.context().close();
  await stopComputers();
});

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
  windows.push(page);
  page.setDefaultTimeout(20_000);
  return page;
};

test('the card’s line, from choosing to who has it', async ({ browser }) => {
  test.setTimeout(700_000);
  const COLUMNS = 'Keep the column order on the import page';
  const STEPS = 'Step list for the first import';
  const REFUNDS = 'Refund fees round the wrong way';
  const TIDE = 'Berths by tide window';
  const DRAUGHT = 'Warn when a berth is too shallow';
  const LONG = 'Statement totals drift by a cent when a refund and its fee land on two sides of midnight in different time zones';
  const DREDGE: Session = { session: 'ses-studio-dredge', host: 'claude-code', project: 'harbor', label: 'Depth survey import' };
  const WORDY: Session = { session: 'ses-laptop-wordy', host: 'claude-code', project: 'fern-api', label: 'Reconcile settlement exports with the ledger’s month-end statement totals' };
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page keeps its filters', body: 'Done, with a test.' }, (c) => {
    // OpenCode with a provider on this computer beside a cloud one.
    for (const home of [c.root, join(c.dataDir, 'agents-home')]) {
      mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
      writeFileSync(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ plugins: ['@plannotator/opencode'] }));
    }
    installFakeOpenCodeLaunch(c.root, { models: [{ providerID: 'opencode', id: 'big-pickle', variants: [] }, { providerID: 'ollama', id: 'qwen2.5-coder:32b', variants: [] }, { providerID: 'ollama', id: 'gpt-oss:120b', variants: [] }] });
    board([
      { title: COLUMNS, project: 'ledger', notes: 'The file’s own order wins. See https://github.com/acme/ledger/pull/212 for the parser.', by: IMPORT },
      { title: STEPS, project: 'ledger', notes: 'Five steps, one line each.' },
      { title: REFUNDS, project: 'ledger', notes: 'Half a cent goes to the customer.', by: TOTALS },
      { title: LONG, project: 'ledger' },
      { title: TIDE, project: 'harbor', notes: 'Two ships never share a window.', by: BERTH },
      { title: DRAUGHT, project: 'harbor', by: DREDGE },
    ])(c);
  });
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue backs off twice after a 409', body: 'Fixed, with a test for each case.' });
  await ready(studio, laptop);
  await starting(studio, true);
  await starting(laptop, true);
  await link(studio, laptop);
  const importPage = poll(studio, IMPORT, 20);
  poll(studio, TOTALS, 35);
  const berth = poll(studio, BERTH, 50);
  const dredge = poll(studio, DREDGE, 65);
  poll(laptop, RETRY, 40);
  poll(laptop, WORDY, 15);
  for (const [c, one] of [[studio, IMPORT], [studio, TOTALS], [studio, BERTH], [studio, DREDGE], [laptop, RETRY], [laptop, WORDY]] as const) await listed(c, one);

  const page = await wide(browser);
  await page.goto(studio.url);
  const begin = async (title: string, one: Session) => {
    await open(page, studio, title);
    await expect(line(page)).toHaveAttribute('data-compose-to', one.session, { timeout: 30_000 });
    await start(page).click();
    await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', one.session, { timeout: 30_000 });
  };
  // This one's agent goes first, so its message is given up by the time the Board is pictured.
  await begin(DRAUGHT, DREDGE);
  await dredge.stop();

  await open(page, studio, COLUMNS);
  await expect(line(page)).toHaveAttribute('data-compose-to', IMPORT.session, { timeout: 30_000 });
  await picture(page, '01-before');
  await line(page).click();
  await expect(picker(page).locator('[data-compose-start="opencode"]').first()).toBeVisible({ timeout: 30_000 });
  await picture(page, '02-menu-open');
  await page.keyboard.press('Escape');

  // Nobody of its own and several run in the project: the person is asked, by the line and by Start alike, and nothing is sent.
  await open(page, studio, STEPS);
  await expect(line(page)).toHaveAttribute('data-compose-to', 'choose');
  await picture(page, 'more-choose-an-agent');
  await start(page).click();
  await picker(page).locator('[data-compose-start="opencode"]').first().click();
  await expect(line(page)).toHaveAttribute('data-compose-to', 'start');
  expect((await titled(studio, STEPS))[0]!.sent ?? null).toBeNull();
  await panel(page).locator('[data-compose-choice]').click();
  const local = page.locator('[data-compose-choices] [data-compose-choice-value="ollama/qwen2.5-coder:32b"]');
  await expect(local).toBeVisible({ timeout: 30_000 });
  await picture(page, '03-start-new-models');
  await local.click();
  if (await page.locator('[data-compose-choices]').count()) await page.keyboard.press('Escape');
  await page.reload();
  await expect(panel(page).locator('[data-compose-choice]')).toContainText('qwen2.5-coder', { timeout: 30_000 });
  await picture(page, '04-start-new-model-chosen');

  await begin(COLUMNS, IMPORT);
  await expect(page.locator('.ib-bcard', { hasText: COLUMNS })).toContainText('Sent to Import page');
  await picture(page, '05-just-sent');
  const [sent] = await titled(studio, COLUMNS);
  importPage.now.busy = true;
  expect(await importPage.deliver(sent!.sent!.thread_id)).toBe(200);
  await expect(panel(page).locator('[data-agent-state="working"]')).toBeVisible({ timeout: 30_000 });
  await expect(panel(page).locator('[data-card-delivery]')).toHaveCount(0);
  await picture(page, '06-working');

  await press(studio, `/api/inbox/cards/${sent!.id}`, { op: 'move', column: 'in_progress' });
  await begin(TIDE, BERTH);
  await expect(page.locator('.ib-bcard', { hasText: DRAUGHT })).toContainText('Not delivered', { timeout: 240_000 });
  await berth.stop();
  await expect(start(page)).toBeVisible({ timeout: 90_000 });
  await expect(panel(page).locator('[data-card-delivery]')).toContainText('Berth scheduler fix');
  await expect(line(page)).toHaveAttribute('data-compose-to', 'choose');
  await picture(page, '07-agent-gone');

  await begin(REFUNDS, TOTALS);
  await panel(page).locator('[data-card-close]').click();
  await expect(page.locator('.ib-bcard', { hasText: DRAUGHT })).toContainText('Not delivered');
  await expect(page.locator('.ib-bcard', { hasText: TIDE })).toContainText('Waiting for its session');
  await picture(page, '08-board-all-states');

  await open(page, studio, LONG);
  await choose(page, WORDY, laptop);
  // The name is cut, with its ellipsis; the agent and computer after it stay whole.
  expect(await line(page).locator('.ib-crdp-aw').evaluate((el) => [...el.children].map((part) => part.scrollWidth > part.clientWidth))).toEqual([true, false]);
  await expect(line(page).locator('.ib-crdp-aa')).toContainText('Claude Code');
  await picture(page, 'more-long-names');
  await open(page, studio, DRAUGHT);
  await picture(page, 'more-not-delivered');

  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'] as (typeof devices)['Pixel 7'] & { defaultBrowserType?: string };
  const small = await (await browser.newContext({ ...pixel, viewport: { width: 390, height: 844 }, colorScheme: 'dark' })).newPage();
  windows.push(small);
  await open(small, studio, STEPS);
  await expect(line(small)).toBeVisible();
  await picture(small, '09-phone');
  await line(small).click();
  await expect(small.locator('[data-compose-to-sheet]')).toBeVisible();
  await picture(small, '10-phone-menu');
});

const titleOf = (project: string, on: boolean) => ({ ledger: ['Export the ledger as one CSV', 'Show the payout date on each statement'], 'fern-api': ['Cap the retries at three', 'Name the slow endpoint in the log'] })[project]![on ? 0 : 1]!;

test('a card goes to an agent on another computer, both ways, and to nobody else', async ({ browser }) => {
  test.setTimeout(400_000);
  const seeds = (project: string): Seed[] => [true, false].map((on) => ({ title: titleOf(project, on), project, notes: 'Three at most.' }));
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
      const title = titleOf(project, on);
      const [was] = await titled(from, title);
      await open(page, from, title);
      await choose(page, one, to);
      await start(page).dblclick();
      await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', one.session, { timeout: 30_000 });
      if (on) await picture(page, `more-on-${to.name.toLowerCase()}`);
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
  await picture(page, 'more-its-agent-is-gone');
  await choose(page, IMPORT);
  await start(page).click();
  await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', IMPORT.session);
  await expect.poll(() => given(LATE, [second])).toEqual([1]);

  // The first one is back and takes the other card while the person sends it on: one of the two has it, never both.
  await open(page, studio, RACE);
  await choose(page, IMPORT);
  const back = poll(studio, BERTH, 1);
  // Start may be gone before the press lands: the first one has the card, and the line says so.
  await Promise.all([start(page).click({ timeout: 3_000 }).catch(() => {}), back.deliver(ids[1]!)]);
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

test('its agent ended, and has the message in its queue or may have it: no menu and no Start, also after an Inbox restart', async ({ browser }) => {
  test.setTimeout(400_000);
  const HELD = 'Berths by draught';
  const UNSURE = 'Tide tables for next year';
  const FREE = 'Berths by tide window';
  const CODEX: Session = { session: '019b1f2e-7a10-7c3e-9d55-0a1b2c3d4e5f', host: 'codex', project: 'harbor', label: 'Depth survey import' };
  const studio = await computer('Studio', { project: 'harbor', subject: 'Berths', body: 'Done.' }, board([HELD, UNSURE, FREE].map((title) => ({ title, project: 'harbor', by: CODEX }))));
  await ready(studio);
  const codex = poll(studio, CODEX, 50);
  await listed(studio, CODEX);
  const page = await wide(browser);
  await page.goto(studio.url);
  for (const [title, claim] of [[HELD, { at: Date.now(), queued_id: 'q1' }], [UNSURE, { at: Date.now(), timed_out: true }], [FREE, null]] as const) {
    await open(page, studio, title);
    await expect(line(page)).toHaveAttribute('data-compose-to', CODEX.session, { timeout: 30_000 });
    await start(page).click();
    await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', CODEX.session);
    // As the Codex wake leaves it on disk: queued, or a call that never said.
    const dir = join(studio.dataDir, 'inbox', 'codex-queue', `${(await titled(studio, title))[0]!.sent!.thread_id}.${CODEX.session}`);
    if (!claim) continue;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'queued.json'), JSON.stringify(claim));
  }
  await codex.stop();
  for (const restarted of [false, true]) {
    if (restarted) {
      await page.goto('about:blank');
      cli(studio, 'stop');
      studio.url = cli(studio, '--background');
      await page.goto(studio.url);
    }
    // The one nobody holds can go to another: its agent reads as gone.
    await open(page, studio, FREE);
    await expect(start(page)).toBeVisible({ timeout: 90_000 });
    await expect(line(page)).toBeVisible();
    for (const title of [HELD, UNSURE]) {
      await open(page, studio, title);
      await expect(panel(page).locator('[data-card-holder]')).toHaveAttribute('data-card-holder', CODEX.session);
      await expect(panel(page).locator('[data-card-delivery]')).toBeVisible();
      await expect(start(page)).toHaveCount(0);
      await expect(line(page)).toHaveCount(0);
      if (!restarted && title === HELD) await picture(page, 'more-gone-but-may-have-it');
    }
  }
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
  await picture(page, 'more-new-session-starting');
  await expect(panel(page).locator('[data-card-holder]')).not.toHaveAttribute('data-card-holder', /^launch:/, { timeout: 60_000 });
  await picture(page, 'more-new-session-has-it');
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
  await picture(page, 'more-send-failed-after-the-move');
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
