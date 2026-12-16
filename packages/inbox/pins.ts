/**
 * Threads pinned to the sidebar (approval "inbox-pinned-threads",
 * .product/approved/inbox-pinned-threads/, variant Count): what a pinned row
 * shows, its name, the order a move makes, and the Unpin toast. Pure.
 *
 * A pin is window furniture: it changes nothing about the thread (its
 * section, routing, questions, delivery, counts or notifications), and agents
 * never see it. No limit on pins; an archived thread stays pinned.
 */

import { INBOX_SECTIONS, inboxHasUnsent, inboxRowArchived, type InboxListRow, type InboxSectionId } from '@plannotator/core/inbox-types';
import { waitCount } from './format';
import { threadChipName } from './threadChip';

/** What a pinned row's state signal is (Count): a pill, a count, a dot, or nothing. */
export type PinnedStateKind = 'stop' | 'hold' | 'wait' | 'new' | 'sent' | 'quiet' | 'archived';

export interface PinnedState {
  kind: PinnedStateKind;
  /** The state in words, for the row's accessible name. */
  words: string;
  /** Holds N (hold) or the open questions (wait). */
  n: number;
  /** Nothing waits on the person: the row steps back, like a quiet project. */
  calm: boolean;
}

export function pinnedState(row: InboxListRow): PinnedState {
  if (inboxRowArchived(row)) return { kind: 'archived', words: 'Archived', n: 0, calm: true };
  switch (row.section) {
    case 'stopped':
      return { kind: 'stop', words: 'Stopped', n: 0, calm: false };
    case 'holding': {
      const n = row.questions.holds_up.length;
      return { kind: 'hold', words: `Holds up ${n}`, n, calm: false };
    }
    case 'waiting': {
      // The list row's own words for its count ("1 question, 1 action item"), so the two never disagree.
      const n = row.questions.open;
      return { kind: 'wait', words: waitCount(n, row.questions.actions ?? 0), n, calm: false };
    }
    case 'new':
      // Agent news the person has not looked at gets the dot; a row in New only for their own draft does not. One there
      // only for a guided review not answered (`guide_unanswered`) reads as it did in Quiet.
      if (row.unseen > 0) return { kind: 'new', words: 'New', n: 0, calm: false };
      return row.guide_unanswered === true && !inboxHasUnsent(row.unsent) && !row.answered_not_sent ? quietState(row) : { kind: 'quiet', words: 'Draft', n: 0, calm: true };
    case 'tagged':
      // Only a Spaces server places it: the dot while the tag is news, else the group's name; never calm, it waits on the person.
      return row.unseen > 0 ? { kind: 'new', words: 'New', n: 0, calm: false } : { kind: 'quiet', words: sectionLabel('tagged'), n: 0, calm: false };
    case 'sent':
      return { kind: 'sent', words: 'Sent', n: 0, calm: true };
    case 'quiet':
      return quietState(row);
    default: {
      // A section this code does not know is a type error; at run time it reads as Quiet.
      const unknown: never = row.section;
      void unknown;
      return quietState(row);
    }
  }
}

// Marked read or not, a Quiet star says "Quiet" in its tooltip and name: no "Read" (the owner, 2026-12-16).
const quietState = (_row: InboxListRow): PinnedState => ({ kind: 'quiet', words: 'Quiet', n: 0, calm: true });
const sectionLabel = (id: InboxSectionId): string => INBOX_SECTIONS.find((section) => section.id === id)?.label ?? id;

/**
 * What a pinned row calls its thread: the thread's name when it has one (by the
 * list's own rule, `threadChipName`: not when the subject already starts with
 * it), else the subject.
 */
export function pinnedLabel(row: InboxListRow): string {
  const subject = row.subject ?? '(no subject)';
  return (row.thread_name?.trim() ? threadChipName(row.thread_name, subject) : null) ?? subject;
}

/**
 * A pinned row's name: "label, project, state" ("Board names, plannotator, 3 questions"),
 * or "label, subject, project, state" when the label is the thread's name and
 * the subject says something else. `project`: the sidebar's name for it
 * (shortProjectNames); absent, the server's.
 */
export function pinnedRowName(row: InboxListRow, project: string = row.project.name): string {
  const label = pinnedLabel(row);
  const subject = row.subject ?? '(no subject)';
  return `${label}, ${label === subject ? '' : `${subject}, `}${project}, ${pinnedState(row).words}`;
}

/** The pins' order after moving one up (-1) or down (+1); unchanged at an end or for a thread not pinned. */
export function movePin(order: readonly string[], threadId: string, by: -1 | 1): string[] {
  const next = [...order];
  const at = next.indexOf(threadId);
  const to = at + by;
  if (at < 0 || to < 0 || to >= next.length) return next;
  next[at] = next[to]!;
  next[to] = threadId;
  return next;
}

/**
 * The stars one machine keeps, in its order: those of the machine `row` is on. The merged list carries every linked
 * machine's after this one's (approval "inbox-linked-marks"), and each machine orders and restores only its own.
 */
export function sameMachinePins(pins: readonly InboxListRow[], row: Pick<InboxListRow, 'machine'>): InboxListRow[] {
  return pins.filter((pin) => (pin.machine ?? null) === (row.machine ?? null));
}

/** Whether the star at `index` is first or last of its machine's: a move stops there. */
export function pinEnds(pins: readonly InboxListRow[], index: number): { first: boolean; last: boolean } {
  const machine = pins[index]?.machine ?? null;
  return { first: index === 0 || (pins[index - 1]!.machine ?? null) !== machine, last: index === pins.length - 1 || (pins[index + 1]!.machine ?? null) !== machine };
}

/** Where an unpinned thread still is, for the toast: "Still in Waiting on you", "Still in Archived". */
export function unpinnedWhere(row: InboxListRow | null | undefined): string {
  if (!row) return 'Still in the Inbox';
  if (inboxRowArchived(row)) return 'Still in Archived';
  const label = INBOX_SECTIONS.find((section) => section.id === row.section)?.label;
  return label ? `Still in ${label}` : 'Still in the Inbox';
}
