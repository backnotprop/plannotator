/**
 * A Board card goes to the agent the person picks, on this computer or a linked one: that agent and nobody else gets it,
 * once, and until it does the person can take it back.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { scratchProject } from '../../scripts/inbox-sim';
import { base, cli, computer, link, poll, press, read, starting, stopComputers, type Computer, type Session } from './linked-computers';

const IMPORT: Session = { session: 'ses-studio-import', host: 'claude-code', project: 'ledger', label: 'Import page' };
const TOTALS: Session = { session: 'ses-studio-totals', host: 'codex', project: 'ledger', label: 'Statement totals' };
const RETRY: Session = { session: 'ses-laptop-retry', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };
const TIDES: Session = { session: 'ses-laptop-tides', host: 'codex', project: 'fern-api', label: 'Tide tables import' };

interface Card { id: string; title: string; notes: string | null; column: string; machine?: string; threads: string[]; sent?: { thread_id: string; to: { session?: string } } | null }
type Agent = ReturnType<typeof poll>;

const cards = async (c: Computer) => (await read<{ cards: Card[] }>(c, '/api/inbox/cards?machines=1')).cards;
const titled = async (c: Computer, title: string) => (await cards(c)).filter((one) => one.title === title);
const only = async (c: Computer, title: string) => {
  const found = await titled(c, title);
  expect(found, `one card named ${title}`).toHaveLength(1);
  return found[0]!;
};
/** How many messages about `title` each agent holds: offered to it, and not taken back since. */
const holds = async (c: Computer, title: string, agents: Agent[]) =>
  Promise.all(
    agents.map(async (agent) => {
      let count = 0;
      for (const [id, body] of agent.got) {
        if (!body.includes(title)) continue;
        const { thread } = await read<{ thread?: { messages: { id: string; taken_back_at?: string | null }[] } }>(c, `/api/inbox/threads/${id}`);
        if (thread?.messages.some((m) => m.id === id && !m.taken_back_at)) count += 1;
      }
      return count;
    }),
  );

const board = (project: string, titles: string[]) => (c: { root: string; dataDir: string }) => {
  const store = InboxStore.open(c.dataDir, { now: () => new Date(Date.now() - 3 * 3600_000) });
  const { id } = store.ensureProject({ name: project, root: scratchProject(join(c.root, 'code'), project) });
  for (const title of titles) store.createCard({ project_id: id, by: { kind: 'person' }, title, column: 'todo', notes: 'Three at most.' });
};

const panel = (page: Page) => page.locator('[data-card-panel]');
const small = (page: Page, title: string) => page.locator('.ib-bcard', { hasText: title });
const state = (page: Page, kind: string) => panel(page).locator(`[data-card-state="${kind}"]`);
const row = (page: Page, one: Session) => page.locator(`[data-compose-session="${one.session}"]`);

async function open(page: Page, c: Computer, title: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`${base(c)}/#board`);
  await small(page, title).locator('[data-card-open]').first().click();
  await expect(panel(page)).toBeVisible();
}

/** The list open on `one`'s computer (`from`: the window's own). */
async function choosing(page: Page, one: Session, to?: Computer, from?: Computer): Promise<void> {
  await panel(page).locator('[data-card-give]').first().click();
  if (to) await page.locator(`[data-compose-switch="${to === from ? 'here' : to.id}"]`).click();
  await expect(row(page, one)).toBeVisible();
}

async function ready(...on: Computer[]): Promise<void> {
  for (const c of on) {
    await press(c, '/api/inbox/settings', { board: { on: true } });
    await press(c, '/api/inbox/board/intro', {});
  }
}
async function live(c: Computer, one: Session): Promise<Agent> {
  const agent = poll(c, one, 20);
  await expect.poll(async () => JSON.stringify(await read(c, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(one.session);
  return agent;
}

const windows: Page[] = [];
test.afterEach(async () => {
  for (const page of windows.splice(0)) await page.context().close();
  await stopComputers();
});
async function wide(browser: Browser, c: Computer): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 } })).newPage();
  windows.push(page);
  page.setDefaultTimeout(20_000);
  await page.goto(c.url);
  return page;
}

const titleOf = (project: string, on: boolean) => ({ ledger: ['Export the ledger as one CSV', 'Show the payout date on each statement'], 'fern-api': ['Cap the retries at three', 'Name the slow endpoint in the log'] })[project]![on ? 0 : 1]!;

test('a card goes to an agent on another computer, both ways, and to nobody else', async ({ browser }) => {
  test.setTimeout(400_000);
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [titleOf('ledger', true), titleOf('ledger', false)]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' }, board('fern-api', [titleOf('fern-api', true), titleOf('fern-api', false)]));
  await ready(studio, laptop);
  await link(studio, laptop);
  const here = [await live(studio, IMPORT), await live(studio, TOTALS)];
  const there = [await live(laptop, RETRY), await live(laptop, TIDES)];
  for (const [from, to, one, project, takers, others] of [[studio, laptop, RETRY, 'ledger', there, here], [laptop, studio, IMPORT, 'fern-api', here, there]] as const) {
    const page = await wide(browser, from);
    for (const on of [true, false]) {
      await starting(from, on);
      await starting(to, on);
      const title = titleOf(project, on);
      const was = await only(from, title);
      await open(page, from, title);
      await choosing(page, one, to, from);
      await row(page, one).dblclick();
      await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
      await expect(small(page, title)).toContainText('Not picked up yet');
      await expect(small(page, title)).toHaveCount(1);
      const now = await only(to, title);
      expect({ notes: now.notes, column: now.column, session: now.sent?.to.session, machine: now.machine }).toEqual({ notes: 'Three at most.', column: 'in_progress', session: one.session, machine: undefined });
      await only(from, title);
      await expect.poll(() => holds(to, title, [...takers])).toEqual([1, 0]);
      expect(await holds(from, title, [...others])).toEqual([0, 0]);
      // Its agent picks it up: there is nothing to take back, seen from the other computer.
      expect(await takers[0]!.deliver(now.sent!.thread_id)).toBe(200);
      await expect(state(page, 'working')).toBeVisible({ timeout: 30_000 });
      await expect(panel(page).locator('[data-card-line="take-back"]')).toHaveCount(0);
      // The old address opens the card where it is now.
      await page.goto('about:blank');
      await page.goto(`${base(from)}/#board&card=${was.id}`);
      await expect(panel(page)).toContainText(title);
    }
  }
});

test('taken back it is in its column and the agent has nothing; a take back that races the pickup leaves one of the two', async ({ browser }) => {
  test.setTimeout(400_000);
  const BACK = 'Payouts by week';
  const RACE = 'Payouts by month';
  const FAR = 'Payouts by year';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [BACK, RACE, FAR]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' });
  await ready(studio, laptop);
  await link(studio, laptop);
  const agent = await live(studio, IMPORT);
  const far = await live(laptop, RETRY);
  const page = await wide(browser, studio);
  for (const [title, one, to, who] of [[BACK, IMPORT, studio, agent], [FAR, RETRY, laptop, far]] as const) {
    await open(page, studio, title);
    await choosing(page, one, to, studio);
    await row(page, one).click();
    await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => holds(to, title, [who])).toEqual([1]);
    await panel(page).locator('[data-card-line="take-back"]').click();
    await expect(state(page, 'waiting')).toHaveCount(0);
    await expect(panel(page).locator('[data-card-give]')).toContainText('Give to an agent');
    expect(await only(studio, title)).toMatchObject({ column: 'todo', sent: null, threads: [] });
    expect(await holds(to, title, [who])).toEqual([0]);
  }

  await open(page, studio, RACE);
  await choosing(page, IMPORT);
  await row(page, IMPORT).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  const { sent } = await only(studio, RACE);
  await Promise.all([panel(page).locator('[data-card-line="take-back"]').click({ timeout: 3_000 }).catch(() => {}), agent.deliver(sent!.thread_id)]);
  await expect(state(page, 'waiting')).toHaveCount(0, { timeout: 30_000 });
  const after = await only(studio, RACE);
  console.log('the race left it in', after.column);
  expect(await holds(studio, RACE, [agent])).toEqual([after.column === 'in_progress' ? 1 : 0]);
  expect(!!after.sent).toBe(after.column === 'in_progress');
});

test('two windows give one card to two agents at once: one agent has it', async ({ browser }) => {
  test.setTimeout(300_000);
  const TITLE = 'Refund fees round the wrong way';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  await ready(studio);
  const agents = [await live(studio, IMPORT), await live(studio, TOTALS)];
  const pages = [await wide(browser, studio), await wide(browser, studio)];
  for (const [i, one] of [IMPORT, TOTALS].entries()) {
    await open(pages[i]!, studio, TITLE);
    await choosing(pages[i]!, one);
  }
  await Promise.all([row(pages[0]!, IMPORT).click(), row(pages[1]!, TOTALS).click()]);
  for (const page of pages) await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await pages[0]!.waitForTimeout(3_000);
  const { sent } = await only(studio, TITLE);
  expect(await holds(studio, TITLE, agents)).toEqual([IMPORT, TOTALS].map((one) => (one.session === sent!.to.session ? 1 : 0)));
});

test('a lost answer, then an Inbox restart: the card says so, and Try again leaves one message', async ({ browser }) => {
  test.setTimeout(400_000);
  const LOST = 'Statement footers';
  const NEVER = 'Statement headers';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [LOST, NEVER]));
  await ready(studio);
  const agent = await live(studio, IMPORT);
  const page = await wide(browser, studio);
  for (const [title, sends] of [[LOST, true], [NEVER, false]] as const) {
    await page.route('**/api/inbox/messages', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      if (sends) await route.fetch();
      await route.abort();
    });
    await open(page, studio, title);
    await choosing(page, IMPORT);
    await row(page, IMPORT).click();
    await expect(state(page, 'unsent')).toBeVisible({ timeout: 30_000 });
    await expect(small(page, title)).toContainText('Could not be sent');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    if (sends) await panel(page).locator('[data-card-try-again]').click();
    else {
      expect(await only(studio, title)).toMatchObject({ column: 'todo', sent: null });
      await page.goto('about:blank');
      cli(studio, 'stop');
      studio.url = cli(studio, '--background');
      await page.goto(studio.url);
      await open(page, studio, title);
      await panel(page).locator('[data-card-try-again]').click({ timeout: 60_000 });
    }
    await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => holds(studio, title, [agent])).toEqual([1]);
    expect((await only(studio, title)).threads).toHaveLength(1);
  }
});

test('its agent ended before it took the card: back in its column, and the second agent alone gets it', async ({ browser }) => {
  test.setTimeout(500_000);
  const TITLE = 'Berths by tide window';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  await ready(studio);
  const first = await live(studio, IMPORT);
  const second = await live(studio, TOTALS);
  const page = await wide(browser, studio);
  await open(page, studio, TITLE);
  await choosing(page, IMPORT);
  await row(page, IMPORT).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await first.stop();
  await expect(state(page, 'unsent')).toBeVisible({ timeout: 300_000 });
  await expect(small(page, TITLE)).toContainText('Try again');
  expect(await only(studio, TITLE)).toMatchObject({ column: 'todo', sent: null });
  await choosing(page, TOTALS);
  await row(page, TOTALS).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  // The first one is back: it is not given the card that went on without it.
  const back = await live(studio, IMPORT);
  await page.waitForTimeout(3_000);
  expect(await holds(studio, TITLE, [back, second])).toEqual([0, 1]);
  expect([...back.got.values()].filter((body) => body.includes(TITLE))).toEqual([]);
});

test('nobody runs: a new session with a model gets the card once', async ({ browser }) => {
  test.setTimeout(300_000);
  const TITLE = 'Berths by draught';
  const studio = await computer('Studio', { project: 'harbor', subject: 'Berths', body: 'Done.' }, board('harbor', [TITLE]));
  await ready(studio);
  await starting(studio, true);
  const page = await wide(browser, studio);
  await open(page, studio, TITLE);
  await panel(page).locator('[data-card-give]').click();
  await page.locator('.ib-give-modelb').first().click();
  await page.locator('[data-compose-choices] [data-compose-choice-value="opus"]').click();
  if (await page.locator('[data-compose-choices]').count()) await page.keyboard.press('Escape');
  await page.locator('[data-compose-start="claude-code"]').first().click();
  const trust = page.locator('[data-give-trust-go]');
  if (await trust.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await trust.dblclick();
  await expect(panel(page).locator('[data-card-holder]')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => studio.fake.calls().filter((call) => call.argv.includes('--bg')).length, { timeout: 60_000 }).toBe(1);
  await page.waitForTimeout(3_000);
  const begun = studio.fake.calls().filter((call) => call.argv.includes('--bg'));
  expect(begun).toHaveLength(1);
  expect(begun[0]!.argv.join(' ')).toContain('--model opus');
  expect((await only(studio, TITLE)).column).toBe('in_progress');
});

test('on its way to another computer: a change is carried, a failed send leaves it to try again, and it can come back', async ({ browser }) => {
  test.setTimeout(400_000);
  const TITLE = 'Cap the retries';
  const LATER = 'Cap the retries at three';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' });
  await ready(studio, laptop);
  await link(studio, laptop);
  const here = await live(studio, IMPORT);
  const there = await live(laptop, RETRY);
  const was = await only(studio, TITLE);
  const page = await wide(browser, studio);
  await open(page, studio, TITLE);
  // Another window renames it once the copy is made there, before it is let go here; then the message cannot be sent.
  await page.route(`**/api/inbox/m/${laptop.id}/cards`, async (route) => {
    const response = await route.fetch();
    if ((await titled(studio, TITLE)).length > 0) await press(studio, `/api/inbox/cards/${was.id}`, { op: 'edit', title: LATER });
    await route.fulfill({ response });
  });
  await page.route(`**/api/inbox/m/${laptop.id}/messages`, (route) => route.abort());
  await choosing(page, RETRY, laptop, studio);
  await row(page, RETRY).click();
  await expect(state(page, 'unsent')).toBeVisible({ timeout: 30_000 });
  const all = (await cards(studio)).filter((c) => c.title.startsWith(TITLE));
  expect(all.map((c) => [c.title, c.column, c.machine, c.sent ?? null])).toEqual([[LATER, 'todo', laptop.id, null]]);
  expect([await holds(studio, TITLE, [here]), await holds(laptop, TITLE, [there])]).toEqual([[0], [0]]);

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await choosing(page, IMPORT, studio, studio);
  await row(page, IMPORT).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => holds(studio, LATER, [here])).toEqual([1]);
  expect(await holds(laptop, LATER, [there])).toEqual([0]);
  expect((await only(studio, LATER)).machine ?? null).toBeNull();
  await page.goto('about:blank');
  await page.goto(`${base(studio)}/#board&card=${was.id}`);
  await expect(panel(page)).toContainText(LATER);
});

test('New card: made in In progress and given at once, here and on another computer', async ({ browser }) => {
  test.setTimeout(300_000);
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' });
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' });
  await ready(studio, laptop);
  await link(studio, laptop);
  const agents = [await live(studio, IMPORT), await live(laptop, RETRY)];
  const page = await wide(browser, studio);
  for (const [i, [title, one, to]] of ([['Sort by customer', IMPORT, studio], ['Sort by endpoint', RETRY, laptop]] as const).entries()) {
    await page.goto('about:blank');
    await page.goto(`${base(studio)}/#board`);
    await page.locator('[data-board-new]').click();
    const dialog = page.locator('dialog[data-dialog="new-card"]');
    await dialog.locator('[data-new-card-title]').fill(title);
    await dialog.locator('[data-card-give]').click();
    await page.locator(`[data-compose-switch="${to === studio ? 'here' : to.id}"]`).click();
    await row(page, one).dblclick();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(small(page, title)).toContainText('Not picked up yet', { timeout: 30_000 });
    expect(await only(to, title)).toMatchObject({ column: 'in_progress', sent: { to: { session: one.session } } });
    await expect.poll(() => holds(to, title, [agents[i]!])).toEqual([1]);
  }
});
