/**
 * Who gets a reply in a swarm thread (the owner, 2026-11-28: "just multi-select either select one or multiple agents or
 * select all"). The reply box's list (ui's inbox-thread/reply/recipients/ReplyRecipient.tsx on a computer,
 * components/PhoneReplyRecipient.tsx on a phone, both through ui's `RecipientPicks`, useThreadSwarm.tsx `useSwarmReply`)
 * keeps its rows, and in a swarm thread a tap on a row ticks or unticks that agent and the list stays open; "Select
 * all" at its top ticks every agent that can be ticked, and pressed while they all are, goes back to the one agent the
 * reply goes to by itself (Thread's followed session, `lead`). The reply goes to exactly the ones ticked: the first
 * answers its own message and the rest ride as tags, as main's multi-recipient reply does (Thread's Send, unchanged).
 *
 * Today's rules stay: at least one stays ticked (`toggleRecipient` does nothing for the last), the first is one that can
 * take the reply alone. Only a row that can be ticked is a checkbox (`ticks`): a start row, an ended agent and one on an
 * older Plannotator keep main's row, its own words and its tap (that agent alone, and the list closes), so a tap there
 * never unticks the others in a list that stays open. Swarm off, or a thread that is not a swarm: the list is main's.
 */
import { aimable, canAddRecipient, type RecipientRow } from '../replyRecipients';

/** What a swarm thread's list adds to the reply's control. */
export interface SwarmReplyPicks {
  /** The Select all row: whether every agent it ticks is ticked. Null: no such row (fewer than two to tick). */
  all: boolean | null;
  onAll: () => void;
  /** Whether a row is a checkbox: not a start row, not ended, not on an older Plannotator. Otherwise main's row. */
  ticks: (row: RecipientRow) => boolean;
  /** A tap on a row that `ticks`: tick or untick it. */
  onRow: (row: RecipientRow) => void;
  /** Whether a tap on a row that `ticks` does anything (ticked, room for one more, or it replaces a chosen start row). */
  can: (row: RecipientRow) => boolean;
}

const tickable = (row: RecipientRow) => !row.start && row.state !== 'ended' && row.state !== 'old';

/** The agents Select all ticks: every row that can be ticked (not a start row, not ended, not on an older Plannotator). */
export const swarmAllIds = (rows: readonly RecipientRow[]): string[] => rows.filter(tickable).map((row) => row.session);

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
  // A start row takes the reply alone: a tap on an agent that can take it alone makes that agent the one, as on main.
  const startChosen = rows.some((r) => r.start && chosen.includes(r.session));
  const replaces = (row: RecipientRow) => startChosen && tickable(row) && row.alone !== false && !chosen.includes(row.session);
  const change = (next: readonly string[]) => {
    if (next.join('\n') !== chosen.join('\n')) input.onChange(next);
  };
  return {
    all: all.length > 1 ? allOn : null,
    onAll: () => {
      if (allOn) {
        // Back to the one agent: the default when it can be ticked and take the reply alone, else the first that can.
        const back = input.lead !== null && all.includes(input.lead) && input.alone(input.lead) ? input.lead : all.find(input.alone);
        if (back !== undefined) change([back]);
        return;
      }
      // Exactly the agents that can be ticked: an ended default (or one on an older Plannotator) is not kept.
      const kept = chosen.filter((id) => all.includes(id));
      const next = [...kept, ...all.filter((id) => !kept.includes(id))].slice(0, max);
      change(aimable(next, input.alone) ?? next);
    },
    ticks: tickable,
    onRow: (row) => {
      if (replaces(row)) change([row.session]);
      else if (tickable(row) && (chosen.includes(row.session) || addable(row))) change(input.toggle(row));
    },
    can: (row) => chosen.includes(row.session) || addable(row) || replaces(row),
  };
}
