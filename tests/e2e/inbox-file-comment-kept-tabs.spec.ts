/** Words half-written on one thing in several tabs: none lost, and none back once sent or thrown away (see inbox-file-comment-kept.spec.ts). */
import { expect, test, type Page } from './inbox-test';
import { keptCommentSetup, type Name, NAMES, laptop, studio, thread, box, open, drawn, write, close, copies, tab, lateWords } from './file-comment-kept';
import { read } from './linked-computers';

keptCommentSetup();

const TYPES = ['checkout.html', 'worker.ts', 'SCOPE.md'] as const;
/** The tab closed with its box open, and its words taken over by `to`. */
const closeWith = async (from: Page, to: Page, words: string) => {
  await from.goto('about:blank');
  await from.close();
  await expect.poll(async () => (await to.evaluate(() => void window.dispatchEvent(new Event('focus'))), copies(to, words, true)), { timeout: 20_000 }).toBe(0);
};

for (const where of ['its own computer', 'a linked computer'] as const) {
  for (const name of TYPES) {
    test(`${where}, ${name}: a closed tab's words sent or thrown away in another are not back, in any tab`, async ({ browser, browserName }) => {
      test.setTimeout(150_000);
      const on = where === 'its own computer' ? laptop : studio;
      for (const end of ['thrown away', 'sent', 'changed, then sent'] as const) {
        const at = await thread(browser, on, { attachments: [name] });
        const { page, url } = at;
        await open(at, name);
        const other = await page.context().newPage();
        await other.goto(url(name));
        await drawn(other, name);
        await write(other, name, 'Move this');
        await closeWith(other, page, 'Move this');
        if (browserName === 'webkit') {
          // It stores a closing tab's words once, with the file: they are here as the file opens.
          await page.reload();
          await drawn(page, name);
        }
        await expect(box(page, name), end).toHaveValue('Move this');
        // A third tab looks for closed tabs' copies too.
        const third = await page.context().newPage();
        await third.goto(on.url.split('#')[0]!);
        await third.waitForTimeout(3_000);
        if (end === 'thrown away') {
          await box(page, name).fill('');
          await box(page, name).press('Escape');
        } else {
          if (end === 'changed, then sent') await box(page, name).fill('Move that');
          await box(page, name).press('ControlOrMeta+Enter');
        }
        await expect(box(page, name), end).toHaveCount(0);
        await page.reload();
        await drawn(page, name);
        await page.waitForTimeout(1_500);
        await expect(box(page, name), end).toHaveCount(0);
        await third.goto(url(name));
        await drawn(third, name);
        await third.waitForTimeout(1_500);
        await expect(box(third, name), `${end}, third tab`).toHaveCount(0);
        await page.context().close();
      }
    });
  }
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  for (const name of [...TYPES, 'flow.mmd'] as const) {
    test(`${where}, ${name}: words begun on one thing in two tabs are both in its box after one is closed and the other reloaded, and gone once cleared or sent`, async ({ browser }) => {
      const at = await thread(browser, where === 'its own computer' ? laptop : studio, { attachments: [name] });
      const { page, url, sent } = at;
      await open(at, name);
      for (const end of ['cleared', 'sent'] as const) {
        const other = await page.context().newPage();
        await other.goto(url(name));
        await drawn(other, name);
        await write(page, name, 'First tab');
        await write(other, name, 'Second tab');
        await other.goto('about:blank');
        await other.close();
        await box(page, name).fill('First tab more');
        await page.reload();
        await drawn(page, name);
        await expect(box(page, name)).toHaveValue(/First tab more/);
        await expect(box(page, name)).toHaveValue(/Second tab/);
        if (end === 'cleared') {
          await box(page, name).fill('');
          await box(page, name).press('Escape');
        } else await box(page, name).press('ControlOrMeta+Enter');
        await expect(box(page, name)).toHaveCount(0);
        await page.waitForTimeout(1_500);
        await page.reload();
        await drawn(page, name);
        await page.waitForTimeout(1_500);
        await expect(box(page, name), end).toHaveCount(0);
      }
      const saved = (await read<{ annotations?: { annotation: { text?: string } }[] }>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`)).annotations ?? [];
      expect(saved).toHaveLength(1);
      expect(saved[0]!.annotation.text).toContain('First tab more');
      expect(saved[0]!.annotation.text).toContain('Second tab');
      await page.context().close();
    });
  }
}

for (const name of TYPES) {
  test(`${name}: a tab the phone ends keeps its words beside a closed tab's on the same thing`, async ({ browser }) => {
    const at = await thread(browser, laptop, { attachments: [name] });
    const { page, url } = at;
    const mine = await page.context().newPage();
    await mine.addInitScript(() => window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), true));
    await mine.goto(url(name));
    await drawn(mine, name);
    await open(at, name);
    await write(page, name, 'theirs');
    await box(page, name).press('Escape');
    await write(mine, name, 'mine');
    await page.goto('about:blank');
    await tab(mine, 'hidden');
    await page.waitForTimeout(500);
    await mine.close();
    await page.waitForTimeout(1_000);
    await page.goto(url(name));
    await drawn(page, name);
    await expect(box(page, name)).toHaveValue(/theirs/);
    await expect(box(page, name)).toHaveValue(/mine/);
    await page.context().close();
  });
}

for (const name of TYPES) {
  test(`${name}: words added in a tab that slept, after another sent what it had, are kept`, async ({ browser }) => {
    const at = await thread(browser, laptop, { attachments: [name] });
    const { page, url } = at;
    // As a phone on plain http: no Web Locks, and a sleeping tab's heartbeat stops.
    await page.context().addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
    await page.addInitScript(() => {
      const every = window.setInterval.bind(window);
      window.setInterval = ((run: TimerHandler, ms?: number) => (ms === 5_000 ? 0 : every(run, ms))) as typeof window.setInterval;
    });
    await open(at, name);
    await write(page, name, 'Asleep');
    await tab(page, 'hidden');
    await page.waitForTimeout(500);
    await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('kept-alive:')).forEach((key) => localStorage.setItem(key, '1')));
    const other = await page.context().newPage();
    await other.goto(laptop.url.split('#')[0]!);
    await other.waitForTimeout(3_000);
    await other.goto(url(name));
    await drawn(other, name);
    await expect(box(other, name)).toHaveValue('Asleep');
    await box(other, name).press('ControlOrMeta+Enter');
    await expect(box(other, name)).toHaveCount(0);
    await tab(page, 'visible');
    await box(page, name).fill('Asleep, and more');
    await page.reload();
    await drawn(page, name);
    await expect(box(page, name)).toHaveValue(/Asleep, and more/);
    await page.context().close();
  });
}

const shown = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event('focus')));

for (const name of TYPES) {
  test(`${name}: a tab that reloads slowly keeps its words, though another open tab looks for closed tabs' meanwhile`, async ({ browser }) => {
    const at = await thread(browser, laptop, { attachments: [name] });
    const { page, url } = at;
    await open(at, name);
    const other = await page.context().newPage();
    await other.goto(url(name));
    await drawn(other, name);
    await write(page, name, 'Half a thought about');
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    await page.route(/\/assets\/index-[^/]*\.js/, async (route) => (await held, route.continue()));
    const reloaded = page.reload({ waitUntil: 'commit' });
    await expect.poll(() => copies(other, 'Half a thought about')).toBeGreaterThan(0);
    await shown(other);
    await other.waitForTimeout(1_500);
    answer();
    await reloaded;
    await drawn(page, name);
    await expect(box(page, name)).toHaveValue('Half a thought about');
    await expect(box(other, name)).toHaveCount(0);
    await page.context().close();
  });
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  for (const name of NAMES) {
    test(`${where}, ${name}: a closed tab's words that come once the file is open show in it, the reply still typed in; sent, they are not back`, async ({ browser }) => {
      const { page, url } = await thread(browser, where === 'its own computer' ? laptop : studio, { attachments: [name] });
      const reply = (at: Page) => at.getByRole('textbox', { name: /^Reply/ }).first();
      const next = await lateWords(page, url(name), name, async (at) => {
        await at.locator('section.ib-pane [data-reply-button]').click();
        await expect(reply(at)).toBeFocused();
        await at.keyboard.type('My re');
      });
      const places = () => next.evaluate(() => [...document.querySelectorAll('*')].flatMap((one) => (one.scrollTop > 0 && !(one instanceof HTMLTextAreaElement) ? [`${one.className} ${one.scrollTop}`] : [])));
      const before = await places();
      await shown(next);
      await expect(box(next, name)).toHaveValue('Half a thought about');
      await next.keyboard.type('ply');
      await expect(reply(next)).toHaveValue('My reply');
      await expect(box(next, name)).toHaveValue('Half a thought about');
      expect(await places()).toEqual(before);
      await close(next, name);
      await open({ page: next, url }, name);
      await expect(box(next, name)).toHaveValue('Half a thought about');
      await box(next, name).press('ControlOrMeta+Enter');
      if (name === 'shot.png') await expect(box(next, name)).toHaveValue('');
      else await expect(box(next, name)).toHaveCount(0);
      await close(next, name);
      await open({ page: next, url }, name);
      await next.waitForTimeout(1_500);
      if (name === 'shot.png') await expect(box(next, name)).toHaveValue('');
      else await expect(box(next, name)).toHaveCount(0);
      await page.context().close();
    });
  }
}

for (const name of [...TYPES, 'flow.mmd'] as const) {
  test(`${name}: words typed here stay as they are when a closed tab's come, and both are there once the file is closed and opened again`, async ({ browser }) => {
    const { page, url } = await thread(browser, laptop, { attachments: [name] });
    const next = await lateWords(page, url(name), name, (at) => write(at, name, 'Mine'));
    await shown(next);
    await next.waitForTimeout(1_500);
    await expect(box(next, name)).toHaveValue('Mine');
    await close(next, name);
    // The lock request the close makes.
    await next.waitForTimeout(500);
    await open({ page: next, url }, name);
    await expect(box(next, name)).toHaveValue(/Mine/);
    await expect(box(next, name)).toHaveValue(/Half a thought about/);
    await page.context().close();
  });
}

for (const name of NAMES) {
  test(`${name}: a closed tab's words are in the open file when its lock is freed only seconds later, with nothing pressed`, async ({ browser }) => {
    const { page, url } = await thread(browser, laptop, { attachments: [name] });
    const here = await page.context().newPage();
    await here.goto(url(name));
    await drawn(here, name);
    await write(here, name, 'Half a thought about');
    await here.goto('about:blank');
    await here.close();
    const next = await page.context().newPage();
    await next.addInitScript(() => {
      const request = navigator.locks.request.bind(navigator.locks) as (...args: unknown[]) => Promise<unknown>;
      const late = (...args: unknown[]) =>
        (args[1] as { ifAvailable?: boolean }).ifAvailable && performance.now() < 3_000 ? Promise.resolve((args[2] as (lock: null) => unknown)(null)) : request(...args);
      Object.defineProperty(navigator.locks, 'request', { configurable: true, value: late });
    });
    await next.goto(url(name));
    await drawn(next, name);
    await expect(box(next, name)).toHaveValue('Half a thought about');
    await page.context().close();
  });
}
