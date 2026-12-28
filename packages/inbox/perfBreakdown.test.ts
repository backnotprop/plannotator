/**
 * The debug log's breakdown of a slow moment (perfBreakdown.ts through perfMarks.ts). With debug off nothing is
 * registered: no observer, no request watch, no line. On, a slow refresh after a record writes one `slow_ui` line
 * with its phases, its reads and long frames, and the page's shape; a fast one writes none. A long frame of 200 ms or
 * more writes a `stall` line, at most one per 5 s. Nothing a person wrote reaches a line: not a message's words, a
 * title, a project or file name in the address, a path segment, nor a function name from a script the Inbox did not
 * serve. The server's own check (`cleanWindowRecord`) keeps the fields.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { resolve } from 'node:path';
import { cleanWindowRecord } from '../shared/inbox/debug-log';
import type { DebugRequestWatch } from './debugLog';

const hasDom = typeof document !== 'undefined';
let debugOn = false;
/** When set, building a moment's breakdown throws (through the page shape's route read). */
let breakBreakdown = false;
const notes: { ev: string; fields: Record<string, unknown> }[] = [];
const stops = new Set<() => void>();
let watcher: ((path: string, inFlight: number) => DebugRequestWatch | null) | null = null;

/** A stand-in for the browser's PerformanceObserver: the test hands it entries. */
class FakeObserver {
  static supportedEntryTypes = ['long-animation-frame', 'longtask', 'measure', 'layout-shift'];
  static live = new Set<FakeObserver>();
  static made = 0;
  type: string | undefined;
  queued: PerformanceEntry[] = [];
  constructor(private callback: (list: { getEntries(): PerformanceEntry[] }) => void) {
    FakeObserver.made++;
  }
  observe(options: { type: string }) {
    this.type = options.type;
    FakeObserver.live.add(this);
  }
  disconnect() {
    FakeObserver.live.delete(this);
  }
  takeRecords() {
    return this.queued.splice(0);
  }
  hear(entries: PerformanceEntry[]) {
    this.callback({ getEntries: () => entries });
  }
}
const realObserver = globalThis.PerformanceObserver;
if (hasDom) {
  (globalThis as { PerformanceObserver: unknown }).PerformanceObserver = FakeObserver;
  const { debugMemory, openRoute } = await import('./debugLog');
  mock.module(resolve(import.meta.dir, './debugLog.ts'), () => ({
    debugLogOn: () => debugOn,
    debugNote: (ev: string, fields: Record<string, unknown> = {}) => void (debugOn && notes.push({ ev, fields })),
    debugMemory,
    openRoute: (hash: string) => {
      if (breakBreakdown) throw new Error('breakdown broke');
      return openRoute(hash);
    },
    watchDebugRequests: (next: typeof watcher) => {
      watcher = next;
      return () => void (watcher === next && (watcher = null));
    },
    whenDebugLogStarts: () => {},
    whenDebugLogStops: (listener: () => void) => {
      stops.add(listener);
      return () => void stops.delete(listener);
    },
  }));
}
const marks = (hasDom ? await import('./perfMarks') : {}) as typeof import('./perfMarks');

const debugGoesOff = () => {
  debugOn = false;
  for (const listener of [...stops]) {
    stops.delete(listener);
    listener();
  }
};
afterEach(() => {
  debugGoesOff();
  notes.length = 0;
  document.body.innerHTML = '';
  window.location.hash = '';
});
afterAll(() => {
  (globalThis as { PerformanceObserver: unknown }).PerformanceObserver = realObserver;
});

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const drawn = async () => {
  for (let i = 0; i < 5; i++) await wait(30);
};
const frameObserver = () => [...FakeObserver.live].find((o) => o.type === 'long-animation-frame');
const shiftObserver = () => [...FakeObserver.live].find((o) => o.type === 'layout-shift')!;
const ORIGIN = () => window.location.origin;
/** A layout shift as Chrome reports it: each node moved `px` down. */
const shift = (startTime: number, moved: [Node | null, number][], hadRecentInput = false) =>
  ({
    entryType: 'layout-shift',
    startTime,
    value: 0.05,
    hadRecentInput,
    sources: moved.map(([node, px]) => ({ node, previousRect: { x: 0, y: 10, width: 50, height: 20 }, currentRect: { x: 0, y: 10 + px, width: 50, height: 20 } })),
  }) as unknown as PerformanceEntry;
/** A long animation frame as Chrome reports it. */
const loaf = (startTime: number, duration: number, scripts: { url: string; fn: string; ms: number; invoker?: string }[] = []) =>
  ({
    entryType: 'long-animation-frame',
    name: 'long-animation-frame',
    startTime,
    duration,
    blockingDuration: Math.max(0, duration - 50),
    styleAndLayoutStart: startTime + duration - 10,
    scripts: scripts.map((s) => ({ duration: s.ms, sourceURL: s.url, sourceFunctionName: s.fn, sourceCharPosition: 1234, invokerType: 'user-callback', invoker: s.invoker ?? 'Window.requestAnimationFrame', forcedStyleAndLayoutDuration: 1 })),
  }) as unknown as PerformanceEntry;
const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const lines = (ev: string) => notes.filter((n) => n.ev === ev);

/** A record heard, `reads` answered (each a path, its size and parse ms), then the refresh drawn after `ms`. */
async function refresh(ms: number, readsOf: { path: string; bytes: number; parse: number }[], frames: (start: number) => PerformanceEntry[] = () => []) {
  const start = marks.perfRecordHeard();
  for (const read of readsOf) {
    const watch = watcher?.(read.path, 1);
    watch?.head();
    watch?.end(read.bytes);
    watch?.parsed(read.parse);
  }
  await wait(ms);
  frameObserver()?.queued.push(...frames(start?.at ?? 0));
  marks.perfUntilNextFrame('record-refresh', start);
  await drawn();
}

function page(words: string): void {
  document.title = `${words} — Inbox`;
  document.body.innerHTML = `
    <section class="ib-pane"><h2 class="ib-subject">${words}</h2>
      <article class="ib-message ib-folded" data-message-article="m1"><p>${words}</p></article>
      <article class="ib-message" data-message-article="m2"><p>${words}</p></article>
      <article class="ib-message" data-message-article="m3"><p>${words}</p></article>
    </section>`;
}

test.skipIf(!hasDom)('debug off: no observer, no request watch, no line', async () => {
  const before = FakeObserver.made;
  marks.perfRecordHeard();
  marks.perfUntilNextFrame('record-refresh', marks.perfRecordHeard());
  marks.perfSendPress(`msg_${ULID}`);
  marks.perfSendClear(`msg_${ULID}`);
  marks.perfThreadOpenStart(`msg_${ULID}`);
  marks.perfThreadReadLanded(`msg_${ULID}`, 3, true);
  await drawn();
  expect(FakeObserver.made).toBe(before);
  expect(FakeObserver.live.size).toBe(0);
  expect(watcher).toBeNull();
  expect(notes).toEqual([]);
});

// A linked computer's thread brings no record of this Inbox's own: the line said 4 s for a Send whose words showed at once.
test.skipIf(!hasDom)('a slow Send ends once its box is clear, with no record after it', async () => {
  debugOn = true;
  marks.perfSendPress(`msg_${ULID}`);
  await wait(130);
  marks.perfSendClear(`msg_${ULID}`);
  await drawn();
  const slow = lines('slow_ui');
  expect(slow.map((line) => line.fields.what)).toEqual(['send']);
  const { ms, clear, clear_frame, idle } = slow[0]!.fields as Record<string, number>;
  expect(clear).toBeGreaterThanOrEqual(120);
  expect(clear_frame).toBeGreaterThanOrEqual(clear!);
  expect(idle).toBe(ms!);
  expect(ms).toBeLessThan(1000);
});

test.skipIf(!hasDom)('a slow refresh after a record writes one line with its phases, reads, long frames and the page shape', async () => {
  debugOn = true;
  page('plain');
  window.location.hash = `#thread=msg_${ULID}`;
  expect(marks.perfOn()).toBe(true);
  await refresh(130, [{ path: `/api/inbox/threads/msg_${ULID}`, bytes: 48_000, parse: 4 }, { path: '/api/inbox/messages', bytes: 9000, parse: 1 }], (start) => [
    loaf(start + 20, 120, [
      { url: `${ORIGIN()}/assets/index.js`, fn: 'renderThread', ms: 80 },
      { url: `${ORIGIN()}/assets/index.js`, fn: 'applyList', ms: 20 },
    ]),
  ]);
  const slow = lines('slow_ui');
  expect(slow.length).toBe(1);
  const line = slow[0]!.fields;
  expect(line.what).toBe('record-refresh');
  expect(line.ms as number).toBeGreaterThanOrEqual(100);
  for (const key of ['land', 'render', 'paint', 'wait', 'net', 'parse', 'apply']) expect(typeof line[key]).toBe('number');
  expect(line.nreads).toBe(2);
  expect((line.reads as { r: string }[]).map((r) => r.r)).toEqual(['threads/id', 'messages']);
  expect((line.reads as { b: number; par: number }[])[0]).toMatchObject({ b: 48_000, par: 1, parse: 4 });
  expect(line).toMatchObject({ lf: 1, lf_max: 120, msgs: 3, msgs_open: 2, panes: 1, pg: 'inbox', vis: true, recs2s: 1 });
  expect((line.fns as { f: string }[]).map((f) => f.f)).toEqual(['renderThread', 'applyList']);
  expect(typeof line.self_us).toBe('number');
  // The server keeps every field the window wrote.
  const kept = cleanWindowRecord({ ...line, ev: 'slow_ui', t: 1, page: 'p1-1', seq: 1 })!;
  for (const key of ['what', 'ms', 'land', 'render', 'paint', 'net', 'parse', 'nreads', 'reads', 'lf', 'fns', 'msgs', 'msgs_open', 'panes', 'pg', 'vis', 'recs2s', 'self_us']) expect(kept[key]).toBeDefined();
  expect(JSON.stringify(kept).length).toBeLessThan(1500);
});

test.skipIf(!hasDom)("first-list has the reads the page's head started, and list-back its own from the route's change", async () => {
  debugOn = true;
  page('plain');
  const real = performance.getEntriesByType;
  const early = { name: `${ORIGIN()}/api/inbox/threads?since=`, startTime: 1, responseStart: 11, responseEnd: 21, decodedBodySize: 204_800 };
  performance.getEntriesByType = ((type: string) => (type === 'resource' ? [early] : [])) as unknown as typeof real;
  try {
    marks.perfOn();
    await wait(110);
    marks.perfFirstList([{ threads: [1, 2] }]);
    await drawn();
    window.dispatchEvent(new Event('hashchange'));
    const read = watcher!('/api/inbox/drafts', 0)!;
    read.end(2048);
    await wait(130);
    marks.perfListBack();
    await drawn();
  } finally {
    performance.getEntriesByType = real;
  }
  const [first, back] = lines('slow_ui').map((line) => line.fields);
  expect(first).toMatchObject({ what: 'first-list', n: 2, wait: 1, net: 20, nreads: 1, kb: 200, reads: [{ r: 'threads', ms: 20, ttfb: 10, b: 204_800 }] });
  expect(back).toMatchObject({ what: 'list-back', nreads: 1, kb: 2, reads: [{ r: 'drafts', b: 2048 }] });
  for (const line of [first!, back!]) for (const key of ['land', 'render', 'paint']) expect(typeof line[key]).toBe('number');
});

test.skipIf(!hasDom)('a breakdown that throws still writes the plain slow_ui line', async () => {
  debugOn = true;
  marks.perfOn();
  breakBreakdown = true;
  try {
    await refresh(130, [{ path: '/api/inbox/messages', bytes: 100, parse: 0 }]);
  } finally {
    breakBreakdown = false;
  }
  const slow = lines('slow_ui');
  expect(slow.length).toBe(1);
  const line = slow[0]!.fields;
  expect(line.what).toBe('record-refresh');
  expect(line.ms as number).toBeGreaterThanOrEqual(100);
  expect('n' in line).toBe(true);
  expect(typeof line.nodes).toBe('number');
  expect(line.land).toBeUndefined();
});

test.skipIf(!hasDom)('a fast refresh writes no line', async () => {
  debugOn = true;
  marks.perfOn();
  await refresh(0, [{ path: '/api/inbox/messages', bytes: 100, parse: 0 }]);
  expect(lines('slow_ui')).toEqual([]);
});

test.skipIf(!hasDom)('a long frame writes a stall line, at most one per 5 s, and only from 200 ms', async () => {
  debugOn = true;
  marks.perfOn();
  const observer = frameObserver()!;
  const t = performance.now() + 10_000;
  observer.hear([loaf(t, 150)]);
  expect(lines('stall')).toEqual([]);
  observer.hear([loaf(t + 100, 260, [{ url: `${ORIGIN()}/assets/index.js`, fn: 'commitRoot', ms: 200 }])]);
  observer.hear([loaf(t + 1500, 300)]);
  observer.hear([loaf(t + 4000, 900)]);
  expect(lines('stall').length).toBe(1);
  expect(lines('stall')[0]!.fields).toMatchObject({ ms: 260, fns: [{ f: 'commitRoot', k: 'user-callback', file: 'index.js', ms: 200, pos: 1234 }] });
  observer.hear([loaf(t + 6000, 250)]);
  expect(lines('stall').length).toBe(2);
});

test.skipIf(!hasDom)('shifts close together are one line; past 20 lines in a minute they are only counted, and the next line says how many', () => {
  debugOn = true;
  marks.perfOn();
  page('plain');
  const row = document.querySelector('p')!;
  const t = performance.now();
  shiftObserver().hear([shift(t, [[row, 30]]), shift(t + 400, [[row, 80]], true)]);
  for (let i = 1; i <= 30; i++) shiftObserver().hear([shift(t + i * 1500, [[row, 5]])]);
  expect(lines('shift')).toHaveLength(20);
  expect(lines('shift')[0]!.fields).toMatchObject({ ms: 400, n: 2, score: 0.1, score_input: 0.05, px: 80 });
  shiftObserver().hear([shift(t + 70_000, [[row, 5]]), shift(t + 80_000, [[row, 5]])]);
  expect(lines('shift')).toHaveLength(21);
  expect(lines('shift')[20]!.fields.skipped).toBe(11);
});

test.skipIf(!hasDom)('debug going off disconnects the observer and the request watch', () => {
  debugOn = true;
  marks.perfOn();
  expect(frameObserver()).toBeDefined();
  expect(watcher).not.toBeNull();
  debugGoesOff();
  expect(frameObserver()).toBeUndefined();
  expect(watcher).toBeNull();
});

test.skipIf(!hasDom)('nothing a person wrote reaches a line: words, titles, names in the address, paths, foreign function names', async () => {
  const MARK = 'Zebracorn';
  debugOn = true;
  page(`${MARK} harbor plan`);
  const own = document.createElement(`${MARK}-card`);
  own.className = `${MARK} ib-${MARK} ib-tag-${MARK}`;
  own.id = MARK;
  own.setAttribute(`data-${MARK}`, MARK);
  own.textContent = MARK;
  document.querySelector('.ib-message')!.append(own);
  window.location.hash = `#project=${MARK}&thread=msg_${ULID}&file=${MARK}.md`;
  marks.perfOn();
  await refresh(
    130,
    [
      { path: `/api/inbox/threads/msg_${ULID}?q=${MARK}`, bytes: 10, parse: 1 },
      { path: `/api/inbox/attachments/${MARK}-notes.md`, bytes: 10, parse: 1 },
      { path: `/api/inbox/projects/${MARK}/threads`, bytes: 10, parse: 1 },
    ],
    (start) => [
      loaf(start + 10, 400, [
        { url: `chrome-extension://abc/${MARK}.js`, fn: MARK, ms: 100 },
        { url: `https://elsewhere.example/${MARK}.js`, fn: `${MARK}Fn`, ms: 90 },
        { url: `${ORIGIN()}/assets/index.js`, fn: `${MARK} words`, ms: 80, invoker: `BUTTON#${MARK}.onclick` },
        { url: `${ORIGIN()}/api/inbox/attachments/a/${MARK}.js`, fn: `${MARK}Fn`, ms: 70 },
        { url: `${ORIGIN()}/assets/index.js?q=${MARK}`, fn: `${MARK}Fn`, ms: 60 },
      ]),
    ],
  );
  frameObserver()!.hear([loaf(performance.now() + 20_000, 500, [{ url: `chrome-extension://x/${MARK}.js`, fn: MARK, ms: 400 }])]);
  marks.perfSendPress(`msg_${ULID}`);
  const now = performance.now();
  shiftObserver().hear([shift(now, [[own, 40], [own.firstChild, 90], [null, 500]]), shift(now + 2000, [[own, 1]])]);
  expect(lines('shift').map((line) => line.fields.els)).toEqual([[{ tag: 'other', at: 'ib-message', px: 90 }]]);
  expect(lines('slow_ui').length).toBe(1);
  expect(lines('stall').length).toBeGreaterThan(0);
  const written = JSON.stringify(notes).toLowerCase();
  expect(written.includes(MARK.toLowerCase())).toBe(false);
  expect(written.includes('harbor')).toBe(false);
  expect(written.includes('notes.md')).toBe(false);
  // And the server's own check, fed a crafted record, drops what is not a number, a fixed word or our function name.
  const crafted = cleanWindowRecord({
    ev: 'slow_ui',
    t: 1,
    what: 'record-refresh',
    pg: MARK,
    reads: [{ r: `threads/${MARK}`, ms: 3 }, { r: 'messages', ms: MARK }],
    fns: [{ f: `${MARK} words`, k: MARK, ms: 2 }, { f: 'ok', k: `BUTTON#${MARK}`, file: `/Users/${MARK}/index.js` }],
    msgs: MARK,
    score: MARK,
    after: MARK,
    els: [{ tag: MARK, at: `ib-${MARK}`, px: MARK, text: MARK }],
  })!;
  expect(JSON.stringify(crafted).toLowerCase().includes(MARK.toLowerCase())).toBe(false);
});
