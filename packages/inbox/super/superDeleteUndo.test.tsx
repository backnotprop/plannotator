/**
 * A super thread's Delete (SuperDialog.tsx's ⋯): one press, no question; the dialog closes and the window's toast has
 * Undo, which asks the Inbox to bring it back (`POST /api/inbox/super/<id>/restore`).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { $, click, hasDom, openSettings, server, useCurateWorld } from './agentCurates.fixtures';
import type { InboxToastModel } from '../components/Toast';

const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

useCurateWorld();

const HARBOR = { id: 'sch_harbor', name: 'harbor PRs', enabled: true, reach: 'every', grouping: 'per_item', triggers: [{ kind: 'github', repos: ['acme/harbor'] }] };
const posts = () => server.calls.filter((c) => c.method === 'POST').map((c) => c.path);

test.skipIf(!hasDom)('Delete takes one press, closes the dialog, and the toast’s Undo brings it back and goes', async () => {
  server.records = [HARBOR];
  const toasts: (Omit<InboxToastModel, 'id'> | null)[] = [];
  await openSettings('sch_harbor', (toast) => toasts.push(toast));
  await click($('[data-super-more]'));
  await click($('[data-super-act="delete"]'));
  expect(posts()).toContain('/api/inbox/super/sch_harbor/delete');
  expect($('[data-super-edit]')).toBeNull();
  expect(toasts).toHaveLength(1);
  expect([toasts[0]!.lead, toasts[0]!.detail]).toEqual([W.deleted, 'harbor PRs']);
  expect(posts()).not.toContain('/api/inbox/super/sch_harbor/restore');
  await act(async () => toasts[0]!.onUndo!());
  expect(posts()).toContain('/api/inbox/super/sch_harbor/restore');
  // The toast goes with the press, as every Undo's does.
  expect(toasts[1]).toBeNull();
});
