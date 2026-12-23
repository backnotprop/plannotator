/**
 * A question's `Shows:` pictures above its choices on a thread that lives on a linked computer, proved against two
 * compiled Inboxes on loopback linked through the real CLI pairing. Tower owns the thread and its stand-in Claude Code;
 * Desk is the window.
 *
 * What regresses if this fails: a linked computer's Shows pictures stop drawing above the choices, or draw a broken
 * image while they are on their way, or the frame or the choices move when they land, or a caption stops bringing its
 * picture up, or the pictures are read from Desk instead of Tower.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, launchOff, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { png } from './test-png';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const CLOSED = 'http://127.0.0.1:9';

const CARD = [':::question', 'Should radio call recordings open in this player?', '',
  'Today a recording attached to an incident downloads, and the dispatcher has to open it in another app.', '',
  'I tried it with six real calls on Tower. Not tried: .ogg files.', '',
  'Stakes: every dispatcher gets it at the next reload; one revert takes it back.', '',
  '- [ ] Yes, as shown', '- [ ] Change it first', '',
  'Recommended: Yes, as shown',
  'Shows: ![Playing](shots/playing.png) a call playing',
  'Shows: ![Commenting on a stretch](shots/comment.png) a comment on a stretch',
  'Shows: [player-tests.log](notes/player-tests.log) 14 tests, all passing', ':::'].join('\n');

interface Machine { name: string; dataDir: string; root: string; env: Record<string, string>; id: string; url: string }
let desk: Machine;
let tower: Machine;
let claude: SimAgent;
let thread = '';
const contexts: BrowserContext[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-shows-first-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  const dataDir = join(root, 'data');
  launchOff(dataDir);
  return {
    name, root, dataDir, id: '', url: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_MACHINE_NAME: name, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0',
      PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED,
      PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`, PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`,
      PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T>(m: Machine, p: string): Promise<T> => (await (await fetch(`${base(m)}${p}`)).json()) as T;

async function start(m: Machine) {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim().replace(/#.*$/, '');
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  desk = machine('Desk');
  tower = machine('Tower');
  await start(desk);
  await start(tower);
  const offered = cli(tower, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(desk, 'link', offered.out.trim(), '--address', base(tower), '--back', base(desk));
  expect(linked.status, linked.err).toBe(0);
  const project = scratchProject(join(tower.root, 'code'), 'harbor');
  mkdirSync(join(project, 'shots'), { recursive: true });
  mkdirSync(join(project, 'notes'), { recursive: true });
  writeFileSync(join(project, 'shots', 'playing.png'), png(1600, 1000, [37, 99, 235]));
  writeFileSync(join(project, 'shots', 'comment.png'), png(2400, 600, [22, 163, 74]));
  writeFileSync(join(project, 'notes', 'player-tests.log'), '14 pass\n0 fail\n');
  claude = await SimAgent.connect({ binary, env: tower.env, name: 'Claude Code', host: 'claude-code', cwd: tower.root });
  thread = (await claude.send({ project_path: project, subject: 'Radio call recordings: the player is built', body: `The player is built.\n\n${CARD}` })).thread_id as string;
  await expect.poll(async () => {
    const list = await read<{ sections?: { threads?: { thread_id: string }[] }[] }>(desk, '/api/inbox/threads?machines=1');
    return (list.sections ?? []).some((s) => (s.threads ?? []).some((t) => t.thread_id === thread));
  }, { timeout: 30_000 }).toBe(true);
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await claude?.close().catch(() => {});
  await removeInboxScratch();
});

const card = (page: Page) => page.locator('section.ib-pane fieldset.question-block').last();
const frame = (page: Page) => card(page).locator('[data-question-seen-frame]');
const shownAlt = (page: Page) => frame(page).evaluate((f) => [...f.querySelectorAll('img')].filter((img) => (img.parentElement as HTMLElement).style.opacity === '1' && img.complete && img.naturalWidth > 0).map((img) => img.alt));

test("Tower's thread in Desk's window: a quiet frame while the pictures travel, then the picture in place; a caption swaps it", async ({ browser }: { browser: Browser }) => {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  contexts.push(context);
  await context.addCookies([{ name: 'plannotator-inbox-sidebar-open', value: 'false', url: desk.url }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const asked: string[] = [];
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route((u) => u.pathname.endsWith('/image'), async (route) => {
    asked.push(new URL(route.request().url()).pathname);
    await held;
    await route.continue();
  });
  try {
    await page.goto(`${desk.url}#thread=${thread}`);
    const option = card(page).locator('[data-question-option]').first();
    await expect(option).toBeVisible({ timeout: 30_000 });
    await expect(card(page).locator('[data-question-seen-pick]')).toHaveCount(2);
    await expect(card(page).locator('[data-question-group="based-on"] [data-question-look]')).toHaveCount(1);
    const waiting = [await frame(page).boundingBox(), await option.boundingBox()];
    expect(await shownAlt(page)).toEqual([]);
    expect(await frame(page).evaluate((f) => getComputedStyle(f).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    const broken = await card(page).locator('img').evaluateAll((imgs) => imgs.filter((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth === 0 && getComputedStyle(img.parentElement!).opacity !== '0').length);
    expect(broken).toBe(0);
    release();
    await expect.poll(() => shownAlt(page), { timeout: 20_000 }).toEqual(['Playing']);
    expect([await frame(page).boundingBox(), await option.boundingBox()]).toEqual(waiting);
    expect(asked.some((p) => p.startsWith(`/api/inbox/m/${tower.id}/`))).toBe(true);

    const caption = card(page).locator('[data-question-seen-pick]', { hasText: 'Commenting on a stretch' });
    await caption.click();
    await expect(caption).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => shownAlt(page)).toEqual(['Commenting on a stretch']);
    expect(await frame(page).boundingBox()).toEqual(waiting[0]);
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});

/** Enlarge (parts/QuestionEnlarge) on a linked machine's thread: its pictures come through the forward, and a pick in the dialog goes to the machine that owns the thread. */
async function enlargedFar(browser: Browser, viewer: Machine, owner: Machine, id: string) {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });
  contexts.push(context);
  const page = await context.newPage();
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await page.goto(`${viewer.url}#thread=${id}`);
  await card(page).locator('[data-question-enlarge]').click({ timeout: 30_000 });
  const box = page.locator('[data-question-enlarged] [role="dialog"]');
  await expect.poll(() => box.locator('.ib-qx-stage img').evaluateAll((imgs) => imgs.filter((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0).length), { timeout: 20_000 }).toBeGreaterThan(0);
  expect(asked.some((p) => p.startsWith(`/api/inbox/m/${owner.id}/`) && p.endsWith('/image'))).toBe(true);
  await box.locator('label[data-question-option]', { hasText: 'Change it first' }).click();
  await box.locator('[data-question-enlarged-close]').click();
  await expect(card(page).locator('label[data-question-option]', { hasText: 'Change it first' }).locator('input')).toBeChecked();
  // The owner's own window shows the pick: it was sent there.
  const own = await context.newPage();
  await own.goto(`${owner.url}#thread=${id}`);
  await expect(card(own).locator('label[data-question-option]', { hasText: 'Change it first' }).locator('input')).toBeChecked({ timeout: 30_000 });
}

test("Enlarge on a linked machine's thread, both ways: the pictures large, the pick sent to the owner", async ({ browser }: { browser: Browser }) => {
  await enlargedFar(browser, desk, tower, thread);
  const project = scratchProject(join(desk.root, 'code'), 'fern-api');
  mkdirSync(join(project, 'shots'), { recursive: true });
  writeFileSync(join(project, 'shots', 'playing.png'), png(1600, 1000, [37, 99, 235]));
  writeFileSync(join(project, 'shots', 'comment.png'), png(2400, 600, [22, 163, 74]));
  const local = await SimAgent.connect({ binary, env: desk.env, name: 'Claude Code', host: 'claude-code', cwd: desk.root });
  try {
    const mine = (await local.send({ project_path: project, subject: 'Recordings on fern-api', body: `Built.\n\n${CARD}` })).thread_id as string;
    await expect.poll(async () => {
      const list = await read<{ sections?: { threads?: { thread_id: string }[] }[] }>(tower, '/api/inbox/threads?machines=1');
      return (list.sections ?? []).some((s) => (s.threads ?? []).some((t) => t.thread_id === mine));
    }, { timeout: 30_000 }).toBe(true);
    await enlargedFar(browser, tower, desk, mine);
  } finally {
    await local.close().catch(() => {});
  }
});
