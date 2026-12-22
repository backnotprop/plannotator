/**
 * The coordinator's Tot picker (docs/agent-guides/inbox-coordinator.md, "Its Tot"),
 * in WebKit against the compiled binary: a phone (390×844, touch) and a computer (1440×900).
 *
 * The owner, 2026-12-14: "Add a Tot picker to the coordinator, so you choose which crew member it is": a finger held on its sidebar entry
 * or the chat's header, or Change Tot in either "…", opens the crew; a pick shows on every face of it at once and is
 * kept on its record, so a reload (another device, a linked computer) shows it too.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_TOT_SHOTS (default .local/proof/coordinator-tot).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Locator, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_TOT_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'coordinator-tot'));
const NOTES = { name: 'release-notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Release\n\nShip the docs first.\n') };

let url = '';
let send: (session: string, subject: string, body: string) => Promise<string>;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('inbox-coordinator-tot-');
  const [home, dataDir] = [join(root, 'home'), join(root, 'data')];
  for (const dir of [home, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF, inboxLaunch: { enabled: true } }));
  markTourDecided(dataDir);
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  const { port } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number };
  mkdirSync(join(home, 'harbor'), { recursive: true });
  const folder = realpathSync(join(home, 'harbor'));
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  writeFileSync(join(folder, 'plan.md'), '# Plan\n\nThree threads.\n');
  send = async (session, subject, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, subject, body, attachments: [join(folder, 'plan.md')] } } }),
    });
    const text = await res.text();
    const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6);
    return (JSON.parse(json) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  };
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const QUESTIONS = 'Three threads are moving.\n\n:::question\nShip the docs tonight?\n\n- [ ] Yes\n- [ ] No\n:::\n\n:::question\nWhich release name?\n\n- [ ] Harbor\n- [ ] Quill\n:::';

const pane = (page: Page, chat: string) => page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);

/** A new chat, made a coordinator from the window, open. */
async function openCoordinator(page: Page, session: string, body = QUESTIONS): Promise<{ chat: string; id: string }> {
  const chat = await send(session, session === 'ses-tot-phone' ? 'Release week' : 'Harbor docs', body);
  await page.goto(`${url}#thread=${chat}`);
  await expect(pane(page, chat)).toBeVisible({ timeout: 30_000 });
  const id = await page.evaluate(async (thread) => {
    const read = async () => (await (await fetch('/api/inbox/coordinators')).json()) as { serverSession: string };
    const { serverSession } = await read();
    const made = await fetch('/api/inbox/coordinators', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ thread_id: thread, serverSession }) });
    return ((await made.json()) as { coordinator: { id: string } }).coordinator.id;
  }, chat);
  await page.reload();
  await expect(pane(page, chat).locator('[data-co-head]')).toBeVisible({ timeout: 30_000 });
  return { chat, id };
}

const record = (page: Page, id: string) =>
  page.evaluate(async (id) => ((await (await fetch('/api/inbox/coordinators')).json()) as { coordinators: { id: string; tot?: string }[] }).coordinators.find((c) => c.id === id)!, id);

/** A finger held past the long press (pointer events, as WebKit sends them for a touch), then lifted. */
async function longPress(target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  const at = { pointerType: 'touch', pointerId: 7, isPrimary: true, bubbles: true, button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
  await target.dispatchEvent('pointerdown', at);
  await target.page().waitForTimeout(650);
  await target.dispatchEvent('pointerup', at);
  await target.dispatchEvent('click', at);
}

async function pickerPictures(page: Page, picker: Locator, device: string) {
  await expect(picker.getByRole('group', { name: 'Agents' }).getByRole('radio')).toHaveCount(23);
  await expect(picker.getByRole('group', { name: 'Originals' }).getByRole('radio')).toHaveCount(12);
  await expect(picker.locator('[data-tot] img')).toHaveCount(35);
  await picker.locator('[data-tot] img').evaluateAll((imgs) => Promise.all(imgs.map((img) => (img as HTMLImageElement).decode())));
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    // On a phone, WebKit can paint the previous theme for another frame after the media change.
    await page.waitForFunction((light) => document.documentElement.classList.contains('light') === light, colorScheme === 'light');
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.screenshot({ path: join(shots, `${device}-4-tot-picker-${colorScheme}.png`), animations: 'disabled' });
  }
}

async function contextOf(browser: Browser, phone: boolean) {
  return browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
}

test('phone: a finger held on the chat header opens the Tot picker on its face; a tap picks, every face of it changes, and a reload keeps it', async ({ browser }) => {
  const context = await contextOf(browser, true);
  const page = await context.newPage();
  try {
    const { chat, id } = await openCoordinator(page, 'ses-tot-phone');
    const head = pane(page, chat).locator('[data-co-head]');
    const automatic = await head.locator('.ib-co-face').getAttribute('data-co-tot');
    expect(automatic).toBe('claude-code');
    await expect(head.locator('[data-mood]')).toHaveAttribute('data-mood', 'ask');
    await longPress(head);
    const picker = page.locator(`[data-tot-picker="${id}"]`);
    await expect(picker).toBeVisible();
    // The crew, the one shown checked; the hold's click opened no recap.
    await expect(picker.locator('[data-tot]')).toHaveCount(35);
    await expect(picker.getByRole('radio', { checked: true })).toHaveAttribute('data-tot', automatic!);
    await expect(page.locator('[role="dialog"]:not([data-tot-picker])')).toHaveCount(0);
    mkdirSync(shots, { recursive: true });
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
    await pickerPictures(page, picker, 'phone');
    const touched = picker.locator('[data-tot="night-owl"]');
    await touched.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 9, isPrimary: true });
    await expect(touched.locator('[data-preview]')).toHaveCount(1);
    await touched.dispatchEvent('pointercancel', { pointerType: 'touch', pointerId: 9 });
    await expect(picker.locator('[data-preview]')).toHaveCount(0);
    const pick = 'night-owl';
    await picker.locator(`[data-tot="${pick}"]`).tap();
    await expect(picker).toHaveCount(0);
    await expect(head.locator('.ib-co-face')).toHaveAttribute('data-co-tot', pick);
    await expect(page.locator('[role="dialog"]:not([data-tot-picker])')).toHaveCount(0);
    await expect.poll(async () => (await record(page, id)).tot).toBe(pick);
    await page.reload();
    await expect(pane(page, chat).locator('[data-co-head] .ib-co-face')).toHaveAttribute('data-co-tot', pick);
    await page.screenshot({ path: join(shots, 'phone-5-tot-picked.png') });
  } finally {
    await context.close();
  }
});

test('desktop: Change Tot in the chat\'s "…" and the sidebar entry\'s "…" open the picker; keys move and choose; Escape and a choice give focus back', async ({ browser }) => {
  const context = await contextOf(browser, false);
  const page = await context.newPage();
  try {
    // The window may show other coordinators in the sidebar, each with its own Tot.
    const requested = new Set<string>();
    page.on('request', (request) => requested.add(request.url()));
    const { chat, id } = await openCoordinator(page, 'ses-tot-desktop');
    const headFace = pane(page, chat).locator('[data-co-head] .ib-co-face');
    const navFace = page.locator(`[data-coordinator-nav="${id}"] .ib-co-face`);
    const automatic = (await headFace.getAttribute('data-co-tot'))!;
    await expect(navFace).toHaveAttribute('data-co-tot', automatic);
    expect(automatic).toBe('claude-code');
    for (const face of [headFace, navFace]) await expect(face.locator('[data-mood]')).toHaveAttribute('data-mood', 'ask');
    const shown = await page.locator('img.ib-co-totman').evaluateAll((imgs) => imgs.map((el) => (el as HTMLImageElement).src));
    await expect.poll(() => shown.every((url) => requested.has(url))).toBe(true);
    const before = new Set(requested);

    await pane(page, chat).locator('[data-thread-more]').click();
    await page.getByRole('menuitem', { name: 'Change Tot' }).click();
    const picker = page.locator(`[data-tot-picker="${id}"]`);
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('radio', { checked: true })).toBeFocused();
    mkdirSync(shots, { recursive: true });
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
    await pickerPictures(page, picker, 'desktop');
    const urls = await picker.locator('[data-tot] img').evaluateAll((imgs) => imgs.map((el) => (el as HTMLImageElement).src));
    expect(new Set(urls).size).toBe(35);
    expect(new Set(urls.filter((url) => before.has(url)))).toEqual(new Set(shown));
    expect(urls.every((url) => requested.has(url))).toBe(true);
    const tot = picker.locator('[data-tot="codex"]');
    await tot.hover();
    await expect(tot.locator('[data-preview]')).toHaveCount(1);
    await expect(picker.locator('[data-preview]')).toHaveCount(1);
    const moving = () => headFace.locator('[data-mood]').evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(moving).toBeGreaterThan(0);
    // Exercise the real visibility listener without the browser throttling our inspection.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(moving).toBe(0);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(moving).toBeGreaterThan(0);
    await headFace.evaluate(el => el.style.transform = 'translateY(-250px)');
    await expect.poll(moving).toBe(0);
    await headFace.evaluate(el => el.style.removeProperty('transform'));
    await expect.poll(moving).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(moving).toBe(0);
    await expect.poll(() => tot.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(pane(page, chat).locator('[data-thread-more]')).toBeFocused();
    expect((await record(page, id)).tot).toBeUndefined();

    // From the sidebar: Home, then across the group boundary, Enter.
    const more = page.locator(`[data-coordinator-more="${id}"]`);
    await page.locator(`[data-coordinator-nav="${id}"]`).hover();
    await more.click();
    await page.getByRole('menuitem', { name: 'Change Tot' }).click();
    await expect(picker).toBeVisible();
    await page.keyboard.press('End');
    await expect(picker.getByRole('radio', { name: 'Photographer' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(picker.getByRole('radio').first()).toBeFocused();
    await picker.locator('[data-tot="claude-code"]').focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
    await expect(picker.getByRole('radio', { name: 'Classic Tot' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(picker.locator('[data-tot="mail-carrier"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(picker).toHaveCount(0);
    await expect(more).toBeFocused();
    // Every face of it at once, and kept.
    await expect(navFace).toHaveAttribute('data-co-tot', 'mail-carrier');
    await expect(headFace).toHaveAttribute('data-co-tot', 'mail-carrier');
    await expect.poll(async () => (await record(page, id)).tot).toBe('mail-carrier');
    await page.reload();
    await expect(page.locator(`[data-coordinator-nav="${id}"] .ib-co-face`)).toHaveAttribute('data-co-tot', 'mail-carrier');
    await page.screenshot({ path: join(shots, 'desktop-5-tot-picked.png') });
  } finally {
    await context.close();
  }
});

for (const device of ['phone', 'desktop'] as const)
  test(`${device}: Emoji, beside the other custom icons, opens the emoji picker in the Tot picker's place; the emoji shows on every face and survives a reload`, async ({ browser }) => {
    const phone = device === 'phone';
    const context = await contextOf(browser, phone);
    const page = await context.newPage();
    try {
      const { chat, id } = await openCoordinator(page, `ses-emoji-${device}`);
      const head = pane(page, chat).locator('[data-co-head]');
      const more = pane(page, chat).locator('[data-thread-more]');
      const picker = page.locator(`[data-tot-picker="${id}"]`);
      const open = async () => {
        if (phone) return longPress(head);
        await more.click();
        await page.getByRole('menuitem', { name: 'Change Tot' }).click();
      };
      await open();
      const emoji = picker.getByRole('radio', { name: 'Emoji' });
      // The Tot fills its face, with the closed emoji picker beside it.
      const tot = await head.locator('.ib-co-face').evaluate((el) => [el.querySelector('.ib-tot')!.getBoundingClientRect().height, el.getBoundingClientRect().height]);
      expect(tot[0]).toBe(tot[1]);
      await expect(emoji).toBeVisible();
      // On the first row with the other custom choices, inside the window.
      const [box, sets, popup] = [(await emoji.boundingBox())!, (await picker.getByRole('radio', { name: 'Sets' }).boundingBox())!, (await picker.boundingBox())!];
      expect(Math.abs(box.y - sets.y)).toBeLessThan(2);
      expect(popup.x + popup.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      if (phone) expect(box.width).toBeGreaterThanOrEqual(44);
      mkdirSync(shots, { recursive: true });
      await pickerPictures(page, picker, `${device}-emoji`);
      await (phone ? emoji.tap() : emoji.click());
      await expect(picker).toHaveCount(0);
      const search = page.getByRole('combobox', { name: 'Search emoji' });
      await expect(search).toBeVisible();
      if (!phone) await expect(search).toBeFocused();
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, `${device}-6-emoji-picker.png`) });
      if (!phone) {
        await page.keyboard.press('Escape');
        await expect(search).toHaveCount(0);
        await expect(more).toBeFocused();
        await open();
        await emoji.click();
      }
      await search.fill('rocket');
      const rocket = page.getByRole('option', { name: 'rocket', exact: true });
      await (phone ? rocket.tap() : page.keyboard.press('Enter'));
      await expect(search).toHaveCount(0);
      await expect(head.locator('[data-co-emoji]')).toHaveAttribute('data-co-emoji', '🚀');
      await expect.poll(async () => (await record(page, id)).tot).toBe('🚀');
      if (!phone) await expect(more).toBeFocused();
      await page.reload();
      await expect(head.locator('[data-co-emoji="🚀"]')).toBeVisible();
      if (!phone) await expect(page.locator(`[data-coordinator-nav="${id}"] [data-co-emoji="🚀"]`)).toBeVisible();
      // In the coordinator's first message it fills the 44 px a Tot has there.
      const first = pane(page, chat).locator('[data-co-first] [data-co-emoji="🚀"]');
      expect((await first.boundingBox())!.width).toBe(44);
      await first.scrollIntoViewIfNeeded();
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await page.waitForFunction((light) => document.documentElement.classList.contains('light') === light, colorScheme === 'light');
        await page.screenshot({ path: join(shots, `${device}-7-emoji-picked-${colorScheme}.png`), animations: 'disabled' });
      }
      await open();
      await expect(picker.getByRole('radio', { checked: true })).toHaveAccessibleName('Emoji');
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots, `${device}-8-emoji-marked.png`) });
    } finally {
      await context.close();
    }
  });
