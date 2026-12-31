/**
 * A thread's PR card keeps "Open review thread" in view, in a real browser against the compiled binary under a temp
 * PLANNOTATOR_DATA_DIR and HOME. The PR's hover card, the thread's PR list and Reviews' list are answered by the spec
 * (made-up repository and PRs); `gh` and `glab` are signed-out fakes first on PATH, so no forge is reached.
 *
 * What regresses: with one PR whose description is long, the card met its height (560 px) and the box around the
 * hover card scrolled instead of the description giving way, so "Open review thread" under the card's foot showed
 * only the top few pixels of its words. Checked at 1440 by 900 and 1440 by 700, with no description, and with two PRs.
 * Also its alignment, now that the card's foot is one row of actions: the row's first control on the header's left
 * edge and its last on the same inset from the right, every control one height with no word cut, the dividers the
 * card's whole width (prs.css's padding once doubled the edges), and Add a PR's field on the same edges.
 *
 * Build the binary first (see inbox.spec.ts). PLANNOTATOR_E2E_BINARY names another binary (an older release, to see
 * the bug).
 */
import { expect, test, type Browser } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

const REPO = 'charlie-dunn/harbor';
const urlOf = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const keyOf = (n: number) => `github.com/${REPO}#${n}`;
const TITLES: Record<number, string> = { 412: 'Retry the dock sync when the token expires', 415: 'Keep receipts when the sync retries' };
const QUESTION = ['The dock sync retry is up for review.', '', ':::question', 'Retry three times, or until the token is fresh?', '', '- [ ] Three times', '- [ ] Until fresh', ':::'].join('\n');
const LONG = [
  '## Summary',
  '',
  'The dock sync gave up after the first 401 and left the list empty until the next reload. This change retries the sync once the token is refreshed.',
  '',
  ...Array.from({ length: 9 }, (_, i) => `- Step ${i + 1}: the sync reads the token, asks for a fresh one when it is old, and retries the request once before it shows the error line.`),
].join('\n');
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

let world: { url: string; one: string; two: string; project: string; claude: SimAgent };

test.beforeAll(async () => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-thread-pull-review-line-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  // Every first-run and update-day dialog settled: nothing may cover the thread's header or the card.
  const past = '2026-10-01T10:00:00.000Z';
  writeFileSync(join(dataDir, 'update-state.json'), JSON.stringify({ inboxVersion: '0.0.0-dev' }));
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      ...JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')),
      ...E2E_LAUNCH_OFF,
      inboxNotifications: { dismissed: true },
      inboxAgentNotes: { offered: true, asked: ['claude-code', 'codex', 'opencode', 'pi', 'gemini', 'qwen', 'cursor'] },
      inboxSound: { dialogShownFor: '0.0.0-dev' },
      inboxListIntro: { shownAt: past, version: 2 },
      inboxVoiceIntro: { shownAt: past },
      inboxReveals: { ...E2E_GROUP_TIP_SEEN, lastShownAt: past, sidebar_tip: { shownAt: past } },
    }),
  );
  for (const dir of ['claude', 'codex', 'xdg']) mkdirSync(join(root, dir), { recursive: true });
  const stubs = join(root, 'stubs');
  mkdirSync(stubs, { recursive: true });
  writeFileSync(join(stubs, 'gh'), `#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n`);
  writeFileSync(join(stubs, 'glab'), `#!/bin/sh\nexit 1\n`);
  for (const name of ['gh', 'glab', 'open', 'xdg-open']) {
    if (!existsSync(join(stubs, name))) writeFileSync(join(stubs, name), '#!/bin/sh\nexit 0\n');
    chmodSync(join(stubs, name), 0o755);
  }
  const env: Record<string, string> = {
    PATH: `${stubs}:${process.env.PATH ?? ''}`,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const url = started.stdout.trim();
  expect(url).not.toContain(':49606');
  expect(url).not.toContain(':59812');
  const project = scratchProject(join(root, 'src'), 'harbor');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const one = await claude.send({ project_path: project, subject: 'Dock sync retry', body: QUESTION, pulls: [urlOf(412)] });
  const two = await claude.send({ project_path: project, subject: 'Dock sync retry and receipts', body: QUESTION, pulls: [urlOf(412), urlOf(415)] });
  world = { url, one: one.thread_id as string, two: two.thread_id as string, project: (one.project as { id: string }).id, claude };
});

test.afterAll(async () => {
  try {
    await world?.claude.close();
  } finally {
    await removeInboxScratch();
  }
});

/** The thread's PR card open, its PRs open and listed in Reviews (so each has "Open review thread"), every forge read answered here. */
async function openCard(browser: Browser, options: { thread: string; nums: number[]; height: number; body: string }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: options.height }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const settings = await page.request.post(`${world.url}api/inbox/settings`, { data: { code_review: { on: true } } });
  expect(settings.status()).toBe(200);
  const board = (n: number) => ({
    key: keyOf(n), platform: 'github', host: 'github.com', repo: REPO, number: n, url: urlOf(n), title: TITLES[n], author: 'charlie-dunn', mine: true,
    requested: false, state: 'open', base: 'main', head: `b${n}`, head_repo: REPO, head_sha: String(n).padStart(40, 'a'), additions: 148, deletions: 37,
    files: 6, review: 'review_required', approved_by: null, reviewers: [], checks: null, conflicts: false, updated_at: ago(3), merged_at: null,
  });
  const wire = (n: number) => ({
    id: `${options.thread}:${keyOf(n)}`, project_id: world.project, thread_id: options.thread, pull: keyOf(n), url: urlOf(n),
    added_by: { kind: 'agent', session: 'ses_sim', host: 'claude-code', name: 'Claude Code' }, added_at: ago(5), state: 'open', title: TITLES[n],
    base: 'main', head: `b${n}`, read_at: ago(0.1), platform: 'github', host: 'github.com', repo: REPO, number: n, label: `#${n}`, ref: `${REPO}#${n}`,
    checks: null, review: 'review_required',
  });
  const card = (n: number) => ({
    ok: true, fetchedAt: Date.now(),
    data: {
      platform: 'github', kind: 'pull', repo: REPO, number: n, url: urlOf(n), title: TITLES[n], state: 'open', author: { login: 'charlie-dunn', avatarUrl: null },
      createdAt: ago(96), updatedAt: ago(3), closedAt: null, labels: [], assignees: [], comments: 0, body: options.body, bodyCut: false, lastComment: null, linked: [],
      pull: { base: 'main', head: `b${n}`, additions: 148, deletions: 37, files: 6, review: 'review_required', checks: null },
    },
  });
  await page.route((u) => u.pathname === '/api/inbox/pulls', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { fetched_at: ago(0), hosts: [{ cli: 'gh', host: 'github.com', login: 'charlie-dunn' }], pulls: options.nums.map(board), links: {}, projects: { [`github.com/${REPO}`]: [world.project] }, cards: {}, clis: { gh: 'signed_in' }, unsigned: [] } })
      : route.fallback(),
  );
  await page.route((u) => u.pathname === `/api/inbox/threads/${options.thread}/pulls`, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { pulls: options.nums.map(wire), groups: [{ kind: 'related', pulls: options.nums.map(keyOf) }], removed: [] } }) : route.fallback(),
  );
  await page.route((u) => u.pathname === '/api/inbox/ref', (route) => route.fulfill({ json: card(Number(/\/pull\/(\d+)/.exec(new URL(route.request().url()).searchParams.get('url') ?? '')?.[1] ?? 412)) }));
  await page.goto(`${world.url}#thread=${options.thread}`);
  const button = page.locator('[data-pr-button]').first();
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.click();
  const links = page.locator('[data-pr-popover] [data-pr-review]');
  await expect(links).toHaveCount(options.nums.length, { timeout: 15_000 });
  return { context, page, links };
}

/**
 * Each "Open review thread" whole inside the card and inside the box that scrolls around it, with nothing drawn over
 * it, before anything is scrolled. Runs in the page (`locator.evaluate`): it reads only the element it is given.
 */
function inView(el: Element) {
  const r = el.getBoundingClientRect();
  const card = el.closest('[data-pr-popover]')!.getBoundingClientRect();
  let box: Element | null = el.parentElement;
  while (box && !/(auto|scroll|hidden)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  const clip = (box ?? el.closest('[data-pr-popover]')!).getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + 24, r.top + r.height / 2);
  return {
    whole: r.top >= card.top - 0.5 && r.bottom <= card.bottom + 0.5 && r.top >= clip.top - 0.5 && r.bottom <= clip.bottom + 0.5,
    onTop: !!hit && el.contains(hit),
    seen: `link ${Math.round(r.top)}-${Math.round(r.bottom)}, card ${Math.round(card.top)}-${Math.round(card.bottom)}, box ${Math.round(clip.top)}-${Math.round(clip.bottom)}`,
  };
}

/**
 * The card's edges as drawn (runs in the page): the header's text, the row's first and last controls, every control's
 * height and words, and the dividers against the card's inside edges.
 */
function edges(card: Element) {
  const firstText = (el: Element) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
    const node = walker.nextNode()!;
    const range = document.createRange();
    const start = node.textContent!.length - node.textContent!.trimStart().length;
    range.setStart(node, start);
    range.setEnd(node, start + 1);
    return range.getBoundingClientRect().left;
  };
  const inner = card.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(card).borderLeftWidth) || 0;
  const row = card.querySelector('[data-pr-actions], form.ib-prpop-add')!;
  const controls = [...row.querySelectorAll<HTMLElement>(':scope > button, :scope > a, :scope > input')];
  const body = card.querySelector('[data-ref-card-body]');
  return {
    head: firstText(card.querySelector('[data-ref-card-head]') ?? card.querySelector('.ib-prpop-head')!),
    insideLeft: inner.left + border,
    insideRight: inner.right - border,
    // Several PRs' buttons have no fill at rest: the icon is what stands on the edge.
    first: (row.matches('[data-pr-actions="several"]') ? controls[0]!.querySelector('.ib-prpa-ic')! : controls[0]!).getBoundingClientRect().left,
    last: controls.at(-1)!.getBoundingClientRect().right,
    rowRight: row.getBoundingClientRect().right,
    heights: controls.map((el) => Math.round(el.getBoundingClientRect().height)),
    cut: controls.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.getAttribute('aria-label') ?? el.textContent),
    divider: body ? { left: body.getBoundingClientRect().left, right: body.getBoundingClientRect().right } : null,
    footDivider: (() => {
      const r = card.querySelector('[data-pr-edit]')!.getBoundingClientRect();
      return { left: r.left, right: r.right };
    })(),
  };
}

test('one PR with a long description: the description scrolls, Open review thread stays whole in the row under it (900 and 700 px tall)', async ({ browser }) => {
  for (const height of [900, 700]) {
    const { context, page, links } = await openCard(browser, { thread: world.one, nums: [412], height, body: LONG });
    const body = page.locator('[data-pr-popover] [data-ref-card-body]');
    await expect(body).toBeVisible();
    const view = await links.first().evaluate(inView);
    expect(view.whole, `${height}: ${view.seen}`).toBe(true);
    expect(view.onTop, `${height}: ${view.seen}`).toBe(true);
    // The description is what gives way and scrolls; the box around the card does not.
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(true);
    expect(await page.locator('[data-pr-one]').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    // The recap ends above the row; Open review thread is the row's first action.
    const recapBottom = (await body.boundingBox())!;
    const link = (await links.first().boundingBox())!;
    expect(recapBottom.y + recapBottom.height).toBeLessThanOrEqual(link.y + 1);
    // One left and one right edge: the row's first control starts where the header's text does, its last (⋯) ends
    // the row; all one height, no word cut; the dividers run the card's whole inside width.
    const e = await page.locator('[data-pr-popover]').evaluate(edges);
    const seen = JSON.stringify(e);
    expect(Math.abs(e.first - e.head), seen).toBeLessThanOrEqual(1);
    expect(Math.abs(e.last - e.rowRight), seen).toBeLessThanOrEqual(1);
    expect(Math.abs(e.insideRight - e.rowRight - (e.head - e.insideLeft)), seen).toBeLessThanOrEqual(1);
    expect(new Set(e.heights).size, seen).toBe(1);
    expect(e.cut, seen).toEqual([]);
    for (const divider of [e.divider!, e.footDivider]) {
      expect(Math.abs(divider.left - e.insideLeft), seen).toBeLessThanOrEqual(1);
      expect(Math.abs(divider.right - e.insideRight), seen).toBeLessThanOrEqual(1);
    }
    // Add a PR (under ⋯): the field takes the row's place on the same edges.
    await page.locator('[data-pr-popover] [data-pr-more]').click();
    await page.locator('[data-pr-popover] [data-pr-menu-add]').click();
    await expect(page.locator('[data-pr-popover] [data-pr-add-input]')).toBeFocused();
    const f = await page.locator('[data-pr-popover]').evaluate(edges);
    expect(Math.abs(f.first - e.head), JSON.stringify(f)).toBeLessThanOrEqual(1);
    expect(Math.abs(f.last - e.rowRight), JSON.stringify(f)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-pr-popover] [data-pr-more]')).toBeFocused();
    await context.close();
  }
});

test('one PR with no description, and two PRs: every Open review thread whole', async ({ browser }) => {
  for (const options of [
    { thread: world.one, nums: [412], height: 900, body: '' },
    { thread: world.two, nums: [412, 415], height: 700, body: LONG },
  ]) {
    const { context, page, links } = await openCard(browser, options);
    for (const link of await links.all()) {
      const view = await link.evaluate(inView);
      expect(view.whole, `${options.nums.length} PRs: ${view.seen}`).toBe(true);
      expect(view.onTop, `${options.nums.length} PRs: ${view.seen}`).toBe(true);
    }
    // The row under the list or the recap starts on the header's edge, its controls one height.
    const e = await page.locator('[data-pr-popover]').evaluate(edges);
    expect(Math.abs(e.first - e.head), JSON.stringify(e)).toBeLessThanOrEqual(1);
    expect(new Set(e.heights).size, JSON.stringify(e)).toBe(1);
    await context.close();
  }
});
