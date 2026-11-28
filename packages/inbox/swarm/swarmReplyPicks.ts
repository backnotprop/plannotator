/**
 * Who gets a reply in a swarm thread (the owner, 2026-11-28: "just multi-select either select one or multiple agents or
 * select all"). The reply box's list (components/ReplyRecipient.tsx on a computer, PhoneReplyRecipient.tsx on a phone)
 * keeps its rows, and in a swarm thread a tap on a row ticks or unticks that agent and the list stays open; "Select
 * all" at its top ticks every agent that can be ticked, and pressed while they all are, goes back to the one agent the
 * reply goes to by itself (Thread's followed session, `lead`). The reply goes to exactly the ones ticked: the first
 * answers its own message and the rest ride as tags, as main's multi-recipient reply does (Thread's Send, unchanged).
 *
 * Today's rules stay: at least one stays ticked (`toggleRecipient` does nothing for the last), the first is one that can
 * take the reply alone, an ended agent or one on an older Plannotator is never a second one (so a tap on an ended row
 * that wrote here makes it the one, as a tap on its name does outside a swarm), a start row takes the reply alone and
 * closes the list. Swarm off, or a thread that is not a swarm: none of this, the list is main's.
 */
import { aimable, canAddRecipient, type RecipientRow } from '../replyRecipients';

/** What a swarm thread's list adds to the reply's control. */
export interface SwarmReplyPicks {
  /** The Select all row: whether every agent it ticks is ticked. Null: no such row (fewer than two to tick). */
  all: boolean | null;
  onAll: () => void;
  /** A tap on an agent's row (never a start row): tick or untick it. */
  onRow: (row: RecipientRow) => void;
  /** Whether a tap on a row does anything (a row that can be neither ticked nor take the reply alone is off). */
  can: (row: RecipientRow) => boolean;
}

/** The agents Select all ticks: every row but a start row, an ended one and one on an older Plannotator. */
export const swarmAllIds = (rows: readonly RecipientRow[]): string[] =>
  rows.filter((row) => !row.start && row.state !== 'ended' && row.state !== 'old').map((row) => row.session);

export function swarmReplyPicks(input: {
  rows: readonly RecipientRow[];
  /** Who gets the reply now (ids, the first first). */
  chosen: readonly string[];
  /** The most one reply goes to. */
  max: number;
  /** Whether a session can take the reply alone. */
  alone: (session: string) => boolean;
  /** Who gets it once `row` is ticked in or out (Thread's own, which counts the agents typed with `@`). */
  toggle: (row: RecipientRow) => readonly string[];
  /** The one agent the reply goes to when nobody picked (Thread's followed session). */
  lead: string | null;
  onChange: (to: readonly string[]) => void;
}): SwarmReplyPicks {
  const { rows, chosen, max } = input;
  const all = swarmAllIds(rows);
  const allOn = all.length > 0 && all.every((id) => chosen.includes(id));
  const addable = (row: RecipientRow) => canAddRecipient(row, chosen, rows, max);
  const change = (next: readonly string[]) => {
    if (next.join('\n') !== chosen.join('\n')) input.onChange(next);
  };
  return {
    all: all.length > 1 ? allOn : null,
    onAll: () => {
      if (allOn) {
        const back = input.lead !== null && rows.some((row) => row.session === input.lead && !row.start && row.alone !== false) ? input.lead : chosen[0];
        if (back !== undefined) change([back]);
        return;
      }
      const kept = chosen.filter((id) => rows.some((row) => row.session === id && !row.start));
      const next = [...kept, ...all.filter((id) => !kept.includes(id))].slice(0, max);
      change(aimable(next, input.alone) ?? next);
    },
    onRow: (row) => {
      if (row.start) return;
      if (chosen.includes(row.session) || addable(row)) return change(input.toggle(row));
      if (row.alone !== false) change([row.session]);
    },
    can: (row) => chosen.includes(row.session) || addable(row) || row.alone !== false,
  };
}
