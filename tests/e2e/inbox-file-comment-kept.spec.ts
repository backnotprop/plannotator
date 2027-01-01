/**
 * What a person wrote on a file in the viewer is never lost, on the computer that has the thread and on one linked to
 * it: a half-written comment is back in its box, on what it was on, after the file is closed or the page reloaded, for
 * each kind of file, and one sent or emptied is not; and Approve never goes out without a comment whose save failed.
 */
import { expect, test, type Page } from './inbox-test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { keptCommentSetup, type Name, NAMES, laptop, studio, claude, type Sent, thread, pane, popover, box, open, drawn, openBox, write, close, tab } from './file-comment-kept';
import { base, read } from './linked-computers';

keptCommentSetup();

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

test('flow.mmd: a half-written comment cleared in a diagram that took long to draw is not back after a reload', async ({ browser }) => {
  const at = await thread(browser, laptop, { attachments: ['flow.mmd'] });
  const { page } = at;
  await open(at, 'flow.mmd');
  await write(page, 'flow.mmd', 'Half a thought about');
  // Past the frames a box put back is watched for (reopenWatch.ts).
  await page.route(/\/assets\/MermaidBlock-/, async (route) => (await new Promise((done) => setTimeout(done, 7_000)), route.continue()));
  await page.reload();
  await expect(box(page, 'flow.mmd')).toHaveValue('Half a thought about');
  await page.unroute(/\/assets\/MermaidBlock-/);
  await page.waitForTimeout(1_000);
  await box(page, 'flow.mmd').fill('');
  await box(page, 'flow.mmd').press('Escape');
  await expect(box(page, 'flow.mmd')).toHaveCount(0);
  await page.reload();
  await drawn(page, 'flow.mmd');
  await page.waitForTimeout(1_500);
  await expect(box(page, 'flow.mmd')).toHaveCount(0);
  await page.context().close();
});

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
