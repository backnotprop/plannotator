/**
 * Send later's New message rows in the held list (held.ts `shownAfter`): one scheduled from another window or by a
 * command comes in at once and leaves at once, while an agent's new thread still waits behind "N new".
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { shownAfter } from './held';

const row = (id: string, at: string, patch: Partial<InboxListRow> = {}): InboxListRow =>
  ({ thread_id: id, project: { id: 'prj_harbor', name: 'harbor' }, last_at: at, last_author: 'agent', section: 'new', sent: null, ...patch }) as InboxListRow;
const later = (id: string, at: string) => row(id, at, { last_author: 'person', later: { id, send_at: '2026-12-18T13:00:00Z', state: 'waiting' } });
const list = (...rows: InboxListRow[]): InboxListSection[] => [{ id: 'new', label: 'New since you looked', threads: rows }];
const ids = (sections: InboxListSection[]) => sections.flatMap((section) => section.threads.map((r) => r.thread_id));
const after = (shown: InboxListSection[], latest: InboxListSection[]) => shownAfter(shown, latest, { adopt: false, keep: null, open: null, gone: new Set() });

describe('Send later rows in the held list', () => {
  test('a scheduled one comes in at once and leaves at once; an agent thread still waits behind N new', () => {
    const shown = list(row('thr_a', '2026-12-17T10:00:00Z'));
    const added = after(shown, list(later('ltr_x', '2026-12-17T11:00:00Z'), row('thr_b', '2026-12-17T10:30:00Z'), row('thr_a', '2026-12-17T10:00:00Z')));
    expect(ids(added)).toEqual(['ltr_x', 'thr_a']);
    // Sent or cancelled: its row leaves, the rest stays as drawn.
    expect(ids(after(added, list(row('thr_b', '2026-12-17T10:30:00Z'), row('thr_a', '2026-12-17T10:00:00Z'))))).toEqual(['thr_a']);
  });
});
