/**
 * Scratch check for PR 5769 (not for merge): a question card's "Based on" rows open full, on linked computers both ways.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { png } from './test-png';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = join(repo, 'shots');
const CLOSED = 'http://127.0.0.1:9';

interface Machine { name: string; root: string; dataDir: string; env: Record<string, string>; id: string; url: string; folder: string }
let studio: Machine;
let laptop: Machine;
let context: BrowserContext;
const errors: string[] = [];
const log: Record<string, unknown>[] = [];

function machine(name: string): Machine {
  const root = inboxScratch(`plannotator-check5769-${name.toLowerCase()}-`);
  const bin = join(root, 'bin');
  const dataDir = join(root, 'data');
  for (const dir of [bin, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'tailscale'), 0o755);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({}));
  markTourDecided(dataDir);
  return {
    name, root, dataDir, id: '', url: '', folder: '',
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name,
      PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0',
      NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_UPDATE_API_URL: `${CLOSED}/releases/latest`,
      PLANNOTATOR_INSTALL_SCRIPT_URL: `${CLOSED}/install.sh`, PLANNOTATOR_RELEASE_DOWNLOAD_URL: `${CLOSED}/download`, PLANNOTATOR_FEEDBACK_URL: `${CLOSED}/feedback`,
    },
  };
}
const cli = (m: Machine, ...args: string[]) => {
  const run = spawnSync(binary, ['inbox', ...args], { env: m.env, cwd: m.root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status ?? -1, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const base = (m: Machine) => `http://127.0.0.1:${(JSON.parse(readFileSync(join(m.dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
const read = async <T,>(m: Machine, p: string): Promise<T> => (await (await fetch(`${base(m)}${p}`)).json()) as T;
async function start(m: Machine) {
  const run = cli(m, '--background');
  rememberInboxOf(m.dataDir);
  expect(run.status, run.err).toBe(0);
  m.url = run.out.trim();
  await expect.poll(async () => (m.id = (await read<{ inbox_id: string }>(m, '/api/inbox/health').catch(() => ({ inbox_id: '' }))).inbox_id), { timeout: 15_000 }).not.toBe('');
}
async function say(m: Machine, session: string, subject: string, body: string, attachments?: string[]): Promise<string> {
  const res = await fetch(`${base(m)}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: m.folder, agent_host: 'claude-code', agent_session: session, subject, body, ...(attachments ? { attachments } : {}) } } }),
  });
  const text = await res.text();
  const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6));
  if (!json.result?.structuredContent?.thread_id) throw new Error(`send failed: ${text.slice(0, 400)}`);
  return json.result.structuredContent.thread_id as string;
}

const QUESTION = [
  ':::question',
  'Which harbor landing page should ship?',
  'Shows: ![Hero](shots/hero.png) the hero picture',
  'Shows: [landing.html](landing.html) the page',
  'Shows: [notes.md](notes.md) the notes',
  'Shows: [server.ts](src/server.ts) the code',
  'Shows: [config.yaml](config.yaml) named only',
  'Shows: [gone.md](gone.md) a missing file',
  '',
  'Bob Tully asked for one page before Friday.',
  '',
  '- [ ] Ship the short page',
  '- [ ] Ship the long page',
  '',
  'Recommended: Ship the short page',
  ':::',
].join('\n');

function project(m: Machine) {
  m.folder = scratchProject(join(m.root, 'src'), 'harbor');
  mkdirSync(join(m.folder, 'shots'), { recursive: true });
  mkdirSync(join(m.folder, 'src'), { recursive: true });
  writeFileSync(join(m.folder, 'shots', 'hero.png'), png(640, 400, [37, 99, 235]));
  writeFileSync(join(m.folder, 'landing.html'), '<!doctype html><html><body><h1 id="h">Harbor landing</h1><p>Short page.</p></body></html>');
  writeFileSync(join(m.folder, 'notes.md'), '# Landing notes\n\nCharlie Dunn prefers the short page.\n');
  writeFileSync(join(m.folder, 'src', 'server.ts'), 'export const port = 5173;\nexport function serve() { return port; }\n');
  writeFileSync(join(m.folder, 'config.yaml'), 'harbor:\n  page: short\n');
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary)).toBe(true);
  mkdirSync(shots, { recursive: true });
  studio = machine('Studio');
  laptop = machine('Laptop');
  await start(studio);
  await start(laptop);
  const offered = cli(laptop, 'link', '--offer');
  expect(offered.status, offered.err).toBe(0);
  const linked = cli(studio, 'link', offered.out.trim(), '--address', base(laptop), '--back', base(studio));
  expect(linked.status, linked.err).toBe(0);
  for (const m of [studio, laptop]) await fetch(`${base(m)}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  project(studio);
  project(laptop);
  context = await browser.newContext({ viewport: { width: 1600, height: 900 }, colorScheme: 'dark' });
});

test.afterAll(async () => {
  writeFileSync(join(shots, 'log.json'), JSON.stringify({ log, errors }, null, 1));
  console.log('CHECKLOG ' + JSON.stringify({ log, errors }));
  try { await context?.close(); } finally { await removeInboxScratch(); }
});

const NAMES = ['hero', 'html', 'md', 'code', 'named', 'missing'];
const state = async (page: Page) => page.evaluate(() => ({
  hash: location.hash,
  fullBar: !!document.querySelector('[data-full-view-bar]'),
  fullView: !!document.querySelector('.ib-fullview'),
  refFull: !!document.querySelector('.ib-refview.ib-full'),
  refSide: !!document.querySelector('.ib-refview:not(.ib-full)'),
  lightbox: !!document.querySelector('[role="dialog"] img, .ib-lightbox, [data-lightbox]'),
  dialog: [...document.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute('aria-label') ?? d.className).slice(0, 3),
  refErr: document.querySelector('[data-ref-error]')?.textContent?.slice(0, 120) ?? null,
  position: document.querySelector('[data-full-view-position]')?.textContent ?? null,
  text: (document.querySelector('.ib-fullview, .ib-refview, [data-full-view-bar]')?.closest('section')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 160),
}));

async function cardState(page: Page) {
  const card = page.locator('section.ib-pane fieldset.question-block').first();
  const vis = await card.isVisible().catch(() => false);
  const picked = vis ? await card.getByRole('radio', { name: 'Ship the long page', exact: true }).isChecked().catch(() => null) : null;
  const note = vis ? await card.locator('textarea').first().inputValue().catch(() => null) : null;
  const inView = vis ? await card.evaluate((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }) : false;
  return { cardVisible: vis, picked, note, inView };
}

async function flow(win: Machine, owner: Machine, tag: string) {
  const files = ['shots/hero.png', 'landing.html', 'notes.md', 'src/server.ts'].map((f) => join(owner.folder, f));
  const thread = await say(owner, `ses-${tag}`, `Landing page ${tag}`, QUESTION, files);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  await page.goto(`${win.url}#thread=${thread}`);
  const card = page.locator('section.ib-pane fieldset.question-block').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('radio', { name: 'Ship the long page', exact: true }).check().catch(async () => card.locator('label[data-question-option]').nth(1).click());
  const note = card.locator('textarea').first();
  await note.fill('Charlie Dunn wants the footer kept.').catch((e) => log.push({ tag, step: 'note', err: String(e).slice(0, 200) }));
  const rows = card.locator('[data-question-look]');
  const kinds = await rows.evaluateAll((els) => els.map((e) => `${e.tagName}:${e.getAttribute('data-question-look')}${e.hasAttribute('data-question-look-unavailable') ? ':unavailable' : ''}`));
  log.push({ tag, step: 'rows', kinds, card: await cardState(page) });
  await page.screenshot({ path: join(shots, `${tag}-00-card.png`) });
  for (let i = 0; i < NAMES.length; i++) {
    const r = rows.nth(i);
    const tagName = await r.evaluate((e) => e.tagName).catch(() => 'none');
    if (tagName !== 'BUTTON') { log.push({ tag, step: NAMES[i], clickable: false, tagName }); continue; }
    const popup = page.context().waitForEvent('page', { timeout: 2500 }).catch(() => null);
    await r.click();
    await page.waitForTimeout(1500);
    const pop = await popup;
    const opened = await state(page);
    await page.screenshot({ path: join(shots, `${tag}-${i + 1}-${NAMES[i]}-open.png`) });
    if (pop) { log.push({ tag, step: NAMES[i], popup: pop.url() }); await pop.close(); }
    const closeBy = i === 2 ? 'back' : 'escape';
    if (closeBy === 'back') await page.goBack(); else await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);
    let after = await state(page);
    let c = await cardState(page);
    if (after.fullBar || after.refFull || after.refSide || after.hash.includes('file=') || after.hash.includes('ref=')) {
      // Escape may first leave focus; one more.
      await page.keyboard.press('Escape');
      await page.waitForTimeout(800);
      const again = await state(page);
      log.push({ tag, step: NAMES[i], note: 'needed second Escape', firstAfter: after.hash, secondAfter: again.hash });
      after = again; c = await cardState(page);
    }
    log.push({ tag, step: NAMES[i], opened, closeBy, afterHash: after.hash, stillOpen: after.fullBar || after.refFull || after.refSide, card: c });
    await page.screenshot({ path: join(shots, `${tag}-${i + 1}-${NAMES[i]}-closed.png`) });
  }
  // Stepping inside the full view from the first file row (html).
  await rows.nth(1).click();
  await page.waitForTimeout(1500);
  const s0 = await state(page);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1000);
  const s1 = await state(page);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(1000);
  const s2 = await state(page);
  log.push({ tag, step: 'stepping', s0: [s0.hash, s0.position], right: [s1.hash, s1.position], left: [s2.hash, s2.position] });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  // Leave the thread and come back.
  await page.goto(`${win.url}#`);
  await page.waitForTimeout(1500);
  await page.goto(`${win.url}#thread=${thread}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  log.push({ tag, step: 'reopened', card: await cardState(page) });
  // An attachment tile in the body (as before).
  const tile = page.locator('section.ib-pane [data-attachment-name="notes.md"]').first();
  if (await tile.isVisible().catch(() => false)) {
    await tile.click();
    await page.waitForTimeout(1500);
    log.push({ tag, step: 'tile-notes.md', opened: await state(page) });
    await page.screenshot({ path: join(shots, `${tag}-7-tile.png`) });
    await page.keyboard.press('Escape');
  } else log.push({ tag, step: 'tile-notes.md', visible: false });
  await page.close();
  return thread;
}

test('Studio window, Laptop thread', async () => { await flow(studio, laptop, 'studio-sees-laptop'); });
test('Laptop window, Studio thread', async () => { await flow(laptop, studio, 'laptop-sees-studio'); });
test('Studio window, own thread', async () => { await flow(studio, studio, 'studio-own'); });

test('phone 390 on a linked thread', async () => {
  const thread = await say(laptop, 'ses-phone', 'Landing page phone', QUESTION, ['shots/hero.png', 'landing.html', 'notes.md', 'src/server.ts'].map((f) => join(laptop.folder, f)));
  const phone = await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'dark' });
  try {
    const page = await phone.newPage();
    page.on('pageerror', (e) => errors.push(`phone: ${e.message}`));
    await page.goto(`${studio.url}#thread=${thread}`);
    const card = page.locator('section.ib-pane fieldset.question-block').first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.locator('label[data-question-option]').nth(1).tap();
    await card.locator('[data-question-look]').nth(2).scrollIntoViewIfNeeded();
    const y0 = await page.evaluate(() => document.querySelector('fieldset.question-block')!.getBoundingClientRect().top);
    for (const i of [1, 2, 4]) {
      await card.locator('[data-question-look]').nth(i).tap();
      await page.waitForTimeout(1500);
      const opened = await state(page);
      await page.screenshot({ path: join(shots, `phone-${NAMES[i]}-open.png`) });
      await page.goBack();
      await page.waitForTimeout(1200);
      const y1 = await page.evaluate(() => document.querySelector('fieldset.question-block')?.getBoundingClientRect().top ?? null);
      log.push({ tag: 'phone', step: NAMES[i], opened, after: (await state(page)).hash, y0, y1, picked: await card.getByRole('radio', { name: 'Ship the long page', exact: true }).isChecked().catch(() => null) });
      await page.screenshot({ path: join(shots, `phone-${NAMES[i]}-closed.png`) });
    }
  } finally { await phone.close(); }
});
