/**
 * A thread the server keeps in New for a guided review the person has not answered (`guide_unanswered`): the owner
 * said Mark read still clears it, so Mark read must be offered there although the row waits on no one (it is in no
 * count). What can regress: Mark read missing on that row (it would sit in New until the person replies), Mark read
 * offered on a row whose Mark read stands or that is archived, the list's Mark all as read skipping it, and a starred
 * row's pill calling it a "Draft".
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { canMarkUnread, canToggleRead, guideHeldInNew, offersRowMarkRead } from './markRead';
import { listMarkAllRows } from './markAllRead';
import { pinnedState } from './pins';

const row = (over: Partial<InboxListRow> = {}): InboxListRow =>
  ({
    thread_id: 'msg_guide',
    project: { id: 'prj_fern', name: 'fern-api' },
    subject: 'Guided review of the retry change',
    section: 'new',
    unread: false,
    unseen: 0,
    answered_not_sent: false,
    unsent: null,
    resolved_at: null,
    read_at: null,
    sent: null,
    snoozed: null,
    guide: true,
    guide_unanswered: true,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    ...over,
  }) as InboxListRow;

describe('a guided review not answered, held in New', () => {
  test('Mark read is offered and toggles, with Mark unread beside it', () => {
    const r = row();
    expect(guideHeldInNew(r)).toBe(true);
    expect(offersRowMarkRead(r, 'new')).toBe(true);
    expect(canToggleRead(r, 'new')).toBe(true);
    expect(canMarkUnread(r)).toBe(true);
  });

  test('not on a row without the fact, one already marked read, or an archived one', () => {
    for (const r of [row({ guide_unanswered: undefined }), row({ read_at: '2026-11-30T10:00:00Z', section: 'quiet' }), row({ resolved_at: '2026-11-30T10:00:00Z', section: 'quiet' })]) {
      expect(guideHeldInNew(r)).toBe(false);
      expect(offersRowMarkRead(r, r.section)).toBe(false);
    }
  });

  test("the list's Mark all as read takes it", () => {
    const sections: InboxListSection[] = [{ id: 'new', label: 'New since you looked', threads: [row()] }];
    expect(listMarkAllRows(sections).map((r) => r.thread_id)).toEqual(['msg_guide']);
  });

  test('a starred row reads as it did in Quiet, not as a Draft; one with a draft still says Draft', () => {
    expect(pinnedState(row())).toMatchObject({ kind: 'quiet', words: 'Quiet', calm: true });
    expect(pinnedState(row({ unsent: { reply_at: '2026-11-30T10:00:00Z', picks: 0, comments: 0 } }))).toMatchObject({ kind: 'quiet', words: 'Draft' });
  });
});
