/**
 * What a thread linked to a coordinator's goal came to, for the goals to check (shared coordinator-goal-flags.ts): from
 * its place in the coordinator's record and its list row, this computer's or a linked one's. Bun only (the Inbox).
 */
import type { InboxListRow, InboxThreadPullWire } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { byVersion, type GoalThreadFact } from "@plannotator/shared/inbox/coordinator-goal-flags";
import { goalReleases } from "./inbox-pull-release";

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/** A row's merged PRs by their key ("backnotprop/plannotator#5531"). */
function mergedKeys(row: InboxListRow | null): string[] {
  const items = row?.pulls?.items ?? (row?.pulls ? [row.pulls.headline] : []);
  return items.filter((p) => p.state === "merged").map((p) => p.key);
}

/**
 * One thread. `entry`: the coordinator's newest entry for it (none: it never held it); `row`: its list row (none: not
 * known here); `merged`: it reads merged with no step left and nothing waiting (`close`'s own reading); `release`: the
 * stable release a merged PR went out in: null while it is in none yet, undefined where releases are not known (another
 * repository). Null when nothing here says how it stands: such a thread never makes a goal look settled.
 */
export function goalThreadFact(id: string, entry: InboxCoordinatorThread | null, row: InboxListRow | null, merged: boolean, release: (pr: string) => string | null | undefined = () => undefined): GoalThreadFact | null {
  const keys = mergedKeys(row);
  const prs = keys.map((key) => key.match(/[#!]\d+$/)?.[0] ?? key);
  const releases = keys.map(release);
  // One PR whose releases are not known, or none known: whether it shipped is not known, and the merge stands alone.
  const shipped = !keys.length || releases.some((r) => r === undefined) ? undefined : releases.every(Boolean) ? (releases as string[]).sort(byVersion).at(-1)! : null;
  const over = (end: GoalThreadFact["end"]): GoalThreadFact => ({ id, end, prs, moved: null, ...(end === "merged" && shipped !== undefined ? { shipped } : {}) });
  if (entry?.done_at && !entry.released_at) return over("done");
  if (merged) return over("merged");
  // Let go, or archived: over. Merged before it was let go still counts as landed.
  if (entry?.released_at || row?.resolved_at) return over(keys.length ? "merged" : "let_go");
  if (!row) return null;
  const moved = Math.max(...[row.created_at, row.last_agent_at, row.sent?.checked_at, row.steps_progress?.at, ...(row.pulls?.items ?? []).flatMap((p) => [p.added_at, p.checks_at])].map(ms).filter((t): t is number => t !== null));
  return { id, end: null, prs, moved: Number.isFinite(moved) ? moved : null };
}

/** How long a PR not known to be in a stable release waits before its checkout is read again. */
export const GOAL_RELEASE_RECHECK_MS = 30 * 60_000;

/**
 * The stable release a merged Plannotator PR went out in, read from the checkout as the Goals list reads it
 * (inbox-pull-release.ts), never guessed. Answers at once from what it knows; a PR it does not know yet is read in the
 * background, so a later look has it. Another repository: undefined, its releases not known.
 */
export function createGoalReleases(read: (root: string, pulls: InboxThreadPullWire[]) => Promise<void> = goalReleases, now: () => number = Date.now) {
  const known = new Map<string, { release: string | null; at: number }>();
  const busy = new Set<string>();
  return (root: string, pr: string): string | null | undefined => {
    const m = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(pr);
    if (!m || m[1]!.toLowerCase() !== "backnotprop/plannotator") return undefined;
    const id = `${root}\n${pr}`;
    const was = known.get(id);
    if (was?.release) return was.release;
    if (!busy.has(id) && (!was || now() - was.at >= GOAL_RELEASE_RECHECK_MS)) {
      busy.add(id);
      const wire = { state: "merged", host: "github.com", repo: m[1]!, number: Number(m[2]) } as InboxThreadPullWire;
      void read(root, [wire])
        .catch(() => undefined)
        .then(() => {
          // "next": merged, in no release yet.
          known.set(id, { release: wire.release && wire.release !== "next" ? wire.release : null, at: now() });
          busy.delete(id);
        });
    }
    return null;
  };
}
