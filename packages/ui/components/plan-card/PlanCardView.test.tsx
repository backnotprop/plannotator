/**
 * The plan card as a host outside the Inbox draws it: plain data and callbacks, no store and no fetch. What can
 * regress: the foot a plan's state and the person's switches call for, and Start leaving without the switched
 * decision (or a switch never reaching the host).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxPlanBlock, type InboxPlanDecisionChange, type InboxPlanState } from '@plannotator/core/inbox-actions';

const hasDom = typeof document !== 'undefined';
const { PlanCardView, planCommentPlaces } = (hasDom ? await import('./index') : {}) as typeof import('./index');

const plan = parseInboxPlanBlock(
  [
    ':::plan',
    "Move harbor's uploads to resumable chunks.",
    'Goal: A 2 GB upload over a flaky link finishes without starting again.',
    'Decision: Chunk size',
    '  - [x] Fixed 8 MB chunks — every retry resends the same byte range',
    '  - [ ] Adaptive size per upload — fewer requests on fast links',
    '  Why: Resume only works if chunk edges stay put between tries.',
    '1. Add the upload_sessions table',
    '2. Make the web uploader send chunks and resume',
    ':::',
  ].join('\n'),
)!;
const open: InboxPlanState = { message_id: 'm1', version: 1, state: 'open', result: null, replied: false };
const started: InboxPlanState = { ...open, state: 'started', result: { message_id: 'm1', outcome: 'start', version: 1, comments: 0, at: '2026-12-11T10:00:00.000Z' } };

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

function draw(state: InboxPlanState, switches: ReadonlyMap<number, string>, calls: { started?: InboxPlanDecisionChange[] | 'none'; switched?: [number, string | null] }) {
  host ??= document.body.appendChild(document.createElement('div'));
  root ??= createRoot(host);
  act(() =>
    root!.render(
      <PlanCardView
        id="m1"
        plan={plan}
        state={state}
        live
        comments={planCommentPlaces({ messageId: 'm1', plan, fileIds: [], records: [] })}
        switches={switches}
        onSwitchDecision={(key, to) => void (calls.switched = [key, to])}
        progress={null}
        whenTime={() => 'at 10:00'}
        onStart={async (decisions) => void (calls.started = decisions ?? 'none')}
      />,
    ),
  );
  return host.querySelector<HTMLElement>('[data-plan-card="m1"]')!;
}

test.skipIf(!hasDom)('the foot follows the state: Start, then Start with the change, none once started', () => {
  const calls = {};
  expect(draw(open, new Map(), calls).querySelector('[data-plan-foot]')?.getAttribute('data-plan-foot')).toBe('start');
  const changed = draw(open, new Map([[1, 'Adaptive size per upload']]), calls);
  expect(changed.querySelector('[data-plan-foot]')?.getAttribute('data-plan-foot')).toBe('changed');
  expect(changed.querySelector('[data-plan-start]')?.textContent).toBe('Start with 1 change');
  const done = draw(started, new Map(), calls);
  expect(done.querySelector('[data-plan-foot]')).toBeNull();
  expect(done.querySelector('[data-plan-status]')?.textContent).toBe('Started at 10:00');
});

test.skipIf(!hasDom)('a switch reaches the host, and Start carries the switched decision', async () => {
  const calls: { started?: InboxPlanDecisionChange[] | 'none'; switched?: [number, string | null] } = {};
  const card = draw(open, new Map(), calls);
  act(() => card.querySelector<HTMLElement>('[data-plan-decisions-toggle]')!.click());
  act(() => card.querySelector<HTMLElement>('[data-plan-decision-toggle="1"]')!.click());
  act(() => card.querySelector<HTMLElement>('[data-plan-decision-use="Adaptive size per upload"]')!.click());
  expect(calls.switched).toEqual([1, 'Adaptive size per upload']);
  draw(open, new Map([[1, 'Adaptive size per upload']]), calls);
  await act(async () => card.querySelector<HTMLElement>('[data-plan-start]')!.click());
  expect(calls.started).toEqual([{ key: 1, title: 'Chunk size', from: 'Fixed 8 MB chunks', to: 'Adaptive size per upload' }]);
});
