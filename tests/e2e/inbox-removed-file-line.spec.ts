/**
 * A removed file is one struck line in its tile's place: no frame, no Open, no ⋯. When files in the trash become
 * removed while the thread is open, the block above gets shorter and the message being read does not move.
 *
 * In Trash, Restore never covers a tile's words at any window width.
 *
 * Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { installFakePi } from '../helpers/fake-pi';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const LOG = 'berth-board-replay-from-the-night-shift-harbour-master-session-2026-12-18-final.log';
let url = '', base = '', thread = '';
const agents: SimAgent[] = [];
const keys: Record<string, string> = {};

async function windowPost(path: string, body: Record<string, unknown>): Promise<number> {
  const session = ((await (await fetch(`${base}/api/inbox/artifacts?limit=1`)).json()) as { serverSession?: string }).serverSession ?? '';
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ serverSession: session, ...body }) });
  return res.status;
}

async function picture(browser: Browser, file: string, title: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  await page.setContent(`<body style="margin:0;background:#16202c;color:#e6e7ea;font:600 40px system-ui;display:grid;place-items:center;height:100vh">${title}</body>`);
  writeFileSync(file, await page.screenshot());
  await page.close();
}

test.setTimeout(240_000);

test.beforeAll(async ({ browser }) => {
  const root = inboxScratch('plannotator-removed-line-');
  const bin = join(root, 'bin'), dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), bin, dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  const fake = installFakePi({ bin, state: join(root, 'fake-pi'), home });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`, PLANNOTATOR_TEST_SANDBOX: root, HOME: home, SHELL: fake.shell, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', NO_ANON_PING: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/$/, '');
  rememberInboxOf(dataDir);
  base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const harbor = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(harbor, 'design'), { recursive: true });
  for (const name of ['berth-board', 'berth-board-old', 'night-shift']) await picture(browser, join(harbor, `design/${name}.png`), name);
  writeFileSync(join(harbor, 'design', LOG), 'replay ok\n');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  agents.push(claude);
  const send = (args: Record<string, unknown>) => claude.send(args as Parameters<SimAgent['send']>[0]) as Promise<Record<string, unknown>>;
  const first = await send({ project_path: harbor, subject: 'Berth board layouts', body: 'The layouts I tried.', attachments: ['design/berth-board.png', 'design/berth-board-old.png', 'design/night-shift.png', `design/${LOG}`] });
  thread = String(first.thread_id);
  await send({ project_path: harbor, reply_to: String(first.message_id), body: `The one to read.\n\n${'The first layout keeps the berths in lanes. '.repeat(30)}` });
  for (let n = 0; n < 4; n++) await send({ project_path: harbor, reply_to: String(first.message_id), body: `Note ${n}.\n\n${'More on the night shift. '.repeat(40)}` });
  const got = (await (await fetch(`${base}/api/inbox/artifacts?view=all&archived=include&limit=200`)).json()) as { artifacts: { key: string; attachment: { name: string } | null }[] };
  for (const row of got.artifacts) if (row.attachment) keys[row.attachment.name] = row.key;
  for (const name of ['berth-board-old.png', 'night-shift.png', LOG]) expect(await windowPost('/api/inbox/artifact-marks', { thread_id: thread, key: keys[name], trashed: true })).toBe(200);
});

test.afterAll(async () => {
  for (const a of agents) await a.close().catch(() => {});
  await removeInboxScratch();
});

test("Trash: Restore takes no room at rest; hovered or focused, only the name makes room and nothing moves", async ({ page }) => {
  await page.route(/\/api\/inbox\/artifacts\?.*view=trash/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { artifacts: { mark?: { days_left?: number } }[] };
    body.artifacts.forEach((row, i) => row.mark && (row.mark.days_left = [30, 1, 0][i % 3]));
    await route.fulfill({ response: res, json: body });
  });
  for (const width of [1900, 1000, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${url}#artifacts=trash`);
    const tiles = page.locator('[data-artifacts-shelf="trash"] .ib-wall-cell');
    await expect(tiles).toHaveCount(3, { timeout: 15_000 });
    for (const [i, tile] of (await tiles.all()).entries()) {
      const restore = tile.locator('[data-artifact-restore]');
      await page.mouse.move(2, 2);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const rest = await tile.evaluate((cell) => {
        const nm = cell.querySelector<HTMLElement>('.ib-wall-cap-nm')!;
        const whole = nm.scrollWidth <= nm.clientWidth || Math.abs(nm.clientWidth - nm.parentElement!.clientWidth) < 1;
        return { whole, sub: cell.querySelector('.ib-wall-cap-sub')!.getBoundingClientRect().top, h: cell.getBoundingClientRect().height };
      });
      expect(rest.whole, `${width} px, tile ${i}: the name uses the whole line at rest`).toBe(true);
      if (i === 0) {
        await page.mouse.move(2, 2);
        await restore.focus();
      } else await tile.hover();
      await expect(restore).toHaveCSS('opacity', '1');
      const clash = await tile.evaluate((cell) => {
        const button = cell.querySelector('[data-artifact-restore]')!.getBoundingClientRect();
        return [...cell.querySelectorAll<HTMLElement>('.ib-wall-cap-nm, .ib-wall-cap-sub')].flatMap((words) => {
          const box = words.getBoundingClientRect();
          const over = Math.min(box.right, button.right) - Math.max(box.left, button.left) > 0.5 && Math.min(box.bottom, button.bottom) - Math.max(box.top, button.top) > 0.5;
          const cut = words.classList.contains('ib-wall-cap-sub') && words.scrollWidth > words.clientWidth;
          return over || cut ? [`${words.textContent}${over ? ' under Restore' : ''}${cut ? ' cut' : ''}`] : [];
        });
      });
      expect(clash, `${width} px, tile ${i}`).toEqual([]);
      const shown = await tile.evaluate((cell) => ({ sub: cell.querySelector('.ib-wall-cap-sub')!.getBoundingClientRect().top, h: cell.getBoundingClientRect().height }));
      expect(shown, `${width} px, tile ${i}: nothing moves`).toEqual({ sub: rest.sub, h: rest.h });
    }
  }
});

const lineOf = (page: Page, name: string) => page.locator(`[data-removed-line][data-attachment-name="${name}"]`);

test('emptied while open: two struck lines, the trashed one keeps its box, and the message below stays put', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${url}#thread=${thread}`);
  const reading = page.getByText('The one to read.');
  await reading.waitFor();
  if (!(await page.locator('[data-file-mark]').count())) await page.getByText('The layouts I tried.').first().click();
  await expect(page.locator('[data-file-mark]')).toHaveCount(3 + 2);
  // The reader's place: the files block runs off the top, the message under it is in view.
  await reading.evaluate((el) => {
    let box: HTMLElement | null = el.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    box!.scrollTop += el.getBoundingClientRect().top - 260;
  });
  await page.waitForTimeout(500);
  const before = await reading.evaluate((el) => el.getBoundingClientRect().top);
  const blockBefore = await page.locator('.ib-attachments').filter({ has: page.locator('[data-file-mark]') }).last().evaluate((el) => el.getBoundingClientRect().height);
  expect(await windowPost('/api/inbox/trash/empty', { keys: [keys['night-shift.png'], keys[LOG]] })).toBe(200);
  await expect(page.locator('[data-removed-line]')).toHaveCount(2, { timeout: 15_000 });
  await page.waitForTimeout(300);
  const after = await reading.evaluate((el) => el.getBoundingClientRect().top);
  const blockAfter = await page.locator('.ib-attachments').filter({ has: page.locator('[data-file-mark]') }).last().evaluate((el) => el.getBoundingClientRect().height);
  console.log(`[removed-line] message top ${before.toFixed(1)} -> ${after.toFixed(1)}; files block ${blockBefore.toFixed(1)} -> ${blockAfter.toFixed(1)}`);
  expect(blockAfter).toBeLessThan(blockBefore - 100);
  expect(Math.abs(after - before)).toBeLessThan(2);

  for (const name of ['night-shift.png', LOG]) {
    const line = lineOf(page, name);
    await expect(line).toHaveCount(1);
    await expect(line.locator('[data-file-mark]')).toHaveText(/^Removed /);
    await expect(line.locator('.ib-nm')).toHaveCSS('text-decoration-line', 'line-through');
    await expect(line.locator('button, a, img, .ib-open')).toHaveCount(0);
    await expect(page.locator(`[aria-label="More: ${name}"]`)).toHaveCount(0);
    const mark = await line.locator('[data-file-mark]').evaluate((el) => ({ cut: el.scrollWidth > el.clientWidth + 0.5, right: el.getBoundingClientRect().right, box: el.parentElement!.getBoundingClientRect().right }));
    expect(mark.cut).toBe(false);
    expect(mark.right).toBeLessThanOrEqual(mark.box + 0.5);
  }
  await expect(page.locator('[data-gallery-image]').filter({ hasText: 'night-shift.png' })).toHaveCount(0);
  const trashed = page.locator('[data-gallery-gone]').filter({ hasText: 'berth-board-old.png' });
  await expect(trashed.locator('.ib-gal-gone')).toBeVisible();
  await expect(trashed.locator('[data-artifact-restore-line]')).toHaveText('Restore');
});
