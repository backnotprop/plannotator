/**
 * A thread's heads, folded and open, end their time at one x: at rest, with the pointer on the open message and with
 * keyboard focus on its buttons. Reply, the react face and ⋯ follow the open head's words; showing the face and ⋯
 * moves no box. Before, the open head kept their room right of its time, ending it short of the folded rows' times.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let url = '';
let base = '';
let claude: SimAgent;
let threadId = '';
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
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await removeInboxScratch();
});

/** Every drawn head's time (its right edge), and the box of every element in the heads. */
const heads = (page: Page) =>
  page.locator('section.ib-pane .ib-pbody').first().evaluate((body) => {
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
    const times = [...body.querySelectorAll('article.ib-message .ib-fline')].filter(shown).map((row) => {
      const time = row.querySelector(':scope > .ib-fl-tm [data-full-when]') ?? row.querySelector(':scope > .ib-fl-tm')!;
      return { open: row.hasAttribute('data-open-head'), right: Math.round(time.getBoundingClientRect().right * 10) / 10 };
    });
    const boxes = [...body.querySelectorAll('article.ib-message .ib-fline, article.ib-message .ib-fline *')].filter(shown).map((el) => {
      const r = el.getBoundingClientRect();
      return `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${[r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(',')}`;
    });
    return { times, boxes };
  });

test('folded and open heads end their time at one x, at rest, on hover and on keyboard focus; hover moves nothing', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${url}#thread=${threadId}`);
  const open = page.locator('section.ib-pane article.ib-message[data-open]').last();
  await expect(open).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('section.ib-pane article.ib-message.ib-folded').first()).toBeVisible();
  await page.mouse.move(700, 895);
  await page.waitForTimeout(300);

  const atRest = await heads(page);
  expect(atRest.times.filter((t) => t.open).length).toBeGreaterThan(0);
  expect(atRest.times.filter((t) => !t.open).length).toBeGreaterThan(1);
  const expectOneColumn = (times: { right: number }[], when: string) => {
    for (const t of times) expect(Math.abs(t.right - times[0]!.right), `${when}: ${JSON.stringify(times)}`).toBeLessThanOrEqual(0.5);
  };
  expectOneColumn(atRest.times, 'at rest');

  const body = (await open.locator('.ib-msg').first().boundingBox())!;
  await page.mouse.move(body.x + body.width / 2, body.y + Math.min(body.height / 2, 20));
  await expect(open.locator('[data-message-more]')).toHaveCSS('opacity', '1');
  const hovered = await heads(page);
  expectOneColumn(hovered.times, 'on hover');
  expect(hovered.boxes).toEqual(atRest.boxes);

  await page.mouse.move(700, 895);
  await open.locator('[data-message-reply]').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(open.locator('[data-message-more]')).toHaveCSS('opacity', '1');
  expectOneColumn((await heads(page)).times, 'on keyboard focus');
  await context.close();
});
