/**
 * The Board's New card lists the agents running on a linked computer and sends to one: the card, its message and its
 * thread are on that computer, once, from either computer, with starting agents on or off. The regression: its To read
 * this computer's sessions only, and no route made a card on another computer.
 * PLANNOTATOR_NEW_CARD_SHOTS: also writes pictures, 1900 wide, and one of a phone.
 */
import { devices, expect, test, type Page } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { binary, computer, link, poll, press, read, starting, stateOf, stopComputers, type Computer, type Session } from './linked-computers';
import { stopScratchInbox } from './inbox-scratch';

const shots = process.env.PLANNOTATOR_NEW_CARD_SHOTS;
const ON_STUDIO: Session = { session: 'ses-studio-1', host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix' };
const ON_LAPTOP: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };
/** In a folder its Inbox has no project for yet. */
const NEW_FOLDER: Session = { session: 'ses-laptop-2', host: 'codex', project: 'tide-tools', label: 'Tide tables import' };

interface Card { id: string; title: string; column: string; threads: string[]; sent?: unknown; machine?: string }
const cards = async (c: Computer) => (await read<{ cards: Card[] }>(c, '/api/inbox/cards')).cards;

const dialog = (page: Page) => page.locator('dialog[data-dialog="new-card"]');
const row = (page: Page, one: Session) => dialog(page).locator(`[data-compose-session="${one.session}"]`);

async function openNewCard(page: Page, c: Computer, title: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`${new URL(c.url).origin}/#board`);
  await page.locator('[data-board-new]').first().click();
  await dialog(page).locator('[data-new-card-title]').fill(title);
  await dialog(page).locator('[data-new-card-mode="send"]').click();
  // It opens by itself when an agent runs here; only linked ones, still on their way, are opened by hand.
  const list = dialog(page).locator('[data-compose-picker]');
  await list.waitFor({ timeout: 3_000 }).catch(() => dialog(page).locator('button[data-compose-to]').click());
  await expect(list).toBeVisible();
}

test('New card reaches an agent running on a linked computer, both ways, with starting on or off', async ({ browser }) => {
  test.setTimeout(400_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Berth scheduler holds two ships in one slot', body: 'Fixed, with a test for each case.' });
    const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry queue backs off twice after a 409', body: 'Fixed, with a test for each case.' });
    for (const c of [studio, laptop]) {
      await press(c, '/api/inbox/settings', { board: { on: true } });
      await press(c, '/api/inbox/board/intro', {});
    }
    await link(studio, laptop);
    poll(studio, ON_STUDIO, 20);
    poll(laptop, ON_LAPTOP, 40);
    poll(laptop, NEW_FOLDER, 50);
    for (const [c, one] of [[studio, ON_STUDIO], [laptop, NEW_FOLDER]] as const) {
      await expect.poll(async () => JSON.stringify(await read(c, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(one.session);
    }

    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const farReads: string[] = [];
    page.on('request', (request) => void (/\/api\/inbox\/m\/[^/]+\/sessions/.test(request.url()) && farReads.push(request.url())));
    const picture = async (name: string, on: Page = page) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await on.waitForTimeout(400);
      await on.screenshot({ path: join(shots, `${name}.png`) });
    };
    const seen: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};

    for (const [from, to, one, on] of [[studio, laptop, ON_LAPTOP, true], [studio, laptop, NEW_FOLDER, false], [laptop, studio, ON_STUDIO, true], [laptop, studio, ON_STUDIO, false]] as const) {
      await starting(from, on);
      await starting(to, on);
      const title = `Cap the retries for ${one.project}, starting ${on ? 'on' : 'off'}`;
      const pictured = one === ON_LAPTOP;
      if (pictured && shots) {
        await page.goto(from.url);
        await page.locator('[data-sidebar="trigger"]:visible').first().click();
      }
      await openNewCard(page, from, title);
      const machine = dialog(page).locator(`[data-compose-switch="${to.id}"]`);
      if (await machine.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await machine.click();
      const listed = await row(page, one).waitFor({ timeout: 5_000 }).then(() => true, () => false);
      const startsNothing = (await dialog(page).locator('[data-compose-start-machine]').count()) === 0;
      if (pictured) await picture('new-card');
      let made: unknown = null;
      if (listed) {
        await row(page, one).click();
        if (pictured) await picture('new-card-picked');
        await dialog(page).locator('button[data-new-card-add]').click();
        await expect(dialog(page)).toHaveCount(0);
        await expect(page.locator('.ib-bcard', { hasText: title })).toHaveCount(1);
        if (pictured) await picture('board-after');
        const [there] = (await cards(to)).filter((c) => c.title === title);
        const message = there ? JSON.stringify(await read(to, `/api/inbox/threads/${there.threads[0]}`)) : '';
        made = {
          there: (await cards(to)).filter((c) => c.title === title).length,
          here: (await cards(from)).filter((c) => c.title === title).length,
          column: there?.column,
          told: message.includes(title) && message.includes(one.session),
        };
      }
      seen[title] = { listed, startsNothing, made };
      expected[title] = { listed: true, startsNothing: true, made: { there: 1, here: 0, column: 'todo', told: true } };
    }
    expect(seen).toEqual(expected);

    if (shots) {
      const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'] as (typeof devices)['Pixel 7'] & { defaultBrowserType?: string };
      const phone = await browser.newContext({ ...pixel, colorScheme: 'dark' });
      const small = await phone.newPage();
      await openNewCard(small, studio, 'Cap the retries');
      await dialog(small).locator(`[data-compose-switch="${laptop.id}"]`).click();
      await expect(row(small, ON_LAPTOP)).toBeVisible();
      await picture('new-card-phone', small);
      await phone.close();
    }

    // A computer that is away: its agents are shown asleep and cannot be picked, and it is not read.
    await stopScratchInbox(laptop.dataDir);
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
    farReads.length = 0;
    await openNewCard(page, studio, 'Cap the retries while Laptop sleeps');
    await expect(row(page, ON_STUDIO)).toBeVisible();
    await dialog(page).locator(`[data-compose-switch="${laptop.id}"]`).click();
    await expect(dialog(page).getByText(/Laptop asleep/)).toBeVisible();
    await page.waitForTimeout(6_000);
    await expect(dialog(page).locator('[data-compose-session]:not([aria-disabled="true"])')).toHaveCount(0);
    expect(farReads).toEqual([]);
  } finally {
    await context.close();
    await stopComputers();
  }
});
