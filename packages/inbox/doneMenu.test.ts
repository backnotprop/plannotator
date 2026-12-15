/**
 * Mark done and Not done in the row's menu (doneMenu.ts, rowMenu.ts): Not done on a row in Done, Mark done right
 * before Archive where nothing else would keep the row out of Done, and neither on an archived row.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { doneMenuAction } from './doneMenu';
import { rowMenuActions } from './rowMenu';

const T = '2026-12-15T10:00:00.000Z';
function row(extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: 'msg_1',
    section: 'quiet',
    unseen: 0,
    unread: false,
    answered_not_sent: false,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    priority: null,
    snoozed: null,
    resolved_at: null,
    sent: null,
    ...extra,
  } as InboxListRow;
}

describe('the menus offer Mark done or Not done', () => {
  test('a quiet row, or one with news Mark done reads first: Mark done, right before Archive', () => {
    expect(doneMenuAction(row())).toBe('done');
    expect(doneMenuAction(row({ section: 'new', unseen: 2, unread: true }))).toBe('done');
    const actions = rowMenuActions(row(), true);
    expect(actions.slice(-2)).toEqual(['done', 'archive']);
  });

  test('a row drawn in Done: Not done', () => {
    expect(doneMenuAction(row({ done: { at: T, how: { kind: 'marked', by: 'person' } } }))).toBe('not-done');
    expect(doneMenuAction(row({ done: { at: T, how: { kind: 'pulls', merged: ['github.com/acme/harbor#4'], closed: [] } } }))).toBe('not-done');
  });

  test('what would keep it out of Done offers neither: a question, Priority, a snooze, a waiting step, its agent running, a ship under way', () => {
    expect(doneMenuAction(row({ section: 'waiting', questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: 'Which?' } }))).toBeNull();
    expect(doneMenuAction(row({ priority: { person: true, at: T, ask: null } }))).toBeNull();
    expect(doneMenuAction(row({ snoozed: { until: T, at: T } }))).toBeNull();
    expect(doneMenuAction(row({ steps_waiting: true }))).toBeNull();
    expect(doneMenuAction(row({ run: 'working' }))).toBeNull();
    expect(doneMenuAction(row({ ship_it: { at: T, agent: { host: 't3-code', session: 'ses_1' }, instruction_id: 'msg_9' } }))).toBeNull();
    expect(doneMenuAction(row({ ship_it: { at: T, agent: { host: 't3-code', session: 'ses_1' }, instruction_id: 'msg_9', shipped: { at: T, text: 'Merged.' } } }))).toBe('done');
  });

  test('an archived row offers neither', () => {
    expect(doneMenuAction(row({ resolved_at: T }))).toBeNull();
    expect(rowMenuActions(row({ resolved_at: T }), true, null, 'archived')).not.toContain('done');
  });
});
