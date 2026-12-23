/**
 * The top of an open message on a phone, in iPhone WebKit against the compiled binary: the name, ⋯ and the time never
 * lie over each other or over the words under them, at 320 to 430 px and with text twice its size; opening a message moves neither its
 * mark nor its time; ⋯ takes a 44 px tap and fills nothing; Reply to one message is ⋯'s first item, on the person's own message too. HEAD_SHOTS=<dir> also writes pictures.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { devices, expect, test } from './inbox-test';
import { removeInboxScratch } from './inbox-scratch';
import { openEveryMessage } from './open-every-message';
import { sideways } from './sideways';
import { widthWorld, type WidthWorld } from './thread-width-world';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const shots = process.env.HEAD_SHOTS ? resolve(process.env.HEAD_SHOTS) : null;
if (shots) mkdirSync(shots, { recursive: true });
/** HEAD_SHOTS_ONLY: pictures of a build that is not expected to pass. */
const onlyShots = !!process.env.HEAD_SHOTS_ONLY;

const PLAIN = { owner: 'Checkout retries', branch: 'Receipts and refunds', docs: 'Integration guide', gone: 'Release notes' };
const HARD = { owner: 'fix/retry-webhook-deliveries-when-the-ledger-write-times-out', branch: 'A', docs: 'תזכורות תשלום וקבלות ללקוחות שלא שילמו בזמן', gone: 'Release notes' };

/** A thread between the agents of `names`, every kind of head in it. */
async function thread(world: WidthWorld, names: typeof PLAIN) {
  const first = await world.send('owner', { subject: 'Receipts go out twice', body: 'A retried payment sends its receipt again. The fix keeps one receipt per payment.' });
  const said = await world.post(`/api/inbox/messages/${first.message_id}/reply`, {
    idempotency_key: `head-${first.message_id}`, words: 'Good. Does this change what the guide says about retries?',
    tags: (['branch', 'docs', 'gone'] as const).map((who) => ({ session: `ses-${who}`, label: names[who] })),
  });
  const file = join(world.project, 'receipts.md');
  writeFileSync(file, '# Receipts\n\nOne for each payment.\n');
  const a = await world.send('branch', { reply_to: said.reply.id, body: 'Refunds are not touched by this.', attachments: [file] });
  const last = await world.send('docs', { reply_to: a.message_id, body: 'The guide needs one new line.' });
  return { id: first.thread_id, first: first.message_id, own: said.reply.id as string, last: last.message_id };
}

async function phone(browser: Browser, width: number, colorScheme: 'light' | 'dark' = 'dark') {
  const { userAgent, isMobile, hasTouch } = devices['iPhone 15'];
  const context = await browser.newContext({ userAgent, deviceScaleFactor: 3, isMobile, hasTouch, viewport: { width, height: 760 }, reducedMotion: 'reduce', colorScheme });
  const page = await context.newPage();
  // Over a year on, so a time is at its longest ("Dec 1, 2026, 10:00 AM").
  await page.clock.setFixedTime(Date.now() + 400 * 86_400_000);
  return page;
}

/** What is wrong in the open heads: drawn parts that touch, a name with no room, a short or covered ⋯. */
const faults = (page: Page) => page.evaluate(() => {
  const out: string[] = [];
  const heads = [...document.querySelectorAll<HTMLElement>('section.ib-pane .ib-fline.ib-is-open')];
  if (heads.length < 4) out.push(`${heads.length} open heads`);
  for (const head of heads) {
    head.scrollIntoView({ block: 'center' });
    const parts = ['.ib-mk', '.ib-fl-nm', '.ib-mmore svg', '[data-full-when]', '.ib-fl-in:not([data-quiet])', '.ib-fl-to:not([data-quiet])', '.ib-hcount'].flatMap((s) => {
      const el = head.querySelector(s);
      const r = el?.getBoundingClientRect();
      return r && r.width > 1 ? [{ s, r }] : [];
    });
    const row = head.getBoundingClientRect();
    const said = head.querySelector('.ib-fl-nm')!.textContent;
    parts.forEach(({ s, r }, i) => {
      if (r.left < row.left - 0.5 || r.right > row.right + 0.5 || r.bottom > row.bottom + 0.5) out.push(`${said}: ${s} leaves its head`);
      for (const b of parts.slice(i + 1)) {
        const x = Math.min(r.right, b.r.right) - Math.max(r.left, b.r.left);
        const y = Math.min(r.bottom, b.r.bottom) - Math.max(r.top, b.r.top);
        // The name, ⋯ and the time keep 8 px between them on a line.
        const apart = [s, b.s].every((p) => ['.ib-fl-nm', '.ib-mmore svg', '[data-full-when]'].includes(p)) ? -7.5 : 0.5;
        if (x > apart && y > 0.5) out.push(`${said}: ${s} on ${b.s}`);
      }
    });
    const name = head.querySelector('.ib-fl-nm')!.getBoundingClientRect();
    if (name.width < 60) out.push(`${said}: the name has ${name.width} px`);
    const more = head.querySelector<HTMLElement>('.ib-mmore');
    if (!more) continue;
    const r = more.getBoundingClientRect();
    const hits = (x: number, y: number) => more.contains(document.elementFromPoint(x, y));
    const tall = Array.from({ length: 90 }, (_, i) => i - 45).filter((y) => hits(r.left + r.width / 2, r.top + r.height / 2 + y)).length;
    const wide = Array.from({ length: 90 }, (_, i) => i - 45).filter((x) => hits(r.left + r.width / 2 + x, r.top + r.height / 2)).length;
    if (tall < 43 || wide < 43) out.push(`${said}: ⋯ takes a ${wide} x ${tall} tap`);
  }
  return out;
});

const open = async (page: Page, world: WidthWorld, id: string, last: string) => {
  await page.goto(`${world.url}#thread=${id}`);
  await expect(page.locator(`[data-message-article="${last}"]`)).toBeVisible({ timeout: 30_000 });
};
const pane = (page: Page) => page.locator('section.ib-pane');
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

test('a plain thread: Reply is the first item of ⋯, on an older message and on the person’s own', async ({ browser }) => {
  const world = await widthWorld(binary, { agents: PLAIN });
  try {
    const at = await thread(world, PLAIN);
    const page = await phone(browser, 390);
    await open(page, world, at.id, at.last);
    await openEveryMessage(pane(page));
    await pane(page).locator('.ib-pbody').evaluate((el) => el.scrollTo(0, 0));
    await shot(page, 'plain-390-dark');
    if (!onlyShots) {
      expect(await faults(page)).toEqual([]);
      for (const id of [at.first, at.own]) {
        const article = page.locator(`[data-message-article="${id}"]`);
        await expect(article.locator('[data-message-reply]')).toHaveCount(0);
        await article.locator('[data-message-more]').tap();
        const menu = page.locator(`[data-message-menu="${id}"]`);
        await expect(menu.locator('.ib-pmi').first()).toHaveText('Reply');
        await expect(article.locator('[data-message-more]')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        if (id === at.first) await shot(page, 'menu-390-dark');
        await menu.locator('[data-reply-item]').tap();
        await expect(page.locator(`.ib-rbox [data-reply-quote="${id}"]`)).toBeVisible();
        await expect(page.locator('.ib-rbox textarea').first()).toBeFocused();
        if (id === at.first) await shot(page, 'replying-390-dark');
      }
    }
    await page.context().close();
  } finally {
    await world.stop();
    await removeInboxScratch();
  }
});

test('hard names, narrow and wide phones, text twice its size: nothing in a head touches', async ({ browser }) => {
  test.skip(onlyShots, 'pictures of the plain thread only');
  const world = await widthWorld(binary, { agents: HARD });
  try {
    const at = await thread(world, HARD);
    for (const [width, text, scheme] of [[390, 14, 'dark'], [390, 14, 'light'], [320, 14, 'dark'], [430, 14, 'dark'], [390, 28, 'dark'], [320, 28, 'dark']] as const) {
      const page = await phone(browser, width, scheme);
      await open(page, world, at.id, at.last);
      await openEveryMessage(pane(page));
      if (text !== 14) await page.evaluate((size) => document.documentElement.style.setProperty('--inbox-text-size', String(size)), text);
      const name = `hard-${width}-${text === 14 ? '' : 'text200-'}${scheme}`;
      expect.soft(await faults(page), name).toEqual([]);
      expect.soft(await sideways(page), name).toEqual({ wide: [], slid: 0, page: 0 });
      // One folded, among the open ones.
      await page.locator(`[data-message-article="${at.first}"] .ib-fl-hit`).tap({ position: { x: 12, y: 20 } });
      await expect(page.locator(`[data-message-article="${at.first}"][data-folded]`)).toBeVisible();
      await pane(page).locator('.ib-pbody').evaluate((el) => el.scrollTo(0, 0));
      await shot(page, name);
      const first = page.locator(`[data-message-article="${at.first}"]`);
      const lines = () => first.evaluate((el) => ['.ib-mk', '[data-full-when], button > .ib-fl-tm'].map((s) => { const r = el.querySelector(s)!.getBoundingClientRect(); return Math.round(r.top + r.height / 2 - el.getBoundingClientRect().top); }));
      const folded = await lines();
      await first.locator('[data-fold-head]').tap();
      await expect(first.locator('[data-open-head]')).toBeVisible();
      // At the window's own sizes the name and the time are one line, where the folded row's is.
      if (text === 14) expect.soft(await lines(), `${name}: opening moved the mark or the time`).toEqual(folded);
      await shot(page, `${name}-open`);
      await page.context().close();
    }
  } finally {
    await world.stop();
    await removeInboxScratch();
  }
});
