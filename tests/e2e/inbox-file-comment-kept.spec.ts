/**
 * What a person wrote on a file in the viewer is never lost, on the computer that has the thread and on one linked to
 * it: a half-written comment is back in its box, on what it was on, after the file is closed or the page reloaded, for
 * each kind of file, and one sent or emptied is not; and Approve never goes out without a comment whose save failed.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxEntryOf, mustSignalInbox } from '../helpers/inbox-process';
import { base, binary, computer, link, press, read, stateOf, stopComputers, type Computer } from './linked-computers';

const FILES = {
  'SCOPE.md': '# Scope\n\nPayment retries stop after five attempts.\n\nPartial refunds stay out of the first version.\n',
  'checkout.html': '<!doctype html><title>Checkout</title><body style="font:20px system-ui;padding:40px"><h1>Checkout</h1><button id="pay" style="padding:20px">Pay now</button></body>',
  'worker.ts': 'export const tries = 5;\nexport const waits = [1, 2, 4];\nexport const total = tries * waits.length;\n',
  'flow.mmd': 'flowchart LR\n  A[Card fails] --> B[Retry later]\n',
};
type Name = keyof typeof FILES | 'shot.png';
const NAMES: Name[] = ['shot.png', 'SCOPE.md', 'checkout.html', 'worker.ts', 'flow.mmd'];

let laptop: Computer;
let studio: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(240_000);
test.use({ actionTimeout: 15_000 });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  studio = await computer('Studio', { project: 'quill', subject: 'Hello', body: 'Ready.' });
  await link(studio, laptop);
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(project, name), text);
  const drawn = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await drawn.setContent('<body style="margin:0;background:linear-gradient(135deg,#29415f,#5b8bd0)">');
  await drawn.screenshot({ path: join(project, 'shot.png') });
  await drawn.close();
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

type Sent = { thread_id: string; message_id: string; attachments: { id: string; name: string }[] };
type At = { page: Page; url: (name: string) => string };

async function thread(browser: Browser, on: Computer, extra: { attachments?: string[]; approval?: string }): Promise<At & { sent: Sent }> {
  const sent = (await claude.send({ project_path: project, subject: 'The checkout', body: 'Please look.', ...extra })) as unknown as Sent;
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
  const page = await context.newPage();
  const url = (name: string) => `${on.url.split('#')[0]}#thread=${sent.thread_id}&file=${sent.attachments.find((a) => a.name === name)!.id}&view=side`;
  return { page, url, sent };
}

const pane = (page: Page) => page.locator('[data-attachment-pane]');
const popover = (page: Page) => page.locator('[data-comment-popover] textarea');
const box = (page: Page, name: Name) => (name === 'shot.png' ? pane(page).locator('[data-image-composer] textarea') : name === 'flow.mmd' ? pane(page).locator('[data-diagram-composer] textarea') : popover(page));

async function open({ page, url }: At, name: Name): Promise<void> {
  if (page.url() === 'about:blank') await page.goto(url(name));
  else await page.evaluate((to) => void (location.hash = new URL(to).hash), url(name));
  await drawn(page, name);
}
async function drawn(page: Page, name: Name): Promise<void> {
  const shown = {
    'shot.png': pane(page).locator('[data-image-composer] textarea'),
    'SCOPE.md': pane(page).getByText('Payment retries stop'),
    'checkout.html': pane(page).frameLocator('iframe').first().locator('#pay'),
    'worker.ts': pane(page).locator('[data-column-number="2"]').first(),
    'flow.mmd': pane(page).locator('svg').getByText('Retry later').first(),
  }[name];
  await expect(shown).toBeVisible({ timeout: 30_000 });
}

/** Open the comment box on something in the file. `on`: in the page. */
async function openBox(page: Page, name: Name, on = '#pay'): Promise<void> {
  if (name === 'SCOPE.md') {
    await pane(page).getByText('Payment retries stop').dblclick({ position: { x: 20, y: 10 } });
    await page.locator('.annotation-toolbar button[aria-label="Comment"]').click();
  } else if (name === 'checkout.html') {
    const pen = pane(page).locator('[data-html-annotate-toggle]');
    if ((await pen.getAttribute('aria-pressed')) !== 'true') await pen.click();
    await pane(page).frameLocator('iframe').first().locator(on).click();
  } else if (name === 'worker.ts') await pane(page).locator('[data-column-number="2"]').first().click();
  else if (name === 'flow.mmd') await pane(page).locator('svg').getByText('Retry later').first().click({ force: true });
}
async function write(page: Page, name: Name, words: string, on?: string): Promise<void> {
  await openBox(page, name, on);
  await box(page, name).fill(words);
}

const close = async (page: Page, name: Name) => {
  await page.getByRole('button', { name: `Close ${name}`, exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
};

/** A file written over while a comment on it is half-written: after a reload the words are on the version they were written on. */
for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: a half-written comment comes back on its own version of a file that changed on disk`, async ({ browser }) => {
    const on = where === 'its own computer' ? laptop : studio;
    const folder = scratchProject(join(laptop.root, 'code', on === laptop ? 'changed-one' : 'changed-two'), 'harbor');
    const scope = join(folder, 'SCOPE.md');
    const shot = join(folder, 'shot.png');
    const paint = async (color: string, width: number) => {
      const drawn = await browser.newPage({ viewport: { width, height: 600 } });
      await drawn.setContent(`<body style="margin:0;background:${color}">`);
      await drawn.screenshot({ path: shot });
      await drawn.close();
    };
    const text = (tries: string) => `# Scope\n\nPayment retries stop after ${tries} attempts.\n`;
    writeFileSync(scope, text('five'));
    await paint('#a33', 800);
    const sent = (await claude.send({ project_path: folder, subject: 'Changed', thread: `changed ${where}`, body: 'Look.', attachments: ['SCOPE.md', 'shot.png'] })) as unknown as Sent;
    const idOf = (name: string) => sent.attachments.find((one) => one.name === name)!.id;
    const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
    await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: base(on) }]);
    // As kept before drafts had a version.
    await context.addInitScript(() => {
      if (!sessionStorage.getItem('strip-versions')) return;
      sessionStorage.removeItem('strip-versions');
      for (const key of Object.keys(sessionStorage)) sessionStorage.setItem(key, sessionStorage.getItem(key)!.replace(/,?"(sha|version)":"[0-9a-f]{64}"/g, '').replace(/"on":\[(\[[^\]]*\],?)*\],?/, ''));
    });
    const page = await context.newPage();
    const thread = `${on.url.split('#')[0]}#thread=${sent.thread_id}`;
    type Kept = { attachments: { id: string; sent_sha256: string; current: { sha256: string } | null }[]; annotations?: { attachment_id: string; version: string; annotation: { text?: string } }[] };
    const files = () => read<Kept>(laptop, `/api/inbox/threads/${sent.thread_id}/attachments`);
    const sentSha = async (name: string) => (await files()).attachments.find((one) => one.id === idOf(name))!.sent_sha256;
    const savedOn = async (words: string) => (await files()).annotations?.find((one) => one.annotation.text === words)?.version;
    const viewer = page.locator('[data-image-lightbox]');
    const picture = viewer.locator('[data-lightbox-image]').first();
    const write = async (words: string) => {
      await viewer.getByRole('button', { name: 'Comment', exact: true }).click();
      await page.waitForTimeout(300);
      const at = (await picture.boundingBox())!;
      await page.mouse.click(at.x + at.width * 0.9, at.y + at.height * 0.5);
      await popover(page).fill(words);
    };
    const openShot = async () => {
      await expect(page.locator('[data-artifacts-button]')).toBeVisible({ timeout: 30_000 });
      if (!(await page.locator('[data-artifacts-view]').count())) await page.locator('[data-artifacts-button]').click();
      await page.locator('[data-artifacts-view] [data-artifact-tile]').filter({ hasText: 'shot.png' }).first().click();
      await expect(picture).toBeVisible();
    };

    // The viewer.
    await page.goto(thread);
    await openShot();
    await write('On the red one');
    await paint('#3a3', 400);
    await page.reload();
    await openShot();
    await expect(popover(page)).toHaveValue('On the red one');
    expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(800);
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => savedOn('On the red one'), { timeout: 30_000 }).toBe(await sentSha('shot.png'));
    await viewer.locator('[data-lightbox-close]').click();

    // Its own version is gone, and one with no version: on the picture as it is now, inside it.
    for (const [words, color, width] of [['On the green one', '#33a', 200], ['On one nobody knows', '#aa3', 100]] as const) {
      await page.reload();
      await openShot();
      await write(words);
      await paint(color, width);
      if (words.includes('nobody')) await page.evaluate(() => sessionStorage.setItem('strip-versions', '1'));
      await page.reload();
      await openShot();
      await expect(popover(page)).toHaveValue(words);
      expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(width);
      if (!words.includes('nobody')) {
        await popover(page).press('ControlOrMeta+Enter');
        await expect.poll(() => savedOn(words), { timeout: 30_000 }).toBeTruthy();
      }
    }

    // The file pane.
    const openScope = async (tries: string) => {
      await page.goto('about:blank');
      await page.goto(`${thread}&file=${idOf('SCOPE.md')}&view=side`);
      await expect(pane(page).getByText(`stop after ${tries}`)).toBeVisible({ timeout: 30_000 });
    };
    await openScope('five');
    await openBox(page, 'SCOPE.md');
    await popover(page).fill('Five is too many');
    writeFileSync(scope, text('nine'));
    await page.reload();
    await expect(popover(page)).toHaveValue('Five is too many');
    await expect(pane(page).getByText('stop after five')).toBeVisible();
    await popover(page).press('ControlOrMeta+Enter');
    await expect.poll(() => savedOn('Five is too many'), { timeout: 30_000 }).toBe(await sentSha('SCOPE.md'));

    await openScope('nine');
    await openBox(page, 'SCOPE.md');
    await popover(page).fill('Nobody knows on which');
    await page.evaluate(() => sessionStorage.setItem('strip-versions', '1'));
    await page.reload();
    await expect(popover(page)).toHaveValue('Nobody knows on which');
    await expect(pane(page).getByText('stop after nine')).toBeVisible();
    await context.close();
  });
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  const on = () => (where === 'its own computer' ? laptop : studio);

  for (const name of NAMES) {
    test(`${where}, ${name}: a half-written comment is back after a close and after a reload; sent or emptied, it is not`, async ({ browser }) => {
      const at = await thread(browser, on(), { attachments: NAMES });
      const { page } = at;
      await open(at, name);
      await write(page, name, 'Half a thought about');
      await close(page, name);
      await open(at, name);
      await expect.soft(box(page, name), 'after a close').toHaveValue('Half a thought about');

      if ((await box(page, name).count()) === 0) await write(page, name, 'Half a thought about');
      await page.reload();
      await drawn(page, name);
      await expect(box(page, name), 'after a reload').toHaveValue('Half a thought about');
      // Only on its own file.
      const other: Name = name === 'shot.png' ? 'SCOPE.md' : 'shot.png';
      await close(page, name);
      await open(at, other);
      await page.waitForTimeout(500);
      if (other === 'shot.png') await expect(box(page, other)).toHaveValue('');
      await expect(popover(page)).toHaveCount(0);
      await close(page, other);
      await open(at, name);
      await expect(box(page, name)).toHaveValue('Half a thought about');

      await box(page, name).fill('The whole thought.');
      await box(page, name).press('ControlOrMeta+Enter');
      const empty = async () => (name === 'shot.png' ? expect(box(page, name)).toHaveValue('') : expect(box(page, name)).toHaveCount(0));
      await empty();
      await expect(page.locator('[data-comment-not-saved]')).toHaveCount(0);
      await page.reload();
      await drawn(page, name);
      await page.waitForTimeout(1_000);
      await empty();

      // On something the comment above is not on: a page draws its pin over it.
      await write(page, name, 'Not this one', 'h1');
      await box(page, name).fill('');
      await page.reload();
      await drawn(page, name);
      await page.waitForTimeout(1_000);
      await empty();

      // Closed with Escape, the words wait under that same thing.
      if (name !== 'shot.png' && name !== 'flow.mmd') {
        await write(page, name, 'Set aside', 'h1');
        await box(page, name).press('Escape');
        await empty();
        await page.reload();
        await drawn(page, name);
        if (name === 'SCOPE.md') await page.locator('[data-comment-draft-badge]').click();
        else await openBox(page, name, 'h1');
        await expect(box(page, name)).toHaveValue('Set aside');
      }
      await page.context().close();
    });
  }

  for (const name of ['shot.png', 'SCOPE.md'] as const) {
    test(`${where}, ${name}: Approve is held back while a comment is not saved, and then carries it`, async ({ browser }) => {
      const at = await thread(browser, on(), { approval: name });
      const { page, sent } = at;
      await open(at, name);
      const isSave = (url: URL) => url.pathname.endsWith('/annotations');
      await page.route(isSave, (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, json: { error: 'No.' } }) : route.continue()));
      await write(page, name, 'Move the button first.');
      await box(page, name).press('ControlOrMeta+Enter');
      await expect(pane(page).getByRole('alert').first()).toBeVisible();
      const verdict = page.locator('[data-approval-decision] [data-decision-primary]');
      await verdict.click();
      await expect(page.locator('[data-approval-error]')).toHaveText(/^The comment on “\S+” was not saved\.$/);
      await page.waitForTimeout(500);
      await expect(verdict).toBeVisible();
      // A reload keeps the comment, and still holds the verdict back.
      await page.reload();
      await drawn(page, name);
      await verdict.click();
      await expect(page.locator('[data-approval-error]')).toHaveText(/^The comment on “\S+” was not saved\.$/);
      if (process.env.PLANNOTATOR_FILE_COMMENT_SHOTS) await page.screenshot({ path: join(process.env.PLANNOTATOR_FILE_COMMENT_SHOTS, `${name}-held-back.png`) });
      await page.unroute(isSave);
      await verdict.click();
      const reply = JSON.stringify(await claude.nextReply(sent.thread_id, 30));
      expect(reply).toContain('Move the button first.');
      await expect(pane(page).locator('[data-comment-not-saved]')).toHaveCount(0);
      await page.context().close();
    });
  }
}

for (const where of ['its own computer', 'a linked computer'] as const) {
  test(`${where}: on a page, words closed with Escape are back at the next press, after a reload and from a closed tab, once each`, async ({ browser }) => {
    const at = await thread(browser, where === 'its own computer' ? laptop : studio, { attachments: ['checkout.html'] });
    const { page, url } = at;
    const name = 'checkout.html';
    const setAside = async (here: Page) => {
      await box(here, name).press('Escape');
      await expect(box(here, name)).toHaveCount(0);
    };
    const pressed = async (here: Page, on: string, words: string) => {
      await openBox(here, name, on);
      await expect(box(here, name)).toHaveValue(words);
      await setAside(here);
    };
    const reloaded = async () => {
      await page.reload();
      await drawn(page, name);
    };
    await open(at, name);
    await write(page, name, 'Half a thought');
    await setAside(page);
    await pressed(page, 'h1', '');
    await pressed(page, '#pay', 'Half a thought');

    // Open at the reload, it comes back open; closed, it waits on the same button, also after the next reload.
    await openBox(page, name);
    await expect(box(page, name)).toHaveValue('Half a thought');
    for (let i = 0; i < 2; i += 1) {
      await reloaded();
      await expect(box(page, name)).toHaveValue('Half a thought');
    }
    await setAside(page);
    await pressed(page, '#pay', 'Half a thought');
    await reloaded();
    await pressed(page, 'h1', '');
    await pressed(page, '#pay', 'Half a thought');

    // Another tab's words on it, once that tab is closed.
    const other = await page.context().newPage();
    await other.goto(url(name));
    await drawn(other, name);
    await write(other, name, 'From the other tab');
    await setAside(other);
    await tab(other, 'hidden');
    await other.close();
    // This tab takes them over as the person comes back to it.
    await expect.poll(() => page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      return Object.entries(localStorage).filter(([key, value]) => key.startsWith('plannotator-inbox-unsent:') && value.includes('From the other tab')).length;
    }), { timeout: 20_000 }).toBe(0);
    await openBox(page, name);
    await expect(box(page, name)).toHaveValue('Half a thought\n\nFrom the other tab');
    await reloaded();
    await expect(box(page, name)).toHaveValue('Half a thought\n\nFrom the other tab');

    await box(page, name).press('ControlOrMeta+Enter');
    await expect(box(page, name)).toHaveCount(0);
    await reloaded();
    await page.waitForTimeout(1_000);
    await expect(box(page, name)).toHaveCount(0);
    await write(page, name, 'Thrown away', 'h1');
    await box(page, name).fill('');
    await setAside(page);
    await reloaded();
    await pressed(page, 'h1', '');
    await page.context().close();
  });
}

const TYPES = ['checkout.html', 'worker.ts', 'SCOPE.md'] as const;
/** Press what a comment is on again: in markdown its Draft mark, once the words are there. */
const again = async (page: Page, name: Name) => {
  const mark = page.locator('[data-comment-draft-badge]');
  if (await mark.count()) await mark.first().click();
  else await openBox(page, name);
};
/** How many of the copies this browser keeps have `words`; `boxes`: those of closed boxes only. */
const copies = (page: Page, words: string, boxes = false) =>
  page.evaluate(([has, only]) => Object.entries(localStorage).filter(([key, value]) => key.startsWith('plannotator-inbox-unsent:') && value.includes(String(has)) && (!only || key.includes('box-drafts'))).length, [words, boxes] as const);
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
        } else await again(page, name);
        await expect(box(page, name), end).toHaveValue('Move this');
        // Its file's copy, which a tab with that file open refuses, goes to a third tab.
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

/** The tab hidden (a phone's app switch) or shown, as the page hears it. */
const tab = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((now) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => now });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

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
