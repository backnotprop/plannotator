/**
 * A long thread puts away the content of messages far above the view (packages/inbox/thread/putAway.ts). In real
 * browsers, on the compiled binary: what that gives back at 772 and 3,000 messages (Chromium), that nothing in view
 * moves half a pixel or draws empty while messages go and come back (an ordinary thread and a coordinator's chat, of
 * this computer and of a linked one), and how long Select all and the print hook take at 3,000 (Chromium and WebKit).
 *
 * The five minutes a message must be out of reach are skipped, not waited for: `__later` moves the page's clock and
 * runs the timers then due. Every figure is printed on a line that starts with "put-away".
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { scratchProject } from '../../scripts/inbox-sim';
import { binary, computer, link, press, stopComputers, type Computer } from './linked-computers';
import { launchRawChromium, type RawPage } from './raw-cdp';

const LONG = [772, 3000] as const;
const PLAIN = 160;
const AWAY_MS = 301_000;
/** The newest 20, and what lies within three screens of the view. */
const NEAR = 60;
const FREEZE_MS = 2_000;

let studio: Computer;
let laptop: Computer;
const threads: Record<string, string> = {};

const LINE = 'the docs site rebuild waits on review, and the release notes need one more pass before they ship.';
function body(i: number): string {
  const parts = [`Step ${i}: ${LINE}`, `## What changed in step ${i}`, `I moved \`part-${i}\` and read **every** caller again. ${LINE} ${LINE}`];
  if (i % 3 === 0) parts.push(`- the first list line of ${i}\n- a second, with [a link](https://example.com/${i})\n- a third: ${LINE}`);
  if (i % 5 === 0) parts.push(`\`\`\`ts\nexport const step${i} = await run(${i});\nif (!step${i}) throw new Error('step ${i}');\n\`\`\``);
  if (i % 7 === 0) parts.push(`| File | Lines |\n| --- | --- |\n| one-${i}.ts | ${i} |\n| two-${i}.ts | ${i * 2} |`);
  parts.push(`Next after ${i}: ${LINE} ${LINE}`);
  return parts.join('\n\n');
}

function seed(name: string, long: readonly number[]) {
  return ({ root, dataDir }: { root: string; dataDir: string }) => {
    const config = join(dataDir, 'config.json');
    writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as object), experimental: { coordinator: true } }));
    let clock = Date.now() - 86_400_000;
    const store = InboxStore.open(dataDir, { now: () => new Date((clock += 5_000)) });
    const project = store.ensureProject({ name: 'harbor', root: scratchProject(join(root, 'code'), 'harbor') });
    const write = (key: string, count: number, personToo: boolean) => {
      const author = { kind: 'agent' as const, host: 'claude-code', session: `ses-${key}`, name: null };
      let first = '';
      let last = '';
      for (let i = 1; i <= count; i += 1) {
        last = personToo && i % 10 === 5
          ? store.sendReply(last, { idempotency_key: `${key}-${i}`, words: `Step ${i}: go on, and tell me when it is out.` }).reply.id
          : store.sendMessage({ project_id: project.id, author, subject: first ? null : `Release log ${key}`, body: body(i), reply_to: first ? last : null }).message.id;
        first ||= last;
      }
      store.markSeen(first);
      threads[key] = first;
    };
    write(`${name}-thread`, PLAIN, true);
    write(`${name}-chat`, PLAIN, true);
    for (const count of long) write(`long-${count}`, count, false);
  };
}

/** In the page before its scripts: the clock that can jump, and the watch on every painted frame. */
const IN_PAGE = `(() => {
  const now = performance.now.bind(performance), set = setTimeout.bind(window), clear = clearTimeout.bind(window);
  const long = new Map();
  let skew = 0;
  performance.now = () => now() + skew;
  window.setTimeout = (fn, ms, ...args) => {
    if (typeof fn !== 'function' || !(ms >= 30000)) return set(fn, ms, ...args);
    const run = () => { long.delete(id); clear(id); fn(...args); };
    const id = set(run, ms);
    long.set(id, { due: performance.now() + ms, run });
    return id;
  };
  window.clearTimeout = (id) => { long.delete(id); clear(id); };
  window.__later = (ms) => {
    skew += ms;
    for (const { due, run } of [...long.values()]) if (due <= performance.now()) run();
  };
  const messages = () => [...document.querySelectorAll('.ib-pbody [data-message-article]')];
  window.__count = () => {
    const all = messages();
    return { all: all.length, open: all.filter((m) => !m.matches('[data-folded], [inert]') && m.childElementCount > 0).length, away: document.querySelectorAll('.ib-pbody [data-put-away]').length };
  };
  window.__watch = () => {
    const body = document.querySelector('.ib-pbody');
    const seen = window.__seen = { on: true, frames: 0, compared: 0, unsure: 0, moved: 0, most: 0, blank: 0, away: 0, gap: 0, words: [] };
    let before = new Map(), last = 0;
    const look = (at) => {
      if (!seen.on) return;
      if (last) seen.gap = Math.max(seen.gap, at - last);
      last = at;
      const early = body.scrollTop;
      const empty = new Set([...body.querySelectorAll('[data-put-away]')].map((el) => el.closest('[data-message-article]')));
      seen.away = Math.max(seen.away, empty.size);
      const drawn = new IntersectionObserver((entries) => {
        drawn.disconnect();
        const late = body.scrollTop;
        const view = entries.find((e) => e.target === body).boundingClientRect;
        const here = new Map();
        if (late !== early) seen.unsure += 1;
        for (const e of entries) {
          const box = e.boundingClientRect;
          if (e.target === body || box.bottom <= view.top + 1 || box.top >= view.bottom - 1) continue;
          const id = e.target.dataset.messageArticle;
          here.set(id, { top: box.top - view.top, tops: [early, late] });
          if (empty.has(e.target)) { seen.blank += 1; seen.words.push('empty: ' + id + ' at ' + Math.round(box.top - view.top)); }
        }
        // Moved: neither still in the view nor moved by just what the scroll moved.
        for (const [id, one] of here) {
          const was = before.get(id);
          if (!was) continue;
          const by = one.top - was.top;
          const off = Math.min(Math.abs(by), ...one.tops.flatMap((t) => was.tops.map((w) => Math.abs(by + t - w))));
          seen.compared += 1;
          seen.most = Math.max(seen.most, off);
          if (off >= 0.5) { seen.moved += 1; seen.words.push(id + ' moved ' + off.toFixed(2) + ' px at ' + Math.round(one.top)); }
        }
        before = here;
        seen.frames += 1;
      }, { root: null });
      for (const el of [body, ...messages()]) drawn.observe(el);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
  window.__unwatch = () => {
    const seen = window.__seen;
    seen.on = false;
    return { ...seen, words: seen.words.slice(0, 12) };
  };
  // Runs \`act\`, then says how long until \`done\`, and the longest the window drew nothing meanwhile.
  window.__timed = (act, done) => new Promise((give) => {
    const from = now();
    let last = from, gap = 0;
    act();
    const acted = now() - from;
    let quiet = 0;
    const look = () => {
      const at = now();
      gap = Math.max(gap, at - last);
      last = at;
      quiet = done() ? quiet + 1 : 0;
      if (quiet === 0) window.__doneAt = undefined;
      else window.__doneAt ??= at;
      if (quiet < 20 && at - from < 120000) return requestAnimationFrame(look);
      give({ acted: Math.round(acted), took: Math.round((window.__doneAt ?? at) - from), freeze: Math.round(gap), done: quiet >= 20 });
    };
    requestAnimationFrame(look);
  });
})();`;

type Count = { all: number; open: number; away: number };
type Timed = { acted: number; took: number; freeze: number; done: boolean };
type Seen = { frames: number; compared: number; unsure: number; moved: number; most: number; blank: number; away: number; gap: number; words: string[] };
type Run = <T>(expression: string) => Promise<T>;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const TO_END = `(() => { const b = document.querySelector('.ib-pbody'); b.scrollTop = b.scrollHeight; })()`;

/** Opens the thread, then every message of it, and goes to its end. `folded` runs with the thread as it opened. */
async function openWhole(run: Run, thread: string, count: number, folded?: () => Promise<void>): Promise<void> {
  await run(`void (location.hash = 'thread=${thread}')`);
  await expect.poll(async () => (await run<Count>('__count()')).open, { timeout: 60_000 }).toBeGreaterThan(0);
  await pause(1_500);
  await folded?.();
  await run(`document.querySelector('[data-expand-all]')?.click()`);
  await expect.poll(async () => (await run<Count>('__count()')).open, { timeout: 240_000, intervals: [500] }).toBeGreaterThanOrEqual(count);
  await run(TO_END);
  await pause(1_500);
}

/** Five minutes later: how many messages are put away, once that number holds still. */
async function waitAway(run: Run): Promise<number> {
  await run(`__later(${AWAY_MS})`);
  let last = -1;
  await expect
    .poll(async () => {
      const { away } = await run<Count>('__count()');
      const held = away > 0 && away === last;
      last = away;
      return held;
    }, { timeout: 120_000, intervals: [1_500] })
    .toBe(true);
  return last;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const hello = { project: 'quill', subject: 'Ready', body: 'Ready when you are.' };
  studio = await computer('Studio', hello, seed('studio', LONG));
  laptop = await computer('Laptop', hello, seed('laptop', []));
  await press(studio, '/api/inbox/coordinators', { thread_id: threads['studio-chat'], name: 'Studio desk' });
  await press(laptop, '/api/inbox/coordinators', { thread_id: threads['laptop-chat'], name: 'Laptop desk' });
  await link(studio, laptop);
});

test.afterAll(stopComputers);

async function open(page: Page): Promise<Run> {
  await page.addInitScript(IN_PAGE);
  await page.goto(studio.url);
  await expect(page.locator('.ib-lbody [data-thread-id]').first()).toBeVisible({ timeout: 60_000 });
  return <T,>(expression: string) => page.evaluate(expression) as Promise<T>;
}

for (const count of LONG) {
  test(`${count} messages: most of what they hold is given back`, async ({ browserName }) => {
    test.skip(browserName !== 'chromium', 'the heap is read over CDP');
    test.setTimeout(600_000);
    let raw: RawPage | undefined;
    try {
      const page = (raw = await launchRawChromium());
      const run: Run = (expression) => page.evaluate(expression, 120_000);
      await page.call('Page.addScriptToEvaluateOnNewDocument', { source: IN_PAGE });
      await page.goto(studio.url);
      expect(await page.waitFor(`document.querySelector('.ib-lbody [data-thread-id]')`, 60_000)).toBe(true);
      const read = async (at: string) => {
        const heap = await page.heapAfterGc();
        const ps = spawnSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8' }).stdout.split('\n');
        const rss = Math.max(0, ...ps.filter((line) => line.includes('--type=renderer') && line.includes('plannotator-raw-cdp-')).map((line) => parseInt(line, 10)));
        const got = { heapMB: Math.round((heap.jsHeapUsed / 1048576) * 10) / 10, nodes: heap.nodes, processMB: Math.round(rss / 1024) };
        console.log(`put-away memory ${count} ${at} ${JSON.stringify(got)}`);
        return got;
      };
      let folded!: Awaited<ReturnType<typeof read>>;
      await openWhole(run, threads[`long-${count}`]!, count, async () => void (folded = await read('as it opens')));
      const whole = await read('every message drawn');
      const away = await waitAway(run);
      const rest = await read(`${away} put away`);
      expect(away, 'messages put away').toBeGreaterThanOrEqual(count - NEAR);
      expect((whole.heapMB - rest.heapMB) / (whole.heapMB - folded.heapMB), 'share of the heap the open messages took that is given back').toBeGreaterThan(0.5);
      expect((whole.nodes - rest.nodes) / (whole.nodes - folded.nodes), 'share of their nodes').toBeGreaterThan(0.8);
    } finally {
      await raw?.close();
    }
  });
}

const PLACES = [
  { what: 'a thread of this computer', key: 'studio-thread' },
  { what: "this computer's coordinator chat", key: 'studio-chat' },
  { what: 'a thread of a linked computer', key: 'laptop-thread' },
  { what: "a linked computer's coordinator chat", key: 'laptop-chat' },
];
for (const { what, key } of PLACES) {
  test(`${what}: nothing in view moves or is empty while messages go and come back`, async ({ page, browserName }) => {
    test.setTimeout(300_000);
    const run = await open(page);
    await openWhole(run, threads[key]!, PLAIN);
    expect(await page.locator('section.ib-pane[data-co-chat]').count(), 'a coordinator chat').toBe(key.endsWith('chat') ? 1 : 0);
    const scroller = page.locator('.ib-pbody').first();
    const wheel = async (by: number, until: string) => {
      await scroller.hover({ position: { x: 200, y: 300 } });
      for (let i = 0; i < 1_500 && !(await run<boolean>(until)); i += 1) {
        await page.mouse.wheel(0, by);
        await page.waitForTimeout(20);
      }
      expect(await run<boolean>(until), `scrolled: ${until}`).toBe(true);
      await page.waitForTimeout(600);
    };
    const at = (share: number) => `(() => { const b = document.querySelector('.ib-pbody'); return b.scrollTop <= ${share} * (b.scrollHeight - b.clientHeight) + 1; })()`;
    const seen: Record<string, Seen> = {};
    const watched = async (part: string, act: () => Promise<unknown>) => {
      await run('__watch()');
      await act();
      seen[part] = await run<Seen>('__unwatch()');
      const { words: _, ...figures } = seen[part]!;
      console.log(`put-away still ${browserName} ${key} ${part} ${JSON.stringify(figures)}`);
    };

    let away = 0;
    await watched('put away while reading the end', async () => (away = await waitAway(run)));
    expect(away, 'messages put away').toBeGreaterThan(PLAIN / 2);
    await watched('scrolling up to the middle', () => wheel(-300, at(0.5)));
    await watched('put away while reading the middle', () => waitAway(run));
    await watched('scrolling up to the top', () => wheel(-300, at(0)));
    expect((await run<Count>('__count()')).away, 'all back at the top').toBe(0);
    await run(TO_END);
    await page.waitForTimeout(1_000);
    await waitAway(run);
    await watched('a jump from the end to the top', async () => {
      await run(`void (document.querySelector('.ib-pbody').scrollTop = 0)`);
      await page.waitForTimeout(1_000);
    });

    for (const [part, one] of Object.entries(seen)) {
      expect(one.frames, `${part}: frames looked at`).toBeGreaterThan(10);
      expect({ moved: one.moved, blank: one.blank, words: one.words }, part).toEqual({ moved: 0, blank: 0, words: [] });
    }
  });
}

test('3,000 messages: Select all and the print hook bring every message back without a long freeze', async ({ page, browserName }) => {
  test.setTimeout(600_000);
  const count = 3000;
  const run = await open(page);
  await openWhole(run, threads[`long-${count}`]!, count);
  const say = (what: string, figures: object) => console.log(`put-away ${browserName} ${count} ${what} ${JSON.stringify(figures)}`);
  const selectAll = async (): Promise<Timed> => {
    await run(`void (document.activeElement?.blur(), window.__timing = __timed(() => {}, () => getSelection().toString !== undefined && !getSelection().isCollapsed && __count().away === 0))`);
    await page.keyboard.press('ControlOrMeta+a');
    return run<Timed>('window.__timing');
  };
  const drop = () => run(`getSelection().removeAllRanges()`);

  say('Select all, nothing put away', await selectAll());
  await drop();
  await run('__watch()');
  expect(await waitAway(run)).toBeGreaterThanOrEqual(count - NEAR);
  const going = await run<Seen>('__unwatch()');
  say('putting away', { freeze: Math.round(going.gap), moved: going.moved });
  const selected = await selectAll();
  say('Select all', selected);
  expect(selected.done, 'every message back and selected').toBe(true);
  expect(selected.freeze, 'ms with no frame').toBeLessThan(FREEZE_MS);
  const text = await run<string>('getSelection().toString()');
  for (const i of [1, 700, 1500, 2999, 3000]) expect(text.includes(`What changed in step ${i}`), `step ${i} in the selection`).toBe(true);

  await drop();
  expect(await waitAway(run)).toBeGreaterThanOrEqual(count - NEAR);
  const printed = await run<Timed & { left: number }>(`(() => {
    let left = -1;
    return __timed(() => { dispatchEvent(new Event('beforeprint')); left = __count().away; }, () => true).then((t) => ({ ...t, left }));
  })()`);
  say('print hook', printed);
  expect(printed.left, 'still put away when the page is printed').toBe(0);
});
