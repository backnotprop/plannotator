/**
 * What a list row carries for Grid (approval "inbox-agent-grid"), on this Inbox's own rows: `grid_seen`, the person's
 * last look at the thread's line (inbox-grid-seen.ts), `grid_hidden`, the person took it off Grid
 * (inbox-grid-hidden.ts), `steps_progress`, its checklist as Grid reads it (only while the Checklist switch is on:
 * `lists` null otherwise), and `grid_nudge`, where a nudge goes and the last one sent (inbox-grid-nudge.ts; round 4).
 * A linked machine's rows carry their own, from there, so Grid draws a linked computer's work as this one's. One pass
 * over the stored lists per list read. `grid_nudge` is on every list read, Grid on or off (the Inbox list's picks nudge
 * too): a read that does not ask for Grid gets this decorator with no looks, lists or hides.
 */
import { inboxStepsProgress, type InboxGridNudgeRow, type InboxListRow, type InboxSteps } from "@plannotator/core/inbox-types";
import type { InboxGridSeenStore } from "./inbox-grid-seen";
import type { InboxGridHiddenStore } from "./inbox-grid-hidden";

/**
 * A row as a list read that did not ask for Grid gets it (`grid=1` absent): without Grid's fields, as before Grid. A
 * linked machine's row read while Grid is on here carries them; another read here must not. `grid_nudge` stays: the
 * list's Nudge needs it whether or not Grid is on.
 */
export function gridRowStripped<R extends InboxListRow>(row: R): R {
  const items = row.pulls?.items !== undefined;
  if (!items && !("grid_seen" in row) && !("grid_hidden" in row) && !("steps_progress" in row)) return row;
  const { grid_seen: _seen, grid_hidden: _hidden, steps_progress: _steps, ...rest } = row;
  if (!items) return rest as R;
  const { items: _items, ...pulls } = row.pulls!;
  return { ...rest, pulls } as R;
}

export function gridRowDecorator(
  seen: Pick<InboxGridSeenStore, "get">,
  lists: readonly InboxSteps[] | null,
  hidden: Pick<InboxGridHiddenStore, "hidden"> = { hidden: () => false },
  nudgeOf: (row: InboxListRow) => InboxGridNudgeRow | undefined = () => undefined,
): (row: InboxListRow) => InboxListRow {
  // The thread's latest list that holds steps (a thread may have one per agent session).
  const latest = new Map<string, InboxSteps>();
  for (const list of lists ?? []) {
    if (list.steps.length === 0) continue;
    const was = latest.get(list.thread_id);
    if (!was || list.updated_at > was.updated_at) latest.set(list.thread_id, list);
  }
  return (row) => {
    const look = seen.get(row.thread_id);
    const list = latest.get(row.thread_id);
    const hid = hidden.hidden(row.thread_id);
    const nudge = nudgeOf(row);
    if (!look && !list && !hid && !nudge) return row;
    const out: InboxListRow = { ...row };
    if (look) out.grid_seen = { through: look.through, at: look.at };
    if (hid) out.grid_hidden = true;
    if (list) {
      const progress = inboxStepsProgress(list.steps);
      const at = list.steps.reduce((last, step) => (step.at > last ? step.at : last), list.steps[0]!.at);
      out.steps_progress = { done: progress.done, total: progress.total, doing: progress.doing, at };
    }
    if (nudge) out.grid_nudge = nudge;
    return out;
  };
}
