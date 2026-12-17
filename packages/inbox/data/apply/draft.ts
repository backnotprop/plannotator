import type { QueryClient } from '@tanstack/react-query';
import { inboxHasUnsent, inboxRowArchived, type InboxListRow, type InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import type { ListModel } from '../../api';
import type { DraftsModel } from '../queries/drafts';
import { inboxKeys } from '../keys';

// A draft doesn't advance the message cursor. Replay edits heard during a read over its
// answer, including a deletion. Keep only the last edit per thread until that read ends.
const reading = new WeakMap<QueryClient, Set<Map<string, InboxReplyDraftRow>>>();

export async function throughDraftChanges<T>(client: QueryClient, read: () => Promise<T>, apply: (held: T, row: InboxReplyDraftRow) => T): Promise<T> {
  const reads = reading.get(client) ?? new Set<Map<string, InboxReplyDraftRow>>();
  reading.set(client, reads);
  const changes = new Map<string, InboxReplyDraftRow>();
  reads.add(changes);
  try {
    let next: T = await read();
    for (const row of changes.values()) next = apply(next, row);
    return next;
  } finally {
    reads.delete(changes);
  }
}

export function applyDraftReply(held: DraftsModel, row: InboxReplyDraftRow): DraftsModel {
  const replies = (held.replies ?? []).filter((r) => r.thread_id !== row.thread_id);
  if (inboxHasUnsent(row.unsent) && !inboxRowArchived(row)) {
    const at = (r: InboxReplyDraftRow) => r.unsent?.reply_at ?? r.last_at;
    const index = replies.findIndex((r) => (at(row).localeCompare(at(r)) || r.thread_id.localeCompare(row.thread_id)) > 0);
    replies.splice(index < 0 ? replies.length : index, 0, row);
  }
  return { ...held, replies };
}

export function takeDraftRow(client: QueryClient, row: InboxReplyDraftRow): void {
  for (const changes of reading.get(client) ?? []) changes.set(row.thread_id, row);
  client.setQueryData<DraftsModel>(inboxKeys.drafts(), (held) => applyDraftReply(held ?? { serverSession: '', drafts: [] }, row));
}

// Keep window-only decorations and the immutable list-version base. Only a change of
// section needs an insertion, in the same newest-first order as inboxListSections.
export function applyDraftList(list: ListModel, row: InboxReplyDraftRow): ListModel {
  let changed = false;
  const patch = (rows: InboxListRow[]) => {
    const i = rows.findIndex((r) => r.thread_id === row.thread_id && (!row.machine || !r.machine || r.machine === row.machine));
    if (i < 0) return rows;
    const old = rows[i]!;
    const copy = rows.slice();
    const acted = row.acted_at && (!old.acted_at || row.acted_at > old.acted_at) ? row.acted_at : old.acted_at;
    copy[i] = { ...old, unsent: row.unsent, section: row.section, unread: row.unread, session_ended: row.session_ended, acted_at: acted };
    sources.set(copy[i]!, beforeDrafts(old));
    changed = true;
    return copy;
  };
  let move: InboxListRow | undefined;
  const sections = list.sections.map((section) => {
    const threads = patch(section.threads);
    if (threads === section.threads) return section;
    if (row.section !== section.id && list.sections.some((s) => s.id === row.section)) {
      move = threads.splice(threads.findIndex((r) => r.thread_id === row.thread_id), 1)[0];
    }
    return { ...section, threads };
  });
  if (move) {
    const target = sections.findIndex((s) => s.id === row.section);
    const section = sections[target]!;
    const threads = section.threads.slice();
    const placed = move;
    const index = threads.findIndex((r) => (placed.last_at.localeCompare(r.last_at) || r.thread_id.localeCompare(placed.thread_id)) > 0);
    threads.splice(index < 0 ? threads.length : index, 0, placed);
    sections[target] = { ...section, threads };
  }
  const next = { ...list, sections };
  if (list.pins) next.pins = patch(list.pins);
  if (list.snoozed) next.snoozed = patch(list.snoozed);
  if (list.coordinator_rows) next.coordinator_rows = patch(list.coordinator_rows);
  if (changed) sources.set(next, beforeDrafts(list));
  return changed ? next : list;
}

// A list and row copied solely to paint a draft still describe the same agents,
// messages and pane controls. A normal read or record starts a new identity.
const sources = new WeakMap<object, object>();
export function beforeDrafts<T extends object>(value: T): T {
  return (sources.get(value) as T | undefined) ?? value;
}
