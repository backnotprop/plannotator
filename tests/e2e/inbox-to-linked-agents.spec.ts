/**
 * New message's To lists the agents running on a linked computer whether starting agents is on or off, here or there
 * (docs/agent-guides/inbox-launch.md, "To's machine switch"). The regression: To read linked computers only while
 * starting agents was on here, so with it off nobody running on another computer could be picked, and the sidebar's
 * "New message…" on such an agent was missing.
 *
 * Two compiled Inboxes on loopback, linked both ways through the real CLI pairing, each with live sessions (the
 * bridge's real long-poll) and a stand-in Claude Code that can be started. Studio is the window's computer.
 * PLANNOTATOR_TO_LINKED_SHOTS: also writes a picture of To with starting off here, 1900 wide.
 */
import { expect, test, type Locator, type Page } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { binary, computer, link, poll, read, starting, stateOf, stopComputers, type Session } from './linked-computers';
import { stopScratchInbox } from './inbox-scratch';

const shots = process.env.PLANNOTATOR_TO_LINKED_SHOTS;

const HERE: Session[] = [
  { session: 'ses-studio-1', host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix' },
  { session: 'ses-studio-2', host: 'codex', project: 'harbor', label: 'Tide window tests' },
];
const THERE: Session[] = [
  { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' },
  { session: 'ses-laptop-2', host: 'codex', project: 'fern-api', label: 'Invoice rounding' },
];
const [target] = THERE as [Session];

const dialog = (page: Page) => page.locator('dialog[data-compose]');
/** `from`: `main` with the sidebar just closed, whose own button is still sliding away. */
async function newMessage(page: Page, from: Page | Locator = page): Promise<void> {
  await from.getByRole('button', { name: 'New message', exact: true }).first().click();
  await expect(dialog(page)).toBeVisible();
}
const toButton = (page: Page) => dialog(page).locator('button[data-compose-to]');
const row = (page: Page, one: Session) => dialog(page).locator(`[data-compose-session="${one.session}"]`);

test('To lists agents running on a linked computer with starting agents on or off, here and there', async ({ browser }) => {
  test.setTimeout(400_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Berth scheduler holds two ships in one slot', body: 'Fixed, with a test for each case.' });
    const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue backs off twice after a 409', body: 'Fixed, with a test for each case.' });
    await link(studio, laptop);
    THERE.forEach((one, i) => poll(laptop, one, 40 + i));
    await expect.poll(async () => JSON.stringify(await read(laptop, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(target.session);

    const page = await (await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' })).newPage();
    page.setDefaultTimeout(30_000);
    const farReads: string[] = [];
    page.on('request', (request) => void (/\/api\/inbox\/m\/[^/]+\/sessions/.test(request.url()) && farReads.push(request.url())));
    const sidebar = page.locator('[data-sidebar="trigger"]:visible').first();
    const load = async () => {
      await page.goto(studio.url);
      await page.locator('[data-thread-id]').first().waitFor();
    };

    // Nobody runs here, and the linked computer is slow to answer: To keeps looking, and never says nobody runs.
    await starting(studio, false);
    await starting(laptop, false);
    const slow = async (route: import('@playwright/test').Route) => {
      await new Promise((done) => setTimeout(done, 2_000));
      await route.continue();
    };
    await page.route(/\/api\/inbox\/m\/[^/]+\/sessions/, slow);
    await load();
    await page.evaluate(() => {
      const seen = ((window as unknown as { __none: boolean[] }).__none = []) as boolean[];
      new MutationObserver(() => document.querySelector('[data-compose-to="none"]') && seen.push(true)).observe(document.body, { childList: true, subtree: true });
    });
    await newMessage(page);
    const nobody = await toButton(page).and(page.locator(':not([data-loading])')).waitFor({ timeout: 8_000 }).then(() => false, () => true);
    const saidNobody = nobody || (await page.evaluate(() => (window as unknown as { __none: boolean[] }).__none.length > 0));

    HERE.forEach((one, i) => poll(studio, one, 20 + i));
    await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(HERE[1]!.session);

    // Each combination: who To lists, and what can start where. The far answer (slow) moves nothing in the open list.
    const seen: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    for (const [here, there] of [[true, true], [true, false], [false, true], [false, false]] as const) {
      const name = `starting ${here ? 'on' : 'off'} here, ${there ? 'on' : 'off'} there`;
      await starting(studio, here);
      await starting(laptop, there);
      await load();
      const picture = !!shots && !here && !there;
      if (picture) await sidebar.click();
      await newMessage(page, picture ? page.locator('main') : page);
      await expect(toButton(page)).not.toHaveAttribute('data-loading', '');
      await toButton(page).click();
      await expect(row(page, HERE[0]!)).toBeVisible();
      const tops = await row(page, HERE[0]!).evaluate(async (el) => {
        const out = new Set<number>();
        for (const until = performance.now() + 3_500; performance.now() < until; ) {
          out.add(Math.round(el.getBoundingClientRect().top));
          await new Promise(requestAnimationFrame);
        }
        return out.size;
      });
      const startsHere = (await dialog(page).locator('[data-compose-start-machine="here"]').count()) > 0;
      const laptopButton = dialog(page).locator(`[data-compose-switch="${laptop.id}"]`);
      if (await laptopButton.count()) await laptopButton.click();
      const listed = await Promise.all(THERE.map((one) => row(page, one).isVisible()));
      if (picture) {
        mkdirSync(shots!, { recursive: true });
        await page.mouse.move(5, 995);
        await page.screenshot({ path: join(shots!, 'to-list.png') });
      }
      seen[name] = { listed, startsHere, startsThere: (await dialog(page).locator(`[data-compose-start-machine="${laptop.id}"]`).count()) > 0, listHeldStill: tops === 1 };
      expected[name] = { listed: [true, true], startsHere: here, startsThere: there, listHeldStill: true };
    }
    expect({ saidNobody, ...seen }).toEqual({ saidNobody: false, ...expected });
    await page.unroute(/\/api\/inbox\/m\/[^/]+\/sessions/, slow);

    // Off on both: a message picked there arrives there.
    await row(page, target).click();
    await dialog(page).locator('textarea').first().fill('Please keep the idempotency key on every retry.');
    await dialog(page).getByRole('button', { name: /^Send$/ }).first().click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(async () => JSON.stringify(await read(laptop, '/api/inbox/threads')), { timeout: 20_000 }).toContain('Please keep the idempotency key');

    if (shots) await sidebar.click();
    // The sidebar's agent there has New message… too, and it opens with that agent in To.
    const agentRow = page.locator('[data-agents-section]').getByText(target.label, { exact: true }).first();
    await agentRow.click({ button: 'right' });
    await page.locator('[data-agent-action="message"]').click();
    await expect(dialog(page).locator(`[data-compose-to="${target.session}"]`)).toBeVisible();

    // A computer that is away is not read.
    await stopScratchInbox(laptop.dataDir);
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
    await load();
    farReads.length = 0;
    await newMessage(page);
    await toButton(page).click();
    await expect(row(page, HERE[0]!)).toBeVisible();
    await page.waitForTimeout(6_000);
    expect(farReads).toEqual([]);
    await page.context().close();
  } finally {
    await stopComputers();
  }
});
