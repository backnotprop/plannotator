/**
 * The window's project names (owner's pick, 2026-10-29), in a real browser
 * against the compiled binary, with an agent writing through
 * `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 *  - a project reads its folder's name; the parent is added only while
 *    another project on screen shares it ("old/plannotator" beside
 *    "plannotator", which would only repeat its own name), while the
 *    server's name, what agents read, keeps the parent;
 *  - a checkout in a `worktrees` folder (Workspaces' `<repo>/worktrees/main`)
 *    reads as its repository, in the sidebar, the rows and one project's
 *    list title, and in the server's name agents read (one rule, 2026-11-02).
 *  - where a name is cut, its parent folders give way first and the folder's own name stays whole.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 * PNGs land in .local/proof/project-labels/.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'project-labels');

interface World {
  root: string;
  url: string;
  agent: SimAgent;
  context: BrowserContext;
  page: Page;
  errors: string[];
}

let world: World;

test.describe.configure({ mode: 'serial' });

const sidebarNames = (page: Page) => page.locator('.ib-projs .ib-name').allTextContents();
const rowNames = (page: Page) => page.locator('.ib-lbody .ib-p').allTextContents();
const projectRow = (page: Page, name: string) => page.locator('.ib-projrow', { has: page.locator('.ib-name', { hasText: new RegExp(`^${name}$`) }) });

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-labels-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const src = join(root, 'src');
  const projects = join(src, 'workspaces', 'projects');
  await agent.send({ project_path: scratchProject(join(src, 'plannotator'), 'plannotator'), subject: 'Rows read the folder name', thread: 'rows', body: 'Rows read the folder name now.' });
  await agent.send({ project_path: scratchProject(join(src, 'old'), 'plannotator'), subject: 'An old clone', thread: 'old', body: 'Left over from last month.' });
  for (const name of ['appnotes', 'workspaces', 'workspaces-cli']) {
    await agent.send({ project_path: scratchProject(join(projects, name, 'worktrees'), 'main'), subject: `${name} build`, thread: name, body: `The ${name} build is green.` });
  }
  world = { root, url: started.stdout.trim(), agent, context, page, errors };
});

test.afterAll(async () => {
  try {
    if (!world) return;
    await world.agent.close().catch(() => {});
    await world.context.close();
  } finally {
    await removeInboxScratch();
  }
});

test('a clash on screen adds the parent; archived, it goes, while agents keep the server name', async () => {
  const { page } = world;
  await page.goto(world.url);
  await expect(projectRow(page, 'old/plannotator')).toBeVisible();
  expect((await sidebarNames(page)).sort()).toEqual(['appnotes', 'old/plannotator', 'plannotator', 'workspaces', 'workspaces-cli']);
  expect(new Set(await rowNames(page))).toEqual(new Set(['appnotes', 'old/plannotator', 'plannotator', 'workspaces', 'workspaces-cli']));

  const old = projectRow(page, 'old/plannotator');
  await old.locator('.ib-proj').hover();
  await old.locator('.ib-pmore').click();
  await page.locator('[data-project-menu] [data-project-action="archive"]').click();
  await expect(old).toHaveCount(0);
  await page.reload();
  await expect(projectRow(page, 'plannotator')).toBeVisible();
  expect((await sidebarNames(page)).sort()).toEqual(['appnotes', 'plannotator', 'workspaces', 'workspaces-cli']);
  expect(new Set(await rowNames(page))).toEqual(new Set(['appnotes', 'plannotator', 'workspaces', 'workspaces-cli']));
  await page.screenshot({ path: join(proofDir, 'inbox.png') });

  // The server's name is unchanged: it still weighs the archived clone (what agents and search read).
  const served = await page.evaluate(async () => {
    const model = (await (await fetch('/api/inbox/threads')).json()) as { projects: { root: string; name: string }[] };
    return model.projects.map((p) => p.name).sort();
  });
  expect(served).toContain('old/plannotator');
  // A checkout in a `worktrees` folder reads as its repository for agents too (one rule since 2026-11-02).
  expect(served).toContain('appnotes');
  expect(served.filter((name) => /^main\b/.test(name))).toEqual([]);
  expect(world.errors).toEqual([]);
});

test("a lone Workspaces checkout's list is titled by its repository", async () => {
  const { page } = world;
  await projectRow(page, 'appnotes').locator('.ib-proj').click();
  await expect(page.locator('.ib-lhead h1')).toHaveText('appnotes');
  await page.screenshot({ path: join(proofDir, 'checkout-list.png') });
  expect(world.errors).toEqual([]);
});

test("a long parent gives way before the folder's own name: sidebar, row, list title", async () => {
  const { page, agent } = world;
  const parent = 'northwind-industries-holdings-platform-services';
  const project = scratchProject(join(world.root, 'src', parent), 'appnotes');
  const { thread_id } = await agent.send({ project_path: project, subject: 'Long parent', thread: 'long-parent', body: 'The parent is long.' });
  const name = `${parent}/appnotes`;
  await page.goto(world.url);
  const row = page.locator(`.ib-lbody [data-thread-id="${thread_id}"] .ib-p`);
  await expect(row).toHaveText(name);
  await projectRow(page, name).locator('.ib-proj').click();
  for (const at of [projectRow(page, name).locator('.ib-name'), page.locator('.ib-lhead h1 .ib-path')]) {
    await expect(at).toHaveText(name);
    const parts = await at.evaluate((el) => {
      const [first, own] = [...(el.matches('.ib-path') ? el : el.querySelector('.ib-path')!).children] as HTMLElement[];
      return { cut: first!.scrollWidth > first!.clientWidth, own: own!.textContent, ownCut: own!.scrollWidth > own!.clientWidth, inside: own!.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5 };
    });
    expect(parts).toEqual({ cut: true, own: '/appnotes', ownCut: false, inside: true });
  }
  await page.screenshot({ path: join(proofDir, 'long-parent.png') });
  expect(world.errors).toEqual([]);
});
