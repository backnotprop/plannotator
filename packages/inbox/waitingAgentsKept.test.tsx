/**
 * The count of agents waiting on a plan limit (planRecovery.ts `usePlanRecovery`) is the value of a context over the
 * whole page. What this catches: a new map with every list change (opening a thread marks it seen), which makes React
 * look through the whole page for the few readers; and the opposite mistake, a changed count that never reaches them.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { usePlanRecovery } = (hasDom ? await import('./planRecovery') : {}) as typeof import('./planRecovery');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  if (hasDom) document.body.innerHTML = '';
});

const row = (id: string, waiting: boolean, unseen = 0) =>
  ({ thread_id: id, unseen, machine: null, plan_limit: waiting ? { plan: 'claude', state: 'waiting', at: '2026-12-16T09:00:00.000Z' } : null }) as unknown as InboxListRow;

test.skipIf(!hasDom)('the same counts keep the same map across list changes; a changed count gives a new one', () => {
  const seen: ReadonlyMap<string, number>[] = [];
  function Probe({ rows }: { rows: ReadonlyMap<string, InboxListRow> }) {
    seen.push(usePlanRecovery(rows, null, () => {}, () => {}));
    return null;
  }
  const list = (...rows: InboxListRow[]) => new Map(rows.map((r) => [r.thread_id, r] as const));
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Probe rows={list(row('msg_a', true), row('msg_b', false, 2))} />));
  // msg_b opened and seen: a new list, the same waits.
  act(() => root!.render(<Probe rows={list(row('msg_a', true), row('msg_b', false, 0))} />));
  expect(seen[1]).toBe(seen[0]);
  // Another agent starts waiting: its readers see it.
  act(() => root!.render(<Probe rows={list(row('msg_a', true), row('msg_b', true))} />));
  expect(seen[2]).not.toBe(seen[1]);
  expect(seen[2]!.get('claude:self')).toBe(2);
});
