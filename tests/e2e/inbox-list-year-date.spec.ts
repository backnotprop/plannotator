/**
 * A thread row's time from another year ("Dec 26, 2026") ends inside the row, on the edge every row's time ends on,
 * whatever stands before it (open counts, a star): the preview gives up the room. In the list across projects and in
 * one project's list. There, short of room, "Session ended" and a pull request mark never sit on the title or the preview.
 * Against the compiled binary; build it first (see inbox.spec.ts).
 */
import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let agent: SimAgent | undefined;

test.afterAll(async () => {
  try {
    await agent?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test("a time with its year ends on the row's right edge, with counts or a star before it", async ({ page }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-year-date-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  rememberInboxOf(dataDir);
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const say = async (project: string, subject: string, body: string) => (await agent!.send({ project_path: scratchProject(join(root, 'src'), project), thread: subject, subject, body })).thread_id as string;
  const words = 'The export ran to the end and every total matches the ledger. '.repeat(6);
  const question = `${words}\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::`;
  await say('ledger', 'Nothing beside the time', words);
  await say('ledger', 'A question', question);
  await say('billing', 'Another project', words);
  const health = (await (await fetch(new URL('/api/inbox/health', url))).json()) as { serverSession: string };
  const starred = await say('ledger', 'A star', words);
  const pin = await fetch(new URL(`/api/inbox/threads/${starred}/pin`, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: true, serverSession: health.serverSession }) });
  expect(pin.ok).toBe(true);
  const { projects } = (await (await fetch(new URL('/api/inbox/projects', url))).json()) as { projects: { id: string; name: string }[] };
  const ledger = projects.find((project) => project.name === 'ledger')!.id;

  const year = new Date().getFullYear();
  // The preview is what gives up the room.
  const look = await fetch(new URL('/api/inbox/settings', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], serverSession: health.serverSession }) });
  expect(look.ok).toBe(true);
  await page.clock.setFixedTime(new Date(year + 1, 0, 15, 12));
  for (const [hash, rows] of [['', 4], [`#project=${ledger}`, 3]] as const) {
    await page.goto('about:blank');
    await page.goto(`${url}${hash}`);
    await expect(page.locator('.ib-lbody .ib-row')).toHaveCount(rows);
    await expect(page.locator('.ib-lbody .ib-row .ib-pv')).toHaveCount(rows);
    await page.evaluate(() => document.fonts.ready);
    const ends = await page.locator('.ib-lbody .ib-row').evaluateAll((all) =>
      all.map((row) => {
        const time = row.querySelector('.ib-t')!;
        const text = document.createRange();
        text.selectNodeContents(time);
        return { time: time.textContent, past: Math.round(text.getBoundingClientRect().right - (row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight))) };
      }),
    );
    for (const end of ends) {
      expect(end.time).toContain(String(year));
      expect(end.past, `${hash || 'every project'}: ${JSON.stringify(ends)}`).toBe(0);
    }
  }

  // The one part no agent here can give the row: its session over, and a pull request.
  await page.route((to) => to.pathname === '/api/inbox/threads', async (route) => {
    const to = new URL(route.request().url());
    if (to.searchParams.has('since')) to.searchParams.set('since', '');
    const response = await route.fetch({ url: to.href });
    const list = (await response.json()) as { sections: { threads: Record<string, unknown>[] }[] };
    for (const row of list.sections.flatMap((section) => section.threads)) Object.assign(row, { session_ended: true, pulls: { count: 4, headline: { key: 'github.com/a/b#1', state: 'open' } } });
    await route.fulfill({ response, json: list });
  });
  await page.setViewportSize({ width: 790, height: 900 });
  await page.goto('about:blank');
  await page.goto(`${url}#project=${ledger}`);
  await expect(page.locator('.ib-lbody .ib-row [data-row-ended]')).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  const gaps = await page.locator('.ib-lbody .ib-row').evaluateAll((all) =>
    all.map((row) => row.querySelector('[data-row-ended]')!.getBoundingClientRect().left - Math.max(...[...row.querySelectorAll('.ib-w-head > :is(.ib-title, .ib-pv)')].map((el) => el.getBoundingClientRect().right))),
  );
  for (const gap of gaps) expect(gap, `the title and the preview end before "Session ended": ${gaps}`).toBeGreaterThan(0);
});
