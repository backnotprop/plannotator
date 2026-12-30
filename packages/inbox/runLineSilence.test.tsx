/**
 * A working run line says when its turn has gone quiet ("· no output for 47 min", only while the server says it is
 * `silent`, counted from its `silent_since`). What this catches: the words shown without the flag, counted from the
 * wrong moment, or shown on a line that is not working.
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
const lineOf = (el: HTMLElement) => [...el.querySelectorAll('.ib-work-current, .ib-work-meta, [data-run-silent]')].map((node) => node.textContent).join(' · ');

test.skipIf(!hasDom)('not silent: the working line is as before; silent: it adds how long since the server says the quiet began', () => {
  expect(lineOf(render(runOf({ last_output_at: ago(47) })))).toBe('Antigravity is working · 48 min');
  act(() => root?.unmount());
  expect(lineOf(render(runOf({ last_output_at: ago(47), silent: true, silent_since: ago(47) })))).toBe('Antigravity is working · 48 min · no output for 47 min');
});

test.skipIf(!hasDom)('a line that is not working never says it', () => {
  const waiting = render(runOf({ state: 'waiting_answer', silent: true, silent_since: ago(47) }));
  expect(waiting.querySelector('[data-run-silent]')).toBeNull();
});
