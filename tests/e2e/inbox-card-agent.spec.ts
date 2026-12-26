/**
 * A Board card goes to the agent the person picks, on this computer or a linked one: that agent and nobody else gets it,
 * once, and until it does the person can take it back.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { base, binary, cli, computer, link, poll, press, read, starting, stopComputers, type Computer, type Session } from './linked-computers';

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

test('a second agent is pointed to the thread of the one before, and can read it from its own computer, both ways', async ({ browser }) => {
  test.setTimeout(400_000);
  const TITLE = 'Berths by arrival';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' });
  await ready(studio, laptop);
  await link(studio, laptop);
  const pages = new Map([[studio, await wide(browser, studio)], [laptop, await wide(browser, laptop)]]);
  const [here, there] = [await live(studio, IMPORT), await live(laptop, TIDES)];
  let before: { thread: string; name: string } | null = null;
  let from = studio;
  for (const [on, one, agent, name] of [[studio, IMPORT, here, 'Claude Code'], [laptop, TIDES, there, 'Codex'], [studio, IMPORT, here, 'Claude Code']] as const) {
    const page = pages.get(from)!;
    await open(page, from, TITLE);
    await choosing(page, one, on, from);
    await row(page, one).click();
    await expect.poll(async () => (await only(on, TITLE)).sent?.to.session, { timeout: 30_000 }).toBe(one.session);
    const { thread_id } = (await only(on, TITLE)).sent!;
    await expect.poll(() => agent.got.get(thread_id) ?? '', { timeout: 30_000 }).toContain(TITLE);
    const line = agent.got.get(thread_id)!.split('\n').find((text) => text.includes('had this card before you'));
    expect(line).toBe(before ? `${before.name} had this card before you. Read its thread first (${before.thread}) and go on from what it did.` : undefined);
    if (before) expect(cli(on, 'call', 'read_thread', JSON.stringify({ thread_id: before.thread }))).toContain(`Please start on “${TITLE}”`);
    expect(await agent.deliver(thread_id)).toBe(200);
    before = { thread: thread_id, name };
    from = on;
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

const focused = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement as HTMLElement | null;
    return at?.matches('[data-card-give]') ? (at.closest('dialog') ? 'the dialog’s give button' : 'the give button') : (at?.tagName ?? 'nothing');
  });
/** Everything the page's live regions said, in order. */
async function hearing(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const heard: string[] = ((window as unknown as { heard: string[] }).heard = []);
    const last = new WeakMap<Element, string>();
    new MutationObserver((changes) => {
      for (const live of new Set(changes.map((c) => (c.target instanceof Element ? c.target : c.target.parentElement)?.closest('[aria-live], [role="status"], [role="alert"]')))) {
        const words = live?.textContent?.trim() ?? '';
        if (!live || !words || last.get(live) === words) continue;
        last.set(live, words);
        heard.push(words);
      }
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { heard: string[] }).heard);
}

test('from the keyboard: focus is on the button that stands there after Escape, giving and Take back, and giving is said once', async ({ browser }) => {
  test.setTimeout(300_000);
  const TITLE = 'Alpha export';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  await ready(studio);
  await live(studio, IMPORT);
  const page = await wide(browser, studio);
  await open(page, studio, TITLE);
  const heard = await hearing(page);
  await panel(page).locator('[data-card-give]').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, IMPORT)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(page, IMPORT)).toHaveCount(0);
  expect(await focused(page)).toBe('the give button');
  await page.keyboard.press('Enter');
  await expect(row(page, IMPORT)).toBeVisible();
  await page.keyboard.type('Import');
  await page.keyboard.press('Enter');
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => focused(page)).toBe('the give button');
  await expect(panel(page).locator('[data-card-holder]')).toBeFocused();
  await expect.poll(async () => (await heard()).filter((words) => words.includes(TITLE))).toEqual([`Gave “${TITLE}” to Claude Code.`]);
  await panel(page).locator('[data-card-line="take-back"]').focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).locator('[data-card-give]')).toContainText('Give to an agent');
  await expect.poll(() => focused(page)).toBe('the give button');
  expect((await heard()).filter((words) => words.includes(TITLE))).toEqual([`Gave “${TITLE}” to Claude Code.`, `Took back “${TITLE}”.`]);

  await page.keyboard.press('Escape');
  await page.locator('[data-board-new]').click();
  const dialog = page.locator('dialog[data-dialog="new-card"]');
  await dialog.locator('[data-new-card-title]').fill('Gamma rounding');
  await dialog.locator('[data-card-give]').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, IMPORT)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(page, IMPORT)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(await focused(page)).toBe('the dialog’s give button');
});

test('on a phone focus is on the give button after giving', async ({ browser }) => {
  test.setTimeout(300_000);
  const TITLE = 'Alpha export';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  await ready(studio);
  await live(studio, IMPORT);
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  windows.push(page);
  await page.goto(studio.url);
  await open(page, studio, TITLE);
  await panel(page).locator('[data-card-give]').tap();
  await row(page, IMPORT).tap();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await expect(panel(page).locator('[data-card-holder]')).toBeFocused();
});

test('back in Todo while its agent works, it still shows that agent; the count says who works only when someone does', async ({ browser }) => {
  test.setTimeout(300_000);
  const [WORKED, WAITS] = ['Alpha export', 'Beta totals'];
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [WORKED, WAITS]));
  await ready(studio);
  const agent = await live(studio, IMPORT);
  agent.now.busy = true;
  const page = await wide(browser, studio);
  const count = page.locator('[data-lane="in_progress"] .ib-lane-h');
  await open(page, studio, WORKED);
  await choosing(page, IMPORT);
  await row(page, IMPORT).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  await expect(count).toHaveText('In progress1');
  expect(await agent.deliver((await only(studio, WORKED)).sent!.thread_id)).toBe(200);
  await expect(count).toHaveText('In progress1· 1 working', { timeout: 30_000 });
  await page.setViewportSize({ width: 1000, height: 900 });
  // Narrow: the name stands whole, the second number whole or not at all.
  const cut = () =>
    count.evaluate((el) => {
      const [name, working] = [el.querySelector('.ib-lane-l')!, el.querySelector('.ib-lane-w')!];
      const [box, words] = [working.getBoundingClientRect(), working.firstElementChild!.getBoundingClientRect()];
      return { name: name.scrollWidth - name.clientWidth, half: words.top < box.bottom - 1 && words.right > box.right + 1, lane: Math.round(el.getBoundingClientRect().width) };
    });
  await expect.poll(cut, { timeout: 15_000 }).toMatchObject({ name: 0, half: false });
  await page.setViewportSize({ width: 1900, height: 1000 });
  await press(studio, `/api/inbox/cards/${(await only(studio, WORKED)).id}`, { op: 'move', column: 'todo' });
  await expect(page.locator('[data-lane="todo"]').locator('.ib-bcard', { hasText: WORKED }).locator('.ib-bc-who')).toBeVisible();
  await expect(panel(page).locator('[data-card-holder]')).toContainText('Claude Code');
  await expect(panel(page).getByRole('button', { name: 'Give to an agent' })).toHaveCount(0);
  expect(await panel(page).locator('button[data-card-holder]').count()).toBe(0);
});

test('a second message in the thread of a card that waits: every button says why the card stays', async ({ browser }) => {
  test.setTimeout(300_000);
  const TITLE = 'Alpha export';
  const WHY = 'Take back the later messages of this thread first.';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  await ready(studio);
  await live(studio, IMPORT);
  await live(studio, TOTALS);
  const page = await wide(browser, studio);
  await open(page, studio, TITLE);
  await choosing(page, IMPORT);
  await row(page, IMPORT).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  const { sent } = await only(studio, TITLE);
  await press(studio, `/api/inbox/threads/${sent!.thread_id}/message`, { session: IMPORT.session, body: 'And the footer.', idempotency_key: 'later' });
  const line = panel(page).locator('[data-card-error]');
  await panel(page).locator('[data-card-line="take-back"]').click();
  await expect(line).toHaveText(WHY);
  await open(page, studio, TITLE);
  await panel(page).locator('[data-card-ship]').click();
  await expect(page.locator('[role="alert"]', { hasText: WHY })).toHaveText(`“${TITLE}” did not move. ${WHY}`);
  await open(page, studio, TITLE);
  await choosing(page, TOTALS);
  await row(page, TOTALS).click();
  await expect(line).toHaveText(WHY);
  expect(await only(studio, TITLE)).toMatchObject({ column: 'in_progress', sent: { to: { session: IMPORT.session } } });
});

test('a copy left on a computer that went away never hides the card its own agent works on', async ({ browser }) => {
  test.setTimeout(400_000);
  const TITLE = 'Alpha export';
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' }, board('ledger', [TITLE]));
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' });
  await ready(studio, laptop);
  await link(studio, laptop);
  const here = await live(studio, IMPORT);
  const there = await live(laptop, RETRY);
  const { id } = await only(studio, TITLE);
  const lost = await wide(browser, studio);
  await lost.route(`**/api/inbox/cards/${id}/moved`, () => {});
  await open(lost, studio, TITLE);
  await choosing(lost, RETRY, laptop, studio);
  await row(lost, RETRY).click();
  await expect.poll(async () => (await read<{ cards: Card[] }>(laptop, '/api/inbox/cards')).cards.length, { timeout: 30_000 }).toBe(1);
  await lost.context().close();
  windows.length = 0;
  cli(laptop, 'stop');
  cli(studio, 'stop');
  studio.url = cli(studio, '--background');
  const page = await wide(browser, studio);
  await open(page, studio, TITLE);
  await expect(state(page, 'unsent')).toBeVisible({ timeout: 60_000 });
  await choosing(page, IMPORT);
  await row(page, IMPORT).click();
  await expect(state(page, 'waiting')).toBeVisible({ timeout: 30_000 });
  laptop.url = cli(laptop, '--background');
  await expect.poll(async () => (await read<{ cards: Card[] }>(studio, `/api/inbox/m/${laptop.id}/cards`).catch(() => ({ cards: [] }))).cards.length, { timeout: 60_000 }).toBe(1);
  await page.waitForTimeout(3_000);
  for (const c of [studio, laptop]) {
    const one = await only(c, TITLE);
    expect([one.id, one.sent?.to.session]).toEqual([id, IMPORT.session]);
  }
  expect([await holds(studio, TITLE, [here]), await holds(laptop, TITLE, [there])]).toEqual([[1], [0]]);
});

test('a card held by an agent of the other computer says and offers what it does in that computer’s own window', async ({ browser }) => {
  test.setTimeout(600_000);
  const [HELD, STARTED, ENDS] = ['Cap the retries at three', 'Name the slow endpoint', 'Log each refusal'];
  const studio = await computer('Studio', { project: 'ledger', subject: 'Import page', body: 'Done.' });
  const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue', body: 'Done.' }, board('fern-api', [HELD, STARTED, ENDS]));
  await ready(studio, laptop);
  await starting(laptop, true);
  await link(studio, laptop);
  const agent = await live(laptop, RETRY);
  const [far, own] = [await wide(browser, studio), await wide(browser, laptop)];
  /** What the opened card and its small card say of its agent, and every button the opened card has. */
  const look = async (page: Page, title: string) => ({
    says: await panel(page).locator('[data-card-state], [data-card-needs-you]').allInnerTexts(),
    small: await small(page, title).locator('[data-card-state]').allInnerTexts(),
    buttons: await panel(page).getByRole('button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? (one as HTMLElement).innerText)),
    givable: (await panel(page).locator('[data-card-give]').count()) > 0,
  });
  const same = async (title: string, kind: string, givable: boolean) => {
    for (const page of [own, far]) await expect(small(page, title).locator(`[data-card-state="${kind}"]`), kind).toBeVisible({ timeout: 240_000 });
    await expect.poll(async () => (await look(own, title)).givable, { message: `${kind}, its own window`, timeout: 30_000 }).toBe(givable);
    await expect.poll(async () => JSON.stringify(await look(far, title)), { message: `${kind}, the other window`, timeout: 30_000 }).toBe(JSON.stringify(await look(own, title)));
  };

  await open(own, laptop, HELD);
  await choosing(own, RETRY);
  await row(own, RETRY).click();
  await expect(state(own, 'waiting')).toBeVisible({ timeout: 30_000 });
  await open(far, studio, HELD);
  await same(HELD, 'waiting', true);
  const { thread_id } = (await only(laptop, HELD)).sent!;
  expect(await agent.deliver(thread_id)).toBe(200);
  await same(HELD, 'working', true);
  agent.now.busy = true;
  await same(HELD, 'working', false);
  agent.now.busy = false;
  const asks = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
  await asks.send({ project_path: scratchProject(join(laptop.root, 'code'), RETRY.project), reply_to: thread_id, body: 'Three or five?\n\n:::question\nHow many retries?\n- Three\n- Five\n:::', ...{ agent_session: RETRY.session } });
  await asks.close();
  await same(HELD, 'needs', true);

  await open(own, laptop, STARTED);
  await panel(own).locator('[data-card-give]').click();
  await own.locator('[data-compose-start="claude-code"]').first().click();
  const trust = own.locator('[data-give-trust-go]');
  if (await trust.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await trust.dblclick();
  const launched = async () => (await read<{ agents: { agents: { launch?: { id: string; started?: boolean } }[] }[] }>(laptop, '/api/inbox/threads')).agents.flatMap((group) => group.agents).find((one) => one.launch?.started)?.launch;
  await expect.poll(launched, { timeout: 60_000 }).toBeTruthy();
  // Its news stream comes up late: that the agent has the card is said once, before this window hears.
  await far.route((url) => url.pathname.endsWith('/inbox/events'), async (route) => {
    await new Promise((done) => setTimeout(done, 3_000));
    await route.continue();
  });
  await open(far, studio, STARTED);
  await press(laptop, `/api/inbox/launch/${(await launched())!.id}/stop`, {});
  await same(STARTED, 'stopped', true);

  const LEAVES: Session = { session: 'ses-laptop-refusals', host: 'claude-code', project: 'fern-api', label: 'Refusal log' };
  const leaves = await live(laptop, LEAVES);
  await open(own, laptop, ENDS);
  await choosing(own, LEAVES);
  await row(own, LEAVES).click();
  await expect(state(own, 'waiting')).toBeVisible({ timeout: 30_000 });
  expect(await leaves.deliver((await only(laptop, ENDS)).sent!.thread_id)).toBe(200);
  await leaves.stop();
  await open(far, studio, ENDS);
  await same(ENDS, 'ended', true);
});
