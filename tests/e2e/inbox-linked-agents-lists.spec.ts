/**
 * ⌘K's Actions and Decision data's Ask list the agents running on a linked computer and send to them, from either
 * computer, with starting agents on or off. The regression: both read this computer's sessions only.
 * PLANNOTATOR_LINKED_LISTS_SHOTS: also writes a picture of each, 1900 wide.
 */
import { expect, test, type Page } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { binary, computer, link, poll, read, starting, stateOf, stopComputers, type Computer, type Session } from './linked-computers';
import { stopScratchInbox } from './inbox-scratch';

const shots = process.env.PLANNOTATOR_LINKED_LISTS_SHOTS;
const QUESTION = (words: string) => `:::question\n${words}\n\n- [ ] Yes\n- [ ] No\n:::`;
const ON_STUDIO: Session = { session: 'ses-studio-1', host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix' };
const ON_LAPTOP: Session = { session: 'ses-laptop-1', host: 'claude-code', project: 'fern-api', label: 'Retry queue backoff' };

const action = (page: Page, words: string) => page.locator('[data-compose-action="message"]').filter({ hasText: words });

async function palette(page: Page, words: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('.ib-sp-input').fill(words);
}

test('⌘K and Ask reach the agents running on a linked computer, both ways, with starting on or off', async ({ browser }) => {
  test.setTimeout(400_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Which slot wins when two ships claim one', body: QUESTION('Does the first claim keep the slot?') });
    const laptop = await computer('Laptop', { project: 'fern-api', subject: 'Retry after a 409', body: QUESTION('Should a 409 count as a retry?') });
    await link(studio, laptop);
    poll(studio, ON_STUDIO, 20);
    poll(laptop, ON_LAPTOP, 40);
    for (const [c, one] of [[studio, ON_STUDIO], [laptop, ON_LAPTOP]] as const) {
      await expect.poll(async () => JSON.stringify(await read(c, '/api/inbox/sessions')), { timeout: 30_000 }).toContain(one.session);
    }

    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const farReads: string[] = [];
    page.on('request', (request) => void (/\/api\/inbox\/m\/[^/]+\/sessions/.test(request.url()) && farReads.push(request.url())));
    const load = async (c: Computer, hash = '') => {
      await page.goto('about:blank');
      await page.goto(`${new URL(c.url).origin}/${hash}`);
      await page.locator(hash ? '[data-decision-ask]' : '[data-thread-id]').first().waitFor();
    };
    const picture = async (name: string) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await page.mouse.move(5, 995);
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, `${name}.png`) });
    };
    const seen: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    const holds = async (c: Computer, words: string) => JSON.stringify(await read(c, '/api/inbox/threads')).includes(words);

    for (const [from, to, one] of [[studio, laptop, ON_LAPTOP], [laptop, studio, ON_STUDIO]] as const) {
      for (const on of [true, false]) {
        await starting(from, on);
        await starting(to, on);
        const name = `${from.name} to ${to.name}, starting ${on ? 'on' : 'off'}`;
        const pictured = from === studio && on;

        await load(from);
        if (pictured && shots) await page.locator('[data-sidebar="trigger"]:visible').first().click();
        await palette(page, one.project);
        const row = action(page, `${one.project} · ${to.name}`);
        const listed = await row.waitFor({ timeout: 8_000 }).then(() => true, () => false);
        if (pictured) await picture('palette');
        const asked = `Keep the retry key, ${name}?`;
        if (listed) {
          await row.click();
          const dialog = page.locator('dialog[data-compose]');
          await expect(dialog.locator(`[data-compose-to="${one.session}"]`)).toBeVisible();
          await dialog.locator('textarea').first().fill(asked);
          await dialog.getByRole('button', { name: /^Send$/ }).first().click();
          await expect(dialog).toHaveCount(0);
          await expect.poll(() => holds(to, asked), { timeout: 20_000 }).toBe(true);
        }

        await load(from, '#settings/activity');
        const who = page.locator('[data-ask-who]');
        const offered = await who.locator('option', { hasText: `${one.project} · ${to.name}` }).waitFor({ state: 'attached', timeout: 8_000 }).then(() => true, () => false);
        if (offered) await who.selectOption(one.session);
        if (pictured) await picture('ask');
        const why = `Why did we drop the queue, ${name}?`;
        if (offered) {
          await page.getByLabel('Ask about a decision').fill(why);
          await page.locator('[data-ask-go]').click();
          await expect(page.locator('.ib-thread, [data-thread-page], main').getByText(why).first()).toBeVisible();
          await expect.poll(() => holds(to, why), { timeout: 20_000 }).toBe(true);
          expect(await holds(from, why)).toBe(false);
        }
        seen[name] = { listed, offered };
        expected[name] = { listed: true, offered: true };
      }
    }
    expect(seen).toEqual(expected);

    // A computer that is away: neither offers its agents, and it is not read.
    await stopScratchInbox(laptop.dataDir);
    await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
    await load(studio);
    farReads.length = 0;
    await palette(page, 'fern-api');
    await page.waitForTimeout(6_000);
    await expect(action(page, 'Laptop')).toHaveCount(0);
    await load(studio, '#settings/activity');
    await expect(page.locator('[data-ask-go]')).toBeVisible();
    await page.waitForTimeout(6_000);
    await expect(page.locator('[data-ask-who]')).toHaveCount(0);
    expect(farReads).toEqual([]);
  } finally {
    await context.close();
    await stopComputers();
  }
});
