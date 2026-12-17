/**
 * Commands in an action item, run one after the other against the compiled binary (parts/RunBlocks/ActionRunRow.tsx):
 * a pressed command is one line that keeps its height to the end, so the item's Done button does not move while it
 * runs (the owner, 2026-12-17: "we just do a lot of layout shifting with all the output"); a page the command prints
 * to open is one link with its host and the code beside it; a question it waits on gets one field, Enter answers it;
 * a failed one opens at its last lines.
 *
 * The commands are little scripts in a scratch project (no sign-in, no network). `CALM_RUN_SHOTS=<dir>` also writes
 * the pictures, a film and the movement measured; `CALM_RUN_LOOK=today` drives the window as it was before this
 * (pictures only, no checks).
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */
import { expect, test, type Page } from './inbox-test';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.CALM_RUN_SHOTS ? resolve(process.env.CALM_RUN_SHOTS) : null;
const today = process.env.CALM_RUN_LOOK === 'today';
const CLOSED = 'http://127.0.0.1:9';

const SCRIPTS: Record<string, string> = {
  'sync-docs.sh': 'for i in 1 2 3 4 5 6 7 8 9 10; do echo "Syncing $1 page $i of 10"; /bin/sleep 0.25; done\necho "$1 docs are in sync."\n',
  'sign-in.sh': [
    'echo "Signing in to the docs host for $1"',
    'echo "Open this page in your browser to authorize:"',
    'echo "https://auth.example.com/device?client=$1&state=8f2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f&scope=docs.write"',
    'echo',
    'echo "Then enter the code: WDJB-MJHT"',
    '/bin/sleep 6',
    'echo "Signed in as charlie@example.com."',
    '',
  ].join('\n'),
  'publish.sh': [
    'echo "Building the $1 preview"',
    '/bin/sleep 0.6',
    'echo "Built 42 pages."',
    'if [ -f .auto-yes ]; then a=y; else printf "Publish $1 to preview.example.com? [y/N] "; read a; fi',
    'if [ "$a" = y ]; then echo "Published to https://preview.example.com/$1"; else echo "Not published: you said no."; exit 1; fi',
    '',
  ].join('\n'),
};
const COMMANDS = ['./scripts/sync-docs.sh harbor', './scripts/sign-in.sh fern-api', './scripts/publish.sh quill-docs'];
const ITEM = [
  ':::action',
  'Set up the docs for harbor, fern-api and quill-docs',
  'Three short steps on your computer: the second signs you in to the docs host, the third publishes the quill-docs preview.',
  '',
  ...COMMANDS.flatMap((c) => ['```sh', c, '```', '']),
  ':::',
].join('\n');

let world: { url: string; thread: string; message: string };

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-action-run-calm-');
  const dataDir = join(root, 'data');
  const saved = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...saved, theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' }, inboxTextSize: 14, inboxRows: ['smallNames'] }));
  const folders = Object.fromEntries(['harbor', 'fern-api', 'quill-docs'].map((name) => [name, scratchProject(join(root, 'code'), name)]));
  mkdirSync(join(folders.harbor!, 'scripts'), { recursive: true });
  for (const [name, text] of Object.entries(SCRIPTS)) {
    writeFileSync(join(folders.harbor!, 'scripts', name), `#!/bin/sh\n${text}`);
    chmodSync(join(folders.harbor!, 'scripts', name), 0o755);
  }
  if (today) writeFileSync(join(folders.harbor!, '.auto-yes'), '');
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_RELAY_URL: CLOSED, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim().replace(/\/$/, '');
  const say = async (project: string, session: string, args: Record<string, unknown>) => {
    const res = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folders[project], agent_host: 'claude-code', agent_session: session, ...args } } }),
    });
    const text = await res.text();
    return (JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)) as { result: { structuredContent: { thread_id: string; message_id: string } } }).result.structuredContent;
  };
  // A list like a person's: a few threads in each project.
  const others: [string, string][] = [
    ['fern-api', 'Rate limits for the public endpoints are drafted, with the numbers from last month'],
    ['quill-docs', 'The search index rebuild finished; two pages still have broken anchors'],
    ['harbor', 'Berth schedule export now matches the port authority format'],
    ['fern-api', 'Pagination cursor change is ready for review in the client libraries'],
    ['quill-docs', 'Dark mode screenshots for the getting started guide'],
    ['harbor', 'Tide table import handles the new CSV columns'],
  ];
  for (const [i, [project, subject]] of others.entries()) await say(project, `ses_calm_other_${i}`, { subject, body: `${subject}. Nothing to answer.` });
  const item = await say('harbor', 'ses_calm_item', { subject: 'Docs setup for harbor, fern-api and quill-docs', body: `The three docs projects need one setup step each on your computer.\n\n${ITEM}` });
  world = { url, thread: item.thread_id, message: item.message_id };
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const runIn = (page: Page, i: number) => page.locator('[data-action-why] [data-block-id]').filter({ has: page.locator('code', { hasText: COMMANDS[i]! }) }).locator('[data-action-run-start]');
const rowOf = (page: Page, i: number) => page.locator('[data-action-run-row]').filter({ hasText: COMMANDS[i]!.split(' ')[0]! });
const done = (page: Page) => page.locator('[data-action-done]').first();

/** Samples where the item's Done button stands on every frame, relative to the item's top. */
async function watchDone(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __done: number[] };
    w.__done = [];
    const tick = () => {
      const button = document.querySelector('[data-action-done]');
      const card = button?.closest('[data-action-card]');
      if (button && card) w.__done.push(Math.round(button.getBoundingClientRect().top - card.getBoundingClientRect().top));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const doneTops = (page: Page) => page.evaluate(() => (window as unknown as { __done: number[] }).__done.splice(0));

async function shot(page: Page, name: string) {
  if (!shots) return;
  const list = await page.locator('.ib-listcol').first().boundingBox().catch(() => null);
  if (list && list.width > 40 && list.x >= 0) await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await page.mouse.move(1500, 990);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

async function open(page: Page) {
  await page.goto(`${world.url}/#thread=${world.thread}`);
  await expect(done(page)).toBeVisible();
  await page.waitForTimeout(600);
  // The sidebar closed, and the pointer away from the left edge (it peeks the sidebar back).
  await page.locator('[data-sidebar="trigger"]:visible').first().click();
  await page.mouse.move(1200, 600);
  await page.waitForTimeout(1200);
  await done(page).scrollIntoViewIfNeeded();
  await page.locator('[data-action-card]').first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
}

test('three commands, one after the other: the item keeps its height while each runs', async ({ browser }) => {
  if (shots) mkdirSync(shots, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'dark', ...(shots ? { recordVideo: { dir: join(shots, 'video'), size: { width: 1900, height: 1000 } } } : {}) });
  const page = await context.newPage();
  await open(page);
  await expect(runIn(page, 0)).toBeVisible();
  await shot(page, today ? '0-today-ready' : '1-ready');
  await watchDone(page);
  // A strip of frames, one a second, to look at beside the film.
  let filming = !!shots;
  const strip = (async () => {
    if (!shots) return;
    mkdirSync(join(shots, `frames-${today ? 'today' : 'new'}`), { recursive: true });
    for (let n = 0; filming; n++) {
      await page.screenshot({ path: join(shots, `frames-${today ? 'today' : 'new'}`, `${String(n).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 60 }).catch(() => {});
      await page.waitForTimeout(1000).catch(() => {});
    }
  })();
  const moves: { command: string; onPress: number; duringRun: number }[] = [];

  const run = async (i: number, during?: (page: Page) => Promise<void>) => {
    const before = await page.evaluate(() => {
      const button = document.querySelector('[data-action-done]')!;
      return Math.round(button.getBoundingClientRect().top - button.closest('[data-action-card]')!.getBoundingClientRect().top);
    });
    await doneTops(page);
    await runIn(page, i).click();
    await page.waitForTimeout(150);
    const settled = (await doneTops(page)).at(-1) ?? before;
    if (during) await during(page);
    if (today) await expect(page.locator('[data-action-command] [data-run-status]').filter({ hasText: /Done|Failed/ })).toHaveCount(i + 1, { timeout: 30_000 });
    else await expect(page.locator('.ib-acr-run').nth(i)).toHaveAttribute('data-run-state', /done|failed/, { timeout: 30_000 });
    await page.waitForTimeout(400);
    const rest = [settled, ...(await doneTops(page))];
    if (shots) writeFileSync(join(shots, `debug-run-${today ? 'today' : 'new'}-${i}.json`), JSON.stringify(await (await fetch(`${world.url}/api/inbox/messages/${world.message}/run`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json(), null, 1));
    moves.push({ command: COMMANDS[i]!, onPress: settled - before, duringRun: Math.max(...rest) - Math.min(...rest) });
  };

  await run(0, async (p) => {
    await p.waitForTimeout(1200);
    await shot(p, today ? '0-today-running' : '2-running');
  });
  await run(1, async (p) => {
    if (!today) {
      await expect(p.locator('[data-run-open]')).toBeVisible({ timeout: 10_000 });
      await expect(p.locator('[data-run-open]')).toContainText('auth.example.com');
      await expect(p.locator('[data-run-code]')).toContainText('WDJB-MJHT');
    } else await p.waitForTimeout(1500);
    await shot(p, today ? '0-today-sign-in' : '3-sign-in-link');
  });
  await run(2, async (p) => {
    if (today) return;
    const field = p.locator('[data-run-answer]');
    await expect(field).toBeVisible({ timeout: 10_000 });
    await expect(p.locator('[data-run-question]')).toContainText('Publish quill-docs to preview.example.com? [y/N]');
    await field.click();
    await field.pressSequentially('y', { delay: 80 });
    await shot(p, '4-asks-for-input');
    await field.press('Enter');
  });
  await shot(page, today ? '0-today-done' : '5-all-done');
  if (today) {
    // The end of the thread: what the runs left there.
    await done(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.locator('.ib-pane, [data-thread-scroll]').first().evaluate((el) => el.scrollTo({ top: el.scrollHeight })).catch(() => {});
    await shot(page, '0-today-done-end');
  }

  if (!today) {
    // Run the last one again and say no: it fails, open at its last lines.
    await rowOf(page, 2).locator('[data-action-run-again]').click();
    const field = page.locator('[data-run-answer]');
    await expect(field).toBeVisible({ timeout: 10_000 });
    await field.fill('n');
    await field.press('Enter');
    await expect(page.locator('.ib-acr-run').nth(2)).toHaveAttribute('data-run-state', 'failed', { timeout: 15_000 });
    await expect(page.locator('[data-run-panel]')).toContainText('Not published: you said no.');
    await expect(rowOf(page, 2)).toContainText('exit code 1');
    await shot(page, '6-failed');
    await rowOf(page, 2).locator('[data-run-more-toggle]').click();
    await rowOf(page, 1).locator('[data-run-more-toggle]').click();
    await expect(page.locator('[data-run-panel]')).toContainText('Signed in as charlie@example.com.');
    await shot(page, '7-output-open');
  }

  filming = false;
  await strip;
  if (shots) writeFileSync(join(shots, `movement-${today ? 'today' : 'new'}.json`), `${JSON.stringify(moves, null, 2)}\n`);
  // From the press to the end, nothing under the command moves.
  if (!today) for (const move of moves) expect(move.duringRun, move.command).toBe(0);
  const video = page.video();
  await context.close();
  if (shots && video) renameSync(await video.path(), join(shots, `film-${today ? 'today' : 'new'}.webm`));
});

test('on a phone: the same line, the sign-in link a press away', async ({ browser }) => {
  test.skip(today || !shots, 'pictures only');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${world.url}/#thread=${world.thread}`);
  await expect(done(page)).toBeVisible();
  await rowOf(page, 1).locator('[data-action-run-again]').click();
  await expect(page.locator('[data-run-open]')).toBeVisible({ timeout: 10_000 });
  await page.locator('[data-action-card]').first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots!, '8-phone.png') });
  await context.close();
});
