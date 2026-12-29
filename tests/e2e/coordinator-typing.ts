import { expect, type Page, type Locator } from './inbox-test';

/** Use keyboard events after the agent opens something. Filling the locator again would refocus it. */
export async function coordinatorTyping(page: Page, url: string, chat: string, worker: string, other: string,
  path: string, open: (what: { path: string } | { thread: string }) => Promise<void>) {
  const pane = page.locator(`[data-co-chat][data-thread-id="${chat}"]`);
  const dock = page.locator('.ib-co-dock');
  const tab = (key: string) => dock.locator(`[role="tab"][data-key="${key}"][aria-selected=true]`);
  const threads = async () => {
    // With a worker and its neighbouring file in the strip, Threads can be in the picker.
    await dock.locator('.ib-co-tabs [data-co-pick]').click({ timeout: 10_000 });
    await page.locator('[data-co-option="threads"]').click({ timeout: 10_000 });
    await expect(tab('threads')).toBeVisible();
  };
  const line = pane.locator('[data-co-opened]');
  const field = pane.locator('.ib-rbox textarea').first();
  await page.goto(url + '#thread=' + chat);
  await expect(field).toBeVisible({ timeout: 30_000 });
  async function writing(box: Locator, inWorker = false) {
    await box.fill('keep here');
    await box.evaluate(el => el.addEventListener('blur', () => el.setAttribute('data-lost-focus', ''), { once: true }));
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    let typed = '';
    for (const step of ['file', 'thread', 'file']) {
      const file = step === 'file';
      await open(file ? { path } : { thread: other });
      if (inWorker) {
        await expect(line).toContainText(file ? 'typing.md' : 'Docs search index');
        await expect(tab(worker)).toBeVisible();
      } else {
        await expect(tab(file ? 'file:chat' : other)).toBeVisible();
        if (file) {
          await expect(dock.locator('.ib-refview')).toContainText('A file by path');
          expect(decodeURIComponent(page.url())).toContain('ref=');
          expect(decodeURIComponent(page.url())).toContain('typing.md');
        } else expect(page.url()).not.toContain('ref=');
      }
      await expect(box).toBeFocused();
      expect(await box.getAttribute('data-lost-focus')).toBeNull();
      await page.keyboard.type('x');
      typed += 'x';
      await expect(box).toHaveValue('keep her' + typed + 'e');
      expect(await box.evaluate(el => (el as HTMLInputElement).selectionStart)).toBe(8 + typed.length);
    }
  }
  await writing(field);
  await threads();
  await page.goto(url + '#settings/appearance');
  await expect(page.locator('[data-settings-split-view]')).toBeVisible();
  await page.goBack();
  await expect(tab('threads')).toBeVisible();
  await page.locator('[data-window-strip] [data-open-search]').first().click();
  const search = page.locator('dialog[data-search-palette]');
  await expect(search).toBeVisible();
  // On a fresh Inbox the Search tip takes the first Escape.
  const tip = search.locator('[data-search-tip-ok]');
  if (await tip.isVisible()) await tip.click();
  await writing(search.getByRole('combobox'));
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await threads();
  await dock.locator(`[data-co-row="${worker}"]`).click();
  await dock.locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
  const right = dock.locator('.ib-co-worker:not([hidden])');
  const reply = right.locator('[data-reply-button]').first();
  await expect(reply.or(right.locator('.ib-rbox textarea').first()).first()).toBeVisible();
  if (await reply.isVisible()) await reply.click();
  await writing(right.locator('.ib-rbox textarea').first(), true);
  await line.getByRole('button', { name: 'View' }).click();
  await expect(tab('file:chat')).toBeVisible();
  await page.reload();
  await expect(dock.locator('.ib-refview')).toContainText('A file by path');
}
