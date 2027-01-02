/**
 * Watch a quoted reply on every animation frame, including the interval before
 * the owner accepts it. The two Inboxes are real, only a refusal is synthetic.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { TagConnection } from '../helpers/inbox-tag-world';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';
import { expect, test, type Locator, type Page } from './inbox-test';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const words = 'Keep the blue header.';
const connections: TagConnection[] = [];

function start(name: string) {
  const root = inboxScratch('plannotator-send-quote-');
  const env = {
    ...scratchEnv(root, { home: root }),
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_EXPERIMENTAL: 'coordinator',
    PLANNOTATOR_MACHINE_NAME: name,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
  };
  markTourDecided(env.PLANNOTATOR_DATA_DIR);
  function cli(...args: string[]) {
    const run = spawnSync(binary, ['inbox', ...args], { env, cwd: root, encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    return run.stdout.trim();
  }
  const url = cli('--background');
  rememberInboxOf(env.PLANNOTATOR_DATA_DIR);
  const { port, token } = JSON.parse(readFileSync(join(env.PLANNOTATOR_DATA_DIR, 'inbox', 'inbox.json'), 'utf8')) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  async function read<T>(path: string): Promise<T> {
    const response = await fetch(base + path);
    expect(response.ok, path).toBe(true);
    return response.json() as Promise<T>;
  }
  async function post(path: string, data: object) {
    const { serverSession } = await read<{ serverSession: string }>('/api/inbox/health');
    const res = await fetch(base + path, {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverSession, ...data }),
    });
    expect(res.ok, await res.text()).toBe(true);
  }
  return { root, url, cli, base, token, read, post };
}

type Machine = ReturnType<typeof start>;
let studio: Machine;
let laptop: Machine;

test.beforeAll(async () => {
  studio = start('Studio');
  laptop = start('Laptop');
  expect(studio.cli('link', laptop.cli('link', '--offer'), '--address', laptop.base, '--back', studio.base)).toContain('both ways');
  for (const m of [studio, laptop]) {
    await fetch(m.base + '/api/inbox/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
    await expect.poll(async () => {
      const { machines } = await m.read<{ machines: { marks?: string[] }[] }>('/api/inbox/machines');
      return machines.some(peer => peer.marks?.includes('coordinators'));
    }, { timeout: 30_000 }).toBe(true);
  }
});

test.afterAll(async () => {
  try {
    await Promise.all(connections.map(c => c.stop()));
  } finally {
    await removeInboxScratch();
  }
});

const cases = ['phone', 'phone-linked', 'phone-reverse', 'ordinary-quote', 'ordinary-refuse', 'recipient'] as const;
type Scenario = typeof cases[number];

async function seed(owner: Machine, scenario: Scenario, prefix = '') {
  const name = prefix + scenario;
  const project = scratchProject(join(owner.root, 'src'), name);
  const session = 'ses-' + name;
  const first = { agent_session: session, agent_host: 'claude-code' };
  const second = { agent_session: 'ses-footer', agent_host: 'codex' };
  const multi = scenario === 'recipient';
  if (multi) {
    const live = { busy: false, tags: true, sendNow: true, startedAt: Date.now() - 3600_000 };
    connections.push(
      new TagConnection(owner.base, owner.token, session, 'claude-code', project, { ...live, label: 'header' }),
      new TagConnection(owner.base, owner.token, second.agent_session, 'codex', project, { ...live, label: 'footer' }),
    );
  }

  async function say(args: object) {
    const response = await fetch(owner.base + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'send_message', arguments: { project_path: project, ...args },
        ...(multi ? { _meta: { 'ai.plannotator/inbox-wakes': true } } : {}),
      } }),
    });
    const text = await response.text();
    const event = text.split('\n').find(line => line.startsWith('data:'));
    const { result } = JSON.parse(event ? event.slice(5) : text);
    if (!result?.structuredContent || result.isError) throw new Error(text);
    return result.structuredContent as { thread_id: string; message_id: string };
  }

  const { thread_id: id, message_id: target } = await say({
    ...first, subject: 'Release notes', body: 'Should I keep the blue header for the release?',
  });
  // The last bubble in each run has its own visible Reply button on a phone.
  if (scenario.startsWith('phone')) {
    await owner.post('/api/inbox/coordinators', { thread_id: id, name: 'Release desk' }); // a longer one wraps a phone's receipt to a third row
    await owner.post(`/api/inbox/messages/${target}/reply`, { words: 'Check the footer too.', idempotency_key: 'check-' + name });
  }
  if (multi) {
    await expect.poll(async () => {
      const { sessions } = await owner.read<{ sessions: { session: string }[] }>(`/api/inbox/threads/${id}/taggable`);
      return sessions.map(s => s.session);
    }).toEqual(expect.arrayContaining([session, second.agent_session]));
    await owner.post(`/api/inbox/messages/${target}/reply`, {
      words: '@footer please check the footer.', idempotency_key: 'tag-footer',
      tags: [{ host: 'codex', session: second.agent_session, label: 'footer' }],
    });
  }
  // Reply on the newest agent message would be a plain reply.
  const last = await say({
    ...(multi ? second : first), reply_to: target,
    // In the refused case the thread above the reply gets about 39 px shorter while it sends: the thread must scroll by
    // more than that for the reply to stay still (at 1440 x 900 with 46 px heads it scrolled by only 36).
    body: scenario === 'ordinary-refuse' ? 'Both builds are green and the notes are drafted.\n\nThe store review takes a day, so the day matters.\n\n:::question\nWhich day works?\n\n- [ ] Tuesday\n- [ ] Friday\n:::' : 'The footer is finished too.',
  });
  expect(last.thread_id).toBe(id);
  return { id, target, session, latest: last.message_id };
}

async function ticks(page: Page, count: number) {
  await page.evaluate(n => new Promise<void>(resolve => {
    const next = () => --n ? requestAnimationFrame(next) : resolve();
    requestAnimationFrame(next);
  }), count);
}

for (const reverse of [false, true]) {
  test(`seven linked replies stay visible and continue while the thread read waits (${reverse ? 'phone' : 'desktop'})`, async ({ browser }) => {
    const [from, owner] = reverse ? [laptop, studio] : [studio, laptop];
    const { id } = await seed(owner, 'ordinary-quote', 'slow-' + (reverse ? 'phone-' : 'desktop-'));
    const page = await browser.newPage({
      viewport: reverse ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: reverse, hasTouch: reverse,
    });
    const pane = page.locator(`section.ib-pane[data-thread-id="${id}"]`).first();
    const field = pane.locator('.ib-pfoot .ib-rbox textarea').first();
    const press = (node: Locator) => reverse ? node.tap() : node.click();
    const open = () => press(pane.locator('.ib-pfoot [data-reply-button]').first());
    const lines = Array.from({ length: 7 }, (_, i) => 'Reply number ' + (i + 1));
    let start!: () => void, finish!: () => void;
    const first = new Promise<void>(resolve => { start = resolve; });
    const reads = new Promise<void>(resolve => { finish = resolve; });
    const posted: string[] = [];
    let waiting = 0;
    try {
      await page.goto(from.url + '#thread=' + id);
      await open();
      await page.route(/\/messages\/[^/]+\/reply$/, async route => {
        posted.push(route.request().postDataJSON().words);
        if (posted.length === 1) await first;
        await route.continue();
      });
      await page.route(url => url.pathname.endsWith('/threads/' + id), async route => {
        if (posted.length) { waiting++; await reads; }
        await route.continue().catch(() => {});
      });
      for (const [i, line] of lines.entries()) {
        await field.fill(line);
        await press(pane.locator('.ib-pfoot [data-reply-send]').first());
        if (i === lines.length - 1) continue;
        await expect(field).toBeHidden();
        await open();
        await expect(field).toHaveValue('');
      }
      const sample = await pane.evaluateHandle((el, lines) => {
        let lost: number[] | undefined;
        let raf = 0;
        const check = () => {
          const rows = [...el.querySelectorAll('article[data-author="person"]')].filter(m => m.getClientRects().length);
          const counts = lines.map(line => rows.filter(m => m.textContent?.includes(line)).length);
          if (!lost && counts.some(n => n !== 1)) lost = counts;
          raf = requestAnimationFrame(check);
        };
        check();
        return () => { cancelAnimationFrame(raf); return lost ?? []; };
      }, lines);
      start();
      await expect.poll(async () => {
        const { thread } = await owner.read<{ thread: { messages: { body: string }[] } }>(`/api/inbox/threads/${id}`);
        return thread.messages.map(m => m.body).filter(body => lines.includes(body));
      }, { timeout: 15_000 }).toEqual(lines);
      expect(posted).toEqual(lines);
      expect(waiting).toBeGreaterThan(0);
      // The sender used to drop a preview after five seconds without a matching read.
      await page.waitForTimeout(5500);
      finish();
      await expect(pane.locator('article[data-sending]')).toHaveCount(0, { timeout: 25_000 });
      await ticks(page, 5);
      expect(await sample.evaluate(stop => stop())).toEqual([]);
    } finally {
      start();
      finish();
      await page.close();
    }
  });
}

for (const view of ['desktop', 'linked']) {
  test(`a kept draft sent from the closed box, then a next reply: the box goes at its press and no receipt moves a row (${view})`, async ({ browser }) => {
    const owner = view === 'linked' ? laptop : studio;
    const { id } = await seed(owner, 'ordinary-quote', 'kept-' + view + '-');
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const lines = ['Kept words.', 'Next words.'];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    await page.route(/\/api\/inbox\/.*\/reply$/, async route => {
      if (route.request().method() === 'POST') {
        if (++requests === 1) await gate;
        else await new Promise(resolve => setTimeout(resolve, 250));
      }
      await route.continue();
    });
    const pane = page.locator(`section.ib-pane[data-thread-id="${id}"]`).first();
    const field = pane.locator('.ib-rbox textarea').first();
    try {
      await page.goto(studio.url + '#thread=' + id);
      await pane.locator('.ib-pfoot [data-reply-button]').first().click();
      await field.fill(lines[0]!);
      await field.press('Escape');
      await expect(field).toBeHidden();
      await page.evaluate(async () => { await document.fonts.ready; });
      const film = await pane.evaluateHandle((el, lines) => {
        const samples: number[][] = [];
        let raf: number;
        const read = () => {
          const tops = lines.flatMap(line => {
            const body = [...el.querySelectorAll('article[data-author="person"]')].find(m => m.textContent?.includes(line))?.querySelector('.ib-body');
            return body?.getClientRects().length ? [body.getBoundingClientRect().top] : [];
          });
          if (tops.length === lines.length) samples.push(tops);
          raf = requestAnimationFrame(read);
        };
        read();
        return () => { cancelAnimationFrame(raf); return samples; };
      }, lines);
      await pane.locator('[data-foot-buttons] button.ib-pri').first().click();
      await expect.poll(() => requests).toBe(1);
      await pane.locator('.ib-pfoot [data-reply-button]').first().click();
      await expect(field).toHaveValue('');
      await field.fill(lines[1]!);
      await pane.locator('.ib-rbox [data-reply-send]').first().click();
      await expect(field).toBeHidden();
      await expect(pane.locator('article[data-author="person"]').filter({ hasText: lines[1] })).toHaveCount(1);
      await ticks(page, 3);
      release();
      await expect.poll(async () => {
        const { thread } = await owner.read<{ thread: { messages: { body: string }[] } }>(`/api/inbox/threads/${id}`);
        return thread.messages.map(m => m.body).filter(body => lines.includes(body));
      }, { timeout: 30_000 }).toEqual(lines);
      await expect(pane.locator('article[data-sending]')).toHaveCount(0);
      await ticks(page, 12);
      const frames = await film.evaluate(stop => stop());
      const settled = frames.at(-1)!;
      expect(frames.length).toBeGreaterThan(12);
      for (const [index, tops] of frames.entries()) {
        for (const [i, top] of tops.entries()) expect(Math.abs(top - settled[i]!), `frame ${index}, reply ${i + 1}`).toBeLessThanOrEqual(1);
      }
      await expect(field).toBeHidden();
    } finally {
      release();
      await page.close();
    }
  });
}

// Read the entire handoff in one callback. Sequential locator checks could
// easily straddle the paint that drops the quote or restores a refused reply.
async function watch(pane: Locator, target: string) {
  return pane.evaluateHandle((el, { target, words }) => {
    const visible = (node: Element | null | undefined) => !!node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    function sample() {
      const box = el.querySelector('.ib-pfoot .ib-rbox');
      const field = box?.querySelector<HTMLTextAreaElement>('textarea');
      const rows = [...el.querySelectorAll('article[data-author="person"]')].filter(row => row.textContent?.includes(words));
      const row = rows[0];
      return {
        top: row?.querySelector('.ib-body')?.getBoundingClientRect().top,
        recipient: row?.querySelector('.ib-to')?.textContent?.trim(),
        stamp: visible(el.querySelector('.ib-pfoot [data-draft-stamp]')),
        words: visible(field) ? field!.value : '',
        quote: visible(box?.querySelector(`[data-reply-quote="${target}"]`)),
        chip: visible(box?.querySelector('[data-recipient-chip]')),
        file: visible(box?.querySelector('[data-reply-files]')),
        pick: visible(box?.querySelector('[data-reply-answers]')),
        count: rows.length,
        sentQuote: !!row?.querySelector(`[data-sent-quote="${target}"]`),
        visible: visible(row),
        sentFile: visible(row?.querySelector('[data-attachment-name]')),
        sentPick: !!row?.textContent?.includes('Tuesday'),
        sending: !!el.querySelector('[data-sending-reply]'),
      };
    }
    const frames = [sample()];
    let raf: number;
    const tick = () => {
      frames.push(sample());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      return frames;
    };
  }, { target, words });
}

for (const scenario of cases) {
  test(`quoted Send moves the whole draft in one frame (${scenario})`, async ({ browser }) => {
    const phone = scenario.startsWith('phone');
    const refused = scenario === 'ordinary-refuse';
    const viewer = scenario === 'phone-reverse' ? laptop : studio;
    const owner = scenario === 'phone-linked' ? laptop : studio;
    const { id, target, session, latest } = await seed(owner, scenario);
    const context = await browser.newContext({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone, deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const hit = (button: Locator) => phone ? button.tap() : button.click();
    const url = viewer.url + '#thread=' + id;
    const pane = page.locator(`section.ib-pane[data-thread-id="${id}"]:not(.ib-co-page)`).first();
    const box = pane.locator('.ib-pfoot .ib-rbox').first();
    const quote = `[data-reply-quote="${target}"]`;
    try {
      await page.goto(url);
      await expect(pane.locator(`[data-message-article="${latest}"]`)).toBeVisible();
      if (phone) {
        await expect(pane).toHaveAttribute('data-co-chat', '');
        await expect(box.locator('textarea').first()).toHaveValue('');
      }
      if (refused) await pane.locator('label[data-question-option]').filter({ hasText: 'Tuesday' }).first().click();
      const article = pane.locator(`[data-message-article="${target}"]`);
      const arrow = article.locator('[data-message-reply]');
      await expect(async () => {
        const folded = pane.locator(`[data-message-article="${target}"][data-folded] [data-fold-head]`);
        if (await folded.count()) await folded.first().click();
        if (phone && !await arrow.isVisible()) await article.locator('.ib-body').tap();
        await expect(arrow).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
      await hit(arrow);
      await expect(box.locator(quote)).toBeVisible();
      await box.locator('textarea').first().fill(words);
      if (phone) await expect(pane.locator('[data-chat-action="send"]')).toBeVisible();
      if (refused) {
        await box.locator('[data-reply-attach]').first().setInputFiles({
          name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Release notes'),
        });
        await expect(box.locator('[data-compose-file="done"]')).toBeVisible();
        await expect(box.locator('[data-reply-answers]')).toContainText('Tuesday');
      }
      if (scenario === 'recipient') {
        const chip = box.locator('[data-recipient-chip]');
        await expect(chip).toBeVisible();
        await expect(chip).toHaveAttribute('data-recipient-chosen', session);
      }
      const button = box.locator('[data-reply-send]').first();
      await expect(button).toBeEnabled();
      const reply = /\/api\/inbox\/.*\/reply(?:\?|$)/;
      await page.route(reply, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        await ticks(page, 6);
        if (refused) return route.fulfill({ status: 400, json: { error: 'Reply refused for this test' } });
        await route.continue();
      });
      const recording = await watch(pane, target);
      const [response] = await Promise.all([page.waitForResponse(reply), hit(button)]);
      expect(response.status()).toBe(refused ? 400 : 200);
      await expect(pane.locator('[data-sending-reply]')).toHaveCount(0);
      if (refused) {
        await expect(box.locator(quote)).toBeVisible();
        await expect(box.locator('textarea').first()).toHaveValue(words);
      } else {
        await expect(pane.locator(`article[data-author="person"] [data-sent-quote="${target}"]`)).toBeVisible();
      }
      await ticks(page, 8);
      const frames = await recording.evaluate(stop => stop());
      const { thread } = await owner.read<{ thread: { messages: { body: string; quote?: { of: string } }[] } }>(`/api/inbox/threads/${id}`);
      const saved = thread.messages.filter(m => m.body.includes(words));
      expect(saved.map(m => m.quote?.of)).toEqual(refused ? [] : [target]);

      const positions = frames.flatMap(f => f.count && f.top !== undefined ? [f.top] : []);
      expect(positions.length).toBeGreaterThan(0);
      expect(Math.max(...positions) - Math.min(...positions), 'vertical travel after the reply first appears').toBeLessThanOrEqual(1);
      // In a two-agent thread, check the pending row's addressee too.
      const phases = frames.map(f => {
        if (scenario === 'recipient' && f.count && !f.recipient?.includes('header')) return 'wrong addressee';
        if (phone && f.count && f.stamp) return 'stale phone controls';
        const draft = f.words === words && f.quote && f.chip === (scenario === 'recipient') && f.file === refused && f.pick === refused;
        if (draft && !f.count) return 'draft';
        const empty = !f.words && !f.quote && !f.chip && !f.file && !f.pick;
        if (empty && f.visible && f.count === 1 && f.sentQuote && f.sentFile === refused && f.sentPick === refused) return 'sent';
        return 'partial draft or reply';
      });
      const bad = phases.findIndex(phase => phase !== 'draft' && phase !== 'sent');
      if (bad >= 0) throw new Error(`${phases[bad]} at frame ${bad}: ${JSON.stringify(frames[bad])}`);
      expect(frames.some(f => f.sending)).toBe(true);
      expect(phases.filter((phase, i) => phase !== phases[i - 1])).toEqual(refused ? ['draft', 'sent', 'draft'] : ['draft', 'sent']);
    } finally {
      await context.close();
    }
  });
}

for (const chat of [false, true]) for (const view of ['desktop', 'phone', 'linked', 'reverse']) {
  test(`five replies stay in order and in place through every receipt (${chat ? 'chat' : 'thread'}, ${view})`, async ({ browser }) => {
    const from = view === 'reverse' ? laptop : studio;
    const owner = view === 'linked' ? laptop : studio;
    const { id } = await seed(owner, chat ? 'phone' : 'ordinary-quote', 'five-' + view + '-');
    const phone = view !== 'desktop';
    const page = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone,
    });
    const lines = ['One blue heading.', 'Two new icons.', 'Three cards.', 'Four links.', 'Five rows.'];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    await page.route(/\/api\/inbox\/.*\/reply$/, async route => {
      if (route.request().method() === 'POST') {
        if (++requests === 1) await gate;
        else await new Promise(resolve => setTimeout(resolve, 250)); // distinct receipts, like a slow link
      }
      await route.continue();
    });
    const pane = page.locator(`section.ib-pane[data-thread-id="${id}"]:not(.ib-co-page)`).first();
    const open = async () => {
      if (!chat) await pane.locator('.ib-pfoot [data-reply-button]').first().click();
    };
    const field = pane.locator('.ib-rbox textarea').first();
    const send = pane.locator('[data-reply-send]').first();
    try {
      await page.goto(from.url + '#thread=' + id);
      if (chat) await expect(pane).toHaveAttribute('data-co-chat', '');
      await open();
      await expect(field).toBeVisible();
      await page.evaluate(async () => { await document.fonts.ready; });
      const film = await pane.evaluateHandle((el, lines) => {
        const samples: { rows: number[]; draft: string; tops: number[] }[] = [];
        let raf: number;
        const read = () => {
          const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea');
          const messages = [...el.querySelectorAll('article[data-author="person"]')].flatMap(m => {
            const i = lines.findIndex(line => m.textContent?.includes(line));
            const body = m.querySelector('.ib-body');
            return i < 0 || !body?.getClientRects().length ? [] : [{ i, top: body.getBoundingClientRect().top }];
          });
          samples.push({
            rows: messages.map(m => m.i), tops: messages.map(m => m.top),
            draft: field?.getClientRects().length ? field.value : '',
          });
          raf = requestAnimationFrame(read);
        };
        read();
        return () => { cancelAnimationFrame(raf); return samples; };
      }, lines);
      for (const [index, line] of lines.entries()) {
        await field.fill(line);
        await expect(send).toBeEnabled({ timeout: 4000 });
        if (phone) await send.tap();
        else await send.click();
        const last = index === lines.length - 1;
        if (!chat) await expect(field).toBeHidden();
        if (!chat && !last) {
          await open();
          await expect(pane.locator('[data-draft-stamp]:visible')).toHaveCount(0);
        }
        if (chat || !last) await expect(field).toHaveValue('');
        await expect(pane.locator('article[data-author="person"]').filter({ hasText: line })).toHaveCount(1);
        if (!index) await expect.poll(() => requests).toBe(1);
        await ticks(page, 3);
      }
      expect(requests).toBe(1);
      release();
      await expect.poll(async () => {
        const { thread } = await owner.read<{ thread: { messages: { body: string }[] } }>(`/api/inbox/threads/${id}`);
        return thread.messages.map(m => m.body).filter(body => lines.includes(body));
      }, { timeout: 30_000 }).toEqual(lines);
      await expect(pane.locator('article[data-sending]')).toHaveCount(0);
      await ticks(page, 12);
      const frames = await film.evaluate(stop => stop());
      // No more presses, typing or changes to the box after the fifth reply.
      // Allow one CSS pixel for the scrolling element's integer rounding.
      const settled = frames.at(-1)!.tops;
      let seen = 0;
      for (const [index, { rows, draft, tops }] of frames.entries()) {
        if (rows.length === lines.length) {
          for (const [i, top] of tops.entries()) {
            expect(Math.abs(top - settled[i]!), `frame ${index}, reply ${i + 1}`).toBeLessThanOrEqual(1);
          }
        }
        const current = lines.indexOf(draft);
        expect(rows, `frame ${index}`).toEqual(lines.slice(0, rows.length).map((_, i) => i));
        if (current >= 0) expect(current, `frame ${index}`).toBe(rows.length);
        const shown = rows.length + Number(current >= 0);
        expect(shown, `frame ${index}`).toBeGreaterThanOrEqual(seen);
        seen = shown;
      }
      expect(frames.at(-1)?.rows).toEqual([0, 1, 2, 3, 4]);
      expect(requests).toBe(5);
    } finally {
      release();
      await page.close();
    }
  });
}

for (const scenario of ['phone', 'phone-linked', 'phone-reverse'] as const) {
  test(`reload during the second of five replies keeps every word and key (${scenario === 'phone' ? 'desktop' : scenario})`, async ({ browser }) => {
    const from = scenario === 'phone-reverse' ? laptop : studio;
    const owner = scenario === 'phone-linked' ? laptop : studio;
    const { id } = await seed(owner, scenario, 'reload-');
    const phone = scenario !== 'phone';
    const page = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone,
    });
    const lines = ['One blue heading.', 'Two new icons.', 'Three cards.', 'Four links.', 'Five rows.'];
    const writes: { words: string; idempotency_key: string }[] = [];
    let first!: () => void, second!: () => void;
    const one = new Promise<void>(resolve => { first = resolve; });
    const two = new Promise<void>(resolve => { second = resolve; });
    // In one direction the second reply reached the owner but the acknowledgement was lost.
    const landed = scenario === 'phone-reverse';
    await page.route(/\/api\/inbox\/.*\/reply$/, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) await one;
      else if (writes.length === 2) {
        if (landed) await route.fetch();
        await two;
        return route.abort().catch(() => {});
      }
      await route.continue();
    });
    const pane = page.locator(`section.ib-pane[data-co-chat][data-thread-id="${id}"]`).first();
    const field = pane.locator('.ib-rbox textarea').first();
    const send = pane.locator('[data-reply-send]').first();
    const saved = async () => {
      const { thread } = await owner.read<{ thread: { messages: { body: string }[] } }>(`/api/inbox/threads/${id}`);
      return thread.messages.map(m => m.body).filter(body => lines.includes(body));
    };
    try {
      await page.goto(from.url + '#thread=' + id);
      for (const line of lines) {
        await field.fill(line);
        if (phone) await send.tap();
        else await send.click();
        await expect(field).toHaveValue('');
      }
      first();
      await expect.poll(() => writes.length).toBe(2);
      const received = landed ? 2 : 1;
      await expect.poll(saved).toEqual(lines.slice(0, received));
      await page.reload();
      second();
      await expect(field).toBeVisible();
      await expect(pane.locator('[data-send-failed]')).toHaveCount(5 - received);
      for (const line of lines) {
        const row = pane.locator('article[data-author="person"]').filter({ hasText: line });
        await expect(row).toHaveCount(1);
        if (lines.indexOf(line) < received) continue;
        await row.getByRole('button', { name: 'Try again' }).click();
        await expect.poll(saved, { timeout: 30_000 }).toEqual(lines.slice(0, lines.indexOf(line) + 1));
      }
      if (!landed) expect(writes[2]!.idempotency_key).toBe(writes[1]!.idempotency_key);
      expect(new Set(writes.map(w => w.idempotency_key)).size).toBe(5);
      await page.reload();
      await expect(field).toBeVisible();
      await expect(pane.locator('[data-send-failed], article[data-sending]')).toHaveCount(0);
      expect(await saved()).toEqual(lines);
    } finally {
      first();
      second();
      await page.close();
    }
  });
}

for (const device of ['desktop', 'phone', 'linked', 'reverse']) {
  test(`keep typing after Send and Take back without tapping the chat again (${device})`, async ({ browser }) => {
    const from = device === 'reverse' ? laptop : studio;
    const owner = device === 'linked' ? laptop : studio;
    const { id } = await seed(owner, 'phone', 'caret-' + device + '-');
    const phone = device !== 'desktop';
    const page = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone,
    });
    const press = (button: Locator) => phone ? button.tap() : button.click();
    const pane = page.locator(`section.ib-pane[data-co-chat][data-thread-id="${id}"]`).first();
    const field = pane.locator('.ib-pfoot .ib-rbox textarea').first();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/messages\/[^/]+\/reply$/, async route => { await held; await route.continue(); });
    try {
      await page.goto(from.url + '#thread=' + id);
      await field.fill('First reply.');
      // Refocusing after a blur would still lower the phone keyboard.
      await field.evaluate(el => el.addEventListener('blur', () => el.setAttribute('data-blurred', '')));
      await press(pane.locator('.ib-pfoot [data-reply-send]').first());
      await page.keyboard.type('More words');
      await expect(field).toHaveValue('More words');
      release();
      await expect(pane.locator('article[data-sending]')).toHaveCount(0);
      const bubble = pane.locator('article[data-author="person"]').filter({ hasText: 'First reply.' });
      await page.route(/\/take-back$/, async route => {
        await new Promise(resolve => setTimeout(resolve, 250));
        await route.continue();
      });
      await press(bubble.locator('[data-take-back]'));
      await page.keyboard.type(' here');
      await expect(field).toHaveValue('First reply.\n\nMore words here');
      await expect(field).toBeFocused();
      await expect(field).not.toHaveAttribute('data-blurred', '');
    } finally {
      release();
      await page.close();
    }
  });
}
