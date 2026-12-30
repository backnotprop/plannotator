/**
 * The "Group into" value in a Super thread's settings (NewSuperRows.tsx) shows the thread's real grouping.
 *
 * What this catches: a thread saved with `per_entity` (only an agent or the API sets it; the menu offers three
 * groupings) shown as the menu's first choice, "One per PR or issue", so the person reads a grouping the thread
 * does not have.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: nothing is fetched.
 */
import { afterEach, expect, test } from 'bun:test';
import type { InboxSuperGrouping } from '@plannotator/core/inbox-types';
import type { SuperDraft } from './NewSuperRows';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { NewSuperRows } = (hasDom ? await import('./NewSuperRows') : {}) as typeof import('./NewSuperRows');
const { SUPER_WORDS: W } = await import('./words');

let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  if (hasDom) {
    act(() => root?.unmount());
    document.body.innerHTML = '';
  }
  root = null;
});

function groupShown(grouping: InboxSuperGrouping): string {
  const draft: SuperDraft = { name: 'Customers', icon: 'bolt', repos: [], reasons: [], grouping, pending: '', pendingProblem: null, reach: 'every', reader: null, prompt: '', app: null };
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<NewSuperRows draft={draft} set={() => {}} popup={{ portal: null, phone: false }} tryIt={false} />));
  return document.querySelector('[data-super-value="group"] .sp-pv-t')?.textContent ?? '';
}

test.skipIf(!hasDom)('a thread grouped per customer shows that grouping, not the first choice in the menu', () => {
  const shown = groupShown('per_entity');
  expect(shown).toBe(W.groupingSays.per_entity);
  expect(shown).not.toBe(W.perItem);
});

test.skipIf(!hasDom)('a grouping the menu offers still shows its own short label', () => {
  expect(groupShown('per_day')).toBe(W.perDay);
});
