/**
 * The Inbox list's coordinator rows (listFold.ts), pure.
 *
 * What this catches: a list with no coordinator thread changed at all (it must be the same array, so the switch off or
 * nothing held draws today's list); a coordinator's threads not becoming one row, or that row sitting in a calmer group
 * than one of its threads; a thread that waits on the person's answer hidden inside a folded row; an unfolded row
 * drawing a thread twice, or leaving one in its old group; the groups' counts moving when a row unfolds; the person's
 * own groups (Priority, Snoozed), a thread let go of, or the coordinator's own chat folded.
 */
import { describe, expect, test } from 'bun:test';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { listFold, type FoldItem } from './listFold';

const T = (minute: number) => `2026-12-06T10:${String(minute).padStart(2, '0')}:00Z`;

function row(id: string, minute: number, section: InboxListRow['section']): InboxListRow {
  return { thread_id: id, project: { id: 'prj_a', name: 'fern-api' }, subject: id, thread_name: null, last_at: T(minute), section, unread: section !== 'quiet', unseen: 0, questions: { open: 0, picked: 0, stopped: false, holds_up: [] }, resolved_at: null } as unknown as InboxListRow;
}

function sections(byGroup: Partial<Record<InboxListGroupId, InboxListRow[]>>): InboxListSection[] {
  const ids: InboxListGroupId[] = ['priority', 'stopped', 'holding', 'waiting', 'new', 'sent', 'quiet', 'snoozed'];
  return ids.map((id) => ({ id, label: id, threads: byGroup[id] ?? [] }));
}

function coordinator(id: string, threads: string[], extra: Partial<InboxCoordinator> = {}): InboxCoordinator {
  return { id, thread_id: `${id}-chat`, name: id, managed: threads.map((thread_id) => ({ thread_id, how: 'started', from_message_id: null, added_at: T(0) })), created_at: T(0), ...extra } as InboxCoordinator;
}

/** What a group draws, as ids: a thread's id, or `[co]` for a coordinator's row. */
const drawn = (items: readonly FoldItem[] | undefined) => (items ?? []).map((item) => (item.group ? `[${item.group.coordinator.id}]` : item.row.thread_id));

const LIST = sections({
  waiting: [row('bump-sdk', 52, 'waiting'), row('ledger-close', 47, 'waiting'), row('glossary', 5, 'waiting')],
  new: [row('notes-2.4', 41, 'new'), row('rate-limit', 30, 'new'), row('flags-docs', 12, 'new'), row('cache-cold', 20, 'new')],
  quiet: [row('changelog', 3, 'quiet'), row('flaky-upload', 2, 'quiet'), row('old', 1, 'quiet')],
});
const RELEASE = coordinator('release', ['bump-sdk', 'notes-2.4', 'rate-limit', 'flags-docs', 'changelog', 'flaky-upload']);

describe('listFold', () => {
  test('no coordinator, or none holding a thread the list shows: nothing changes', () => {
    expect(listFold(LIST, [], () => false)).toBeNull();
    expect(listFold(LIST, [coordinator('other', ['not-in-list'])], () => false)).toBeNull();
    // Let go of, or ended: not held.
    const released = coordinator('release', ['bump-sdk']);
    released.managed[0]!.released_at = T(9);
    expect(listFold(LIST, [released], () => false)).toBeNull();
    expect(listFold(LIST, [coordinator('release', ['bump-sdk'], { ended_at: T(9) })], () => false)).toBeNull();
  });

  test('folded: one row in the most urgent group of its threads; a thread waiting on the answer stays in its group too', () => {
    const fold = listFold(LIST, [RELEASE], () => false)!;
    // The row sits where its newest thread there was, and the waiting thread is still drawn, under it.
    expect(drawn(fold.items.get('waiting'))).toEqual(['[release]', 'bump-sdk', 'ledger-close', 'glossary']);
    expect(drawn(fold.items.get('new'))).toEqual(['cache-cold']);
    expect(drawn(fold.items.get('quiet'))).toEqual(['old']);
    const group = fold.items.get('waiting')![0]!.group!;
    expect(group.rows.map((r) => r.thread_id)).toEqual(['bump-sdk', 'notes-2.4', 'rate-limit', 'flags-docs', 'changelog', 'flaky-upload']);
    expect(group.needs).toBe(1);
    // The threads the list draws for each group (what picks, Mark all as read and the band menus act on).
    expect(fold.sections.find((s) => s.id === 'new')!.threads.map((r) => r.thread_id)).toEqual(['cache-cold']);
    expect(fold.sections.find((s) => s.id === 'waiting')!.threads.map((r) => r.thread_id)).toEqual(['bump-sdk', 'ledger-close', 'glossary']);
  });

  test('unfolded: every thread once, under the row, none left in its old group; the counts do not move', () => {
    const folded = listFold(LIST, [RELEASE], () => false)!;
    const open = listFold(LIST, [RELEASE], () => true)!;
    expect(drawn(open.items.get('waiting'))).toEqual(['[release]', 'bump-sdk', 'notes-2.4', 'rate-limit', 'flags-docs', 'changelog', 'flaky-upload', 'ledger-close', 'glossary']);
    expect(drawn(open.items.get('new'))).toEqual(['cache-cold']);
    expect(drawn(open.items.get('quiet'))).toEqual(['old']);
    const all = open.sections.flatMap((s) => s.threads.map((r) => r.thread_id));
    expect(new Set(all).size).toBe(all.length);
    for (const id of ['waiting', 'new', 'quiet'] as const) expect(open.counts.get(id)).toBe(folded.counts.get(id));
    // Waiting: its three threads and the row; New: the one of its own; Quiet: the one of its own.
    expect(folded.counts.get('waiting')).toBe(4);
    expect(folded.counts.get('new')).toBe(1);
    expect(folded.counts.get('quiet')).toBe(1);
  });

  test('no thread waiting: the row sits in the first group that has one of its threads, and that group shows with no thread of its own', () => {
    const fold = listFold(LIST, [coordinator('docs', ['flags-docs', 'changelog'])], () => false)!;
    expect(drawn(fold.items.get('new'))).toEqual(['notes-2.4', 'rate-limit', '[docs]', 'cache-cold']);
    expect(drawn(fold.items.get('quiet'))).toEqual(['flaky-upload', 'old']);
    const only = listFold(sections({ quiet: [row('a', 2, 'quiet'), row('b', 1, 'quiet')] }), [coordinator('docs', ['a', 'b'])], () => false)!;
    expect(drawn(only.items.get('quiet'))).toEqual(['[docs]']);
    expect(only.sections.find((s) => s.id === 'quiet')!.threads).toEqual([]);
    expect(only.counts.get('quiet')).toBe(1);
  });

  test('two coordinators: a row each; Priority and Snoozed, the chat itself and other groups are drawn as they are', () => {
    const list = sections({ ...Object.fromEntries(LIST.map((s) => [s.id, s.threads])), priority: [row('notes-2.4', 41, 'new')], snoozed: [row('rate-limit', 30, 'new')] });
    const docs = coordinator('docs', ['glossary', 'old', 'docs-chat']);
    const fold = listFold(list, [RELEASE, docs], () => false)!;
    expect(drawn(fold.items.get('waiting'))).toEqual(['[release]', 'bump-sdk', 'ledger-close', '[docs]', 'glossary']);
    expect(fold.items.has('priority')).toBe(false);
    expect(fold.items.has('snoozed')).toBe(false);
    expect(fold.sections.find((s) => s.id === 'priority')).toBe(list.find((s) => s.id === 'priority'));
    expect(fold.sections.find((s) => s.id === 'stopped')).toBe(list.find((s) => s.id === 'stopped'));
  });
});
