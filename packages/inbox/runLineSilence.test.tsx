/**
 * A working run line says when its turn has gone quiet ("· no output for 47 min", only once the server found it
 * `silent`, counted from the last output or the turn's start, whichever is later) and how many of the person's
 * messages wait behind the turn ("2 of your messages wait for this turn to end"). What this catches: the words shown
 * while output is recent, counted from the wrong moment, the count's singular, or either shown on a line that is not
 * working.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxRun } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { RunLine } = (hasDom ? await import('./components/RunLine') : {}) as typeof import('./components/RunLine');

const ago = (min: number) => new Date(Date.now() - min * 60_000 - 5_000).toISOString();
function runOf(extra: Partial<InboxRun>): InboxRun {
  return { state: 'working', launch_id: 'lch_1', agent: 'antigravity', project: 'harbor', folder: '/work/harbor', since: ago(48), again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null, ...extra } as InboxRun;
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(run: InboxRun): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<RunLine run={run} canOpen={false} onChanged={() => {}} />));
  return host;
}
const lineOf = (el: HTMLElement) => el.querySelector('.ib-run-text')!.textContent!;

test.skipIf(!hasDom)('recent output: the working line is as before; a silent turn adds how long since its last output, or since the turn began when it wrote nothing', () => {
  expect(lineOf(render(runOf({ last_output_at: ago(2) })))).toBe('Antigravity is working · 48 min');
  act(() => root?.unmount());
  expect(lineOf(render(runOf({ last_output_at: ago(47), silent: true })))).toBe('Antigravity is working · 48 min · no output for 47 min');
  act(() => root?.unmount());
  // Its last output came before this turn: counted from the turn's start.
  expect(lineOf(render(runOf({ last_output_at: ago(90), silent: true })))).toBe('Antigravity is working · 48 min · no output for 48 min');
});

test.skipIf(!hasDom)('the person\'s messages behind the turn are counted under the working line, singular for one', () => {
  const two = render(runOf({ queued: { count: 2, oldest_at: ago(5) } }));
  expect(two.querySelector('[data-run-queued]')!.textContent).toBe('2 of your messages wait for this turn to end');
  act(() => root?.unmount());
  const one = render(runOf({ queued: { count: 1, oldest_at: ago(5) } }));
  expect(one.querySelector('[data-run-queued]')!.textContent).toBe('1 of your messages waits for this turn to end');
  act(() => root?.unmount());
  // A line that is not working says neither.
  const waiting = render(runOf({ state: 'waiting_answer', silent: true, queued: { count: 2, oldest_at: ago(5) } }));
  expect(waiting.querySelector('[data-run-queued], [data-run-silent]')).toBeNull();
});
