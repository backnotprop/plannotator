/**
 * A coordinator's files in its tabs (docs/agent-guides/inbox-coordinator.md, "Files in tabs"), in a real browser against
 * the compiled binary: a picture in the coordinator's chat opens as a tab beside Threads, drawn where the tabs' panels
 * are, with the chat beside it; another tab in front keeps it, its × closes it. A file in a worker's tab opens as a tab
 * after that worker's, the window still on the coordinator. On a phone the file is the tab's screen, "‹ Chat" goes back.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_FILE_TABS_SHOTS (default .local/proof/coordinator-file-tabs).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Browser, type Page } from './inbox-test';
import { coordinatorTyping } from './coordinator-typing';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_FILE_TABS_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'coordinator-file-tabs'));
const PI = 'ses-pi-coord';
let port = 0, token = '', url = '', folder = '', chat = '', worker = '', other = '';
const stops: (() => void)[] = [];

async function tool(args: Record<string, unknown>): Promise<{ thread_id: string; message_id: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, ...args } } }) });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as any;
  if (!json.result?.structuredContent) throw new Error(text.slice(0, 400));
  return json.result.structuredContent;
}
function hold(session: string, label: string): void {
  let stopped = false;
  const bridge = (path: string, body: object) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  void (async () => {
    while (!stopped) {
      const a = (await bridge('/api/inbox/bridge/poll', { session, host: 'pi', label, project_path: folder, started_at: Date.now() - 2_400_000, busy: false, waitMs: 3_000, tags: true }).then((r) => r.json(), () => null)) as any;
      for (const c of a?.commands ?? []) await bridge('/api/inbox/bridge/event', { session, host: 'pi', type: 'delivered', id: c.id }).catch(() => null);
      if (!a) await new Promise((r) => setTimeout(r, 300));
    }
  })();
  stops.push(() => { stopped = true; });
}
const coordinator = (body: object) => fetch(`http://127.0.0.1:${port}/api/inbox/coordinator`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: { host: 'pi', session: PI }, ...body }) }).then((r) => r.json());

const LANDING_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>
body{margin:0;font:15px/1.5 -apple-system,system-ui,sans-serif;background:#f4f1ea;color:#1d1b16}
.top{display:flex;justify-content:space-between;padding:18px 28px;border-bottom:1px solid #ddd6c8}
.top b{font-size:17px}.hero{padding:56px 28px;max-width:720px}h1{font-size:40px;line-height:1.1;margin:0 0 14px}
.cta{display:inline-block;margin-top:18px;background:#1d1b16;color:#f4f1ea;padding:12px 18px;border-radius:10px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;padding:0 28px 40px}
.cards div{background:#fff;border:1px solid #e4ddd0;border-radius:12px;padding:16px;min-height:90px}</style></head><body>
<div class="top"><b>Harbor</b><span>Docs · Pricing · Sign in</span></div>
<div class="hero"><h1>Ship your docs the day you ship the code.</h1><p>Harbor turns pull requests into release notes, guides and a changelog your users can read.</p><span class="cta">Start free</span></div>
<div class="cards"><div><b>Release notes</b><p>Written from merged PRs.</p></div><div><b>Guides</b><p>Kept in step with the code.</p></div><div><b>Changelog</b><p>One page, always current.</p></div></div>
</body></html>`;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('inbox-coordinator-file-tabs-');
  const [home, dataDir] = [join(root, 'home'), join(root, 'data')];
  for (const d of [home, dataDir]) mkdirSync(d, { recursive: true });
  markTourDecided(dataDir);
  const env = { PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  ({ port, token } = JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')));
  url = started.stdout.trim();
  mkdirSync(join(home, 'harbor', 'design'), { recursive: true });
  folder = realpathSync(join(home, 'harbor'));
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  writeFileSync(join(folder, 'design', 'landing.html'), LANDING_HTML);
  const p = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  await p.setContent(LANDING_HTML);
  await p.screenshot({ path: join(folder, 'design', 'landing.png') });
  await p.screenshot({ path: join(folder, 'design', 'hero.png'), clip: { x: 0, y: 0, width: 1200, height: 420 } });
  await p.screenshot({ path: join(folder, 'design', 'cards.png'), clip: { x: 0, y: 380, width: 1200, height: 260 } });
  await p.close();

  ({ thread_id: chat } = await tool({ subject: 'Release week', body: 'Two threads are moving: the landing page and the docs search.', agent_host: 'pi', agent_session: PI }));
  const w1 = await tool({ subject: 'Landing page redesign', body: 'The new hero and the three cards are in.', agent_host: 'pi', agent_session: 'ses-pi-landing' });
  const w2 = await tool({ subject: 'Docs search index', body: 'The index is half the size now.', agent_host: 'pi', agent_session: 'ses-pi-search' });
  hold(PI, 'Release desk'); hold('ses-pi-landing', 'Landing'); hold('ses-pi-search', 'Search');
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${url}#thread=${chat}`);
  const pane = page.locator(`section.ib-pane[data-thread-id="${chat}"]`);
  await pane.locator('[data-thread-more]').click();
  await page.getByRole('menuitem', { name: 'Make this a coordinator' }).click();
  await page.waitForTimeout(1500);
  await page.close();
  for (const thread of [w1.thread_id, w2.thread_id]) expect((await coordinator({ verb: 'adopt', thread })).json?.state).toBe('adopted');
  worker = w1.thread_id;
  other = w2.thread_id;
  writeFileSync(join(folder, 'design', 'editor.webm'), readFileSync(join(repo, 'packages/review-editor/assets/edit-mode-demo.webm')));
  writeFileSync(join(folder, 'design', 'layout.ts'), 'export const columns = 3;');
  writeFileSync(join(folder, 'design', 'outline.md'), '# Release week\n\nOne headline and three cards.');
  await tool({ reply_to: chat, body: 'The editor, its layout and the outline.', agent_host: 'pi', agent_session: PI, attachments: ['design/editor.webm', 'design/layout.ts', 'design/outline.md'] });
  await tool({ reply_to: chat, body: 'You asked what the new landing page looks like. Here it is, and the page itself if you want to click around.', agent_host: 'pi', agent_session: PI, attachments: ['design/landing.png', 'design/landing.html'] });
  writeFileSync(join(folder, 'design', 'notes.md'), '# Landing page\n\n- The hero is shorter.\n- Three cards under it.\n');
  writeFileSync(join(folder, 'design', 'brief.md'), '# Hero brief\n\nOne headline, one button.\n');
  // One message: an older one folds once read, and its files are then out of reach.
  await tool({ reply_to: worker, body: 'My notes on the new hero. The brief I worked from is `design/brief.md`.', agent_host: 'pi', agent_session: 'ses-pi-landing', attachments: ['design/notes.md'] });
});
test.afterAll(async () => {
  try {
    for (const stop of stops) stop();
  } finally {
    await removeInboxScratch();
  }
});


const chatPane = (page: Page) => page.locator(`section.ib-pane[data-thread-id="${chat}"]`).first();
const dock = (page: Page) => page.locator('.ib-co-dock');
const fileTab = (page: Page, owner: string) => page.locator(`.ib-co-tabs [role="tab"][data-key="file:${owner}"]`);
const threadTab = (page: Page, key: string) => page.locator(`.ib-co-tabs [role="tab"][data-key="${key}"]`);
/** A tab's ×: Spaces keeps it out of the accessibility tree (Delete closes the focused tab), so by its place. */
/** A tab the strip has no room for (Threads and Context keep theirs) is reached through the open-tabs menu, as a person would. */
async function reach(page: Page, tab: ReturnType<typeof threadTab>) {
  if (await tab.isVisible()) return tab.click();
  const key = await tab.getAttribute('data-key');
  await dock(page).locator('.ib-co-tabs [data-co-pick]').click();
  await page.locator(`[data-co-option="${key}"]`).click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}
const closeOf = (tab: ReturnType<typeof threadTab>) => tab.locator('xpath=ancestor::*[contains(@class, "pn-space-tab")][1]').locator('.pn-space-tab-close');
const viewer = (page: Page) => dock(page).locator('.ib-co-panel:not([hidden]) > .ib-view');
const route = (page: Page) => decodeURIComponent(new URL(page.url()).hash);

/** Light, then dark: the same screen in both themes. */
async function shots2(page: Page, name: string): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, `${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Whether `inner` lies inside `outer`'s box (a pixel of rounding allowed). */
async function inside(inner: { boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> }, outer: typeof inner): Promise<boolean> {
  const [a, b] = [await inner.boundingBox(), await outer.boundingBox()];
  return !!a && !!b && a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1;
}

test('the chat\'s picture opens as a tab beside Threads; another tab keeps it, its × closes it', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await expect(dock(page)).toBeVisible({ timeout: 30_000 });
    const chatWidth = (await chatPane(page).boundingBox())!.width;
    const paneWidth = (await dock(page).boundingBox())!.width;
    await chatPane(page).locator('[data-attachment-name="landing.png"]').first().click();
    await page.locator('[data-lightbox-more] > button').click();
    await page.locator('[data-lightbox-open-viewer]').click();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await expect(fileTab(page, 'chat')).toHaveText('landing.png');
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page).locator('img').first()).toBeVisible();
    // Where the tabs' panels are, under the strip, and the chat keeps its width.
    const strip = (await dock(page).locator('.ib-co-tabs').boundingBox())!;
    const view = (await viewer(page).boundingBox())!;
    const dockBox = (await dock(page).boundingBox())!;
    expect(Math.round(view.y)).toBe(Math.round(strip.y + strip.height));
    expect(Math.round(view.x + view.width)).toBe(Math.round(dockBox.x + dockBox.width));
    expect(Math.abs(view.x - dockBox.x)).toBeLessThanOrEqual(1);
    // The chat and the tabs fill the row between them: no strip left empty at the window's edge.
    const row = (await page.locator('.ib-main').boundingBox())!;
    expect(row.x + row.width - (dockBox.x + dockBox.width)).toBeLessThanOrEqual(16);
    // The same edge and split as Threads, even when a file is in front.
    const beside = (await chatPane(page).boundingBox())!.width;
    expect(beside).toBe(chatWidth);
    expect(dockBox.width).toBe(paneWidth);
    await expect(dock(page).locator('[data-co-dockedge] .ib-handle-hit')).toBeVisible();
    await shots2(page, '1-chat-picture-tab');

    // Full screen (as in Spaces): the tabs over the chat; Show chat brings the chat back as it was.
    await page.locator('[data-co-wide-toggle]').click();
    await expect(chatPane(page)).toBeHidden();
    const main = (await page.locator('.ib-main').boundingBox())!;
    const tabs = (await dock(page).boundingBox())!;
    const wide = (await viewer(page).boundingBox())!;
    expect(tabs.width).toBeGreaterThan(main.width * 0.95);
    expect(Math.abs(wide.x - tabs.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(wide.x + wide.width - (tabs.x + tabs.width))).toBeLessThanOrEqual(1);
    await shots2(page, '1b-chat-picture-full-screen');
    await dock(page).getByRole('button', { name: 'Show chat' }).click();
    await expect(chatPane(page)).toBeVisible();
    await expect(page.locator('[data-co-wide-toggle]')).toHaveAttribute('aria-pressed', 'false');
    expect(Math.abs((await chatPane(page).boundingBox())!.width - beside)).toBeLessThanOrEqual(1);

    await threadTab(page, 'threads').click();
    await expect(viewer(page)).toHaveCount(0);
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'false');
    await expect(dock(page).locator('[data-co-row]').first()).toBeVisible();
    await fileTab(page, 'chat').click();
    await expect(viewer(page)).toBeVisible();
    expect(route(page)).toContain(`thread=${chat}`);

    await closeOf(fileTab(page, 'chat')).click();
    await expect(viewer(page)).toHaveCount(0);
    await expect(fileTab(page, 'chat')).toHaveCount(0);
    expect(route(page)).not.toContain('file=');
  } finally {
    await context.close();
  }
});

test('a file in a worker\'s tab opens as a tab after it, the window still on the coordinator', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await dock(page).locator(`[data-co-row="${worker}"]`).click();
    await dock(page).locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
    const panel = dock(page).locator('.ib-co-worker:not([hidden])');
    await panel.locator('[data-attachment-name="notes.md"]').first().click();
    await expect(fileTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    await expect(fileTab(page, worker)).toHaveText('notes.md');
    const file = panel.locator('.ib-view');
    await expect(file).toBeVisible();
    await expect(file).toContainText('The hero is shorter.');
    expect(await inside(file, panel)).toBe(true);
    expect(route(page)).toContain(`thread=${chat}`);
    await shots2(page, '2-worker-file-tab');

    await reach(page, threadTab(page, worker));
    await expect(file).toHaveCount(0);
    await expect(panel.locator('section.ib-pane')).toBeVisible();
    await reach(page, fileTab(page, worker));
    await expect(panel.locator('.ib-view')).toContainText('The hero is shorter.');
    // Delete on the focused tab closes it, as in Spaces.
    await fileTab(page, worker).focus();
    await page.keyboard.press('Delete');
    await expect(fileTab(page, worker)).toHaveCount(0);
    await expect(threadTab(page, worker)).toHaveAttribute('aria-selected', 'true');
  } finally {
    await context.close();
  }
});

test('a file a worker\'s message names opens as its file tab, never as the worker\'s thread in place of the chat', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await dock(page).locator(`[data-co-row="${worker}"]`).click();
    await dock(page).locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
    const panel = dock(page).locator('.ib-co-worker:not([hidden])');
    await panel.locator('[data-file-ref="design/brief.md"]').click();
    await expect(fileTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    await expect(fileTab(page, worker)).toHaveText('brief.md');
    const file = panel.locator('.ib-view');
    await expect(file).toContainText('One headline, one button.');
    expect(await inside(file, panel)).toBe(true);
    await expect(chatPane(page)).toBeVisible();
    expect(route(page)).toContain(`thread=${chat}`);
    expect(route(page)).not.toContain('ref=');
    await shots2(page, '3-worker-named-file-tab');

    await reach(page, threadTab(page, worker));
    await expect(file).toHaveCount(0);
    await reach(page, fileTab(page, worker));
    await expect(panel.locator('.ib-view')).toContainText('One headline, one button.');
    await closeOf(fileTab(page, worker)).click();
    await expect(fileTab(page, worker)).toHaveCount(0);
    await expect(panel.locator('section.ib-pane')).toBeVisible();
  } finally {
    await context.close();
  }
});

for (const colorScheme of ['light', 'dark'] as const)
  test(`a phone (${colorScheme}): the picture is the tab's screen, ‹ Chat goes back`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    try {
      await page.goto(`${url}#thread=${chat}`);
      await expect(chatPane(page)).toBeVisible({ timeout: 30_000 });
      await chatPane(page).locator('[data-attachment-name="landing.png"]').first().tap();
      await page.locator('[data-lightbox-more] > button').tap();
      await page.locator('[data-lightbox-open-viewer]').tap();
      await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
      const strip = (await dock(page).locator('.ib-co-tabs').boundingBox())!;
      await expect(dock(page).locator('.ib-co-tabs')).toBeInViewport();
      const view = (await viewer(page).boundingBox())!;
      expect(Math.round(view.y)).toBe(Math.round(strip.y + strip.height));
      expect(Math.round(view.width)).toBe(390);
      await page.screenshot({ path: join(shots, `3-phone-picture-tab-${colorScheme}.png`) });
      await dock(page).getByRole('button', { name: '‹ Chat' }).tap();
      await expect(chatPane(page)).toBeVisible();
      await expect(viewer(page)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

test('the chat\'s file over a worker\'s file: each tab closes and stays closed, and the viewer keeps its keys', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await dock(page).locator(`[data-co-row="${worker}"]`).click();
    await dock(page).locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
    await dock(page).locator('.ib-co-worker:not([hidden])').locator('[data-attachment-name="notes.md"]').first().click();
    await expect(fileTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    await chatPane(page).locator('[data-attachment-name="landing.png"]').first().click();
    await page.locator('[data-lightbox-more] > button').click();
    await page.locator('[data-lightbox-open-viewer]').click();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await reach(page, fileTab(page, worker));
    await fileTab(page, worker).focus();
    await page.keyboard.press('Delete');
    await expect(fileTab(page, worker)).toHaveCount(0);
    await reach(page, fileTab(page, 'chat'));
    // Full screen, then Escape in the viewer closes the file, as it does beside any thread.
    await page.locator('[data-co-wide-toggle]').click();
    await viewer(page).locator('img').first().click();
    await page.keyboard.press('Escape');
    await expect(fileTab(page, 'chat')).toHaveCount(0);
    await expect(threadTab(page, worker)).toHaveCount(1);
  } finally {
    await context.close();
  }
});

test('a file press owns the next keys even before its tab renders', async ({ page }) => {
  await page.goto(`${url}#thread=${chat}`);
  const tile = chatPane(page).locator('[data-attachment-name="landing.html"]').first();
  await expect(tile).toBeVisible();
  const consumed = await tile.evaluate(button => {
    // Activate the button and interrupt it in the same task, before React can commit.
    button.focus();
    button.click();
    return ['Enter', 'r', 'Escape'].map(key =>
      !button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  });
  expect(consumed).toEqual([true, true, true]);
  await expect(threadTab(page, 'threads')).toHaveAttribute('aria-selected', 'true');
  await expect(fileTab(page, 'chat')).toHaveCount(0);
  await tile.press('Enter');
  await expect(viewer(page)).toBeVisible();
});

test('an HTML page from the chat opens in its tab, and Full screen and back leave no toast over the box', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await chatPane(page).locator('[data-attachment-name="landing.html"]').first().click();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page)).not.toHaveClass(/ib-full/);
    const strip = (await dock(page).locator('.ib-co-tabs').boundingBox())!;
    expect(Math.round((await viewer(page).boundingBox())!.y)).toBe(Math.round(strip.y + strip.height));
    const tabs = dock(page).locator('.ib-co-tabs');
    await expect(viewer(page).locator('.ib-vhead, .ib-vfoot')).toHaveCount(0);
    await expect(tabs.locator('[data-html-annotate-toggle]')).toBeVisible();
    await expect(tabs.locator('[data-annotations-sheet]')).toBeVisible();
    await tabs.locator('[data-full-view-more]').click();
    await page.locator('[data-file-list]').click();
    const grid = viewer(page).getByRole('grid', { name: 'Files in this thread' });
    await expect(grid).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(grid).toBeHidden();
    await expect(tabs.locator('[data-full-view-more]')).toBeFocused();
    const expand = tabs.locator('[data-co-wide-toggle]');
    await expand.click();
    await expect(expand).toHaveAttribute('aria-pressed', 'true');
    await expand.click();
    await expect(expand).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-inbox-toast]')).toHaveCount(0);
    await shots2(page, '6-chat-html-tab');

    // Returning to this tab must keep the live document, including any work in the page.
    const heading = viewer(page).frameLocator('iframe').first().locator('h1');
    await heading.evaluate(el => el.setAttribute('data-edited', 'true'));
    await threadTab(page, 'threads').click();
    await expect(dock(page).locator('[data-co-row]').first()).toBeVisible();
    await expect(tabs.locator('[data-html-annotate-toggle]')).toHaveCount(0);

    // Interrupt the first selected frame before the expensive file can take
    // over. No sleep or assumption about how fast a particular browser is.
    for (const input of ['Escape', 'Threads'] as const) {
      await fileTab(page, 'chat').evaluate((tab, input) => {
        const observer = new MutationObserver(() => {
          if (tab.getAttribute('aria-selected') !== 'true') return;
          observer.disconnect();
          // A click at the old row's position must not open it behind the file.
          const row = tab.closest('.ib-co-dock')!.querySelector<HTMLElement>('[data-co-row]')!;
          const bounds = row.getBoundingClientRect();
          const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          hit?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          if (input === 'Escape') tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          else tab.closest('[role="tablist"]')!.querySelector<HTMLElement>('[data-key="threads"]')!.click();
        });
        observer.observe(tab, { attributes: true, attributeFilter: ['aria-selected'] });
      }, input);
      await fileTab(page, 'chat').click();
      await expect(threadTab(page, 'threads')).toHaveAttribute('aria-selected', 'true');
      await expect(dock(page).locator('[data-co-row]').first()).toHaveAttribute('aria-expanded', 'false');
      await expect(fileTab(page, 'chat')).toBeVisible();
    }
    await fileTab(page, 'chat').click();
    await expect(heading).toHaveAttribute('data-edited', 'true');
    await expect(tabs.locator('[data-html-annotate-toggle]')).toBeVisible();
    await threadTab(page, 'threads').click();
    await closeOf(fileTab(page, 'chat')).click();
    await expect(dock(page).locator('iframe:not([data-co-strip] iframe)')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('desktop Back skips closed chat and worker files, including a full-screen visit', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    await page.goto(`${url}#settings/appearance`);
    await expect(page.locator('[data-settings-split-view]')).toBeVisible();
    await page.goto(`${url}#thread=${chat}`);
    await expect(dock(page)).toBeVisible();
    const length = () => page.evaluate(() => history.length);
    const before = await length();
    await chatPane(page).locator('[data-attachment-name="landing.png"]').first().click();
    await page.locator('[data-lightbox-more] > button').click();
    await page.locator('[data-lightbox-open-viewer]').click();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await viewer(page).focus();
    await page.keyboard.press('f');
    await expect(viewer(page)).toHaveClass(/ib-full/);
    await page.keyboard.press('Escape');
    await expect(viewer(page)).not.toHaveClass(/ib-full/);
    await reach(page, threadTab(page, 'threads'));
    await dock(page).locator(`[data-co-row="${worker}"]`).click();
    await dock(page).locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
    await dock(page).locator('[data-attachment-name="notes.md"]').first().click();
    await expect(fileTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    await closeOf(fileTab(page, worker)).click();
    await reach(page, fileTab(page, 'chat'));
    await closeOf(fileTab(page, 'chat')).click();
    await expect(fileTab(page, 'chat')).toHaveCount(0);
    expect(await length()).toBe(before);
    await page.goBack();
    await expect(page.locator('[data-settings-split-view]')).toBeVisible();
    await page.goForward();
    await expect(chatPane(page)).toBeVisible();
    await expect(threadTab(page, 'threads')).toHaveAttribute('aria-selected', 'true');
    await expect(viewer(page)).toHaveCount(0);
    await page.reload();
    await expect(chatPane(page)).toBeVisible();
    await expect(viewer(page)).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test('phone Back covers one screen of tabs and Forward respects a closed image', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    await page.goto(`${url}#thread=${chat}`);
    await chatPane(page).locator('[data-co-phone-toggle]').first().tap();
    await expect(dock(page)).toBeVisible();
    await page.goBack();
    await expect(chatPane(page)).toBeVisible();
    await page.goForward();
    await expect(dock(page)).toBeVisible();
    await dock(page).getByRole('button', { name: '‹ Chat' }).tap();
    await expect(chatPane(page)).toBeVisible();
    await chatPane(page).locator('[data-attachment-name="landing.png"]').first().tap();
    await page.locator('[data-lightbox-more] > button').tap();
    await page.locator('[data-lightbox-open-viewer]').tap();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await page.goBack();
    await expect(chatPane(page)).toBeVisible();
    await page.goForward();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await closeOf(fileTab(page, 'chat')).tap();
    await expect(fileTab(page, 'chat')).toHaveCount(0);
    await page.goBack();
    await expect(chatPane(page)).toBeVisible();
    await page.goForward();
    await expect(threadTab(page, 'threads')).toHaveAttribute('aria-selected', 'true');
    await expect(viewer(page)).toHaveCount(0);
  } finally {
    await page.close();
  }
});

test('with Open to the side on, the chat\'s file is still drawn in its tab', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#settings/appearance`);
    const toggle = page.locator('[data-settings-split-view] button[role="switch"]');
    if ((await toggle.getAttribute('aria-checked')) === 'false') await toggle.click();
    await expect(page.locator('[data-settings-split-view="on"]')).toHaveCount(1);
    await page.goto(`${url}#thread=${chat}`);
    await chatPane(page).locator('[data-attachment-name="landing.png"]').first().click();
    await page.locator('[data-lightbox-more] > button').click();
    await page.locator('[data-lightbox-open-viewer]').click();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    const view = page.locator('.ib-view').filter({ has: page.locator('img') }).first();
    const strip = (await dock(page).locator('.ib-co-tabs').boundingBox())!;
    const box = (await view.boundingBox())!;
    expect(Math.abs(box.y - (strip.y + strip.height))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.x - strip.x)).toBeLessThanOrEqual(9);
  } finally {
    await context.close();
  }
});

// The person, 2026-12-16: "I love the smaller width when I'm looking at the threads, but when I open a document or video I
// need to make the panel wider. Then I close it and the remaining tab is Threads ... I don't want the width to change every
// time I change a thread." Files share one width; Threads, and a thread opened from it, keep their own.
test('one edge resizes over an iframe; files keep one width and Threads its own, across a worker and reload', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 920 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const width = async () => Math.round((await dock(page).boundingBox())!.width);
  const edge = dock(page).getByRole('separator', { name: 'Threads width' });
  // The accessible separator sits on the zero-width border. Its child is the drag target.
  const handle = edge.locator('.ib-handle-hit');
  const file = viewer(page);
  const comments = dock(page).locator('.ib-co-tabs [data-annotations-sheet]');
  const panel = file.locator('.ib-apanel');
  const open = async (name: string, content: string) => {
    await chatPane(page).locator(`[data-attachment-name="${name}"]`).first().click();
    if (/\.(png|webm)$/.test(name)) {
      await page.locator('[data-lightbox-more] > button').click();
      await page.locator('[data-lightbox-open-viewer]').click();
    }
    await expect(file.locator(content).first()).toBeVisible();
    await expect(handle).toBeVisible();
  };
  try {
    // At 900 px the split fits with the left sidebar closed.
    await context.addCookies([{ url, name: 'plannotator-inbox-sidebar-open', value: 'false' }]);
    await page.goto(`${url}#thread=${chat}`);
    await open('landing.html', 'iframe');
    const box = (await dock(page).boundingBox())!;
    // One jump right into the iframe, then release over it before another move.
    await page.mouse.move(box.x + 3, box.y + 350);
    await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + 350);
    await page.mouse.up();
    await expect.poll(width).toBe(360);
    await expect(edge).toHaveAttribute('aria-valuenow', '360');
    await expect(panel).toBeHidden();
    await dock(page).locator('.ib-co-tabs [data-full-view-more]').click();
    await expect(page.getByRole('menuitem', { name: /Download/ }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    for (const [name, content] of [['landing.html', 'iframe'], ['landing.png', '.ib-imgstage img'], ['editor.webm', 'video'], ['layout.ts', '[data-code-view]'], ['outline.md', '.ib-docscroll']] as const) {
      if (name !== 'landing.html') await open(name, content);
      expect(await width()).toBe(360);
      await expect(panel).toBeHidden();
      await expect.poll(() => file.evaluate((root) => {
        const rect = root.getBoundingClientRect();
        const parts = root.querySelectorAll('.ib-vhead, .ib-vfoot, .ib-imgbar, .ib-ccard, .ib-docscroll, .ib-toolstrip, .ib-codehint, .ib-video, iframe');
        return [...parts].filter((part) => {
          const b = part.getBoundingClientRect();
          return b.width && (b.left < rect.left - 1 || b.right > rect.right + 1 || part.scrollWidth > part.clientWidth + 1);
        }).map((el) => el.className);
      })).toEqual([]);
      await dock(page).screenshot({ path: join(shots, `360-${name}.png`) });
    }
    await comments.click();
    await expect(panel).toBeVisible();
    expect((await file.locator('.ib-docarea').boundingBox())!.width).toBeGreaterThan(350);
    await edge.press('End');
    const wide = await width();
    expect(wide).toBeGreaterThan(780);
    await expect(panel).toBeVisible();
    await expect.poll(async () => Math.round((await file.locator('.ib-docarea').boundingBox())!.width)).toBe(wide - 301);
    // Threads never took the files' width: it is back at its own.
    await reach(page, threadTab(page, 'threads'));
    await expect.poll(width).toBe(480);
    await dock(page).locator(`[data-co-row="${worker}"]`).click();
    await dock(page).locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
    await expect(threadTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    expect(await width()).toBe(480);
    await dock(page).locator('[data-attachment-name="notes.md"]').first().click();
    await expect(panel).toBeVisible();
    await expect.poll(width).toBe(wide);
    await edge.press('Home');
    await expect.poll(width).toBe(360);
    // The panel widens as the file closes: it is never handed to paint at that width with the narrow one's tabs.
    const folded = await page.evaluateHandle(() => {
      const panel = document.querySelector<HTMLElement>('.ib-co-dock')!;
      const seen: string[] = [];
      new MutationObserver(() => {
        const at = Math.round(panel.getBoundingClientRect().width);
        if (at === 480 && !panel.querySelector('[role="tab"][data-key="threads"]')!.checkVisibility()) seen.push('Threads folded at 480');
      }).observe(panel, { subtree: true, childList: true, attributes: true });
      return seen;
    });
    await closeOf(fileTab(page, worker)).click();
    await expect(threadTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(width).toBe(480);
    expect(await folded.jsonValue()).toEqual([]);
    await reach(page, fileTab(page, 'chat'));
    await expect(panel).toBeVisible();
    await expect.poll(width).toBe(360);
    await page.reload();
    await expect(file).toBeVisible();
    await expect(comments).toHaveAttribute('aria-expanded', 'false');
    expect(await width()).toBe(360);
    await reach(page, threadTab(page, 'threads'));
    await expect.poll(width).toBe(480);
    await reach(page, fileTab(page, 'chat'));
    await expect(file).toBeVisible();
    await expect.poll(width).toBe(360);
    // Narrower than the ordinary thread split, still wide enough for the coordinator split.
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(handle).toBeVisible();
    await expect(chatPane(page)).toBeVisible();
    await expect(file).not.toHaveClass(/ib-full/);
    expect(await inside(file, dock(page))).toBe(true);
  } finally {
    await context.close();
  }
});

test('empty HTML comments start closed and can always be closed again beside a coordinator or ordinary thread', async ({ browser }) => {
  const ordinary = await tool({ subject: 'Preview', body: 'Check this page.', agent_host: 'pi', agent_session: 'ses-pi-preview', attachments: ['design/landing.html'] });
  const { attachments } = await (await fetch(new URL(`/api/inbox/threads/${ordinary.thread_id}/attachments`, url))).json();
  for (const place of ['coordinator', 'thread'] as const) {
    const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    try {
      if (place === 'coordinator') {
        await page.goto(`${url}#thread=${chat}`);
        await dock(page).getByRole('separator', { name: 'Threads width' }).press('End');
        await chatPane(page).locator('[data-attachment-name="landing.html"]').first().click();
      } else {
        await page.goto(`${url}#thread=${ordinary.thread_id}&file=${attachments[0].id}&view=side`);
      }
      const file = page.locator('[data-attachment-pane]');
      await expect(file.frameLocator('iframe').first().getByRole('heading')).toBeVisible();
      await expect(file).not.toHaveClass(/ib-full|ib-fold/);
      const toggle = (place === 'coordinator' ? dock(page).locator('.ib-co-tabs') : file).getByRole('button', { name: 'Comments, 0', exact: true });
      const column = file.locator('.ib-apanel');
      await expect(toggle).toBeInViewport();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(column).toBeHidden();
      await (place === 'coordinator' ? dock(page) : file).screenshot({ path: join(shots, `empty-${place}.png`) });
      await toggle.click();
      await expect(column).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await toggle.click();
      await expect(column).toBeHidden();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    } finally {
      await page.close();
    }
  }
});

test('six goals keep readable beginnings, a stable desktop header and the picture above the goal', async ({ browser }) => {
  const origin = new URL(url).origin;
  const { serverSession } = await (await fetch(origin + '/api/inbox/health')).json();
  const wrote = await fetch(origin + '/api/inbox/messages/' + chat + '/reply', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverSession, idempotency_key: 'release-checks', words: 'Check the release and compare the landing page.' }),
  });
  expect(wrote.status, await wrote.clone().text()).toBe(200);
  const from = (await wrote.json()).reply.id;
  // Keep hero.png and cards.png unattached for the open-by-path cases below.
  for (const image of ['hero.png', 'cards.png']) {
    copyFileSync(join(folder, 'design', image), join(folder, 'design', 'goal-' + image));
  }
  const filename = 'release-checklist-arm-builds.md';
  writeFileSync(join(folder, 'design', filename), '# ARM runner migration plan\n\nMove the nightly first, then the release builds.');
  const proof = await tool({ reply_to: chat, body: 'The new landing page and the migration plan.', agent_host: 'pi', agent_session: PI,
    attachments: ['design/goal-hero.png', 'design/goal-cards.png', 'design/' + filename] });
  const names = ['Faster cold start', 'Check nightly logs', 'Hold the download page', 'Move the ARM runner', 'Move the docs with a command to copy', 'Rate limits for the webhook endpoints'];
  for (const [i, name] of names.entries()) {
    const reply = await coordinator({ verb: 'ask', key: 'release-' + i, name, from, state: i === 0 ? 'complete' : 'in-progress',
      ...(i === 0 ? { result: 'The landing page now loads in half the time.', show: proof.message_id + '/1,' + proof.message_id + '/2' } : {}) });
    expect(reply.json?.name, reply.error).toBe(name);
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '#thread=' + chat);
    const strip = dock(page).locator('.ib-co-tabs');
    const title = chatPane(page).locator('.ib-co-head-name');
    await expect(title).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const x = (await title.boundingBox())!.x;
    for (const i of names.keys()) {
      if (i) await threadTab(page, 'threads').click();
      await dock(page).locator(`[data-co-ask="release-${i}"]`).click({ position: { x: 40, y: 16 } });
      await expect(threadTab(page, 'goal:release-' + i)).toHaveAttribute('aria-selected', 'true');
    }
    const picker = strip.locator('[data-co-pick]');
    await expect(picker).toHaveText('6');
    const readable = async () => {
      const list = strip.getByRole('tablist');
      expect.soft(await list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      for (const label of await list.locator('.pn-space-tab-name:visible').all()) {
        // The first six characters must be in view, even next to another long title.
        const room = await label.evaluate(el => {
          const range = document.createRange();
          const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
          range.setStart(text, 0);
          range.setEnd(text, Math.min(6, text.textContent!.length));
          const first = range.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return first.left >= box.left - 1 && first.right <= box.right + 1 && first.width > 0;
        });
        expect.soft(room, await label.textContent() ?? '').toBe(true);
      }
    };
    await readable();
    await page.screenshot({ path: join(shots, 'six-goals.png') });
    await chatPane(page).locator(`[data-attachment-name="${filename}"]`).first().click();
    await expect(viewer(page)).toContainText('ARM runner migration plan');
    await expect(picker).toHaveText('7');
    await readable();
    expect.soft((await title.boundingBox())!.x).toBe(x);
    expect.soft(await chatPane(page).locator('[data-file-back]').count()).toBe(0);
    expect.soft(await chatPane(page).getByRole('button', { name: 'Close the thread', exact: true }).isVisible()).toBe(true);
    await page.screenshot({ path: join(shots, 'six-goals-file.png') });
    await picker.click();
    await page.locator('[data-co-option="goal:release-0"]').click();
    const goal = page.locator('[data-goal="release-0"]');
    const image = goal.locator('.ib-goal-media img');
    await expect(image).toBeVisible();
    await image.click();
    const overlay = page.locator('[data-image-lightbox]');
    await expect(overlay).toBeVisible();
    const enlarged = overlay.locator('[data-lightbox-image]');
    await expect(enlarged).toHaveCSS('opacity', '1');
    await expect.poll(() => enlarged.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(1000);
    await page.screenshot({ path: join(shots, 'goal-picture.png') });
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await expect(goal).toBeVisible();
    await page.screenshot({ path: join(shots, 'goal-after-escape.png') });
    await expect(picker).toHaveText('7');

    // Leave both kinds of file open. A return visit restores all the tabs
    // without adding a file to the address or bringing back a dismissed one.
    await threadTab(page, 'threads').click();
    await dock(page).locator(`[data-co-row="${worker}"]`).click();
    await dock(page).locator(`[data-co-peek="${worker}"] .ib-co-open-thread`).click();
    await dock(page).locator('[data-attachment-name="notes.md"]').first().click();
    await expect(fileTab(page, worker)).toHaveAttribute('aria-selected', 'true');
    const visit = async () => {
      await page.goto(url + '#settings/appearance');
      await expect(page.locator('[data-settings-split-view]')).toBeVisible();
      await page.goBack();
      await expect(chatPane(page)).toBeVisible();
    };
    await visit();
    await expect(picker).toHaveText('9');
    await picker.click();
    await expect(page.locator('[data-co-option]')).toHaveCount(11);
    await page.screenshot({ path: join(shots, 'tabs-on-return.png') });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-co-option]')).toHaveCount(0);
    const pick = async (key: string) => {
      await picker.click();
      await page.locator(`[data-co-option="${key}"]`).click();
      await expect(threadTab(page, key)).toHaveAttribute('aria-selected', 'true');
    };
    await pick('goal:release-0');
    await expect(goal).toBeVisible();
    await pick('file:' + worker);
    await expect(dock(page).locator('.ib-co-worker .ib-view')).toContainText('The hero is shorter.');
    await closeOf(fileTab(page, worker)).click();
    await pick('file:chat');
    await expect(viewer(page)).toContainText('ARM runner migration plan');
    await closeOf(fileTab(page, 'chat')).click();
    await visit();
    await expect(picker).toHaveText('7');
    await expect(strip.locator('[data-key^="file:"]')).toHaveCount(0);
    await page.reload();
    await expect(dock(page)).toBeVisible();
    await expect(strip.locator('[role="tab"]:not([data-key="context"])')).toHaveCount(1);
  } finally {
    await page.close();
  }
});

// Last: an `opened` stays fresh for two minutes, and a window loaded in that time opens it again.
// A reload in the same window after an explicit close must leave the tab closed.
test('the coordinator opens a picture by its path: on a computer its tab opens at once', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    // Open to the side back off (the test before turned it on).
    await page.goto(`${url}#settings/appearance`);
    const toggle = page.locator('[data-settings-split-view] button[role="switch"]');
    if ((await toggle.getAttribute('aria-checked')) === 'true') await toggle.click();
    await expect(page.locator('[data-settings-split-view="off"]')).toHaveCount(1);
    await page.goto(`${url}#thread=${chat}`);
    await expect(dock(page)).toBeVisible({ timeout: 30_000 });
    // The person is in the chat: the agent's open does not take their focus.
    const here = chatPane(page).getByRole('textbox').first();
    await here.focus();
    const answer = await coordinator({ verb: 'open', path: join(folder, 'design', 'hero.png') });
    expect(answer.text).toMatch(/^Opened hero\.png in the tabs beside your chat\./);
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
    await expect(here).toBeFocused();
    await expect(fileTab(page, 'chat')).toHaveText('hero.png');
    await expect(viewer(page).locator('img').first()).toBeVisible();
    expect(route(page)).toContain('ref=');
    const strip = (await dock(page).locator('.ib-co-tabs').boundingBox())!;
    const view = (await viewer(page).boundingBox())!;
    expect(Math.round(view.y)).toBe(Math.round(strip.y + strip.height));
    await shots2(page, '4-open-picture-tab');
    await closeOf(fileTab(page, 'chat')).click();
    await expect(viewer(page)).toHaveCount(0);
    await page.reload();
    await expect(dock(page)).toBeVisible();
    await expect(threadTab(page, 'threads')).toHaveAttribute('aria-selected', 'true');
    await expect(fileTab(page, 'chat')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('the coordinator opens a picture on a phone: the chat stays, "… is open · View" opens it', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await expect(chatPane(page)).toBeVisible({ timeout: 30_000 });
    const line = page.locator('[data-co-opened]');
    await coordinator({ verb: 'open', path: join(folder, 'design', 'cards.png') });
    await expect(line).toHaveText('cards.png is open · View', { timeout: 15_000 });
    await expect(line).toBeInViewport();
    await expect(viewer(page)).toHaveCount(0);
    await page.screenshot({ path: join(shots, '5-phone-open-line.png') });
    await line.getByRole('button', { name: 'View' }).tap();
    await expect(line).toHaveCount(0);
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    await expect(viewer(page).locator('img').first()).toBeVisible();
    await page.screenshot({ path: join(shots, '5b-phone-open-viewed.png') });
  } finally {
    await context.close();
  }
});

test('opening and closing a file beside a coordinator draft keeps the reply box still on every frame', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  try {
    await page.goto(`${url}#thread=${chat}`);
    await expect(dock(page)).toBeVisible();
    const pane = chatPane(page);
    const box = pane.locator('.ib-pfoot .ib-rbox');
    const field = box.locator('textarea').first();
    if (!await field.isVisible()) await pane.locator('[data-reply-button]').first().click();
    const draft = 'Keep this draft while I read the outline.';
    await field.fill(draft);
    const file = pane.locator('[data-attachment-name="outline.md"]').first();
    const tab = fileTab(page, 'chat');
    // After the goals and their proof arrive, the earlier outline may be folded.
    const earlier = pane.locator('[data-fold-step]').first();
    if (await earlier.isVisible()) await earlier.click();
    await expect(file).toBeVisible();
    await file.scrollIntoViewIfNeeded();

    // A file used to change the split and fold the sidebar on separate frames.
    // Matching widths at the two endpoints alone would miss the reversal.
    const watch = await box.evaluateHandle(el => {
      const read = () => {
        const { x, width } = el.getBoundingClientRect();
        return { left: Math.round(x), width: Math.round(width), draft: el.querySelector('textarea')?.value };
      };
      const frames = [read()];
      let raf: number;
      const sample = () => {
        frames.push(read());
        raf = requestAnimationFrame(sample);
      };
      raf = requestAnimationFrame(sample);
      return async (stop: boolean) => {
        // Include the sidebar spring's tail after the tab has changed.
        const start = performance.now();
        while (performance.now() - start < 500) await new Promise<number>(resolve => requestAnimationFrame(resolve));
        if (stop) cancelAnimationFrame(raf);
        return frames.splice(0);
      };
    });
    // The strip answers before opening the document. A fast machine can hide the difference
    // in wall time, so sample the first frame after the click, before the viewer takes focus.
    const first = await file.evaluateHandle(el => ({ tab: new Promise<string | null>(resolve => {
      el.addEventListener('click', () => requestAnimationFrame(() => {
        const label = document.querySelector('.ib-co-tabs [data-key="file:chat"][aria-selected="true"]');
        resolve(document.querySelector('.ib-co-panel [data-attachment-pane]') ? null : label?.textContent ?? null);
      }), { once: true });
    }) }));
    await file.click();
    expect(await first.evaluate(result => result.tab)).toBe('outline.md');
    await expect(tab).toHaveText('outline.md');
    await expect(viewer(page)).toBeVisible();
    const opening = await watch.evaluate(read => read(false));
    await closeOf(tab).click();
    await expect(tab).toHaveCount(0);
    const closing = await watch.evaluate(read => read(true));
    await expect(field).toHaveValue(draft);
    const initial = opening[0];
    expect(initial.draft).toBe(draft);
    expect(initial.width).toBeGreaterThan(0);
    for (const [action, frames] of Object.entries({ opening, closing })) {
      expect(frames.length).toBeGreaterThan(1);
      for (const [i, frame] of frames.entries()) expect(frame, `${action} frame ${i}`).toEqual(initial);
    }
  } finally {
    await page.close();
  }
});

test('agent opens keep typing in chat, Search and a worker including remembered tabs', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const path = join(folder, 'typing.md');
  writeFileSync(path, 'A file by path');
  try {
    await coordinatorTyping(page, url, chat, worker, other, path, async what => {
      const result = await coordinator({ verb: 'open', ...what });
      expect(result.json?.at, result.error).toBeTruthy();
    });
  } finally {
    await page.close();
  }
});

test('a scripted report stops behind Threads and returns without uploading again', async ({ browser }) => {
  writeFileSync(join(folder, 'counter.html'), '<button onclick="this.textContent=42">Start</button>');
  await tool({ reply_to: chat, body: 'Try the counter.', agent_host: 'pi', agent_session: PI, attachments: ['counter.html'] });
  const page = await browser.newPage({ viewport: { width: 1900, height: 1040 } });
  try {
    let uploads = 0;
    page.on('request', request => { if (request.url().endsWith('/pages')) uploads++; });
    await page.goto(`${url}#thread=${chat}`);
    await chatPane(page).locator('[data-attachment-name="counter.html"]').first().click();
    const button = viewer(page).frameLocator('iframe').first().locator('button');
    await button.click();
    await expect(button).toHaveText('42');
    await threadTab(page, 'threads').click();
    await expect(dock(page).locator('iframe:not([data-co-strip] iframe)')).toHaveCount(0);
    await fileTab(page, 'chat').click();
    await expect(button).toHaveText('Start');
    expect(uploads).toBe(1);
  } finally {
    await page.close();
  }
});

// The person, 2026-12-20: "it feels like there's some type of like vertical scroll within that small little frame where the
// artifacts show. There shouldn't be any vertical scrolling." A trackpad's swipe up or down carries a little sideways: over
// the strip it moved the tiles and left the list where it was.
test('a swipe up or down over the artifacts strip moves the Threads list; a sideways one moves the tiles', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await threadTab(page, 'threads').click();
    const strip = dock(page).locator('[data-co-strip] ul');
    await expect(strip.locator('li').first()).toBeVisible({ timeout: 30_000 });
    // Rows enough that the list scrolls.
    await page.addStyleTag({ content: '.ib-co-rows::after { content: ""; display: block; height: 3000px; }' });
    const list = dock(page).locator('.ib-co-scroll').first();
    expect(await strip.evaluate((el) => [getComputedStyle(el).overflowY, el.scrollHeight - el.clientHeight])).toEqual(['hidden', 0]);
    const box = (await strip.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(6, 100);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
    expect(await strip.evaluate((el) => [el.scrollTop, el.scrollLeft])).toEqual([0, 0]);
    await list.evaluate((el) => { el.scrollTop = 0; });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(150, 4);
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});

// On a phone the tab's verdict sits in the full-view dock, which takes no presses: Approve did nothing, Contents under it.
test("a phone: Approve on the chat's file that waits for approval sends the verdict, clear of Contents", async ({ browser }) => {
  writeFileSync(join(folder, 'design', 'retry-spec.md'), '# Retry spec\n\n## Schedule\n\nFour tries over 14 days.\n\n## Stopping\n\nThe subscription pauses.\n');
  await tool({ reply_to: chat, body: 'The retry spec, for your yes.', agent_host: 'pi', agent_session: PI, approval: 'design/retry-spec.md' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    const tile = chatPane(page).locator('[data-attachment-name="retry-spec.md"]').first();
    await tile.tap();
    await expect(fileTab(page, 'chat')).toHaveAttribute('aria-selected', 'true');
    const approve = viewer(page).locator('[data-approval-primary]');
    const contents = viewer(page).locator('[data-contents-open]');
    await expect(approve).toBeVisible();
    await expect(contents).toBeVisible();
    const [a, c] = [(await approve.boundingBox())!, (await contents.boundingBox())!];
    expect(a.y >= c.y + c.height || c.y >= a.y + a.height || a.x >= c.x + c.width || c.x >= a.x + a.width).toBe(true);
    await approve.tap({ timeout: 5_000 });
    await expect(viewer(page).locator('[data-approval-done]')).toHaveText('Approved');
    await dock(page).getByRole('button', { name: '‹ Chat' }).tap();
    await expect(tile.locator('[data-approval="approved"]')).toHaveText('Approved');
  } finally {
    await context.close();
  }
});
