import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { ThreadSearch } = (hasDom ? await import('./ThreadSearch') : {}) as typeof import('./ThreadSearch');
const realFetch = globalThis.fetch;
let root: Root | null;
let host: HTMLDivElement | null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
});

test.skipIf(!hasDom)('an old linked Inbox cannot fill a thread search, and a late reply cannot fill the next thread', async () => {
  const answers: ((r: Response) => void)[] = [];
  const urls: string[] = [];
  const picks: string[] = [];
  globalThis.fetch = ((url: RequestInfo | URL) => {
    urls.push(String(url));
    return new Promise<Response>((resolve) => answers.push(resolve));
  }) as typeof fetch;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const draw = (threadId: string) => act(() => root!.render(
    <ThreadSearch key={threadId} threadId={threadId} machine="ibx_linked" phone={false} onPick={(id) => picks.push(id)} />,
  ));
  const show = () => act(() => host!.querySelector<HTMLButtonElement>('[aria-label="Search this thread"]')!.click());
  const type = async () => {
    const input = host!.querySelector('input')!;
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { value.call(input, 'rollout'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await Bun.sleep(180); });
  };
  draw('a');
  show();
  await type();
  expect(urls[0]).toContain('/api/inbox/m/ibx_linked/search?thread=a');
  draw('b');
  show();
  await type();
  expect(urls[1]).toContain('/api/inbox/m/ibx_linked/search?thread=b');
  const result = (thread: string, id: string, description: string) => Response.json({
    thread, terms: ['rollout'], indexing: false, totals: { messages: 1 },
    groups: { messages: [{ type: 'message', id, thread_id: thread, snippet: { text: description } }] },
  });
  await act(async () => answers[0]!(result('a', 'old', 'Other thread result')));
  expect(host!.textContent).not.toContain('Other thread result');
  await act(async () => answers[1]!(result('b', 'target', 'Current thread result')));
  const target = [...host!.querySelectorAll('button')].find(b => b.textContent === 'Current thread result')!;
  act(() => target.click());
  expect(picks).toEqual(['target']);
  show();
  await type();
  await act(async () => answers[2]!(Response.json({ indexing: false, totals: { messages: 0 }, groups: { messages: [] } })));
  expect(host!.textContent).not.toContain('No matching messages');
  expect(host!.querySelector('[role="status"]')?.textContent).toContain('offline or need an update');
});
