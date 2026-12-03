/**
 * What a flat list adds to one comment, its state at its head's top right
 * (`CommentListState`) and its line under it (`CommentListMeta`): a draft
 * says "Draft" and has Send (once, again only when it did not go); a sent
 * one its round, its send's status, "Resolved" with Reopen (Resolve while
 * open), and how many replies are under its passage, never their words;
 * nothing at all when there is nothing to say.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const meta = (hasDom ? await import('./CommentListMeta') : {}) as typeof import('./CommentListMeta');

let root: Root | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

async function draw(element: ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(element));
  return host;
}

test.skipIf(!hasDom)('a draft: "Draft" and Send, pressed once, again only when it did not go', async () => {
  const pressed: number[] = [];
  let answer = false;
  const host = await draw(
    <>
      <meta.CommentListState draft />
      <meta.CommentListMeta draft onSend={async () => { pressed.push(1); return answer; }} />
    </>,
  );
  // Pinned on purpose: a draft's word is the person's choice (Draft, R31), the one every list and box says.
  expect(host.querySelector('[data-comment-meta-round]')?.textContent).toBe('Draft');
  const send = host.querySelector<HTMLButtonElement>('[data-comment-meta-send]')!;
  await act(async () => send.click());
  expect(send.disabled).toBe(false);
  answer = true;
  await act(async () => send.click());
  expect(pressed).toHaveLength(2);
  expect(send.disabled).toBe(true);
});

test.skipIf(!hasDom)('a resolved thread: its round, Resolved alone with Reopen, and what its box holds counted', async () => {
  const resolved: boolean[] = [];
  const host = await draw(
    <>
      <meta.CommentListState round={2} status="replied" resolved />
      <meta.CommentListMeta resolved counts={{ messages: 4, subThreads: 1, images: 0 }} onResolve={(next) => resolved.push(next)} />
    </>,
  );
  expect(host.querySelector('[data-comment-meta-round]')?.textContent).toBe('Round 2');
  expect(host.querySelector('[data-comment-meta-status]')).toBeNull();
  expect(host.querySelector('[data-comment-meta-resolved]')?.textContent).toBe('Resolved');
  expect(host.querySelector('[data-comment-meta-counts]')?.textContent).toBe('4 messages \u00b7 1 sub-thread');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-comment-meta-resolve="reopen"]')!.click());
  expect(resolved).toEqual([false]);
  expect(meta.boxCounts(1, 0, 2)).toBe('1 message \u00b7 2 images');
});

test.skipIf(!hasDom)('an open thread offers Resolve; a reply (no state of its own) none; nothing to say draws nothing', async () => {
  const open = await draw(<meta.CommentListMeta resolved={false} onResolve={() => {}} />);
  expect(open.querySelector('[data-comment-meta-resolve="resolve"]')).not.toBeNull();
  expect(open.querySelector('[data-comment-meta-resolved]')).toBeNull();
  await act(async () => root!.unmount());
  const reply = await draw(<meta.CommentListMeta onResolve={() => {}} />);
  expect(reply.querySelector('[data-comment-meta-resolve]')).toBeNull();
  await act(async () => root!.unmount());
  const none = await draw(
    <>
      <meta.CommentListState />
      <meta.CommentListMeta />
    </>,
  );
  expect(none.childElementCount).toBe(0);
});
