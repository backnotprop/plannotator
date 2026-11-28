/**
 * What the comments view remembers: the reader's choice through the host's store, and what holds for one visit to
 * a page only. What these catch: a "for now" that is written to the store, a hidden or listed state that leaks to
 * the next page, a comment link handed over twice (the page would open and scroll again), a link used up before
 * the cards that should act on it exist, and List opening the host's pane on a page that draws the list itself.
 * Requires DOM (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CommentsView, CommentsViewState, CommentsViewStore } from './commentsView';

const hasDom = typeof document !== 'undefined';
const viewModule = hasDom ? await import('./commentsView') : null;

let kept: CommentsView | null = null;
const store: CommentsViewStore = {
  read: () => kept ?? 'beside',
  write: (view) => {
    kept = view;
  },
};

let seen: CommentsViewState | null = null;
let root: Root | null = null;
let paneAsks: boolean[] = [];

function Probe(props: { pageKey: string; arrivalId?: string; listFirst?: boolean; inPage?: boolean; restoreList?: boolean }) {
  const [listOpen, setListOpen] = useState(props.listFirst === true);
  seen = viewModule!.useCommentsView({
    store,
    listOpen,
    setListOpen: (open) => {
      paneAsks.push(open);
      setListOpen(open);
    },
    restoreList: props.restoreList === true,
    inPage: props.inPage,
    arrivalId: props.arrivalId,
    pageKey: props.pageKey,
  });
  return null;
}

async function show(props: Parameters<typeof Probe>[0]): Promise<void> {
  if (root === null) {
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    root = createRoot(mount);
  }
  await act(async () => root!.render(<Probe {...props} />));
}

afterEach(async () => {
  const finished = root;
  root = null;
  seen = null;
  kept = null;
  paneAsks = [];
  if (finished !== null) await act(async () => finished.unmount());
  if (hasDom) document.body.innerHTML = '';
});

describe.skipIf(!hasDom)('what the comments view remembers during one visit to a page', () => {
  test('putting comments away for now is for this visit only: nothing is remembered as Hidden, and choosing Beside brings them back', async () => {
    await show({ pageKey: 'fern-api/plan.md' });
    expect(seen!.view).toBe('beside');
    await act(async () => seen!.hideForNow());
    expect(seen!.view).toBe('hidden');
    expect(kept).toBeNull();
    await act(async () => seen!.choose('beside'));
    expect(seen!.view).toBe('beside');
    await act(async () => seen!.hideForNow());
    await show({ pageKey: 'fern-api/rollout.md' });
    expect(seen!.view).toBe('beside');
  });

  test('a comment link the list opened on is handled too: closing the list does not hand the same link to the cards to open and scroll again', async () => {
    kept = 'list';
    await show({ pageKey: 'fern-api/plan.md', arrivalId: 'c-retry', listFirst: true });
    expect(seen!.view).toBe('list');
    expect(seen!.arrival).toBeUndefined();
    await act(async () => seen!.closeList());
    expect(seen!.view).toBe('beside');
    expect(seen!.arrival).toBeUndefined();
  });

  test('a comment link is handed over once: after it is handled, hiding comments and showing them again does not hand it over a second time', async () => {
    await show({ pageKey: 'fern-api/plan.md', arrivalId: 'c-retry' });
    expect(seen!.arrival).toBe('c-retry');
    await act(async () => seen!.consumeArrival('c-retry'));
    expect(seen!.arrival).toBeUndefined();
    await act(async () => seen!.choose('hidden'));
    expect(seen!.view).toBe('hidden');
    await act(async () => seen!.choose('beside'));
    expect(seen!.view).toBe('beside');
    expect(seen!.arrival).toBeUndefined();
  });

  test('showing comments for now while Hidden is remembered does not overwrite Hidden, and it does not carry over to the next page', async () => {
    kept = 'hidden';
    await show({ pageKey: 'fern-api/plan.md' });
    expect(seen!.view).toBe('hidden');
    await act(async () => seen!.showForNow());
    expect(seen!.view).toBe('beside');
    expect(kept).toBe('hidden');
    await show({ pageKey: 'fern-api/rollout.md' });
    expect(seen!.view).toBe('hidden');
  });

  test('a link to a comment shows the comments even while Hidden is remembered', async () => {
    kept = 'hidden';
    await show({ pageKey: 'fern-api/plan.md', arrivalId: 'c-retry' });
    expect(seen!.view).toBe('beside');
    expect(seen!.arrival).toBe('c-retry');
  });
});

describe.skipIf(!hasDom)('which page draws List itself', () => {
  test('on a page that draws the list itself List is the remembered choice and never opens the pane; a page that cannot draw it still opens the pane', async () => {
    await show({ pageKey: 'fern-api/plan.md', inPage: true, restoreList: true });
    expect(seen!.view).toBe('beside');
    await act(async () => seen!.choose('list'));
    expect(seen!.view).toBe('list');
    expect(kept).toBe('list');
    expect(paneAsks.includes(true)).toBe(false);

    await show({ pageKey: 'fern-api/rollout.md', inPage: true, restoreList: true });
    expect(seen!.view).toBe('list');
    expect(paneAsks.includes(true)).toBe(false);

    await show({ pageKey: 'fern-api/flow.html', inPage: false, restoreList: true });
    expect(seen!.view).toBe('list');
    expect(paneAsks.includes(true)).toBe(true);
  });

  test('an address with the pane open and a comment named, on a page that draws the list itself, leaves the link for the cards to act on', async () => {
    await show({ pageKey: 'fern-api/plan.md', inPage: true, listFirst: true, arrivalId: 'c-retry' });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(seen!.arrival).toBe('c-retry');
  });

  test('List for now turns the page to List for that visit only, without changing the remembered choice', async () => {
    await show({ pageKey: 'fern-api/plan.md', inPage: true, restoreList: true });
    await act(async () => seen!.listForNow());
    expect(seen!.view).toBe('list');
    expect(kept).toBeNull();
    expect(paneAsks.includes(true)).toBe(false);
    await show({ pageKey: 'fern-api/rollout.md', inPage: true, restoreList: true });
    expect(seen!.view).toBe('beside');
  });
});
