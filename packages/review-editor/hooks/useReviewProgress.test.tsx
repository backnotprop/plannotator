import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useReviewProgress } from './useReviewProgress';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;
let originalFetch: typeof fetch;
let api: ReturnType<typeof useReviewProgress>;
let viewed: Set<string>;
let suppressed: Set<string>;
const restoreMocks: Array<() => void> = [];

function Harness({ id }: { id: string }) {
  const [files, setViewedFiles] = useState(new Set<string>());
  const [suppressedFiles, setSuppressedFiles] = useState(new Set<string>());
  viewed = files;
  suppressed = suppressedFiles;
  api = useReviewProgress({ snapshotId: id, contextKey: 'review', enabled: true, setViewedFiles, setSuppressedFiles });
  return null;
}

async function render(id: string) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => { root!.render(<Harness id={id} />); });
}

const payload = (viewedFiles: string[] = []) => ({
  available: true, key: 'scope', fingerprints: { 'a.ts': 'a', 'b.ts': 'b' }, viewedFiles, suppressedFiles: [],
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  if (originalFetch) globalThis.fetch = originalFetch;
  for (const restore of restoreMocks.splice(0)) restore();
});

describe.if(hasDom)('durable review progress binding', () => {
  test('a late restoration cannot undo a click made while loading, and flush includes its save', async () => {
    originalFetch = globalThis.fetch;
    let resolveLoad!: (response: Response) => void;
    const requests: any[] = [];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method === 'POST') {
        requests.push(JSON.parse(String(options.body)));
        return Response.json({ ok: true });
      }
      return new Promise<Response>(resolve => { resolveLoad = resolve; });
    }) as typeof fetch;
    await render('one');
    act(() => api.persistViewed(['a.ts'], false));
    await act(async () => {
      resolveLoad(Response.json(payload(['a.ts', 'b.ts'])));
      await api.flush();
    });
    expect([...viewed]).toEqual(['b.ts']);
    expect(requests).toEqual([{ key: 'scope', changes: [{ path: 'a.ts', fingerprint: 'a', viewed: false }] }]);
  });

  test('old-snapshot loads cannot restore marks into the new review', async () => {
    originalFetch = globalThis.fetch;
    const loads = new Map<string, (response: Response) => void>();
    globalThis.fetch = (async (url: string) => new Promise<Response>(resolve => loads.set(url, resolve))) as typeof fetch;
    await render('one');
    await render('two');
    await act(async () => { loads.get('/api/review-progress?snapshot=two')!(Response.json(payload(['b.ts']))); });
    await act(async () => { loads.get('/api/review-progress?snapshot=one')!(Response.json(payload(['a.ts']))); });
    expect([...viewed]).toEqual(['b.ts']);
  });

  test('rapid viewed/unviewed updates are written in order', async () => {
    originalFetch = globalThis.fetch;
    let finishFirst!: (response: Response) => void;
    const written: boolean[] = [];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method !== 'POST') return Response.json(payload());
      written.push(JSON.parse(String(options.body)).changes[0].viewed);
      if (written.length === 1) return new Promise<Response>(resolve => { finishFirst = resolve; });
      return Response.json({ ok: true });
    }) as typeof fetch;
    await render('one');
    await act(async () => { api.persistViewed(['a.ts'], true); api.persistViewed(['a.ts'], false); });
    expect(written).toEqual([true]);
    await act(async () => { finishFirst(Response.json({ ok: true })); await api.flush(); });
    expect(written).toEqual([true, false]);
  });

  test('failed/unsupported restoration keeps current marks; a failed load retries on the same snapshot', async () => {
    originalFetch = globalThis.fetch;
    let outcome: 'ready' | 'error' | 'unsupported' = 'ready';
    const writes: boolean[] = [];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method === 'POST') {
        writes.push(JSON.parse(String(options.body)).changes[0].viewed);
        return Response.json({ ok: true });
      }
      if (outcome === 'error') return new Response('', { status: 500 });
      if (outcome === 'unsupported') return Response.json({ available: false });
      return Response.json(payload(['a.ts']));
    }) as typeof fetch;
    await render('one');
    outcome = 'unsupported';
    await render('two');
    expect(api.status).toBe('unsupported');
    expect([...viewed]).toEqual(['a.ts']);
    outcome = 'error';
    await render('three');
    expect(api.status).toBe('error');
    expect([...viewed]).toEqual(['a.ts']);
    await act(async () => { api.persistViewed(['a.ts'], false); });
    expect(api.status).toBe('error');
    outcome = 'ready';
    await act(async () => { await api.flush(); });
    expect(api.status).toBe('ready');
    expect([...viewed]).toEqual([]);
    expect(writes).toEqual([false]);
  });

  test('a failed write is retried before leaving, without reversing later edits', async () => {
    originalFetch = globalThis.fetch;
    const writes: boolean[] = [];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method !== 'POST') return Response.json(payload());
      writes.push(JSON.parse(String(options.body)).changes[0].viewed);
      return new Response('', { status: writes.length === 1 ? 500 : 200 });
    }) as typeof fetch;
    await render('one');
    await act(async () => { api.persistViewed(['a.ts'], false); });
    await act(async () => { await api.flush(); });
    expect(writes).toEqual([false, false]);
  });

  test('an explicit uncheck remains suppressed after an in-session content refresh', async () => {
    originalFetch = globalThis.fetch;
    let first = true;
    globalThis.fetch = (async () => {
      const data = { ...payload(), suppressedFiles: first ? ['a.ts'] : [] };
      first = false;
      return Response.json(data);
    }) as typeof fetch;
    await render('one');
    expect([...suppressed]).toEqual(['a.ts']);
    await render('changed-content');
    expect([...suppressed]).toEqual(['a.ts']);
  });

  for (const stalledAt of ['headers', 'body'] as const) {
    test(`a load stalled at ${stalledAt} times out, preserves marks and can recover`, async () => {
      originalFetch = globalThis.fetch;
      const controllers: AbortController[] = [];
      const timeout = spyOn(AbortSignal, 'timeout').mockImplementation(() => {
        const controller = new AbortController();
        controllers.push(controller);
        return controller.signal;
      });
      restoreMocks.push(() => timeout.mockRestore());
      let stalled = false;
      globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
        if (!stalled) return Response.json(payload(['a.ts']));
        const pending = new Promise<Response>((_resolve, reject) => {
          options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true });
        });
        if (stalledAt === 'headers') return pending;
        return { ok: true, status: 200, json: () => pending } as unknown as Response;
      }) as typeof fetch;
      await render('one');
      stalled = true;
      await render('two');
      await act(async () => {
        const flushed = api.flush();
        controllers.at(-1)!.abort(new DOMException('Timed out', 'TimeoutError'));
        await flushed;
      });
      expect(api.status).toBe('error');
      expect([...viewed]).toEqual(['a.ts']);
      stalled = false;
      await act(async () => { await api.flush(); });
      expect(api.status).toBe('ready');
    });
  }

  test('flush has one deadline for a stalled write queue and keeps failed edits retryable', async () => {
    originalFetch = globalThis.fetch;
    const realSetTimeout = globalThis.setTimeout;
    let expireFlush: (() => void) | undefined;
    // Fire only the flush budget manually; React keeps its normal timers.
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
      if (delay === 5000) {
        expireFlush = callback;
        return realSetTimeout(() => {}, 60_000);
      }
      return realSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout);
    restoreMocks.push(() => timer.mockRestore());
    let abortRequest: (() => void) | undefined;
    const timeout = spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      abortRequest = () => controller.abort(new DOMException('Timed out', 'TimeoutError'));
      return controller.signal;
    });
    restoreMocks.push(() => timeout.mockRestore());
    let stalled = true;
    const writes: boolean[] = [];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method !== 'POST') return Response.json(payload());
      writes.push(JSON.parse(String(options.body)).changes[0].viewed);
      if (!stalled) return Response.json({ ok: true });
      return new Promise<Response>((_resolve, reject) => {
        options.signal!.addEventListener('abort', () => reject(options.signal!.reason), { once: true });
      });
    }) as typeof fetch;
    await render('one');
    await act(async () => { api.persistViewed(['a.ts'], true); api.persistViewed(['a.ts'], false); });
    await act(async () => {
      const flushed = api.flush();
      expireFlush!();
      await flushed;
    });
    // The review action has been released even though the first POST is pending.
    expect(writes).toEqual([true]);
    stalled = false;
    await act(async () => { abortRequest!(); await api.flush(); });
    expect(writes).toEqual([true, false]);
  });

  test('a large edit set is written in chunks the server accepts', async () => {
    originalFetch = globalThis.fetch;
    const paths = Array.from({ length: 6000 }, (_, i) => `f${i}.ts`);
    const sizes: number[] = [];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method === 'POST') {
        sizes.push(JSON.parse(String(options.body)).changes.length);
        return Response.json({ ok: true });
      }
      return Response.json({ ...payload(), fingerprints: Object.fromEntries(paths.map(p => [p, p])) });
    }) as typeof fetch;
    await render('one');
    await act(async () => { api.persistViewed(paths, true); await api.flush(); });
    // The server refuses more than 5000 changes in one POST.
    expect(sizes.every(size => size <= 5000)).toBe(true);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(6000);
  });

  test('edits the server rejects as invalid are dropped, not retried forever', async () => {
    originalFetch = globalThis.fetch;
    let posts = 0;
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method !== 'POST') return Response.json(payload());
      posts++;
      return Response.json({ error: 'Invalid viewed-file update' }, { status: 400 });
    }) as typeof fetch;
    await render('one');
    await act(async () => { api.persistViewed(['a.ts'], true); });
    await act(async () => { await api.flush(); });
    await act(async () => { await api.flush(); });
    expect(posts).toBe(1);
  });

  // #4863: browsers cap the bodies of all keepalive requests in flight from a
  // page at 64 KiB together; Chromium refuses a request past it before sending.
  describe('the keepalive body cap', () => {
    const CAP = 64 * 1024;
    const bytesOf = (body: unknown) => new TextEncoder().encode(String(body)).byteLength;
    const hex = (i: number) => i.toString(16).padStart(64, '0');

    /** A fetch that behaves like the browser and a server that records what
     * it saved. `hold` keeps matching POSTs in flight until `release()`. */
    function browser(paths: string[], options: { hold?: (keepalive: boolean) => boolean; fail?: (keepalive: boolean, n: number) => boolean } = {}) {
      if (!(globalThis.fetch as { emulated?: boolean }).emulated) originalFetch = globalThis.fetch;
      const saved = new Map<string, boolean>();
      const held: Array<() => void> = [];
      const state = { saved, refused: 0, keepalives: 0, peak: 0, inFlight: 0, posts: 0 };
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        if (init?.method !== 'POST') {
          return Response.json({ ...payload(), fingerprints: Object.fromEntries(paths.map((p, i) => [p, hex(i)])) });
        }
        const keepalive = init.keepalive === true;
        const bytes = keepalive ? bytesOf(init.body) : 0;
        if (keepalive) {
          if (state.inFlight + bytes > CAP) {
            state.refused++;
            throw new TypeError('Failed to fetch');
          }
          state.keepalives++;
          state.inFlight += bytes;
          state.peak = Math.max(state.peak, state.inFlight);
        }
        try {
          const n = ++state.posts;
          if (options.hold?.(keepalive)) await new Promise<void>(resolve => held.push(resolve));
          if (options.fail?.(keepalive, n)) {
            if (keepalive) throw new TypeError('Failed to fetch');
            return new Response('{}', { status: 500 });
          }
          for (const change of JSON.parse(String(init.body)).changes) saved.set(change.path, change.viewed);
          return Response.json({ ok: true });
        } finally {
          state.inFlight -= bytes;
        }
      }) as typeof fetch;
      Object.assign(globalThis.fetch, { emulated: true });
      const release = () => { for (const resolve of held.splice(0)) resolve(); };
      return { state, release };
    }

    const settle = () => act(async () => {
      for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 0));
    });
    const hide = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      restoreMocks.push(() => { delete (document as { visibilityState?: unknown }).visibilityState; });
      // Hidden, closing, and hidden again (a tab switch then a close, say):
      // every event may flush while earlier keepalive requests are in flight.
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const filePaths = (count: number) => Array.from({ length: count }, (_, i) => `packages/review-editor/components/file-${i}.tsx`);

    for (const count of [600, 1500]) {
      test(`marking ${count} files viewed while the page is open saves every mark`, async () => {
        const paths = filePaths(count);
        const { state } = browser(paths);
        await render('one');
        await act(async () => { api.persistViewed(paths, true); await api.flush(); });
        expect(state.refused).toBe(0);
        expect(state.saved.size).toBe(count);
        expect([...state.saved.values()].every(Boolean)).toBe(true);
      });
    }

    test('the flush on page hide keeps every keepalive body, and their total in flight, under the cap', async () => {
      const paths = filePaths(1500);
      // Ordinary saves stall, so every mark is still unsaved when the page hides.
      const { state, release } = browser(paths, { hold: keepalive => !keepalive });
      await render('one');
      act(() => api.persistViewed(paths, true));
      // Keepalive requests are still in flight when pagehide follows visibilitychange.
      const stalled = browser(paths, { hold: keepalive => keepalive });
      hide();
      expect(stalled.state.keepalives).toBeGreaterThan(0);
      expect(stalled.state.refused).toBe(0);
      expect(stalled.state.peak).toBeLessThanOrEqual(CAP);
      stalled.release();
      release();
      await settle();
      await act(async () => { await api.flush(); });
      expect(state.refused + stalled.state.refused).toBe(0);
      // Every mark reached the server one way or the other.
      expect(new Set([...state.saved.keys(), ...stalled.state.saved.keys()]).size).toBe(1500);
    });

    test('a long non-ASCII path is counted in bytes, not characters', async () => {
      // 3 bytes per character: counted as characters these bodies would look
      // three times smaller than the cap sees them.
      const paths = Array.from({ length: 120 }, (_, i) => `文档/${'评审进度'.repeat(60)}-${i}.md`);
      const { state, release } = browser(paths, { hold: keepalive => !keepalive });
      await render('one');
      act(() => api.persistViewed(paths, true));
      const stalled = browser(paths, { hold: keepalive => keepalive });
      hide();
      expect(stalled.state.keepalives).toBeGreaterThan(0);
      expect(stalled.state.refused).toBe(0);
      expect(stalled.state.peak).toBeLessThanOrEqual(CAP);
      stalled.release();
      release();
      await settle();
      await act(async () => { await api.flush(); });
      expect(new Set([...state.saved.keys(), ...stalled.state.saved.keys()]).size).toBe(120);
    });

    test('a chunk that fails is retried and no mark is lost', async () => {
      const paths = filePaths(1500);
      // The first ordinary POST fails once; the retry before leaving must save it.
      const { state } = browser(paths, { fail: (keepalive, n) => !keepalive && n === 1 });
      await render('one');
      await act(async () => { api.persistViewed(paths, true); });
      await settle();
      expect(state.saved.size).toBeLessThan(1500);
      await act(async () => { await api.flush(); });
      expect(state.refused).toBe(0);
      expect(state.saved.size).toBe(1500);
    });

    test('a keepalive request that fails on hide is sent again without keepalive', async () => {
      const paths = filePaths(100);
      // The ordinary save in flight at hide fails; keepalive fails too; only
      // the resend without keepalive can save the marks.
      const { state, release } = browser(paths, { hold: keepalive => !keepalive, fail: () => true });
      await render('one');
      act(() => api.persistViewed(paths, true));
      const page = browser(paths, { fail: keepalive => keepalive });
      hide();
      await settle();
      release();
      await settle();
      expect(state.saved.size).toBe(0);
      expect(page.state.saved.size).toBe(100);
    });
  });

  test('a failure after a later success warns again', async () => {
    originalFetch = globalThis.fetch;
    const { toast } = await import('sonner');
    const errors = spyOn(toast, 'error').mockImplementation(() => 0 as never);
    restoreMocks.push(() => errors.mockRestore());
    const outcomes = [500, 200, 500];
    globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
      if (options?.method !== 'POST') return Response.json(payload());
      return new Response('{}', { status: outcomes.shift() ?? 200 });
    }) as typeof fetch;
    await render('one');
    for (const viewed of [true, false, true]) {
      await act(async () => { api.persistViewed(['b.ts'], viewed); await Promise.resolve(); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    }
    expect(errors).toHaveBeenCalledTimes(2);
  });
});
