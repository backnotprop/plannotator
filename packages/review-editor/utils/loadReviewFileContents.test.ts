import { afterEach, expect, mock, test } from 'bun:test';
import { loadReviewFileContents } from './loadReviewFileContents';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const contents = (newContent: string) => ({ oldContent: 'before', newContent });
const live = () => new AbortController().signal;

/** A fetch whose answers the test gives, in order of the requests. */
function heldFetch() {
  const held: { url: string; signal: AbortSignal; reply: (res: Response) => void; fail: (error: Error) => void }[] = [];
  const request = mock((url: string, init?: RequestInit) => {
    const { promise, resolve, reject } = Promise.withResolvers<Response>();
    const signal = init!.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    held.push({ url, signal, reply: resolve, fail: reject });
    return promise;
  });
  globalThis.fetch = request as unknown as typeof fetch;
  return { request, held };
}

test('two readers of the same file of the same diff share one request', async () => {
  const { request, held } = heldFetch();
  const file = { path: 'harbor/dock.py', oldPath: 'harbor/old_dock.py', base: 'main', snapshot: 's1', patch: '@@ -1 +1 @@' };
  const semantic = loadReviewFileContents(file, live());
  const allFiles = loadReviewFileContents({ ...file }, live());
  expect(request).toHaveBeenCalledTimes(1);
  expect(held[0]!.url).toBe('/api/file-content?path=harbor%2Fdock.py&oldPath=harbor%2Fold_dock.py&base=main&snapshot=s1');
  held[0]!.reply(Response.json(contents('after')));
  expect(await Promise.all([semantic, allFiles])).toEqual([contents('after'), contents('after')]);
});

test('the same path in another diff (a PR review sends no snapshot) is read on its own', async () => {
  const { request, held } = heldFetch();
  const layer = loadReviewFileContents({ path: 'harbor/dock.py', patch: '@@ -1 +1 @@ layer' }, live());
  const fullStack = loadReviewFileContents({ path: 'harbor/dock.py', patch: '@@ -1,2 +1,2 @@ full stack' }, live());
  expect(request).toHaveBeenCalledTimes(2);
  held[0]!.reply(Response.json(contents('layer')));
  held[1]!.reply(Response.json(contents('full stack')));
  expect(await layer).toEqual(contents('layer'));
  expect(await fullStack).toEqual(contents('full stack'));
});

test('a settled read is not kept, and a failed one does not stop the next', async () => {
  const { request, held } = heldFetch();
  const file = { path: 'harbor/dock.py', snapshot: 's1', patch: 'p' };
  const failed = loadReviewFileContents(file, live());
  held[0]!.fail(new TypeError('network down'));
  await expect(failed).rejects.toThrow('network down');
  const refused = loadReviewFileContents(file, live());
  held[1]!.reply(new Response(null, { status: 409 }));
  expect(await refused).toBeNull();
  const fresh = loadReviewFileContents(file, live());
  held[2]!.reply(Response.json(contents('changed on disk')));
  expect(await fresh).toEqual(contents('changed on disk'));
  expect(request).toHaveBeenCalledTimes(3);
});

test('a reader that stops waiting lets go; the last one aborts the request', async () => {
  const { request, held } = heldFetch();
  const file = { path: 'harbor/dock.py', snapshot: 's1', patch: 'p' };
  const first = new AbortController();
  const second = new AbortController();
  const a = loadReviewFileContents(file, first.signal);
  const b = loadReviewFileContents(file, second.signal);
  first.abort();
  expect(await a.catch((error: unknown) => error)).toHaveProperty('name', 'AbortError');
  expect(held[0]!.signal.aborted).toBe(false);
  second.abort();
  expect(await b.catch((error: unknown) => error)).toHaveProperty('name', 'AbortError');
  expect(held[0]!.signal.aborted).toBe(true);
  // The aborted request is gone: the next reader asks again.
  const again = loadReviewFileContents(file, live());
  expect(request).toHaveBeenCalledTimes(2);
  held[1]!.reply(Response.json(contents('after')));
  expect(await again).toEqual(contents('after'));
});

test('a reader whose signal is already aborted asks nothing', async () => {
  const { request } = heldFetch();
  const controller = new AbortController();
  controller.abort();
  expect(await loadReviewFileContents({ path: 'harbor/dock.py', patch: 'p' }, controller.signal).catch((error: unknown) => error)).toHaveProperty('name', 'AbortError');
  expect(request).toHaveBeenCalledTimes(0);
});
