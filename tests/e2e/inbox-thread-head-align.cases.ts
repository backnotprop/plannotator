/**
 * A thread's heads, folded and open, with times of different lengths: every time ends at the right edge, with react,
 * Reply and ⋯ directly left of it. An open message shows its buttons at rest; a folded one under the pointer or
 * keyboard focus, over what stood there ("Delivered", its words), and showing them moves no box. At rest nothing but the
 * row's gap stands between "Delivered" and the time. The person's own message has no react face.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

export function headAlignCases() {
let url = '';
let base = '';
let claude: SimAgent;
let threadId = '';
/** Each message's time, oldest first: another year, another day, today. */
let times: Map<string, string>;
type Send = Parameters<SimAgent['send']>[0];

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, await res.clone().text()).toBe(200);
  return res.json() as Promise<any>;
};

test.beforeAll(async () => {
  const root = inboxScratch('plannotator-head-align-');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/$/, '');
  rememberInboxOf(dataDir);
  base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  await post('/api/inbox/settings', { notifications: { dismissed: true } });
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(root, 'src'), 'harbor');
  const first: any = await claude.send({ project_path: project, subject: 'Tide table import', body: 'The February file fails on the leap day.', agent_session: 'ses-align' } as Send);
  threadId = String(first.thread_id);
  const words = ['Found it: day-of-year skips 29 February.', 'March imports clean; April has one row without a height.', 'The port office sent the April correction.'];
  for (const [i, body] of words.entries()) {
    const sent: any = await claude.send({ project_path: project, reply_to: String(first.message_id), body, agent_session: 'ses-align' } as Send);
    await post(`/api/inbox/messages/${sent.message_id}/reply`, { idempotency_key: `r${i}`, words: `Thanks. Next step ${i + 1}, please.` });
  }
  await claude.readThread(threadId);
  await post(`/api/inbox/threads/${threadId}/seen`, {});
  await claude.send({ project_path: project, reply_to: String(first.message_id), body: 'Re-ran the import on Studio: 0 rejects.', agent_session: 'ses-align' } as Send);
  const { thread } = (await (await fetch(`${base}/api/inbox/threads/${threadId}`)).json()) as { thread: { messages: { id: string }[] } };
  const at = (year: number, day: number, h: number, m: number) => { const d = new Date(); d.setFullYear(d.getFullYear() - year, d.getMonth(), d.getDate() - day); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const ladder = [at(1, 3, 22, 48), at(0, 9, 11, 59), at(0, 1, 1, 11)];
  times = new Map(thread.messages.map((m, i) => [m.id, ladder[i] ?? at(0, 0, 0, i)]));
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await removeInboxScratch();
});

async function open(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
  await context.route(new RegExp(`/api/inbox/threads/${threadId}(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const json = await response.json();
    for (const m of json.thread.messages) m.created_at = times.get(m.id) ?? m.created_at;
    return route.fulfill({ response, json });
  });
  const page = await context.newPage();
  await page.goto(`${url}#thread=${threadId}`);
  await expect(page.locator('section.ib-pane article.ib-message[data-open]').last()).toBeVisible({ timeout: 30_000 });
  const earlier = page.locator('section.ib-pane [data-middle-fold] :is([data-fold-all], [data-fold-step])').first();
  if (await earlier.count()) await earlier.click();
  await expect(page.locator('section.ib-pane article.ib-message')).toHaveCount(times.size);
  await page.mouse.move(700, 895);
  return page;
}

/** Every drawn head: its time, its buttons (a folded row's while they show) and what it holds, and the box of every element in the heads. */
const heads = (page: Page) =>
  page.locator('section.ib-pane .ib-pbody').first().evaluate((body) => {
    const round = (n: number) => Math.round(n * 10) / 10;
    const rows = [...body.querySelectorAll('article.ib-message:has(.ib-fline)')].map((article) => {
      const time = article.querySelector('.ib-fline [data-full-when]') ?? article.querySelector('.ib-fl-tm')!;
      const words = document.createRange();
      words.selectNodeContents(time);
      const edges = (el: Element | null) => { const r = el?.getBoundingClientRect(); return r && r.width > 0 ? { left: round(r.left), right: round(r.right) } : null; };
      const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
      const acts = article.querySelector('.ib-msg-acts');
      return {
        id: article.getAttribute('data-message-article')!, folded: article.hasAttribute('data-folded'), own: article.getAttribute('data-author') === 'person', words: words.toString(), above: round(middle(article.querySelector('.ib-fl-nm')!.getBoundingClientRect()) - middle(words.getBoundingClientRect())), ends: round(words.getBoundingClientRect().right),
        time: edges(time)!, holds: edges(article.querySelector('.ib-fl-chips')),
        acts: acts?.checkVisibility({ opacityProperty: true }) ? { react: edges(acts.querySelector('[data-react-face]')), reply: edges(acts.querySelector('[data-message-reply]'))!, more: edges(acts.querySelector('[data-message-more]'))! } : null,
      };
    });
    const boxes = [...body.querySelectorAll('article.ib-message :is(.ib-fline, .ib-fline *)')].map((el) => {
      const r = el.getBoundingClientRect();
      return `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${[r.left, r.top, r.width, r.height].map(round).join(',')}`;
    });
    return { rows, boxes };
  });
type Row = Awaited<ReturnType<typeof heads>>['rows'][number];

function expectButtonsBeside(row: Row) {
  const said = JSON.stringify(row);
  expect(row.acts, said).not.toBeNull();
  const { react, reply, more } = row.acts!;
  // Beside its own time, however long: no hole between ⋯ and it.
  expect(Math.abs(row.time.left - more.right - 8), said).toBeLessThanOrEqual(0.5);
  expect(reply.right < more.left && (react === null) === row.own && (react?.right ?? 0) < reply.left, said).toBe(true);
}

test('times end at one edge with the buttons beside them, on folded, open and own messages; the pointer and the keyboard show a folded message\'s buttons and move nothing', async ({ browser }) => {
  const page = await open(browser);
  const own = page.locator('section.ib-pane article.ib-folded[data-author="person"]').last();
  const ownId = (await own.getAttribute('data-message-article'))!;
  await own.locator('[data-fold-head]').click({ position: { x: 14, y: 14 } });
  await expect(page.locator(`article[data-message-article="${ownId}"][data-open]`)).toBeVisible();
  await page.mouse.move(700, 895);
  await page.waitForTimeout(300);

  const rest = await heads(page);
  const said = JSON.stringify(rest.rows);
  expect(new Set(rest.rows.map((r) => r.words.replace(/\d+/g, '0'))).size, said).toBeGreaterThan(2);
  expect(rest.rows.filter((r) => !r.folded && r.own)).toHaveLength(1);
  expect(rest.rows.filter((r) => !r.folded && !r.own).length).toBeGreaterThan(0);
  expect(rest.rows.some((r) => r.folded && r.holds), said).toBe(true);
  for (const r of rest.rows) {
    expect(Math.abs(r.ends - rest.rows[0]!.ends), said).toBeLessThanOrEqual(0.5);
    if (r.holds) expect(Math.abs(r.time.left - r.holds.right - 10), said).toBeLessThanOrEqual(0.5);
    if (r.folded) expect(Math.abs(r.above), said).toBeLessThanOrEqual(1);
    if (r.folded) expect(r.acts, said).toBeNull();
    else expectButtonsBeside(r);
  }

  const all = rest.rows.filter((r) => !r.folded);
  for (const { id } of rest.rows.filter((r) => r.folded)) {
    await page.locator(`article[data-message-article="${id}"] [data-fold-head]`).hover({ position: { x: 200, y: 14 } });
    await expect(page.locator(`article[data-message-article="${id}"] .ib-msg-acts`)).toBeVisible();
    const now = await heads(page);
    expect(now.boxes).toEqual(rest.boxes);
    const shown = now.rows.filter((r) => r.folded && r.acts);
    expect(shown.map((r) => r.id)).toEqual([id]);
    expectButtonsBeside(shown[0]!);
    all.push(shown[0]!);
  }
  // Two ordinary times: the same places, folded or open, the person's or an agent's.
  const today = all.filter((r) => /^\d+:\d+ [AP]M$/.test(r.words));
  expect(today.length).toBeGreaterThan(3);
  for (const r of today) expect(Math.abs(r.acts!.more.left - today[0]!.acts!.more.left), JSON.stringify(today)).toBeLessThanOrEqual(0.5);

  await page.mouse.move(700, 895);
  const folded = page.locator('section.ib-pane article.ib-folded[data-author="agent"]').first();
  await folded.locator('[data-fold-head]').focus();
  for (const part of ['react-face', 'message-reply', 'message-more']) {
    await page.keyboard.press('Tab');
    await expect(folded.locator(`[data-${part}]`)).toBeFocused();
    await expect(folded.locator('.ib-msg-acts')).toBeVisible();
  }
  expect((await heads(page)).boxes).toEqual(rest.boxes);

  // Its menu stays open while the pointer goes over other rows.
  await page.keyboard.press('Enter');
  const menu = page.locator(`[data-message-menu="${await folded.getAttribute('data-message-article')}"]`);
  await expect(menu).toBeVisible();
  await page.locator('section.ib-pane article.ib-message[data-open] .ib-msg').last().hover();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(folded.locator('[data-message-more]')).toBeFocused();
  // Focus stays when the pointer crosses other folded rows and leaves, also right as the menu closes.
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('section.ib-pane article.ib-folded [data-fold-head]').last().hover({ position: { x: 200, y: 14 } });
  await page.mouse.move(700, 895);
  await expect(folded.locator('[data-message-more]')).toBeFocused();

  // A row last focused by a click still shows its buttons under the pointer.
  const seen = () => folded.locator('.ib-msg-acts').evaluate((el) => el.checkVisibility({ opacityProperty: true }));
  await folded.locator('[data-fold-head]').click({ position: { x: 200, y: 14 } });
  await page.locator('section.ib-pane article.ib-message[data-open] .ib-fl-hit').first().click({ position: { x: 450, y: 14 } });
  await folded.locator('[data-fold-head]').hover({ position: { x: 200, y: 14 } });
  await expect.poll(seen).toBe(true);
  await folded.locator('[data-message-more]').focus();

  // Reply on a folded message answers it, without opening it.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator(`section.ib-pane [data-reply-quote="${await folded.getAttribute('data-message-article')}"]`)).toBeVisible();
  await expect(folded).toBeVisible();
  await page.context().close();
});
}
