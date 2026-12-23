/**
 * A coordinator's page ("Instructions and setup", docs/agent-guides/inbox-coordinator.md) on a phone, in WebKit against
 * the compiled binary. Its header was wider than the screen and its Back button, focused on open, sat past the edge: the
 * whole page opened pushed off to the left with no way to drag it back.
 *
 * At 320, 390 and 430 px and on its side, light and dark: nothing is past an edge, every control can be tapped, the
 * agent sheet and project picker keep their choices, Save can be reached above the keyboard, Back returns to the chat.
 *
 * Pictures: PLANNOTATOR_COORDINATOR_PAGE_SHOTS (default .local/proof/coordinator-page-phone).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { expect, test, type Page } from './inbox-test';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_COORDINATOR_PAGE_SHOTS ?? join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'coordinator-page-phone'));
const LONG = 'harbor-website-and-documentation-for-partners';
const INSTRUCTIONS = 'Keep me posted in plain words.\n\nMerge fixes once they are reviewed and green. Show me anything that changes a screen first, with before and after pictures.\n\nThe list is at https://example.com/a/very/long/address/that/does/not/break/anywhere/at/all.';

let url = '';
let chat = '';

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('inbox-coordinator-page-phone-');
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
  const origin = `http://127.0.0.1:${port}`;
  const send = async (project: string, session: string, subject: string, body: string): Promise<string> => {
    mkdirSync(join(home, project), { recursive: true });
    const folder = realpathSync(join(home, project));
    spawnSync('/usr/bin/git', ['init', '-q'], { cwd: folder, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    const res = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'pi', agent_session: session, subject, body } } }),
    });
    const text = await res.text();
    const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6);
    return (JSON.parse(json) as { result: { structuredContent: { thread_id: string } } }).result.structuredContent.thread_id;
  };
  await send('fox', 'ses-fox', 'Docs search', 'The index is half the size now.');
  chat = await send(LONG, 'ses-release', 'Release week across the website and docs', 'Three threads are moving.');
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const pane = (page: Page) => page.locator(`section.ib-pane[data-thread-id="${chat}"]:not(.ib-co-page)`);
const setup = (page: Page) => page.locator(`[data-coordinator-page="${chat}"]`);

/** Past a side edge, or a control too small or covered: what a finger cannot read or tap. */
const faults = (page: Page, root: string) =>
  page.evaluate((root) => {
    const width = document.documentElement.clientWidth;
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(`${root}, ${root} *`)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const what = `${el.tagName} ${el.className} "${(el.textContent ?? '').slice(0, 24)}"`;
      // Words cut with "…" are drawn inside their box, so a box past the edge is always a fault.
      const style = getComputedStyle(el);
      if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1) bad.push(`scrolls sideways (${el.scrollWidth} in ${el.clientWidth}): ${what}`);
      if (r.left < -0.5 || r.right > width + 0.5) bad.push(`past the edge (${Math.round(r.left)}..${Math.round(r.right)} of ${width}): ${what}`);
      // A thread's name in an activity line is a link inside a sentence; its line is the target.
      if (!el.matches('button:not(.ib-co-link), [role^="menuitem"], [role="option"]')) continue;
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
      const box = el.closest('.ib-co-pagebody, .ib-pm, .ib-cp-list')?.getBoundingClientRect();
      if (y < 0 || y > innerHeight || (box && (y < box.top || y > box.bottom))) continue;
      // A 44 px touch around its middle, drawn that tall or not.
      for (const at of [y - 21, y, y + 21]) {
        if (at < 0 || at > innerHeight || (box && (at < box.top || at > box.bottom))) continue;
        const hit = document.elementFromPoint(x, at);
        if (!hit || !el.contains(hit)) bad.push(`a touch ${at - y} px from its middle lands on ${hit?.className ?? 'nothing'}: ${what}`);
      }
    }
    return bad;
  }, root);

/** iOS 26 Safari's keyboard, as inbox-ios-keyboard-shell.spec.ts replays it: the visual viewport and innerHeight lose it. */
const keyboardUp = (page: Page) =>
  page.evaluate(async () => {
    const vv = window.visualViewport!;
    const top = Math.round(window.innerHeight * 0.58);
    Object.defineProperty(vv, 'height', { configurable: true, get: () => top });
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => top });
    vv.dispatchEvent(new Event('resize'));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))));
    return top;
  });

/** The chat a coordinator (made once), with the person's instructions and its settings as they start. */
async function makeCoordinator(page: Page): Promise<void> {
  await page.evaluate(
    async ([thread, instructions]) => {
      const post = (path: string, body: object) => fetch(`/api/inbox/coordinators${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const read = async () => (await (await fetch('/api/inbox/coordinators')).json()) as { serverSession: string; coordinators: { id: string }[] };
      const { serverSession, coordinators } = await read();
      if (coordinators.length === 0) await post('', { thread_id: thread, serverSession });
      const id = (await read()).coordinators[0]!.id;
      await post(`/${id}/instructions`, { instructions, serverSession });
      await post(`/${id}/settings`, { settings: { starts_with: null, looks_after: 'all' }, serverSession });
    },
    [chat, INSTRUCTIONS] as const,
  );
}

async function openPage(page: Page): Promise<void> {
  await pane(page).locator('[data-thread-more]').tap();
  await page.getByRole('menuitem', { name: 'Instructions and setup' }).tap();
  await expect(setup(page)).toBeVisible();
}

const SIZES = [
  { name: '320', width: 320, height: 568 },
  { name: '390', width: 390, height: 780 },
  { name: '430', width: 430, height: 860 },
  { name: 'side', width: 844, height: 390 },
];
for (const { name, width, height } of SIZES)
  for (const colorScheme of ['light', 'dark'] as const)
    test(`${name} ${colorScheme}: the page opens in place, its phone pickers keep their choices, and it can be edited and left`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const shot = async (what: string) => {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `${name}-${colorScheme}-${what}.png`) });
      };
      // An activity line with one long word, as a coordinator's own "told" words can have.
      await page.route(/\/api\/inbox\/coordinators(\?|$)/, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const wire = (await response.json()) as { coordinators: { activity?: object[] }[] };
        for (const c of wire.coordinators) c.activity = [{ kind: 'told', at: new Date().toISOString(), text: `Told it: see ${'harbor_release_notes_'.repeat(6)}`, thread_id: null }];
        await route.fulfill({ response, json: wire });
      });
      try {
        await page.goto(`${url}#thread=${chat}`);
        await expect(pane(page)).toBeVisible({ timeout: 30_000 });
        await makeCoordinator(page);
        await page.reload();
        await expect(pane(page)).toBeVisible({ timeout: 30_000 });
        await openPage(page);
        await expect(setup(page).locator('[data-co-back]')).toBeFocused();
        // Pointed at (a tap leaves the pointer there), a section's words keep their color.
        const runs = setup(page).getByRole('heading', { name: 'How it runs' });
        const color = () => runs.evaluate((el) => getComputedStyle(el).color);
        await page.mouse.move(2, 2);
        const plain = await color();
        await runs.hover();
        expect(await color()).toBe(plain);
        await setup(page).locator('.ib-co-pagebody').evaluate((el) => el.scrollTo(0, 0));
        await shot('open');
        expect(await faults(page, '[data-coordinator-page]')).toEqual([]);

        // The end of the page can be read: Recent activity, under Stop coordinator.
        await setup(page).getByRole('heading', { name: 'Recent activity' }).scrollIntoViewIfNeeded();
        await expect(setup(page).getByRole('heading', { name: 'Recent activity' })).toBeInViewport();
        await expect(setup(page).getByText('harbor_release_notes_')).toBeVisible();
        expect(await faults(page, '[data-coordinator-page]')).toEqual([]);

        const agent = setup(page).getByRole('button', { name: /^Starts new threads with:/ });
        await agent.tap();
        const menu = page.locator('.ib-pm-pos[data-phone] .ib-pm');
        await expect(menu).toBeVisible();
        await shot('menu');
        expect(await faults(page, '.ib-pm')).toEqual([]);
        await menu.getByRole('menuitemradio', { name: 'Vibe', exact: true }).tap();
        await expect(menu).toHaveCount(0);
        await expect(agent).toHaveAccessibleName('Starts new threads with: Vibe');

        const looks = setup(page).getByRole('button', { name: /^Looks after:/ });
        await looks.tap();
        const picker = setup(page).locator('[data-compose-folders][data-phone]');
        const all = picker.getByRole('option', { name: /^All projects/ });
        await expect(all).toHaveAttribute('aria-selected', 'true');
        await expect(picker.getByRole('option', { name: new RegExp('^' + LONG) })).toHaveAttribute('aria-selected', 'true');
        expect(await faults(page, '[data-compose-folders]')).toEqual([]);
        // Turning off All leaves the coordinator's own long-named project selected.
        await all.tap();
        await expect(all).toHaveAttribute('aria-selected', 'false');
        await shot('projects');
        const back = picker.getByRole('button', { name: 'Back' });
        if (name === 'side') await back.press('Enter');
        else await back.tap();
        await expect(picker).toHaveCount(0);
        await expect(looks).toHaveAccessibleName(`Looks after: ${LONG}`);
        await shot('chosen');
        expect(await faults(page, '[data-coordinator-page]')).toEqual([]);

        await setup(page).locator('[data-co-edit]').tap();
        const field = setup(page).getByRole('textbox', { name: 'Your instructions' });
        await expect(field).toBeFocused();
        expect(await faults(page, '[data-coordinator-page]')).toEqual([]);
        const top = await keyboardUp(page);
        await setup(page).locator('[data-co-save]').scrollIntoViewIfNeeded();
        const save = (await setup(page).locator('[data-co-save]').boundingBox())!;
        expect(save.y + save.height, 'Save is above the keyboard').toBeLessThanOrEqual(top);
        await shot('editing');
        await field.fill(`Plain words only, ${name} ${colorScheme}.`);
        await setup(page).locator('[data-co-save]').tap();
        await expect(setup(page).locator('.ib-co-instr')).toHaveText(`Plain words only, ${name} ${colorScheme}.`);

        await setup(page).locator('[data-co-back]').tap();
        await expect(setup(page)).toHaveCount(0);
        await expect(pane(page)).toBeVisible();
      } finally {
        await context.close();
      }
    });

test('a window that crosses between the phone and the desktop layout keeps focus on Back', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 430, height: 860 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(`${url}#thread=${chat}`);
    await expect(pane(page)).toBeVisible({ timeout: 30_000 });
    await makeCoordinator(page);
    await page.reload();
    await expect(pane(page)).toBeVisible({ timeout: 30_000 });
    await pane(page).locator('[data-thread-more]').click();
    await page.getByRole('menuitem', { name: 'Instructions and setup' }).click();
    const back = setup(page).locator('[data-co-back]');
    await expect(back).toBeFocused();
    await page.setViewportSize({ width: 1000, height: 860 });
    await expect(back).toHaveText('Back to chat');
    await expect(back).toBeFocused();
    await page.setViewportSize({ width: 430, height: 860 });
    await expect(back).toHaveAccessibleName('Back to Release week across the website and docs');
    await expect(back).toBeFocused();
    // The desktop app draws its own window buttons over the page's top left: Back starts after them.
    await page.evaluate(() => document.documentElement.style.setProperty('--pn-window-controls-width', '80px'));
    expect((await back.boundingBox())!.x).toBeGreaterThanOrEqual(80);
  } finally {
    await context.close();
  }
});
