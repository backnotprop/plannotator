/**
 * What a thread linked to a coordinator's goal came to, for the goals to check (shared coordinator-goal-flags.ts): from
 * its place in the coordinator's record and its list row, this computer's or a linked one's. Bun only (the Inbox).
 */
import type { InboxListRow, InboxQuestion, InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { byVersion, type GoalQuestionFact, type GoalThreadFact } from "@plannotator/shared/inbox/coordinator-goal-flags";
import { answeredAt, waiting } from "@plannotator/shared/inbox/coordinator-view";
import { questionParts } from "@plannotator/shared/inbox/coordinator-pass-up";
import { goalReleaseOf } from "./inbox-pull-release";

/** A merged PR's release: the stable release it went out in; merged in none yet (since: when it merged, null while read); undefined: not known. */
export type GoalRelease = string | { since: number | null } | undefined;
/** What the checkout said: its release, or when it merged while in none yet; null: it cannot say. */
export type GoalReleaseRead = { release: string } | { since: number } | null;

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/** A row's merged PRs by their key ("backnotprop/plannotator#5531"). */
function mergedKeys(row: InboxListRow | null): string[] {
  const items = row?.pulls?.items ?? (row?.pulls ? [row.pulls.headline] : []);
  return items.filter((p) => p.state === "merged").map((p) => p.key);
}

/** How a question or an action item of `thread` stands: open for the person, or when that ended. */
function questionFact(thread: InboxThread, q: InboxQuestion): GoalQuestionFact {
  if (waiting(q)) return { open: true };
  const at =
    q.state === "superseded" ? thread.messages.find((m) => m.id === q.superseded_by?.message_id)?.created_at
    : q.state === "closed" ? (q.set_aside_at ?? q.action_result?.at ?? q.stand_in?.settled?.at ?? thread.resolved_at)
    : (answeredAt({ thread }, q) ?? q.action_result?.at);
  return { open: false, ended: ms(at) };
}

/** The question a goal waits on (`<message id>/<key>`), read from its thread; null: not there. */
export function goalQuestionFact(thread: InboxThread | null, message: string, key: string): GoalQuestionFact | null {
  const q = thread?.messages.find((m) => m.id === message)?.questions?.find((one) => one.key === key);
  return thread && q ? questionFact(thread, q) : null;
}

/** How long the state of a question on a linked computer stands before a goal check asks for it again. */
export const GOAL_QUESTION_RECHECK_MS = 10 * 60_000;
/** The most of them remembered; the one read longest ago goes first and is read again when needed. */
const FAR_QUESTIONS_MAX = 500;

/**
 * Questions goals wait on in threads of linked computers that the coordinator neither manages nor follows. `read`: the
 * thread a message is in, read there once. Only a goal check asks, in the background, so a later one has it: not read
 * yet counts as open, a computer that is away keeps the last known state, and one never read is not known.
 */
export function createFarQuestions(read: (coordinator: string, message: string) => Promise<InboxThread | null>, now: () => number = Date.now) {
  const known = new Map<string, { fact: GoalQuestionFact | null; at: number }>();
  const busy = new Map<string, Promise<GoalQuestionFact | null>>();
  const keep = (id: string, fact: GoalQuestionFact | null) => {
    known.delete(id);
    known.set(id, { fact, at: now() });
    if (known.size > FAR_QUESTIONS_MAX) known.delete(known.keys().next().value!);
  };
  /** Read there now; rejects when it cannot be. */
  const look = (coordinator: string, id: string): Promise<GoalQuestionFact | null> => {
    const running = busy.get(id);
    if (running) return running;
    const parts = questionParts(id);
    if (!parts) return Promise.resolve(null);
    const run = read(coordinator, parts.message)
      .then(
        (thread) => {
          const fact = goalQuestionFact(thread, parts.message, parts.key);
          keep(id, fact);
          return fact;
        },
        (error) => {
          keep(id, known.get(id)?.fact ?? null);
          throw error;
        },
      )
      .finally(() => busy.delete(id));
    busy.set(id, run);
    return run;
  };
  const fact = (coordinator: string, id: string): GoalQuestionFact | null => {
    const was = known.get(id);
    if (!was || Math.abs(now() - was.at) >= GOAL_QUESTION_RECHECK_MS) void look(coordinator, id).catch(() => {});
    return was ? was.fact : { open: true };
  };
  return { look, fact };
}

/** What waits for the person in a thread; from its row alone when its messages were not read (a linked computer that is away). */
export function goalThreadAsks(thread: InboxThread | null, row: InboxListRow | null): Pick<GoalThreadFact, "asks" | "answered"> {
  if (!thread) return row?.questions && row.questions.open + row.questions.picked > 0 ? { asks: true } : {};
  const all = thread.messages.flatMap((m) => (m.questions ?? []).map((q) => questionFact(thread, q)));
  const ends = all.flatMap((q) => (!q.open && q.ended !== null ? [q.ended] : []));
  return { ...(all.some((q) => q.open) ? { asks: true as const } : {}), ...(ends.length ? { answered: Math.max(...ends) } : {}) };
}

/**
 * One thread. `entry`: the coordinator's newest entry for it (none: it never held it); `row`: its list row (none: not
 * known here); `merged`: it reads merged with no step left and nothing waiting (`close`'s own reading); `release`: a
 * merged PR's release (`GoalRelease`). Null when nothing here says how it stands: such a thread never makes a goal look
 * settled.
 */
export function goalThreadFact(id: string, entry: InboxCoordinatorThread | null, row: InboxListRow | null, merged: boolean, release: (pr: string) => GoalRelease = () => undefined): GoalThreadFact | null {
  const keys = mergedKeys(row);
  const prs = keys.map((key) => key.match(/[#!]\d+$/)?.[0] ?? key);
  const releases = keys.map(release);
  // One PR whose releases are not known, or none known: whether it shipped is not known, and the merge stands alone.
  const known = keys.length > 0 && releases.every((r) => r !== undefined);
  const out = releases.every((r) => typeof r === "string") ? (releases as string[]).sort(byVersion).at(-1)! : null;
  // Waiting: since the newest merge still in no release; null while one is being read.
  const waits = releases.filter((r): r is { since: number | null } => typeof r === "object" && r !== null);
  const since = waits.some((r) => r.since === null) ? null : Math.max(...waits.map((r) => r.since!));
  const shipped = !known ? {} : out ? { shipped: out } : { shipped: null, since };
  const over = (end: GoalThreadFact["end"]): GoalThreadFact => ({ id, end, prs, moved: null, ...(end === "merged" ? shipped : {}) });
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
 * The stable release a merged Plannotator PR went out in, read from a checkout as the Goals list reads it
 * (inbox-pull-release.ts), never guessed. Answers at once from what it knows; a PR it does not know yet is read in the
 * background, so a later look has it. `root`: the thread's own checkout; null for a thread on a linked computer, read
 * from a Plannotator checkout here (`checkout`), so the same PR reads the same on both computers (ops, 2026-12-16).
 * Another repository, no checkout here, or a read that cannot say: undefined, not known, and the goal goes by the merge.
 */
export function createGoalReleases(read: (root: string, pr: number) => Promise<GoalReleaseRead> = goalReleaseOf, now: () => number = Date.now, checkout: () => Promise<string | null> = async () => null) {
  const known = new Map<string, { got: GoalReleaseRead; at: number }>();
  const busy = new Set<string>();
  let here: { root: string | null; at: number } | null = null;
  let finding = false;
  const local = () => {
    if (!finding && (!here || now() - here.at >= GOAL_RELEASE_RECHECK_MS)) {
      finding = true;
      void checkout()
        .catch(() => null)
        .then((root) => {
          here = { root, at: now() };
          finding = false;
        });
    }
    return here;
  };
  return (root: string | null, pr: string): GoalRelease => {
    const m = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(pr);
    if (!m || m[1]!.toLowerCase() !== "backnotprop/plannotator") return undefined;
    let from = root;
    if (from === null) {
      const found = local();
      if (!found) return { since: null };
      if (!found.root) return undefined;
      from = found.root;
    }
    const id = `${from}\n${pr}`;
    const was = known.get(id);
    if (was?.got && "release" in was.got) return was.got.release;
    if (!busy.has(id) && (!was || now() - was.at >= GOAL_RELEASE_RECHECK_MS)) {
      busy.add(id);
      void read(from, Number(m[2]))
        .catch(() => null)
        .then((got) => {
          known.set(id, { got, at: now() });
          busy.delete(id);
        });
    }
    if (!was) return { since: null };
    return was.got && "since" in was.got ? { since: was.got.since } : undefined;
  };
}
