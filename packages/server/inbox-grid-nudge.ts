/**
 * What a list row carries for Nudge (approval "inbox-agent-grid", round 4; Grid's and the Inbox list's picks'), on this
 * Inbox's own rows of every list read, Grid on or off (`InboxListRow.grid_nudge`, core `InboxGridNudgeRow`). A
 * linked computer's rows carry their own, from there, so a nudge from here goes into that computer's thread through
 * the reply route's usual forward (held while that computer is away, written once by its idempotency key).
 *
 * The nudge is an ordinary reply from the person (the reply route, its wake), its words the window's. Its reply target
 * is the message a reply typed in the thread would answer, by one rule with the window (core `inboxWordsMessage`: a
 * takeover's reply, a hand-off's new owner, else the newest agent message that is not a permission prompt's or a
 * routine's change line, never a removed agent's), and `agent` is the session that reply reaches, so the button names
 * the agent the nudge goes to. `seq` is the thread's newest seq, which the nudge sends as what the person saw (a linked
 * computer's reply must carry it). `taken`: the thread's nudges taken back, so the next press is a new write.
 *
 * Cost: a row is worked out only when it can go stale (nothing of it waits on the person) or was worked out before,
 * and then only when its thread changed since (`threadVersion`): the whole thread is read once per change, so a
 * hand-off or a removal however far back counts, and an unchanged list read costs one lookup per row.
 */
import { inboxRowArchived, type InboxGridNudgeRow, type InboxListRow, type InboxMessage } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { gridNudgeKeyRead } from "@plannotator/shared/inbox/grid-nudge-key";
import { gridNudgeNeverStale, gridNudgeOfThread } from "@plannotator/shared/inbox/grid-nudge-row";
import { GRID_STALE_MS, gridPullInPlay, gridPullOwners, gridStretch, type GridPullIn } from "@plannotator/shared/inbox/grid";

export interface GridNudgeStore {
  threadMessageIds(threadId: string): readonly string[];
  threadNudge(threadId: string): InboxGridNudgeRow | undefined;
  message(id: string): InboxMessage | null;
  messageCursor(id: string): number | null;
  threadVersion(threadId: string): string;
}

// A row that can never be stale (Grid's Needs you): shared with the window's list Nudge (grid-nudge-row.ts).
export { gridNudgeNeverStale, gridNudgeOfThread };

/** Movement this close after a stretch's start is that start (the window's clock arithmetic, a ms rounding). */
const MOVED_SLACK_MS = 5_000;

/** Each PR's owner by the list it was read from: the store gives another array once any PR's record changes (`allThreadPulls`). */
const ownersByList = new WeakMap<readonly { thread_id: string; pull: string; added_at: string }[], ReadonlyMap<string, string>>();

type StretchRow = Pick<InboxListRow, "thread_id" | "created_at" | "last_agent_at" | "sent">;

/**
 * Where each thread's quiet stretch began on this computer (shared `gridStretch`, Grid's own rule), from what this
 * Inbox holds now: the PRs each thread is the work of (`gridPullOwners`) with the check runs it saw on them, and its
 * checklist's last step (only while the Checklist switch is on, as Grid's `steps_progress`). Read once per list read,
 * and once per nudge.
 */
export function gridStretchReader(
  pulls: readonly { thread_id: string; pull: string; added_at: string; state: GridPullIn["state"] }[],
  live: (key: string) => { checks_at?: string | null } | undefined,
  steps: readonly { thread_id: string; updated_at: string; steps: readonly { at: string }[] }[] | null,
): ((row: StretchRow, last: InboxGridNudgeRow["last"], now: number) => number) & { owns(pull: { thread_id: string; pull: string }): boolean } {
  let owners = ownersByList.get(pulls);
  if (!owners) ownersByList.set(pulls, (owners = gridPullOwners(pulls.map((pull) => ({ thread: pull.thread_id, key: pull.pull, added_at: pull.added_at })))));
  const ownerOf = owners;
  const owns = (pull: { thread_id: string; pull: string }) => (ownerOf.get(pull.pull) ?? pull.thread_id) === pull.thread_id;
  const byThread = new Map<string, { added_at: string; state: GridPullIn["state"]; checks_at: string | null }[]>();
  for (const pull of pulls) {
    if (!owns(pull)) continue;
    const list = byThread.get(pull.thread_id) ?? [];
    list.push({ added_at: pull.added_at, state: pull.state, checks_at: gridPullInPlay(pull.state) ? (live(pull.pull)?.checks_at ?? null) : null });
    byThread.set(pull.thread_id, list);
  }
  // The thread's newest checklist, its last step's time (inbox-grid-row.ts `steps_progress.at`).
  const latest = new Map<string, { updated_at: string; at: string }>();
  for (const list of steps ?? []) {
    if (list.steps.length === 0) continue;
    const was = latest.get(list.thread_id);
    if (!was || list.updated_at > was.updated_at) latest.set(list.thread_id, { updated_at: list.updated_at, at: list.steps.reduce((last, step) => (step.at > last ? step.at : last), list.steps[0]!.at) });
  }
  const read = (row: StretchRow, last: InboxGridNudgeRow["last"], now: number) => {
    const { moved, plan } = gridStretch({ created_at: row.created_at, last_agent_at: row.last_agent_at ?? null, sent: row.sent ?? null, pulls: byThread.get(row.thread_id) ?? [], steps_at: latest.get(row.thread_id)?.at ?? null, nudge: last }, now);
    return plan ?? moved;
  };
  return Object.assign(read, { owns });
}

/** `409 nudge_sent`'s sentence, in this one place (the owner's words, 2026-12-01). */
export const GRID_NUDGE_SENT_WORDS = "Already nudged since its agent last wrote.";
const MOVED_ON_WORDS = "The work moved on after this nudge was pressed, so it was not sent.";

/**
 * Refuse a nudge (409, nothing written), whatever the window sent: on a thread that is archived (`thread_resolved`),
 * that waits on the person (`question_open`), that has no agent to wake (`ask_no_owner`), whose launched session is at
 * work or starting (`thread_moved_on`: the list's run word, as neither window offers Nudge then), whose work moved
 * after the stretch the nudge was pressed in began (`thread_moved_on`: a step, a PR put on, a check run seen, by
 * Grid's own rule, this computer's `stretch`), or that had a nudge in this stretch within three hours (`nudge_sent`,
 * whatever key the caller sent). A nudge held while this computer was away is delivered hours after its press, and
 * its words ("quiet for 3 h 48 min") would then be wrong. An agent's message since is refused by `seen_through_seq`
 * already. A replay of the same key answers what it wrote.
 */
export function gridNudgeRefusal(
  store: { message(id: string): InboxMessage | null; replyByKey(messageId: string, key: string): InboxMessage | null },
  messageId: string,
  body: { idempotency_key?: unknown; nudge?: unknown },
  facts: { row(threadId: string): InboxListRow | null; nudge(threadId: string): InboxGridNudgeRow | undefined; stretch: (row: StretchRow, last: InboxGridNudgeRow["last"], now: number) => number; now: number },
): void {
  const quiet = (body.nudge as { quiet_from?: unknown } | null)?.quiet_from;
  const from = typeof quiet === "string" ? Date.parse(quiet) : Number.NaN;
  const target = store.message(messageId);
  if (!Number.isFinite(from) || !target) return;
  const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  if (key && store.replyByKey(messageId, key)) return;
  const row = facts.row(target.thread_id);
  if (!row) return;
  if (inboxRowArchived(row)) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
  if (gridNudgeNeverStale(row)) throw new InboxError("question_open", "A question here waits on you: answer it, or Mark read.");
  const nudge = facts.nudge(row.thread_id);
  if (!nudge?.agent) throw new InboxError("ask_no_owner", "No agent owns this thread: nothing was saved.");
  if (row.run === "working" || row.run === "starting") throw new InboxError("thread_moved_on", MOVED_ON_WORDS);
  const stretch = facts.stretch(row, nudge.last, facts.now);
  if (stretch > from + MOVED_SLACK_MS) throw new InboxError("thread_moved_on", MOVED_ON_WORDS);
  const lastAt = nudge.last ? Date.parse(nudge.last.at) : Number.NaN;
  if (lastAt >= stretch - MOVED_SLACK_MS && facts.now - lastAt < GRID_STALE_MS) throw new InboxError("nudge_sent", GRID_NUDGE_SENT_WORDS);
}

type StretchPulls = Parameters<typeof gridStretchReader>[0];
type StretchSteps = NonNullable<Parameters<typeof gridStretchReader>[2]>;

/**
 * The reply route's check of a nudge (inbox.ts), from what this Inbox holds now, as the window's list read draws it:
 * the thread's row through the list's launch decorator (`decorate`: a launched session blocked on a prompt is Stopped,
 * one at work or starting carries its run word), and its stretch by Grid's rule with the checklist's steps counted
 * only while the Checklist switch is on (`stepsOn`), as Grid's line (`steps_progress`) and the list's `quiet_from`
 * count them. So a crafted call cannot nudge a thread no window would offer it on.
 */
export function gridNudgeCheck(
  store: Parameters<typeof gridNudgeRefusal>[0] &
    Pick<GridNudgeStore, "threadMessageIds" | "messageCursor"> & { listRow(threadId: string): InboxListRow | null; allThreadPulls(): StretchPulls; allSteps(): StretchSteps },
  context: { live: Parameters<typeof gridStretchReader>[1]; decorate: (row: InboxListRow) => InboxListRow; stepsOn: () => boolean; now: number },
  messageId: string,
  body: { idempotency_key?: unknown; nudge?: unknown },
): void {
  let stretch: ReturnType<typeof gridStretchReader> | null = null;
  gridNudgeRefusal(store, messageId, body, {
    row: (threadId) => {
      const row = store.listRow(threadId);
      return row && context.decorate(row);
    },
    nudge: (threadId) => gridNudgeOfThread(store, threadId),
    stretch: (row, last, now) => (stretch ??= gridStretchReader(store.allThreadPulls(), context.live, context.stepsOn() ? store.allSteps() : null))(row, last, now),
    now: context.now,
  });
}

/**
 * A nudge for another machine's thread (its key, grid-nudge-key.ts): the thread it names, and a nudge for the same
 * thread already waiting in the outbox for that machine under another key (`pending`: the machine's pending entries),
 * which answers this one instead: nothing more is held. Null for a write that is not a Grid nudge.
 */
export function gridNudgeHeld<E extends { key: string }>(pending: readonly E[], key: string): { thread: string; held: E | null } | null {
  const press = gridNudgeKeyRead(key);
  if (!press) return null;
  return { thread: press.thread, held: pending.find((entry) => entry.key !== key && gridNudgeKeyRead(entry.key)?.thread === press.thread) ?? null };
}

/** The reader the list's Grid decoration calls per row, kept for the server's life (its cache). */
export function gridNudgeReader(store: GridNudgeStore): ((row: InboxListRow) => InboxGridNudgeRow | undefined) & { has(threadId: string): boolean } {
  const cache = new Map<string, { version: string; value: InboxGridNudgeRow | undefined }>();
  const read = (row: InboxListRow) => {
    const kept = cache.get(row.thread_id);
    if (!kept && gridNudgeNeverStale(row)) return undefined;
    const version = store.threadVersion(row.thread_id);
    if (kept?.version === version) return kept.value;
    const value = store.threadNudge(row.thread_id);
    cache.set(row.thread_id, { version, value });
    return value;
  };
  /** Read before: from then on a row that waits on the person carries it too. */
  return Object.assign(read, { has: (threadId: string) => cache.has(threadId) });
}
