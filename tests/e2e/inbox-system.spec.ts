/**
 * System's drawing in Reviews, against the compiled binary: its renderer is a script of its own, loaded when Reviews
 * offers System.
 * Proves: a drawing opens from the menu; on a direct link whose renderer comes late the pane says it is opening, then
 * draws, and is never blank.
 */
import { expect, test, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { markTourDecided } from '../helpers/tour-decided';
import { NO_BROWSER } from '../helpers/no-browser';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? resolve(__dirname, '../../.local/plannotator'));
const proofDir = resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? resolve(__dirname, '../../.local/proof'), 'system');

const DRAWING: Record<string, string> = {
  'system.yaml': [
    'format: 1',
    'system: Small',
    'root: C-001',
    'scopes: { root: Small, app: The app }',
    'parts:',
    '  person: { name: Maya Chen, kind: people }',
    '  app: { name: The app, child: app, code: { src/main.ts: the entry } }',
    '  api: { in: app, name: API, code: { src/api: every route } }',
    '',
  ].join('\n'),
  'sheets/C-001.yaml': 'sheet: C-001\nscope: root\nkind: conceptual\ntitle: Small\nbands:\n  - { id: all, row: [person, app] }\n',
  'sheets/L-101.yaml': 'sheet: L-101\nscope: app\nkind: logical\ntitle: The app\nbands:\n  - { id: inside, row: [api] }\n',
};

let url = '';
let projectId = '';
let context: BrowserContext;
const errors: string[] = [];

async function open(): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  return page;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-system-e2e-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const configFile = join(dataDir, 'config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>;
  writeFileSync(configFile, JSON.stringify({
    ...config,
    inboxCodeReview: true,
    inboxSystem: true,
    inboxReveals: { ...E2E_GROUP_TIP_SEEN, code_review: { shownAt: '2026-10-24T00:00:00.000Z' } },
  }));
  const fakes = join(root, 'fakes');
  mkdirSync(fakes);
  for (const cli of ['gh', 'glab', 'tailscale']) {
    writeFileSync(join(fakes, cli), '#!/bin/sh\nexit 1\n');
    chmodSync(join(fakes, cli), 0o755);
  }
  const env: Record<string, string> = {
    PATH: `${fakes}:${process.env.PATH ?? ''}`,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
  const app = scratchProject(join(root, 'src'), 'app');
  spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/app.git'], { cwd: app });
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  await claude.send({ project_path: app, body: 'The app is drawn.' });
  await claude.close();
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const listed = await context.request.get(`${url}api/inbox/system/projects`);
  expect(listed.status()).toBe(200);
  const project = ((await listed.json()) as { projects: { id: string; key: string }[] }).projects[0]!;
  projectId = project.id;
  for (const [rel, text] of Object.entries(DRAWING)) {
    const path = join(dataDir, 'system', project.key, 'drawing', rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
});

test.afterAll(async () => {
  try {
    await context?.close();
  } finally {
    await removeInboxScratch();
  }
});

test('a drawing opens from the System menu', async () => {
  const page = await open();
  await page.goto(`${url}#reviews`);
  await page.locator('.ib-sysb').click();
  await page.locator(`[data-system-menu-project="${projectId}"]`).click();
  await expect(page.locator('.ib-syspane').getByText('Maya Chen').first()).toBeVisible();
  await page.screenshot({ path: join(proofDir, 'system-from-menu.png') });
  await page.close();
});

test('a direct link whose renderer comes late says it is opening, then draws', async () => {
  const page = await open();
  let late = 0;
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  // Every script asked for after the window's own start: the renderer among them.
  await page.route(/\/assets\/.*\.js/, async (route) => {
    if (/SystemView|react-|system/i.test(route.request().url())) {
      late += 1;
      await gate;
    }
    await route.continue();
  });
  await page.goto(`${url}#reviews&system=${encodeURIComponent(projectId)}`);
  await expect(page.getByText('Opening the drawing…')).toBeVisible();
  await page.screenshot({ path: join(proofDir, 'system-opening.png') });
  expect(late).toBeGreaterThan(0);
  release();
  await expect(page.locator('.ib-syspane').getByText('Maya Chen').first()).toBeVisible();
  await page.screenshot({ path: join(proofDir, 'system-direct-link.png') });
  expect(errors).toEqual([]);
  await page.close();
});
