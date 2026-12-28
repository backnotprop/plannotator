import { chromium, expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { replaceOnPurpose } from './inbox-replace-on-purpose';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = resolve(process.env.PLANNOTATOR_E2E_SHOTS_DIR ?? join(repo, '.local/proof/wall-file-close'));
const CHROMIUM_ARGS = ['--use-mock-keychain', '--password-store=basic', '--mute-audio'];

const PROJECTS = ['harbor', 'fern-api', 'quill-docs', 'ledger'];
const PEOPLE = ['Charlie Dunn', 'Bob Tully'];
const NOTES = 18;
const DOCUMENTS = PROJECTS.length * NOTES + 1;
const LINKING = 'harbor-note-3.md';
const NOTE_BODY = (name: string, i: number) =>
  name === 'harbor' && i === 3
    ? `# harbor note 3\n\nCharlie Dunn wrote this for harbor, part 3. See [harbor note 4](harbor-note-4.md) and [the berth plan](harbor-berths.md).\n`
    : `# ${name} note ${i}\n\n${PEOPLE[i % 2]} wrote this for ${name}, part ${i}.\n`;
const PNG = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQSJgAAAG0ARHcak2KAAAAAElFTkSuQmCC',
];
const PICK = 'JSON lines';
const QUESTION = [
  'Charlie Dunn wants the ledger export settled. The current draft is attached.',
  '',
  ':::question',
  'Which format should the ledger export use?',
  '',
  '- [ ] CSV',
  `- [ ] ${PICK}`,
  ':::',
].join('\n');
const REASKED = ['Bob Tully moved the export to the reports job, so the format question changed.', '', ':::question', 'Should the reports job export daily or weekly?', '', '- [ ] Daily', '- [ ] Weekly', ':::'].join('\n');

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESKTOP = { viewport: { width: 1280, height: 800 } };

interface World {
  url: string;
  browser: Browser;
  agent: SimAgent;
  ledger: string;
  firstThread: string;
  guideThread: string;
  question: { thread_id: string; message_id: string; questions: { key: string }[] };
}
let world: World;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shotsDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-wall-file-close-');
  const home = join(root, 'home');
  const trap = join(root, 'trap');
  mkdirSync(home, { recursive: true });
  mkdirSync(trap, { recursive: true });
  writeFileSync(join(trap, 'tailscale'), '#!/bin/sh\necho "wall-file-close: tailscale must not run" >&2\nexit 97\n');
  chmodSync(join(trap, 'tailscale'), 0o755);
  const env = {
    PATH: `${trap}:${process.env.PATH ?? ''}`,
    HOME: home,
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    NO_ANON_PING: '1',
    NO_BROWSER,
    PLANNOTATOR_BROWSER: NO_BROWSER,
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  const agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  const dirs = PROJECTS.map((name) => scratchProject(join(root, 'src'), name));
  const { example } = await agent.guideBrief();
  const guide = await agent.submitGuide({ project_path: dirs[1], ...example, subject: 'fern-api: the token refresh, guided' });
  writeFileSync(join(dirs[3], 'ledger-export.png'), Buffer.from(PNG[1], 'base64'));
  const question = await agent.send({ project_path: dirs[3], subject: 'ledger: the export format', body: QUESTION, attachments: ['ledger-export.png'] });
  let firstThread = '';
  for (const [p, name] of PROJECTS.entries()) {
    const files: string[] = [];
    for (let i = 1; i <= NOTES; i++) {
      writeFileSync(join(dirs[p], `${name}-note-${i}.md`), NOTE_BODY(name, i));
      files.push(`${name}-note-${i}.md`);
    }
    if (p === 0) {
      PNG.forEach((png, i) => {
        writeFileSync(join(dirs[p], `${name}-berth-${i + 1}.png`), Buffer.from(png, 'base64'));
        files.push(`${name}-berth-${i + 1}.png`);
      });
    }
    const sent = await agent.send({ project_path: dirs[p], subject: `${name}: the notes for ${PEOPLE[p % 2]}`, body: `The ${name} notes, one per part.`, attachments: files });
    if (!firstThread) firstThread = sent.thread_id as string;
  }
  writeFileSync(join(dirs[0], 'harbor-berths.md'), '# The berth plan\n\nBob Tully keeps berth 4 free on Fridays.\n');
  appendFileSync(join(dirs[0], LINKING), '\nBob Tully moved the crane to berth 2.\n');
  world = { url: started.stdout.trim(), browser, agent, ledger: dirs[3], firstThread, guideThread: guide.thread_id as string, question: question as World['question'] };
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
    await world?.browser.close();
  } finally {
    await removeInboxScratch();
  }
});

const wallOf = (page: Page) => page.locator('[data-artifacts-wall]');
const tilesOf = (page: Page) => wallOf(page).locator('[data-wall-artifact]');
const wallTop = (page: Page) => wallOf(page).evaluate((el) => el.scrollTop);

// The fixture is one day's list. Only the rows near the viewport are mounted.
const atIndex = (page: Page, index: number) => wallOf(page).locator(`[data-wall-artifact][aria-posinset="${index + 1}"]`);

async function seek(page: Page, tile: Locator, direction = 1) {
  await expect.poll(async () => {
    if (await tile.count()) return true;
    await wallOf(page).evaluate((el, by) => el.scrollBy(0, by * el.clientHeight * 0.75), direction);
    return false;
  }, { intervals: [50, 100], timeout: 10_000 }).toBe(true);
}

async function openWall(page: Page, hash: string, count: number, settled = false): Promise<void> {
  let reads = 0;
  page.on('response', (r) => {
    if (r.url().includes('/api/inbox/artifacts?')) reads += 1;
  });
  await page.goto(`${world.url}${hash}`);
  await expect(tilesOf(page).first()).toHaveAttribute('aria-setsize', String(count), { timeout: 20_000 });
  if (settled) await expect.poll(() => reads).toBeGreaterThanOrEqual(2);
}

async function showDocuments(page: Page): Promise<void> {
  const chip = wallOf(page).locator('[data-wall-type="documents"]');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(wallOf(page).locator('[data-wall-show="all"] .ib-wall-n')).toHaveText(String(DOCUMENTS));
}

async function loadAll(page: Page, count: number): Promise<void> {
  // This fixture has two pages. Appending the last one must not move the person.
  const wall = wallOf(page);
  const top = await wall.evaluate((el) => {
    el.scrollTo(0, el.scrollHeight);
    return el.scrollTop;
  });
  await expect(tilesOf(page).first()).toHaveAttribute('aria-setsize', String(count));
  expect(await wallTop(page), 'loading the final page keeps the scroll position').toBe(top);

  // The total changes before the last scroll replaces the old rows. Seek back only once the end is in view.
  await wall.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(atIndex(page, count - 1)).toBeInViewport();
}

async function scrollTo(page: Page, tile: Locator): Promise<number> {
  await seek(page, tile, -1);
  await tile.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  return wallTop(page);
}

async function expectBackOnWall(page: Page, what: string, hash: string, top: number, tile: Locator): Promise<void> {
  await expect(wallOf(page), `${what}: back on the Wall`).toBeVisible();
  expect(new URL(page.url()).hash, `${what}: the address`).toBe(hash);
  await expect(tile.locator('.ib-wall-tile'), `${what}: focus on the tile`).toBeFocused();
  await expect(tile).toBeInViewport();
  await expect.poll(() => wallTop(page), { message: `${what}: the Wall's scroll` }).toBe(top);
}

test('a file opened from the Wall closes back to the Wall where it was, by ×, ‹ Artifacts, Escape and Back, on a desktop and a phone', async () => {
  test.setTimeout(180_000);
  for (const size of [
    { label: '1280', options: DESKTOP, phone: false },
    { label: '390', options: PHONE, phone: true },
  ]) {
    const context = await world.browser.newContext({ ...size.options, reducedMotion: 'reduce' });
    const ways = size.phone ? (['close', 'escape', 'back'] as const) : (['close', 'header', 'escape', 'back'] as const);
    for (const way of ways) {
      const page = await context.newPage();
      await openWall(page, '#artifacts', 60, true);
      await showDocuments(page);
      await loadAll(page, DOCUMENTS);
      const tile = atIndex(page, DOCUMENTS - 6);
      const top = await scrollTo(page, tile);
      expect(top).toBeGreaterThan(1000);
      const name = (await tile.locator('[data-wall-name]').getAttribute('data-wall-name'))!;
      const shots = way === 'close';
      if (shots) await page.screenshot({ path: join(shotsDir, `after2-${size.label}-1-wall-scrolled.png`) });
      await tile.locator('.ib-wall-tile').click();
      const pane = page.locator('[data-attachment-pane]');
      await expect(pane).toBeVisible({ timeout: 20_000 });
      const back = page.getByRole('button', { name: 'Back to Artifacts' });
      if (size.phone) {
        await expect(back).toBeVisible();
        await expect(page.getByRole('button', { name: 'Back to the thread' })).toHaveCount(0);
      } else {
        const header = page.locator('[data-file-back]');
        await expect(header).toHaveText('Artifacts');
        await expect(header).toHaveAccessibleName('Back to Artifacts');
        if (shots) {
          await header.hover();
          await expect(page.getByText(`Close ${name} and show Artifacts`)).toBeVisible();
        }
      }
      if (shots) await page.screenshot({ path: join(shotsDir, `after2-${size.label}-2-file-open.png`) });
      if (way === 'close') await (size.phone ? back : pane.getByRole('button', { name: `Close ${name}` })).click();
      else if (way === 'header') await page.locator('[data-file-back]').click();
      else if (way === 'escape') await page.keyboard.press('Escape');
      else await page.goBack();
      await expect(pane).toHaveCount(0);
      await expect(wallOf(page).locator('[data-wall-type="documents"]')).toHaveAttribute('aria-pressed', 'true');
      await expectBackOnWall(page, `${size.label} ${way}`, '#artifacts', top, tile);
      if (shots) await page.screenshot({ path: join(shotsDir, `after2-${size.label}-3-after-close.png`) });
      await page.close();
    }
    await context.close();
  }
});

test('Pinned: a close comes back to Pinned; a tile unpinned in the viewer meanwhile keeps the place', async () => {
  test.setTimeout(120_000);
  const context = await world.browser.newContext({ ...DESKTOP, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await openWall(page, '#artifacts', 60);
  for (let i = 0; i < 40; i++) {
    const cell = atIndex(page, i);
    await seek(page, cell);
    await cell.hover();
    await cell.locator('[data-artifact-pin]').click();
    await expect(cell.locator('[data-artifact-pin]')).toHaveAttribute('aria-pressed', 'true');
  }
  await page.close();

  const pinned = await context.newPage();
  await openWall(pinned, '#artifacts=pinned', 40);
  const tile = atIndex(pinned, 30);
  await seek(pinned, tile);
  const top = await scrollTo(pinned, tile);
  expect(top).toBeGreaterThan(300);
  await tile.locator('.ib-wall-tile').click();
  const pane = pinned.locator('[data-attachment-pane]');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  await pinned.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await expectBackOnWall(pinned, 'pinned', '#artifacts=pinned', top, tile);

  await tile.locator('.ib-wall-tile').click();
  await expect(pane).toBeVisible({ timeout: 20_000 });
  const more = pane.locator('[data-full-view-more]');
  const pin = pinned.locator('[data-full-view-menu] [data-artifact-pin-item]');
  await more.click();
  await expect(pin).toHaveAccessibleName(/^Unpin /);
  await pin.click();
  await expect(pin).toBeHidden();
  await more.click();
  await expect(pin).toHaveAccessibleName(/^Pin /);
  await expect(pin).not.toHaveAttribute('data-pinned', '');
  await pin.press('Escape');
  await expect(pin).toBeHidden();
  await pinned.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await expect(wallOf(pinned)).toBeVisible();
  expect(new URL(pinned.url()).hash).toBe('#artifacts=pinned');
  await expect(tilesOf(pinned).first()).toHaveAttribute('aria-setsize', '39');
  await expect(wallOf(pinned).getByRole('heading', { name: 'Artifacts', level: 1 })).toBeFocused();
  await expect.poll(() => wallTop(pinned), { message: 'the place is kept with the tile gone' }).toBeGreaterThan(300);
  await context.close();
});

test('from a file opened on the Wall, going into the thread stays in the thread on a phone: Open in thread, and a Send that needs the thread', async () => {
  test.setTimeout(120_000);
  const context = await world.browser.newContext({ ...PHONE, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const { thread_id, message_id, questions } = world.question;
  await page.goto(`${world.url}#thread=${thread_id}`);
  const thread = page.locator('section.ib-pane');
  await thread.getByText(PICK, { exact: true }).click();
  await expect(thread.locator('[data-question-status-line]').filter({ hasText: /^Picked\s*\d{1,2}:\d{2} [AP]M/ })).toBeVisible();

  const openFromWall = async () => {
    await openWall(page, '#artifacts', 60);
    await loadAll(page, DOCUMENTS + 3);
    await tilesOf(page).filter({ hasText: 'ledger-export.png' }).locator('.ib-wall-tile').click();
    await expect(page.locator('[data-attachment-pane]')).toBeVisible({ timeout: 20_000 });
    const card = page.locator('[data-fcomp]');
    await card.locator('[data-fcomp-mode="reply"]').click();
    await card.locator('[data-fcomp-field] textarea').fill('CSV for now, Charlie Dunn signs off on it.');
    return card;
  };

  const card = await openFromWall();
  await card.locator('[data-fcomp-open-thread]').click();
  await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe(`#thread=${thread_id}`);
  await expect(page.locator('.ib-rbox textarea')).toHaveValue('CSV for now, Charlie Dunn signs off on it.');

  const again = await openFromWall();
  const supersedes = await replaceOnPurpose(world.url, thread_id, message_id, [questions[0]!.key]);
  const reasked = await world.agent.send({ project_path: world.ledger, body: REASKED, reply_to: message_id, supersedes });
  await expect(page.locator(`[data-message-id="${reasked.message_id}"]`)).toHaveCount(1, { timeout: 20_000 });
  await again.locator('[data-fcomp-send]').click();
  await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe(`#thread=${thread_id}`);
  await expect(page.getByRole('alertdialog', { name: /changed before you sent/ })).toBeVisible();
  await context.close();
});

test('a guided review opened from the Wall: Thread goes into the thread, × comes back to the Wall', async () => {
  test.setTimeout(90_000);
  const context = await world.browser.newContext({ ...DESKTOP, reducedMotion: 'reduce' });
  for (const way of ['thread', 'close'] as const) {
    const page = await context.newPage();
    await openWall(page, '#artifacts', 60);
    await loadAll(page, DOCUMENTS + 3);
    const tile = tilesOf(page).filter({ hasText: 'Token refresh' });
    await tile.locator('.ib-wall-tile').click();
    const review = page.getByRole('button', { name: 'Close the review' });
    await expect(review).toBeVisible({ timeout: 20_000 });
    await (way === 'thread' ? page.getByRole('button', { name: 'Thread', exact: true }) : review).click();
    await expect(review).toHaveCount(0);
    if (way === 'thread') {
      expect(new URL(page.url()).hash).toBe(`#thread=${world.guideThread}`);
      await expect(page.locator('section.ib-pane')).toBeVisible();
    } else {
      await expect(wallOf(page)).toBeVisible();
      expect(new URL(page.url()).hash).toBe('#artifacts');
    }
    await page.close();
  }
  await context.close();
});

test('a file opened from its thread still closes back to its thread', async () => {
  test.setTimeout(90_000);
  for (const options of [DESKTOP, PHONE]) {
    const context = await world.browser.newContext({ ...options, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${world.url}#thread=${world.firstThread}`);
    const tile = page.locator('button.ib-att-t[data-attachment-id]').first();
    await expect(tile).toBeVisible({ timeout: 20_000 });
    await tile.click();
    const pane = page.locator('[data-attachment-pane]');
    await expect(pane).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Back to Artifacts' })).toHaveCount(0);
    const out = 'isMobile' in options ? page.getByRole('button', { name: 'Back to the thread' }) : pane.getByRole('button', { name: /^Close / });
    await out.first().click();
    await expect(pane).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe(`#thread=${world.firstThread}`);
    await expect(page.locator('section.ib-pane')).toBeVisible();
    await context.close();
  }
});

async function openLinkingFromWall(page: Page): Promise<{ tile: Locator; top: number; pane: Locator }> {
  await openWall(page, '#artifacts', 60, true);
  await showDocuments(page);
  await loadAll(page, DOCUMENTS);
  const tile = tilesOf(page).filter({ has: page.locator(`[data-wall-name="${LINKING}"]`) });
  const top = await scrollTo(page, tile);
  expect(top).toBeGreaterThan(1000);
  await tile.locator('.ib-wall-tile').click();
  const pane = page.locator('[data-attachment-pane]');
  await expect(pane).toBeVisible({ timeout: 20_000 });
  return { tile, top, pane };
}

async function expectArtifactsWords(page: Page, phone: boolean, name: string, what: string): Promise<void> {
  await expect(page.getByRole('button', { name: 'Back to the thread' }), `${what}: no way back to the thread`).toHaveCount(0);
  if (phone) {
    await expect(page.getByRole('button', { name: 'Back to Artifacts' }), `${what}: Back to Artifacts`).toBeVisible();
    return;
  }
  const header = page.locator('[data-file-back]');
  await expect(header, `${what}: the header`).toHaveText('Artifacts');
  await expect(header).toHaveAccessibleName('Back to Artifacts');
  await header.hover();
  await expect(page.getByText(`Close ${name} and show Artifacts`), `${what}: the header's tip`).toBeVisible();
}

test('a file opened from the Wall, switched to its sent version, still closes back to the Wall where it was, and says Artifacts throughout', async () => {
  test.setTimeout(240_000);
  for (const size of [
    { label: '1280', options: DESKTOP, phone: false },
    { label: '390', options: PHONE, phone: true },
  ]) {
    const context = await world.browser.newContext({ ...size.options, reducedMotion: 'reduce' });
    const ways = size.phone ? (['close', 'escape', 'back'] as const) : (['close', 'header', 'escape', 'back'] as const);
    for (const way of ways) {
      const page = await context.newPage();
      const { tile, top, pane } = await openLinkingFromWall(page);
      await pane.locator('[data-versions], [data-full-view-more]').click();
      await page.locator('[data-full-view-version]').click();
      await expect(pane).toHaveAttribute('data-version', 'sent');
      const shots = way === 'close';
      if (shots) await page.screenshot({ path: join(shotsDir, `version-${size.label}-1-switched.png`) });
      await expectArtifactsWords(page, size.phone, LINKING, `${size.label} ${way}`);
      if (way === 'close') await (size.phone ? page.getByRole('button', { name: 'Back to Artifacts' }) : pane.getByRole('button', { name: `Close ${LINKING}` })).click();
      else if (way === 'header') await page.locator('[data-file-back]').click();
      else if (way === 'escape') await page.keyboard.press('Escape');
      else {
        await page.goBack();
        await expect(pane).toHaveAttribute('data-version', 'current');
        await expectArtifactsWords(page, size.phone, LINKING, `${size.label} back to the current version`);
        await page.goBack();
      }
      await expect(pane).toHaveCount(0);
      if (shots) await page.screenshot({ path: join(shotsDir, `version-${size.label}-2-after-close.png`) });
      await expect(wallOf(page).locator('[data-wall-type="documents"]')).toHaveAttribute('aria-pressed', 'true');
      await expectBackOnWall(page, `${size.label} ${way} after the version switch`, '#artifacts', top, tile);
      await page.close();
    }
    await context.close();
  }
});

test('a link inside a file opened from the Wall, to another attached file or to a page it names, still closes back to the Wall', async () => {
  test.setTimeout(180_000);
  for (const size of [
    { label: '1280', options: DESKTOP, phone: false },
    { label: '390', options: PHONE, phone: true },
  ]) {
    const context = await world.browser.newContext({ ...size.options, reducedMotion: 'reduce' });
    for (const target of ['file', 'page'] as const) {
      const page = await context.newPage();
      const { tile, top, pane } = await openLinkingFromWall(page);
      if (target === 'file') {
        await pane.getByRole('link', { name: 'harbor note 4' }).click();
        await expect(pane.getByText('harbor note 4', { exact: true })).toBeVisible();
        await expect(pane.getByRole('link', { name: 'the berth plan' })).toHaveCount(0);
        await expectArtifactsWords(page, size.phone, 'harbor-note-4.md', `${size.label} linked file`);
        await (size.phone ? page.getByRole('button', { name: 'Back to Artifacts' }) : pane.getByRole('button', { name: 'Close harbor-note-4.md' })).click();
      } else {
        await pane.getByRole('link', { name: 'the berth plan' }).click();
        await expect(page.locator('[data-linked-page="harbor-berths.md"]')).toBeVisible();
        await expectArtifactsWords(page, size.phone, LINKING, `${size.label} linked page`);
        await (size.phone ? page.getByRole('button', { name: 'Back to Artifacts' }) : page.locator('[data-file-back]')).click();
      }
      await expect(pane).toHaveCount(0);
      await expectBackOnWall(page, `${size.label} after a linked ${target}`, '#artifacts', top, tile);
      await page.close();
    }
    await context.close();
  }
});

test("a file opened from the thread's own Artifacts grid, reached from a file opened on the Wall, closes back to that grid", async () => {
  test.setTimeout(120_000);
  const context = await world.browser.newContext({ ...DESKTOP, reducedMotion: 'reduce' });
  for (const way of ['close', 'header', 'escape'] as const) {
    const page = await context.newPage();
    const { pane } = await openLinkingFromWall(page);
    await page.locator('[data-artifacts-button]').click();
    const grid = page.locator('[data-artifacts-view]');
    await expect(grid).toBeVisible();
    await grid.locator('[data-artifact-tile]').filter({ hasText: 'harbor-note-5.md' }).first().click();
    await expect(pane).toHaveAttribute('data-attachment-pane', /.+/);
    await expect(pane.getByRole('button', { name: 'Close harbor-note-5.md' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Artifacts' })).toHaveCount(0);
    await expect(page.locator('[data-file-back]')).not.toHaveText('Artifacts');
    if (way === 'close') await pane.getByRole('button', { name: 'Close harbor-note-5.md' }).click();
    else if (way === 'header') await page.locator('[data-file-back]').click();
    else await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(0);
    await expect(grid, `${way}: back on the thread's grid`).toBeVisible();
    await expect(wallOf(page)).toHaveCount(0);
    expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).has('artifacts')).toBe(true);
    await page.close();
  }
  await context.close();
});

test('in a short window with motion on, the Wall comes back at the exact scroll it was left at, near its end too', async () => {
  test.setTimeout(120_000);
  const context = await world.browser.newContext({ viewport: { width: 1440, height: 560 } });
  for (const way of ['escape', 'close', 'header', 'back'] as const) {
    const page = await context.newPage();
    await openWall(page, '#artifacts', 60, true);
    await showDocuments(page);
    await loadAll(page, DOCUMENTS);
    const top = await wallOf(page).evaluate((el) => {
      el.scrollTo(0, el.scrollHeight - el.clientHeight - 20);
      return el.scrollTop;
    });
    const tile = atIndex(page, DOCUMENTS - 2);
    const name = (await tile.locator('[data-wall-name]').getAttribute('data-wall-name'))!;
    await tile.locator('.ib-wall-tile').click();
    const pane = page.locator('[data-attachment-pane]');
    await expect(pane).toBeVisible({ timeout: 20_000 });
    if (way === 'escape') await page.keyboard.press('Escape');
    else if (way === 'close') await pane.getByRole('button', { name: `Close ${name}` }).click();
    else if (way === 'header') await page.locator('[data-file-back]').click();
    else await page.goBack();
    await expect(pane).toHaveCount(0);
    await expectBackOnWall(page, `1440x560 ${way}`, '#artifacts', top, tile);
    await page.close();
  }
  await context.close();
});

// A slow link (the owner's "no layout shifts"): the Wall's reads and a thread's files read answer seconds late. The
// Show buttons' counts used to push the type chips right when they came, and a file opened from the Wall drew its
// thread full width, then squeezed it into its column when the files came (a layout shift of 0.18).
test('nothing moves when a read answers late: the type chips as the counts come, the thread beside a file opened from the Wall', async () => {
  test.setTimeout(90_000);
  const context = await world.browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  let release = () => {};
  let gate = Promise.resolve();
  const hold = () => (gate = new Promise<void>((done) => (release = done)));
  await page.route(/\/api\/inbox\/(artifacts\?|threads\/[^/]+\/attachments$)/, async (route) => {
    await gate;
    await route.continue();
  });
  hold();
  await page.goto(`${world.url}#artifacts`);
  const chip = wallOf(page).locator('[data-wall-type="images"]');
  await expect(chip).toBeVisible({ timeout: 20_000 });
  const chipHeld = (await chip.boundingBox())!;
  release();
  await expect(wallOf(page).locator('[data-wall-show="all"] .ib-wall-n')).toHaveText(/\d/, { timeout: 20_000 });
  expect((await chip.boundingBox())!.x, 'the chip where it was before the counts came').toBe(chipHeld.x);

  hold();
  await tilesOf(page).first().locator('.ib-wall-tile').click();
  const thread = page.locator('section.ib-pane');
  await expect(page.locator('[data-file-pending]')).toBeVisible({ timeout: 20_000 });
  await expect(thread.locator('[data-message-article]').first()).toBeVisible();
  const threadHeld = (await thread.boundingBox())!;
  const headHeld = (await thread.locator('[data-open-head]').first().boundingBox())!;
  release();
  await expect(page.locator('[data-attachment-pane]')).toBeVisible({ timeout: 20_000 });
  expect(await thread.boundingBox(), 'the thread column as it was while the files were read').toEqual(threadHeld);
  expect(await thread.locator('[data-open-head]').first().boundingBox(), 'the message head as it was').toEqual(headHeld);
  await context.close();
});

// On a phone a picture opens full screen, and its toolbar sits on the comment row (full screen's composer). The row
// came only with the file, so the toolbar rose ~146 px when the picture's thread answered. Held, it stands where it will.
test('on a phone, a picture opened from the Wall while its thread is read: the toolbar and the comment row never move', async () => {
  test.setTimeout(90_000);
  const context = await world.browser.newContext({ ...PHONE, reducedMotion: 'reduce' });
  const page = await context.newPage();
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  await page.route(/\/api\/inbox\/threads\/[^/]+\/attachments$/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(`${world.url}#artifacts`);
  // The pictures are the seed's oldest files, past the Wall's first page of 60: the Images chip brings them up.
  const images = wallOf(page).locator('[data-wall-type="images"]');
  await expect(images).toBeVisible({ timeout: 20_000 });
  await images.tap();
  await expect(images).toHaveAttribute('aria-pressed', 'true');
  const picture = tilesOf(page).filter({ has: page.locator('[data-face="image"]') }).first();
  await expect(picture).toBeVisible({ timeout: 20_000 });
  await picture.locator('.ib-wall-tile').tap();
  const held = page.locator('[data-file-pending]');
  await expect(held.locator('[data-full-view-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(held.locator('[data-fcomp]')).toBeVisible();
  const barHeld = (await held.locator('[data-full-view-bar]').boundingBox())!;
  const rowHeld = (await held.locator('[data-fcomp]').boundingBox())!;
  release();
  const pane = page.locator('[data-attachment-pane]');
  await expect(pane.locator('[data-full-view-bar]')).toBeVisible({ timeout: 20_000 });
  expect(await pane.locator('[data-full-view-bar]').boundingBox(), 'the toolbar where it stood while the thread was read').toEqual(barHeld);
  expect(await pane.locator('[data-fcomp]').boundingBox(), 'the comment row where it stood').toEqual(rowHeld);
  await context.close();
});

/** A short playable film (Chromium records it), so the film's own view comes, not its download card. */
async function recordFilm(): Promise<Buffer> {
  const page = await world.browser.newPage();
  try {
    const base64 = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      document.body.append(canvas);
      const ctx = canvas.getContext('2d')!;
      const recorder = new MediaRecorder(canvas.captureStream(15), { mimeType: 'video/webm;codecs=vp8' });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((done) => (recorder.onstop = done));
      let frame = 0;
      const draw = () => {
        ctx.fillStyle = `hsl(${(frame++ * 24) % 360} 70% 50%)`;
        ctx.fillRect(0, 0, 160, 90);
      };
      draw();
      recorder.start(100);
      const timer = setInterval(draw, 66);
      await new Promise((done) => setTimeout(done, 1200));
      clearInterval(timer);
      recorder.stop();
      await stopped;
      const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    });
    return Buffer.from(base64, 'base64');
  } finally {
    await page.close();
  }
}

// A film's comment row has one line more than a picture's (its Mark up on a line of its own in full screen's composer):
// held like a picture's, the phone's toolbar rose 44 px when the film came, over a white stage where the player is dark.
test('on a phone, a film opened from the Wall while its thread is read: the toolbar and the comment row never move', async () => {
  test.setTimeout(90_000);
  writeFileSync(join(world.ledger, 'walkthrough.webm'), await recordFilm());
  await world.agent.send({ project_path: world.ledger, subject: 'ledger: the export walkthrough', body: 'Bob Tully recorded the export.', attachments: ['walkthrough.webm'] });
  const context = await world.browser.newContext({ ...PHONE, reducedMotion: 'reduce' });
  const page = await context.newPage();
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  await page.route(/\/api\/inbox\/threads\/[^/]+\/attachments$/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(`${world.url}#artifacts`);
  const film = tilesOf(page).filter({ hasText: 'walkthrough.webm' }).first();
  await expect(film).toBeVisible({ timeout: 20_000 });
  await film.locator('.ib-wall-tile').tap();
  const held = page.locator('[data-file-pending]');
  await expect(held.locator('[data-full-view-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(held.locator('[data-fcomp]')).toBeVisible();
  await expect(held.locator('.ib-vidstage .ib-video')).toBeVisible();
  const barHeld = (await held.locator('[data-full-view-bar]').boundingBox())!;
  const rowHeld = (await held.locator('[data-fcomp]').boundingBox())!;
  release();
  const pane = page.locator('[data-attachment-pane]');
  await expect(pane.locator('[data-full-view-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(pane.locator('video.ib-video')).toBeVisible();
  expect(await pane.locator('[data-full-view-bar]').boundingBox(), 'the toolbar where it stood while the thread was read').toEqual(barHeld);
  expect(await pane.locator('[data-fcomp]').boundingBox(), 'the comment row where it stood').toEqual(rowHeld);
  await context.close();
});

// In a window about 1000 to 1229 px wide the pane beside the thread folds its comments column into the head's button.
// Held unfolded, the head's controls moved and the file grew 300 px wider when the pane came.
test('in a 1180 px window, a note opened from the Wall waits folded as the pane will be: head, controls and content never move', async () => {
  test.setTimeout(90_000);
  const context = await world.browser.newContext({ viewport: { width: 1180, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  await page.route(/\/api\/inbox\/threads\/[^/]+\/attachments$/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(`${world.url}#artifacts`);
  const note = tilesOf(page).filter({ hasText: /ledger-note-\d+\.md/ }).first();
  await expect(note).toBeVisible({ timeout: 20_000 });
  await note.locator('.ib-wall-tile').click();
  const held = page.locator('[data-file-pending]');
  await expect(held.locator('.ib-vhead')).toBeVisible({ timeout: 20_000 });
  const parts = ['.ib-vhead', '[data-full-screen-toggle]', '.ib-docarea'];
  const heldBoxes = await Promise.all(parts.map(async (part) => held.locator(part).boundingBox()));
  release();
  const pane = page.locator('[data-attachment-pane]');
  await expect(pane.locator('.ib-vhead')).toBeVisible({ timeout: 20_000 });
  await expect(pane).toHaveClass(/\bib-fold\b/);
  for (const [i, part] of parts.entries()) expect(await pane.locator(part).boundingBox(), `${part} where it stood while the thread was read`).toEqual(heldBoxes[i]);
  await context.close();
});
