/**
 * What a thread linked to a coordinator's goal came to, for the goals to check (shared coordinator-goal-flags.ts): from
 * its place in the coordinator's record and its list row, this computer's or a linked one's. Bun only (the Inbox).
 */
import type { InboxListRow } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import type { GoalThreadFact } from "@plannotator/shared/inbox/coordinator-goal-flags";

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/** A row's merged PRs as their number ("#5531", "!45"). */
function mergedPrs(row: InboxListRow | null): string[] {
  const items = row?.pulls?.items ?? (row?.pulls ? [row.pulls.headline] : []);
  return items.filter((p) => p.state === "merged").map((p) => p.key.match(/[#!]\d+$/)?.[0] ?? p.key);
}

/**
 * One thread. `entry`: the coordinator's newest entry for it (none: it never held it); `row`: its list row (none: not
 * known here); `merged`: it reads merged with no step left and nothing waiting (`close`'s own reading). Null when
 * nothing here says how it stands: such a thread never makes a goal look settled.
 */
export function goalThreadFact(id: string, entry: InboxCoordinatorThread | null, row: InboxListRow | null, merged: boolean): GoalThreadFact | null {
  const prs = mergedPrs(row);
  if (entry?.done_at && !entry.released_at) return { id, end: "done", prs, moved: null };
  if (merged) return { id, end: "merged", prs, moved: null };
  // Let go, or archived: over. Merged before it was let go still counts as landed.
  if (entry?.released_at || row?.resolved_at) return { id, end: prs.length ? "merged" : "let_go", prs, moved: null };
  if (!row) return null;
  const moved = Math.max(...[row.created_at, row.last_agent_at, row.sent?.checked_at, row.steps_progress?.at, ...(row.pulls?.items ?? []).flatMap((p) => [p.added_at, p.checks_at])].map(ms).filter((t): t is number => t !== null));
  return { id, end: null, prs, moved: Number.isFinite(moved) ? moved : null };
}
