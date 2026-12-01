/**
 * Fallen behind (owner-approved 2026-11-30, design M1; by a press, and by "Nudge on its own": inbox-behind-auto.ts,
 * which calls `nudge` here as a press does). Bun only: the Pi server has no Inbox.
 *
 *   GET  /api/inbox/behind          → { serverSession, count, rows: InboxBehindRow[], auto }
 *     (`machines=1`, the window's: each online linked computer's rows too, each with `machine`; inbox-behind-merged.ts.
 *     A linked machine reaches both routes through its door, and a far row's press goes there through the forward.)
 *   POST /api/inbox/behind/nudge    { serverSession?, threads: [msg_…], idempotency_key, resume?: true, auto?: true } → { serverSession, nudged, skipped, count, rows }
 *     (`resume: true`: one row's Resume press, exactly one thread; without it a press never writes to an ended session.
 *     `auto: true`: the switch turning on; only rows that offer Nudge and do not wait on the person, as automatic notes)
 *
 * The rule is packages/shared/inbox/behind.ts, fed here from what the Inbox already keeps: the list's rows (snoozes,
 * questions, the launch's run word), every checklist, each thread's PRs with their checks and review, the session that
 * owns the thread and whether Tidy can reach it, and the nudges already sent. Read only, except Nudge.
 *
 * A nudge is an Inbox note in its thread addressed to the thread's session (`store.sendTidy`, run `ndg_…`), never a
 * message in the person's name. Its wake (inbox.ts `ownerCommand`) is titled with the thread, as a reply's is:
 * `Plannotator Inbox: <thread title> (<note id>)`, the nudge's words, the closing line; the agent answers in the thread
 * with reply_to set to that id. The thread draws it as one quiet line, "Nudge sent to <agent>", with its words
 * (behind/NudgeNote.tsx). It is not the person writing: the row does not move (`store.ts` skips `tidy` notes for
 * `last_at`), and Tidy's cool-down leaves it out (tidy.ts `cooling`). Resume is the same note to a session that ended:
 * a waiting note is what the launch's respawn starts a stopped session for (inbox-launch.ts `maybeRespawn`).
 * The notes are also the record: a thread's nudges are its `ndg_` notes, so the count and the 3× mark need no file.
 * Each thread is checked again when it is pressed: one no longer behind, or with nothing to press now, is skipped.
 */

import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { inboxHostName, inboxId, inboxRowArchived, inboxSectionWaitsOnPerson, inboxStepsProgress, isInboxCombineRun, isInboxId, isInboxNote, isInboxNudgeRun, type InboxListRow, type InboxMessage, type InboxSteps, type InboxThreadPull, type InboxTidyReach } from "@plannotator/core/inbox-types";
import { BEHIND_AUTO_KEY_PREFIX, BEHIND_AUTO_READ_MS, behindAutoDue, behindAutoWaitsOnPerson, behindCount, behindList, behindNudgeText, behindPressable, type BehindPress, type BehindPullIn, type BehindThreadIn, type BehindVerdict } from "@plannotator/shared/inbox/behind";
import { INBOX_ANSWER_IN_THREAD } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { mergeBehind, type MergedBehindRow } from "./inbox-behind-merged";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";

/** One row of the answer: the verdict. */
export type InboxBehindRow = BehindVerdict;

export interface InboxBehindAnswer {
  serverSession: string;
  count: number;
  rows: InboxBehindRow[];
  /** "Nudge on its own" is on (config.json `inboxBehindNudge`; inbox-behind-auto.ts). */
  auto: boolean;
}

export interface InboxBehindDeps {
  store: {
    allSteps(): InboxSteps[];
    allThreadPulls(): InboxThreadPull[];
    tidyNotes(): InboxMessage[];
    threadOwner(threadId: string, isLive?: (session: string) => boolean): { host: string | null; session: string } | null;
    sendTidy(input: { run: string; to: { host: string; session: string }; threadIds: readonly string[]; body: string; idempotency_key: string }): { notes: InboxMessage[]; replayed: boolean };
    /** The thread's messages, oldest first: the person's last one is what a thread with no anchor counts nudges from. */
    thread?(threadId: string): { messages: readonly InboxMessage[] } | null;
  };
  /** This Inbox's own list rows, archived left out, snoozed kept (each with its `snoozed`). */
  rows: () => InboxListRow[];
  /** A checklist still waits on the person (the row's amber pause), whatever the Checklist switch says. */
  stepsWaiting: (list: InboxSteps) => boolean;
  /** The Checklist switch: off, no checklist is a reason (nor shown). */
  stepsOn: () => boolean;
  /**
   * A PR's checks from the thread-PR reader's memory (no forge call): undefined with no read yet, `problem` set after a
   * failed read. Either way the reader has no current answer.
   */
  pullLive: (
    key: string,
  ) => { checks: BehindPullIn["checks"]; review?: string | null; signals?: { conflict: boolean | null; pushedAt: string | null; changesRequestedAt: string | null } | null; problem?: unknown; at?: number } | null | undefined;
  isSessionLive: (session: string) => boolean;
  /** The session's connection polls busy now (mid-turn). */
  busy: (session: string) => boolean;
  /** When the session last went idle (its last turn ended), or null when not known. */
  idleSince: (session: string) => number | null;
  /** Tidy's reach: how each session is reached now, or null when it ended. */
  reachFor: () => (session: string) => InboxTidyReach | null;
  /** The thread's launch starts this ended session again for what waits on it (a reply, or a nudge note). */
  resumes: (threadId: string, session: string) => boolean;
  serverSession: string;
  /** "Nudge on its own" is on: the count leaves the system's rows out (`behindCount`). Absent: off. */
  auto?: () => boolean;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  now?: () => number;
  /**
   * `machines=1` (the window's): each linked computer's rows, read through its door (inbox-behind-merged.ts). Absent,
   * the list is this Inbox's own.
   */
  far?: () => Promise<readonly (readonly MergedBehindRow[])[]>;
  /** This store holds the thread (a far row of it is passed over). */
  holds?: (threadId: string) => boolean;
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/**
 * When a checklist's stuck thing last moved: the newest time a step was marked done (its `at`), or null with none done
 * (the count then runs from the person's last message). A note changing writes the list's `updated_at` but keeps each
 * step's `at` (inbox-steps.ts `normalizeInboxSteps`; a step whose own text changed is a new step there, and takes a new `at`).
 */
export function stepsMovedAt(list: InboxSteps): number | null {
  let newest: number | null = null;
  for (const step of list.steps) {
    // Only a step done is the checklist moving: a step reworded, added or set back to another status takes a new `at`
    // too, and must not start the count over.
    if (step.status !== "done") continue;
    const at = ms(step.at);
    if (at !== null && (newest === null || at > newest)) newest = at;
  }
  return newest;
}

/**
 * The title a Tidy note's wake carries (its first line, `Plannotator Inbox: <title> (<note id>)`, and an MCP-only
 * agent's line before it): "Combine" for a Combine, the thread's own title for a Nudge (its short name, else its
 * subject, as a reply's wake reads it; "a message" for a thread with neither), "Tidy" for a Tidy.
 */
export function tidyWakeSubject(store: { threadShortName(threadId: string): string | null; threadSubject(threadId: string): string | null }, note: Pick<InboxMessage, "thread_id" | "tidy">): string {
  if (isInboxCombineRun(note.tidy?.id)) return "Combine";
  if (!isInboxNudgeRun(note.tidy?.id)) return "Tidy";
  const title = (store.threadShortName(note.thread_id) ?? store.threadSubject(note.thread_id) ?? "").replace(/\s+/g, " ").trim();
  return title || "a message";
}

/**
 * The words a Tidy note's wake carries: a Nudge's end with how to answer in its thread (the Inbox's one sentence for
 * it, after the title line that carries the note's id). Only the wake: the stored note, which the thread shows the
 * person, keeps its words. A Tidy's and a Combine's are their body as it is.
 */
export function tidyWakeBody(note: Pick<InboxMessage, "tidy">, body: string): string {
  return isInboxNudgeRun(note.tidy?.id) ? `${body} ${INBOX_ANSWER_IN_THREAD}` : body;
}

/** `#212` from a PR key (`github.com/o/r#212`; `!12` for a GitLab merge request), else the key. */
export function behindPullLabel(key: string): string {
  const match = /#(\d+)(:pull)?$/.exec(key);
  return match ? `${match[2] ? "!" : "#"}${match[1]}` : key;
}

export function createInboxBehind(deps: InboxBehindDeps) {
  const { store } = deps;
  const now = () => deps.now?.() ?? Date.now();
  /** The person's last message in the thread, the Inbox's own notes read past (a thread no session owns is never read). */
  const lastPersonAt = (threadId: string): number | null => {
    const messages = store.thread?.(threadId)?.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (message.author.kind === "person" && !isInboxNote(message)) return ms(message.created_at);
    }
    return null;
  };

  /** Every thread as the rule reads it. `onItsOwn`: for "Nudge on its own", whose PR reads older than `BEHIND_AUTO_READ_MS` are not known. */
  const inputs = (t: number, onItsOwn = false): BehindThreadIn[] => {
    const latest = new Map<string, InboxSteps>();
    const waiting = new Set<string>();
    // The Checklist switch off: no checklist is read, so none is a reason, a pie or a nudge's words.
    const lists = deps.stepsOn() ? store.allSteps() : [];
    for (const list of lists) {
      const was = latest.get(list.thread_id);
      if (!was || list.updated_at > was.updated_at) latest.set(list.thread_id, list);
      if (deps.stepsWaiting(list)) waiting.add(list.thread_id);
    }
    const pulls = new Map<string, InboxThreadPull[]>();
    for (const pull of store.allThreadPulls()) {
      if (pull.removed_at) continue;
      const list = pulls.get(pull.thread_id);
      if (list) list.push(pull);
      else pulls.set(pull.thread_id, [pull]);
    }
    const nudges = new Map<string, number[]>();
    for (const note of store.tidyNotes()) {
      if (!isInboxNudgeRun(note.tidy?.id)) continue;
      const at = ms(note.created_at);
      if (at === null) continue;
      const list = nudges.get(note.thread_id);
      if (list) list.push(at);
      else nudges.set(note.thread_id, [at]);
    }
    const reach = deps.reachFor();
    return deps.rows().map((row): BehindThreadIn => {
      const owner = store.threadOwner(row.thread_id, deps.isSessionLive);
      const steps = latest.get(row.thread_id) ?? null;
      const progress = steps ? inboxStepsProgress(steps.steps) : null;
      const own = (pulls.get(row.thread_id) ?? []).sort((a, b) => a.added_at.localeCompare(b.added_at));
      const pullMoves = own.flatMap((pull) => [ms(pull.added_at), ms(pull.read_at)]).filter((v): v is number => v !== null);
      const ins = own.map((pull): BehindPullIn => {
        const read = deps.pullLive(pull.pull);
        const known = !!read && read.problem === undefined;
        const facts = known ? (read?.signals ?? null) : null;
        const stale = onItsOwn && known && typeof read?.at === "number" && t - read.at > BEHIND_AUTO_READ_MS;
        return {
          ...(stale ? { stale } : {}),
          label: behindPullLabel(pull.pull),
          state: pull.state,
          known,
          checks: known ? (read?.checks ?? null) : null,
          conflict: facts?.conflict ?? null,
          pushedAt: ms(facts?.pushedAt),
          // Counts only while the review still asks for changes (a later approval clears it).
          changesRequestedAt: known && read?.review === "changes_requested" ? ms(facts?.changesRequestedAt) : null,
        };
      });
      // The agent moved: a message, a checklist change, its last turn ending (a session that worked for hours
      // without writing here was not idle), or a push to one of the thread's PRs.
      const agentMovedAt = Math.max(ms(row.last_agent_at) ?? 0, ms(steps?.updated_at) ?? 0, (owner && deps.idleSince(owner.session)) || 0, ...ins.map((p) => p.pushedAt ?? 0)) || null;
      const movedAt = Math.max(ms(row.last_at) ?? 0, agentMovedAt ?? 0, ...pullMoves, ms(row.created_at) ?? 0);
      const snoozeUntil = ms(row.snoozed?.until);
      const live = owner ? reach(owner.session) !== null : false;
      return {
        id: row.thread_id,
        name: row.thread_name ?? row.subject ?? row.thread_id,
        agent: owner?.host ? { host: owner.host, name: inboxHostName(owner.host) } : owner ? { host: null, name: "agent" } : null,
        archived: inboxRowArchived(row),
        snoozed: snoozeUntil !== null && snoozeUntil > t,
        // Any way the list knows: its own sections (Stopped on you: a permission prompt; Holding, Waiting, Tagged), and
        // what a row in another section can still hold for the person.
        waitsOnPerson: inboxSectionWaitsOnPerson(row.section) || row.questions.open > 0 || (row.questions.actions ?? 0) > 0 || (row.questions.staged ?? 0) > 0 || waiting.has(row.thread_id),
        running: row.run === "working" || row.run === "starting" || row.run === "cloning" || (!!owner && deps.busy(owner.session)),
        session: !owner ? "none" : live ? "live" : "ended",
        resumable: !!owner && !live && deps.resumes(row.thread_id, owner.session),
        agentMovedAt,
        movedAt,
        // Counted from the newest step's own time (it takes one when its status changes), never the list's `updated_at`:
        // an agent that only rewrites a note after each nudge must still reach "Nudged 3×".
        steps: progress ? { done: progress.done, total: progress.total, at: stepsMovedAt(steps!) } : null,
        pulls: ins,
        nudges: nudges.get(row.thread_id) ?? [],
        // Read only for a thread whose stuck thing has no time of its own (`judge`): it copies the thread's messages.
        personMovedAt: owner ? () => lastPersonAt(row.thread_id) : null,
        // Nudges are Inbox notes: `last_author` and `unseen` read past them.
        unreadAgentLast: row.last_author === "agent" && row.unseen > 0,
      };
    });
  };

  const autoOn = () => deps.auto?.() === true;
  const answer = (): InboxBehindAnswer => {
    const t = now();
    const rows = behindList(inputs(t), t);
    const auto = autoOn();
    return { serverSession: deps.serverSession, count: behindCount(rows, auto), rows, auto };
  };

  /**
   * Send each named thread its note when this press may still reach it now (`behindPressable`); the rest are skipped.
   * `resume: true` is one row's Resume press (exactly one thread), the only press that may write to an ended session
   * (which starts it again). Any other press is Nudge or Nudge all: a thread whose session ended since the list was read
   * is skipped, and the answer's rows draw it as ended. One note per thread, each with its own reason.
   */
  const nudge = (body: Record<string, unknown>, auto = false, onItsOwn = auto): { nudged: string[]; skipped: string[] } => {
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!key || key.length > 128) throw new InboxError("validation_error", "idempotency_key: required, at most 128 characters.", { field: "idempotency_key" });
    const ids = Array.isArray(body.threads) ? body.threads : null;
    if (!ids || ids.length === 0 || ids.length > 500 || !ids.every((id) => isInboxId("msg", id))) throw new InboxError("validation_error", "threads: 1 to 500 thread ids.", { field: "threads" });
    // `auto` is the clock of "Nudge on its own" (inbox-behind-auto.ts), never a field of a request: the same re-check,
    // plus its schedule. A request's `auto: true` is the switch turning on (the dialog's press of a linked computer's
    // rows, and this Inbox's own pass): it may only narrow, so it reaches only a row that offers Nudge (never a stuck
    // one: a stale list must not send a 4th), passes over one waiting on the person, and its notes are automatic ones.
    const onSwitch = !auto && body.auto === true;
    const press: BehindPress = auto || onSwitch ? "auto" : body.resume === true ? "resume" : "nudge";
    if (press === "resume" && ids.length !== 1) throw new InboxError("validation_error", "threads: a Resume names exactly one thread.", { field: "threads" });
    // An automatic note's key starts `auto-` (`isBehindAutoNote`): the launch's respawn never starts a session for it.
    const noteKey = onSwitch && !key.startsWith(BEHIND_AUTO_KEY_PREFIX) ? `${BEHIND_AUTO_KEY_PREFIX}${key}` : key;
    const t = now();
    const all = inputs(t, onItsOwn);
    const byId = new Map(behindList(all, t).map((v) => [v.id, v]));
    const due = auto ? new Set(all.filter((input) => behindAutoDue(input, t)).map((input) => input.id)) : null;
    const waits = onSwitch ? new Set(all.filter(behindAutoWaitsOnPerson).map((input) => input.id)) : null;
    // A replayed press answers what it did: the notes it wrote carry its key.
    const done = new Set(store.tidyNotes().filter((n) => isInboxNudgeRun(n.tidy?.id) && n.idempotency_key?.startsWith(`${noteKey}:`)).map((n) => n.thread_id));
    const nudged: string[] = [];
    const skipped: string[] = [];
    for (const id of new Set(ids as string[])) {
      if (done.has(id)) {
        nudged.push(id);
        continue;
      }
      const verdict = byId.get(id);
      const owner = verdict && behindPressable(verdict.action, press) && (!due || due.has(id)) && !waits?.has(id) ? store.threadOwner(id, deps.isSessionLive) : null;
      if (!verdict || !owner) {
        skipped.push(id);
        continue;
      }
      store.sendTidy({ run: inboxId("ndg"), to: { host: owner.host ?? "agent", session: owner.session }, threadIds: [id], body: behindNudgeText(verdict.reason), idempotency_key: `${noteKey}:${id}` });
      nudged.push(id);
    }
    return { nudged, skipped };
  };

  /**
   * "Nudge on its own" (inbox-behind-auto.ts), through `nudge` as a press goes. `all` (the switch just turned on): what
   * Nudge all would press now, every row that offers Nudge. Otherwise one tick: each thread the schedule makes due
   * (`behindAutoDue`), at most one per session ("One note per agent"; the next goes on a later tick). Either way a PR
   * read older than `BEHIND_AUTO_READ_MS` is not known: no window may have read the list for hours. Reads what the list
   * reads; that list read (`rows`) is also what asks the PR reader for new reads (its own call, as a window's list read
   * does, off this pass), so the next tick acts on them. With nothing due it writes nothing.
   */
  const autoNudge = (all: boolean, key: string): { nudged: string[]; skipped: string[] } => {
    const t = now();
    const ins = inputs(t, true);
    const sessions = new Set<string>();
    const picked: string[] = [];
    for (const verdict of behindList(ins, t)) {
      if (verdict.action !== "nudge") continue;
      if (all) {
        picked.push(verdict.id);
        continue;
      }
      const input = ins.find((i) => i.id === verdict.id);
      const owner = input && behindAutoDue(input, t) ? store.threadOwner(verdict.id, deps.isSessionLive) : null;
      if (!owner || sessions.has(owner.session)) continue;
      sessions.add(owner.session);
      picked.push(verdict.id);
    }
    if (picked.length === 0) return { nudged: [], skipped: [] };
    return nudge({ threads: picked.slice(0, 500), idempotency_key: key, ...(all ? { auto: true } : {}) }, !all, true);
  };

  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== "/api/inbox/behind" && url.pathname !== "/api/inbox/behind/nudge") return null;
    if (url.pathname === "/api/inbox/behind") {
      if (req.method !== "GET") return deps.json({ error: "Use GET." }, 405);
      // Another site's page must not read which threads are stuck.
      if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return deps.json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
      const own = answer();
      if (url.searchParams.get("machines") !== "1" || !deps.far) return deps.json(own);
      // The rule ran where each thread lives; the merged list is in the rule's order, counted the same way.
      return deps.json({ serverSession: own.serverSession, auto: own.auto, ...mergeBehind(own.rows, await deps.far(), deps.holds ?? (() => false), own.auto) });
    }
    if (req.method !== "POST") return deps.json({ error: "Use POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return deps.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const result = nudge(body);
    return deps.json({ ...answer(), ...result });
  };

  return { route, answer, nudge, autoNudge };
}
