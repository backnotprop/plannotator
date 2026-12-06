/**
 * One folded row per coordinator in the Inbox list (docs/agent-guides/inbox-coordinator.md, "The list's folded rows";
 * the owner's pick, option B: "The seven threads become one row that says what's inside and unfolds in place. Nothing
 * is hidden."). Pure: what the list draws in each of its groups, given the groups and the coordinators the window read.
 *
 * - A thread a coordinator holds (not let go of) leaves its group and sits under that coordinator's one row.
 * - The row sits in the first group, in the list's order, that has one of its threads (so with a thread waiting on the
 *   person it is in Stopped on you, Holding up work or Waiting on you, beside that thread), where its newest thread there
 *   would be.
 * - Folded (the default), a thread that waits on the person's answer (its group is one that waits on them:
 *   `inboxSectionWaitsOnPerson`) stays in its own group as an ordinary row too, so it is never only inside the fold;
 *   the row's count includes it. Unfolded, every thread of it is under the row, in the list's order, each drawn once.
 * - A group's count is the threads it draws on their own while the rows are folded, one for each coordinator row in it:
 *   the same folded or unfolded.
 * - Starred (Priority) and Snoozed are the person's own picks: drawn as they are, never folded.
 */
import { inboxRowArchived, inboxSectionWaitsOnPerson, type InboxListGroupId, type InboxListRow, type InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

/** The groups that are drawn as they are. */
const KEPT: ReadonlySet<InboxListGroupId> = new Set<InboxListGroupId>(['priority', 'snoozed', 'archived']);

export interface FoldGroup {
  coordinator: InboxCoordinator;
  /** Its threads in the list, in the list's order (each once). */
  rows: InboxListRow[];
  /** How many of them wait on the person's answer. */
  needs: number;
  open: boolean;
}

/** One thing a group draws: a thread's row, or a coordinator's row. */
export type FoldItem = { row: InboxListRow; group?: undefined } | { group: FoldGroup; row?: undefined };

export interface ListFold {
  /** The groups, each with the threads it draws (a thread under an unfolded coordinator row in the group that holds that row). */
  sections: readonly InboxListSection[];
  /**
   * The groups, each with only its own threads it draws: what a band's own actions take (Mark all as read, Archive all,
   * Re-ask all, its box), never a thread of another group drawn under an unfolded coordinator row in it.
   */
  bands: readonly InboxListSection[];
  /** The group each folded thread is the list's own in (its actions read it, as where the list would draw it). */
  own: ReadonlyMap<string, InboxListGroupId>;
  /** What each group that changed draws, in order. A group not here draws its threads as before. */
  items: ReadonlyMap<InboxListGroupId, readonly FoldItem[]>;
  /** Each changed group's count (above). */
  counts: ReadonlyMap<InboxListGroupId, number>;
}

/** A thread that waits on the person's answer: never only inside a folded row. */
export const waitsOnAnswer = (row: Pick<InboxListRow, 'section'>): boolean => inboxSectionWaitsOnPerson(row.section);

/** Each thread a live coordinator holds (an entry not let go of), and which. */
export function heldThreads(coordinators: readonly InboxCoordinator[]): Map<string, InboxCoordinator> {
  const held = new Map<string, InboxCoordinator>();
  for (const coordinator of coordinators) {
    if (coordinator.ended_at) continue;
    for (const entry of coordinator.managed) if (!entry.released_at && entry.thread_id !== coordinator.thread_id) held.set(entry.thread_id, coordinator);
  }
  return held;
}

/** The list with each coordinator's threads folded into its row; null when no coordinator holds a thread the list shows. */
export function listFold(sections: readonly InboxListSection[], coordinators: readonly InboxCoordinator[], isOpen: (coordinator: InboxCoordinator) => boolean): ListFold | null {
  const held = heldThreads(coordinators);
  if (held.size === 0) return null;
  const groups = new Map<string, FoldGroup & { host: InboxListGroupId; anchor: string; ids: Set<string> }>();
  const own = new Map<string, InboxListGroupId>();
  for (const section of sections) {
    if (KEPT.has(section.id)) continue;
    for (const row of section.threads) {
      const coordinator = held.get(row.thread_id);
      if (!coordinator) continue;
      let group = groups.get(coordinator.id);
      if (!group) groups.set(coordinator.id, (group = { coordinator, rows: [], needs: 0, open: isOpen(coordinator), host: section.id, anchor: row.thread_id, ids: new Set() }));
      if (group.ids.has(row.thread_id)) continue;
      group.ids.add(row.thread_id);
      own.set(row.thread_id, section.id);
      group.rows.push(row);
      if (waitsOnAnswer(row)) group.needs += 1;
    }
  }
  if (groups.size === 0) return null;
  const items = new Map<InboxListGroupId, FoldItem[]>();
  const counts = new Map<InboxListGroupId, number>();
  const bands: InboxListSection[] = [];
  const out = sections.map((section) => {
    if (KEPT.has(section.id) || !section.threads.some((row) => held.has(row.thread_id))) return bands.push(section), section;
    const drawn: FoldItem[] = [];
    const threads: InboxListRow[] = [];
    let count = 0;
    for (const row of section.threads) {
      const coordinator = held.get(row.thread_id);
      const group = coordinator ? groups.get(coordinator.id) : undefined;
      if (group && group.host === section.id && group.anchor === row.thread_id) {
        drawn.push({ group });
        count += 1;
        if (group.open) for (const under of group.rows) drawn.push({ row: under }), threads.push(under);
      }
      if (!group || waitsOnAnswer(row)) count += inboxRowArchived(row) ? 0 : 1;
      if (group && (group.open || !waitsOnAnswer(row))) continue;
      drawn.push({ row });
      threads.push(row);
    }
    items.set(section.id, drawn);
    counts.set(section.id, count);
    bands.push({ ...section, threads: threads.filter((row) => !own.has(row.thread_id) || own.get(row.thread_id) === section.id) });
    return { ...section, threads };
  });
  return { sections: out, bands, own, items, counts };
}
