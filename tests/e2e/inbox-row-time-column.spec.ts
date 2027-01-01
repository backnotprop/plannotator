/**
 * A wide row's star and counts stand each at one x down the list, whatever the row's time says ("9:59 AM", "10:01 AM", a
 * day, a day of another year), with a delivery tick before it or not. In Chromium and WebKit, against the compiled binary; build it first
 * (see inbox.spec.ts).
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
const NOW = '2026-06-17T18:30:00Z';
/** What each row says, when that is, whether a delivery tick stands before it, and what it lacks. */
const ROWS: { says: string; at: string; tick: boolean; noQuestion?: true; noStar?: true }[] = [
  { says: '9:59 AM', at: '2026-06-17T09:59:00Z', tick: false },
  { says: '9:59 AM', at: '2026-06-17T09:59:00Z', tick: true },
  { says: '10:01 AM', at: '2026-06-17T10:01:00Z', tick: true },
  { says: '12:58 PM', at: '2026-06-17T12:58:00Z', tick: true },
  { says: 'Jun 16', at: '2026-06-16T12:00:00Z', tick: true },
  { says: 'May 20', at: '2026-05-20T12:00:00Z', tick: false },
  { says: 'Dec 30, 2025', at: '2025-12-30T12:00:00Z', tick: false },
  { says: 'Dec 30, 2025', at: '2025-12-30T12:00:00Z', tick: true },
  { says: '9:59 AM', at: '2026-06-17T09:59:00Z', tick: false, noQuestion: true },
  { says: '9:59 AM', at: '2026-06-17T09:59:00Z', tick: false, noStar: true },
];

let agent: SimAgent | undefined;

test.afterAll(async () => {
  try {
    await agent?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test.use({ timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1440, height: 900 } });

test("the star and the counts stand at one x, whatever the rows' times say", async ({ page }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-time-column-e2e-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: '1', NO_ANON_PING: '1' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  rememberInboxOf(dataDir);
  const { serverSession } = (await (await fetch(new URL('/api/inbox/health', url))).json()) as { serverSession: string };
  const post = async (path: string, body: object) => {
    const res = await fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, serverSession }) });
    expect(res.ok, `${path}: ${res.status} ${await res.text()}`).toBe(true);
  };
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const project = scratchProject(join(root, 'src'), 'ledger');
  const byId = new Map<string, (typeof ROWS)[number]>();
  for (const [i, row] of ROWS.entries()) {
    const sent = await agent.send({ project_path: project, thread: `row ${i}`, subject: `Row ${i}`, body: row.noQuestion ? 'Shipped.' : ':::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::' });
    byId.set(sent.thread_id as string, row);
    if (!row.noStar) await post(`/api/inbox/threads/${sent.thread_id}/pin`, { pinned: true });
  }
  const { projects } = (await (await fetch(new URL('/api/inbox/projects', url))).json()) as { projects: { id: string; name: string }[] };
  const ledger = projects.find((p) => p.name === 'ledger')!.id;

  await page.clock.setFixedTime(NOW);
  await page.route((to) => to.pathname === '/api/inbox/threads', async (route) => {
    const to = new URL(route.request().url());
    if (to.searchParams.has('since')) to.searchParams.set('since', '');
    const response = await route.fetch({ url: to.href });
    const list = (await response.json()) as { sections: { threads: Record<string, unknown>[] }[] };
    for (const row of list.sections.flatMap((section) => section.threads)) {
      const want = byId.get(row.thread_id as string);
      if (want) Object.assign(row, { last_at: want.at, delivery: want.tick ? { kind: 'reply', state: 'delivered', reason: null, send_now: false, message_id: 'msg_sent', at: want.at, host: 'claude-code', name: 'Claude Code' } : null });
    }
    await route.fulfill({ response, json: list });
  });

  for (const text_size of [14, 15]) {
    await post('/api/inbox/settings', { text_size });
    for (const hash of ['', `#project=${ledger}`]) {
      await page.goto('about:blank');
      await page.goto(`${url}${hash}`);
      await expect(page.locator('.ib-lbody .ib-row [data-pin-mark]')).toHaveCount(ROWS.filter((row) => !row.noStar).length);
      await page.evaluate(() => document.fonts.ready);
      const drawn = await page.locator('.ib-lbody .ib-row').evaluateAll((all) =>
        all.map((row) => ({
          id: (row as HTMLElement).dataset.threadId!,
          time: row.querySelector('.ib-t')!.textContent,
          tick: !!row.querySelector('.ib-t .ib-tick'),
          star: row.querySelector('[data-pin-mark]')?.getBoundingClientRect().right,
          counts: row.querySelector('.ib-marks > .ib-qn')?.getBoundingClientRect().right,
        })),
      );
      for (const row of drawn) expect({ says: row.time, tick: row.tick }).toEqual({ says: byId.get(row.id)!.says, tick: byId.get(row.id)!.tick });
      const where = `${hash ? 'one project' : 'every project'}, text ${text_size}: ${JSON.stringify(drawn)}`;
      for (const part of ['star', 'counts'] as const) {
        // A row with no star keeps no place for it: its counts stand where the others' star does.
        const at = drawn.flatMap((row) => (part === 'counts' && row.star === undefined ? [] : (row[part] ?? [])));
        expect(at.length, `${part}, ${where}`).toBe(ROWS.length - (part === 'star' ? 1 : 2));
        expect(Math.max(...at) - Math.min(...at), `${part}, ${where}`).toBeLessThanOrEqual(0.5);
      }
      const starless = drawn.find((row) => row.star === undefined)!;
      expect(Math.abs(starless.counts! - drawn.find((row) => row.star !== undefined)!.star!), `no star, ${where}`).toBeLessThanOrEqual(0.5);
    }
  }
});
