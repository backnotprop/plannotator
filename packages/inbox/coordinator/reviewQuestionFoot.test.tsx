/**
 * The foot under a question in Review. What this catches: words and a Send under a permission card, whose own buttons
 * answer at once, so a typed note would look like an answer to it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxQuestion } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
});

async function foot(permission: boolean) {
  const { ReviewQuestionFoot } = await import('../decisions/ReviewQuestionFoot');
  const question = { key: 'q-1', kind: 'single', prompt: 'Run it?', choices: [{ label: 'Approve' }, { label: 'Deny' }] } as unknown as InboxQuestion;
  let later = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ReviewQuestionFoot question={question} permission={permission} disabled={false} staged={false} changed={false}
    change={() => {}} send={() => {}} later={() => { later += 1; }} />));
  act(() => host!.querySelector<HTMLButtonElement>('[data-decision-later]')!.click());
  return { later, words: !!host.querySelector('textarea'), send: !!host.querySelector('[data-decision-send]') };
}

test.skipIf(!hasDom)('a question has words and Send; a permission card has Later alone', async () => {
  expect(await foot(false)).toEqual({ later: 1, words: true, send: true });
  act(() => root?.unmount());
  expect(await foot(true)).toEqual({ later: 1, words: false, send: false });
});
