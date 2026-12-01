import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// `?guide=<id>` opens that saved guide once on load (as `saved:<id>`), only when /api/guides lists it.

const hasDom = typeof document !== 'undefined';
const useGuideDeepLink = hasDom ? (await import('./useGuideDeepLink')).useGuideDeepLink : null;
const originalFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
});

async function mount(search: string): Promise<{ opened: string[]; fetched: string[] }> {
  const fetched: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return new Response(JSON.stringify([{ id: 'g1', title: 'A guide' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const opened: string[] = [];
  const Probe = ({ query }: { query: string }) => {
    useGuideDeepLink!(query, (jobId) => opened.push(jobId));
    return null;
  };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Probe query={search} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  // A re-render, even with another query, must not open anything again.
  await act(async () => root!.render(<Probe query="?guide=g1&x=1" />));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { opened, fetched };
}

test.skipIf(!hasDom)('a listed guide id opens that saved guide once', async () => {
  const { opened } = await mount('?guide=g1');
  expect(opened).toEqual(['saved:g1']);
});

test.skipIf(!hasDom)('an unknown guide id opens nothing', async () => {
  const { opened } = await mount('?guide=nope');
  expect(opened).toEqual([]);
});

test.skipIf(!hasDom)('without the query nothing is fetched', async () => {
  const { opened, fetched } = await mount('');
  expect(opened).toEqual([]);
  expect(fetched).toEqual([]);
});
