/** A page that goes while a comment is written or being saved: the phone ends the tab, a reload or a close before the answer (see inbox-file-comment-kept.spec.ts). */
import { expect, test, type Page } from './inbox-test';
import { join } from 'node:path';
import { inboxEntryOf, mustSignalInbox } from '../helpers/inbox-process';
import { keptCommentSetup, type Name, NAMES, laptop, studio, claude, project, type Sent, thread, pane, popover, box, open, drawn, openBox, write, close, copies, tab } from './file-comment-kept';
import { press, read, stateOf } from './linked-computers';

keptCommentSetup();

test('a hidden tab the phone ends keeps a half-written comment; one sent or emptied after it was shown again stays gone', async ({ browser }) => {
  const at = await thread(browser, laptop, { attachments: NAMES });
  const { page, url } = at;
  const shown = async (name: Name): Promise<Page> => {
    const here = await page.context().newPage();
    // The phone ends the tab with no `pagehide`: the page never hears of it.
    await here.addInitScript(() => window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), true));
    await here.goto(url(name));
    await drawn(here, name);
    await write(here, name, 'Half a thought about');
    await tab(here, 'hidden');
    await expect(box(here, name), `${name}: the box stays`).toHaveValue('Half a thought about');
    return here;
  };
  /** The tab ended, and opened again with what it had in its own storage. */
  const ended = async (name: Name, from: Page): Promise<Page> => {
    const kept = await from.evaluate(() => Object.entries(sessionStorage));
    await from.close();
    const next = await page.context().newPage();
    await next.addInitScript((entries) => {
      if (sessionStorage.getItem('put-back')) return;
      sessionStorage.setItem('put-back', '1');
      for (const [key, value] of entries) sessionStorage.setItem(key, value);
    }, kept);
    await next.goto(url(name));
    await drawn(next, name);
    return next;
  };
  for (const name of NAMES) {
    const back = await ended(name, await shown(name));
    await expect(box(back, name), `${name}: after the tab was ended`).toHaveValue('Half a thought about');
    await box(back, name).fill('');
    await back.close();

    const here = await shown(name);
    await tab(here, 'visible');
    if (name === 'SCOPE.md') await box(here, name).fill('');
    else await box(here, name).press('ControlOrMeta+Enter');
    if (name === 'shot.png' || name === 'SCOPE.md') await expect(box(here, name)).toHaveValue('');
    else await expect(box(here, name)).toHaveCount(0);
    await here.waitForTimeout(500);
    await tab(here, 'hidden');
    const gone = await ended(name, here);
    await gone.waitForTimeout(1_000);
    if (name === 'shot.png') await expect(box(gone, name)).toHaveValue('');
    else await expect(box(gone, name), `${name}: gone for good`).toHaveCount(0);
    await gone.close();
  }
  await page.context().close();
});

test('a phone: a verdict held back says so above the bar, and nothing in the bar moves', async ({ browser }) => {
  const shots = process.env.PLANNOTATOR_FILE_COMMENT_SHOTS;
  for (const [width, size] of [[390, '14'], [320, '14'], [390, '15'], [320, '15']] as const) {
    const sent = (await claude.send({ project_path: project, subject: 'The checkout', body: 'Please look.', approval: 'shot.png' })) as unknown as Sent;
    const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.route((to) => to.pathname.endsWith('/annotations'), (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, json: { error: 'No.' } }) : route.continue()));
    await page.goto(`${laptop.url.split('#')[0]}#thread=${sent.thread_id}&file=${sent.attachments[0]!.id}&view=full`);
    const field = pane(page).getByRole('textbox', { name: /^Comment on / }).first();
    await field.waitFor({ timeout: 30_000 });
    await page.evaluate((px) => document.documentElement.style.setProperty('--inbox-text-size', px), size);
    await field.fill('Move the button first.');
    await pane(page).locator('[data-image-comment-save]').first().tap();
    await expect(page.locator('[data-approval-primary]')).toHaveText('Send feedback');
    await page.waitForTimeout(400);
    const places = () => page.locator('[data-full-view-bar] button').evaluateAll((all) => all.map((one) => { const r = one.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round); }));
    const before = await places();
    await page.locator('[data-approval-primary]').click();
    const line = page.locator('[data-approval-error]');
    await expect(line).toHaveText(/^The comment on “\S+” was not saved\.$/);
    expect.soft(await page.locator('.ib-fvchip').isVisible(), `${width} ${size}: the file's name is not over the line`).toBe(false);
    await expect(page.locator('[data-approval-primary]')).toBeEnabled();
    if (shots) await page.screenshot({ path: join(shots, `phone-${width}-${size}-${test.info().project.name}.png`) });
    const [at, bar] = [(await line.boundingBox())!, (await page.locator('[data-full-view-bar]').boundingBox())!];
    console.log(`PHONE ${width} ${size} line=${JSON.stringify(at)} bar=${JSON.stringify(bar)}`);
    expect.soft(await places(), `${width} ${size}: the bar's buttons`).toEqual(before);
    expect.soft(at.x, `${width} ${size}: the line's left`).toBeGreaterThanOrEqual(0);
    expect.soft(at.x + at.width, `${width} ${size}: the line's right`).toBeLessThanOrEqual(width);
    expect.soft(at.y + at.height, `${width} ${size}: above the bar`).toBeLessThanOrEqual(bar.y);
    await context.close();
  }
});

const landed = async (sent: Sent) =>
  ((await read<{ annotations?: { annotation: { text?: string }; removed_at: string | null }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`)).annotations ?? []).filter((one) => !one.removed_at).map((one) => one.annotation.text);
/** The page goes; answers the one the person has next, on `next`. */
const leave = async (page: Page, how: 'reload' | 'close', next: string): Promise<Page> => {
  if (how === 'reload') {
    await page.reload();
    return page;
  }
  const { origin } = new URL(page.url());
  const context = page.context();
  await page.goto('about:blank');
  await page.close();
  const other = await context.newPage();
  await other.goto(next || origin);
  return other;
};
const ON = ['worker.ts', 'SCOPE.md', 'checkout.html'] as const;

for (const where of ['its own computer', 'a linked computer'] as const) {
  for (const how of ['reload', 'close'] as const) {
    test(`${where}, ${how}: a comment whose page goes before its save is answered arrives, once`, async ({ browser }) => {
      const on = where === 'its own computer' ? laptop : studio;
      for (const name of ON) for (const reached of [false, true]) {
        const say = `${name}, ${reached ? 'saved, not answered' : 'never left the browser'}`;
        const at = await thread(browser, on, { attachments: [name] });
        let going = 0;
        let hold = true;
        await at.page.route(/\/annotations(\?|$)/, async (route) => {
          if (route.request().method() !== 'POST' || !hold) return route.fallback();
          if (reached) await route.fetch();
          going += 1;
        });
        await open(at, name);
        await write(at.page, name, 'Solo');
        await box(at.page, name).press('ControlOrMeta+Enter');
        await expect.poll(() => going, say).toBe(1);
        hold = false;
        const page = await leave(at.page, how, on.url.split('#')[0]!);
        await expect.poll(() => landed(at.sent), { message: say, timeout: 20_000 }).toEqual(['Solo']);
        await expect.poll(() => copies(page, 'Solo'), { message: say, timeout: 20_000 }).toBe(0);
        await open({ page, url: at.url }, name);
        await page.waitForTimeout(1_000);
        await expect(popover(page), say).toHaveCount(0);
        await expect(page.getByText('Not saved'), say).toHaveCount(0);
        expect(await landed(at.sent), say).toEqual(['Solo']);
        await page.context().close();
      }
    });
  }
}

for (const how of ['reload', 'close'] as const) {
  test(`a linked computer away, ${how}: once the comment arrived its words are not in the box again`, async ({ browser }) => {
    for (const name of ['worker.ts', 'checkout.html'] as const) {
      const signal = (what: NodeJS.Signals) => mustSignalInbox(inboxEntryOf(laptop.dataDir), laptop.root, what);
      const at = await thread(browser, studio, { attachments: [name] });
      await open(at, name);
      await signal('SIGSTOP');
      let page = at.page;
      try {
        await expect.poll(() => stateOf(studio, laptop), { timeout: 60_000 }).toBe('offline');
        await write(page, name, 'Solo');
        await box(page, name).press('ControlOrMeta+Enter');
        await expect(page.getByText(/Waiting for Laptop/).first(), name).toBeVisible({ timeout: 20_000 });
        page = await leave(page, how, studio.url.split('#')[0]!);
        await page.waitForTimeout(1_500);
      } finally {
        await signal('SIGCONT');
      }
      await expect.poll(() => landed(at.sent), { message: name, timeout: 60_000 }).toEqual(['Solo']);
      await open({ page, url: at.url }, name);
      await expect(page.getByText('Solo').first(), name).toBeAttached();
      if (name === 'checkout.html') {
        const pen = pane(page).locator('[data-html-annotate-toggle]');
        if ((await pen.getAttribute('aria-pressed')) !== 'true') await pen.click();
        // The comment's own mark lies over the button.
        await pane(page).frameLocator('iframe').first().locator('#pay').evaluate((el) => {
          for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }));
        });
      } else await openBox(page, name);
      await expect(popover(page), name).toHaveValue('');
      expect(await copies(page, 'Solo'), name).toBe(0);
      await page.context().close();
    }
  });
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: an edit cut off by its page going arrives, and never over newer words`, async ({ browser }) => {
    const on = where === 'its own computer' ? laptop : studio;
    const since = ['nothing', 'changed', 'removed', 'sent'] as const;
    for (const reached of [false, true]) for (const then of reached ? (['changed'] as const) : since) {
      const say = `${reached ? 'saved, not answered' : 'never left the browser'}, then ${then}`;
      const at = await thread(browser, on, { attachments: ['worker.ts'] });
      await open(at, 'worker.ts');
      await write(at.page, 'worker.ts', 'First');
      await box(at.page, 'worker.ts').press('ControlOrMeta+Enter');
      await expect.poll(() => landed(at.sent), say).toEqual(['First']);
      await close(at.page, 'worker.ts');
      const list = async (page: Page) => {
        await page.locator('[data-comments-link]:visible').first().click();
        return page.locator('[data-annotation-row]').first();
      };
      let going = 0;
      await at.page.route(/\/annotations(\?|$)/, async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        if (reached) await route.fetch();
        going += 1;
      });
      const row = await list(at.page);
      await row.getByRole('button', { name: 'Edit' }).click();
      await at.page.getByRole('textbox', { name: 'Edit the comment' }).fill('Mine');
      await row.getByRole('button', { name: 'Save' }).click();
      await expect.poll(() => going, say).toBeGreaterThan(0);
      const context = at.page.context();
      await at.page.goto('about:blank');
      await at.page.close();
      const all = async () => (await read<{ annotations: { id: string; version: string; annotation: { text: string } }[] }>(laptop, `/api/inbox/threads/${at.sent.thread_id}/attachments`)).annotations;
      const [was] = await all();
      if (then === 'changed') await press(laptop, '/api/inbox/annotations', { attachment_id: at.sent.attachments[0]!.id, version: was!.version, annotation: { ...was!.annotation, text: 'Theirs' } });
      if (then === 'removed') await press(laptop, `/api/inbox/annotations/${was!.id}/remove`, {});
      if (then === 'sent') await press(laptop, `/api/inbox/messages/${at.sent.message_id}/reply`, { idempotency_key: `r-${was!.id}`, words: 'Notes.', feedback: 'Notes.', annotation_ids: [was!.id] });
      const next = await context.newPage();
      await next.goto(`${on.url.split('#')[0]}#thread=${at.sent.thread_id}`);
      const there = { nothing: ['Mine'], changed: ['Theirs'], removed: [], sent: [] }[then];
      if (then === 'nothing') await expect.poll(() => landed(at.sent), { message: say, timeout: 20_000 }).toEqual(there);
      else if (reached && on === studio) {
        // The outbox has the receipt of the edit: it was saved, and changed after.
        await expect(await list(next), say).toContainText('Theirs', { timeout: 20_000 });
        await next.waitForTimeout(3_000);
        await expect(next.getByText('Not saved'), say).toHaveCount(0);
      } else {
        const kept = await list(next);
        await expect(kept, say).toContainText('Mine', { timeout: 20_000 });
        await expect(kept, say).toContainText(then === 'changed' ? 'Not saved' : 'Already sent');
      }
      await next.waitForTimeout(3_000);
      expect(await landed(at.sent), say).toEqual(there);
      await context.close();
    }
  });
}
