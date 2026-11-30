/**
 * Fallen behind (owner-approved 2026-11-30, design M1; piece 1: by a press only). Bun only: the Pi server has no Inbox.
 *
 *   GET  /api/inbox/behind          → { serverSession, count, rows: InboxBehindRow[] }
 *   POST /api/inbox/behind/nudge    { serverSession?, threads: [msg_…], idempotency_key } → { serverSession, nudged, skipped, count, rows }
 *
 * The rule is packages/shared/inbox/behind.ts, fed here from what the Inbox already keeps: the list's rows (snoozes,
 * questions, the launch's run word), every checklist, each thread's PRs with their checks and review, the session that
 * owns the thread and whether Tidy can reach it, and the nudges already sent. Read only, except Nudge.
 *
 * A nudge travels as Tidy's notes do (`store.sendTidy`, run `ndg_…`): an Inbox note in the thread addressed to its
 * session, which the session's own wake hands it (bridge poll, Codex queue, Pi follow-up, the next MCP result). The
 * notes are also the record: a thread's nudges are its `ndg_` notes, so the count and the 3× stop need no file. Each
 * thread is checked again when Nudge is pressed: one no longer behind, or not nudgeable now, is skipped.
 */

import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { inboxHostName, inboxId, inboxRowArchived, inboxStepsProgress, isInboxId, isInboxNudgeRun, type InboxListRow, type InboxMessage, type InboxSteps, type InboxThreadPull, type InboxTidyReach } from "@plannotator/core/inbox-types";
import { behindCount, behindList, behindNudgeText, type BehindPullIn, type BehindThreadIn, type BehindVerdict } from "@plannotator/shared/inbox/behind";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";

/**
 * One row of the answer: the verdict, and for a session that ended and comes back on a reply (`resume`), the agent's
 * last message in the thread, which Resume answers with the nudge's words (a reply starts that session again).
 */
export type InboxBehindRow = BehindVerdict & { reply_to: string | null };

export interface InboxBehindAnswer {
  serverSession: string;
  count: number;
  rows: InboxBehindRow[];
}

export interface InboxBehindDeps {
  store: {
    message(id: string): InboxMessage | null | undefined;
    threadMessageIds(threadId: string): readonly string[];
    allSteps(): InboxSteps[];
    allThreadPulls(): InboxThreadPull[];
    tidyNotes(): InboxMessage[];
    threadOwner(threadId: string, isLive?: (session: string) => boolean): { host: string | null; session: string } | null;
    sendTidy(input: { run: string; to: { host: string; session: string }; threadIds: readonly string[]; body: string; idempotency_key: string }): { notes: InboxMessage[]; replayed: boolean };
  };
  /** This Inbox's own list rows, archived left out, snoozed kept (each with its `snoozed`). */
  rows: () => InboxListRow[];
  /** A checklist still waits on the person (the row's amber pause), whatever the Checklist switch says. */
  stepsWaiting: (list: InboxSteps) => boolean;
  /** A PR's checks and review, from the thread-PR reader's memory (no forge call). */
  pullLive: (key: string) => { checks: BehindPullIn["checks"]; review: BehindPullIn["review"] } | null;
  isSessionLive: (session: string) => boolean;
  /** Tidy's reach: how each session is reached now, or null when it ended. */
  reachFor: () => (session: string) => InboxTidyReach | null;
  /** A reply starts this ended session again in this thread (the thread's launch). */
  resumes: (threadId: string, session: string) => boolean;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  now?: () => number;
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** `#212` from a PR key (`github.com/o/r#212`; `!12` for a GitLab merge request), else the key. */
export function behindPullLabel(key: string): string {
  const match = /#(\d+)(:pull)?$/.exec(key);
  return match ? `${match[2] ? "!" : "#"}${match[1]}` : key;
}

export function createInboxBehind(deps: InboxBehindDeps) {
  const { store } = deps;
  const now = () => deps.now?.() ?? Date.now();

  /** Every thread as the rule reads it. */
  const inputs = (t: number): BehindThreadIn[] => {
    const latest = new Map<string, InboxSteps>();
    for (const list of store.allSteps()) {
      const was = latest.get(list.thread_id);
      if (!was || list.updated_at > was.updated_at) latest.set(list.thread_id, list);
    }
    const waiting = new Set(store.allSteps().filter((list) => deps.stepsWaiting(list)).map((list) => list.thread_id));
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
      const agentMovedAt = Math.max(ms(row.last_agent_at) ?? 0, ms(steps?.updated_at) ?? 0) || null;
      const movedAt = Math.max(ms(row.last_at) ?? 0, agentMovedAt ?? 0, ...pullMoves, ms(row.created_at) ?? 0);
      const snoozeUntil = ms(row.snoozed?.until);
      const live = owner ? reach(owner.session) !== null : false;
      return {
        id: row.thread_id,
        name: row.thread_name ?? row.subject ?? row.thread_id,
        agent: owner?.host ? { host: owner.host, name: inboxHostName(owner.host) } : owner ? { host: null, name: "agent" } : null,
        archived: inboxRowArchived(row),
        snoozed: snoozeUntil !== null && snoozeUntil > t,
        waitsOnPerson: row.questions.open > 0 || (row.questions.actions ?? 0) > 0 || (row.questions.staged ?? 0) > 0 || waiting.has(row.thread_id),
        running: row.run === "working" || row.run === "starting" || row.run === "cloning",
        session: !owner ? "none" : live ? "live" : "ended",
        resumable: !!owner && !live && deps.resumes(row.thread_id, owner.session),
        agentMovedAt,
        movedAt,
        steps: progress ? { done: progress.done, total: progress.total } : null,
        pulls: own.map((pull) => {
          const state = deps.pullLive(pull.pull);
          return { label: behindPullLabel(pull.pull), state: pull.state, checks: state?.checks ?? null, review: state?.review ?? null };
        }),
        nudges: nudges.get(row.thread_id) ?? [],
      };
    });
  };

  /** The owner's newest message in the thread (what a reply to that session answers). */
  const lastAgentMessage = (threadId: string): string | null => {
    const owner = store.threadOwner(threadId, deps.isSessionLive);
    const ids = store.threadMessageIds(threadId);
    for (let i = ids.length - 1; i >= 0; i--) {
      const m = store.message(ids[i]!);
      if (m?.author.kind === "agent" && (!owner || m.author.session === owner.session)) return m.id;
    }
    return null;
  };

  const answer = (): InboxBehindAnswer => {
    const t = now();
    const list = behindList(inputs(t), t);
    const rows = list.map((v): InboxBehindRow => ({ ...v, reply_to: v.action === "resume" ? lastAgentMessage(v.id) : null }));
    return { serverSession: deps.serverSession, count: behindCount(list), rows };
  };

  /** Nudge each named thread still nudgeable now; the rest are skipped. One note per thread, each with its own reason. */
  const nudge = (body: Record<string, unknown>): { nudged: string[]; skipped: string[] } => {
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!key || key.length > 128) throw new InboxError("validation_error", "idempotency_key: required, at most 128 characters.", { field: "idempotency_key" });
    const ids = Array.isArray(body.threads) ? body.threads : null;
    if (!ids || ids.length === 0 || ids.length > 500 || !ids.every((id) => isInboxId("msg", id))) throw new InboxError("validation_error", "threads: 1 to 500 thread ids.", { field: "threads" });
    const t = now();
    const byId = new Map(behindList(inputs(t), t).map((v) => [v.id, v]));
    // A replayed press answers what it did: the notes it wrote carry its key.
    const done = new Set(store.tidyNotes().filter((n) => isInboxNudgeRun(n.tidy?.id) && n.idempotency_key?.startsWith(`${key}:`)).map((n) => n.thread_id));
    const nudged: string[] = [];
    const skipped: string[] = [];
    for (const id of new Set(ids as string[])) {
      if (done.has(id)) {
        nudged.push(id);
        continue;
      }
      const verdict = byId.get(id);
      const owner = verdict?.action === "nudge" ? store.threadOwner(id, deps.isSessionLive) : null;
      if (!verdict || !owner) {
        skipped.push(id);
        continue;
      }
      store.sendTidy({ run: inboxId("ndg"), to: { host: owner.host ?? "agent", session: owner.session }, threadIds: [id], body: behindNudgeText(verdict.reason), idempotency_key: `${key}:${id}` });
      nudged.push(id);
    }
    return { nudged, skipped };
  };

  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== "/api/inbox/behind" && url.pathname !== "/api/inbox/behind/nudge") return null;
    if (url.pathname === "/api/inbox/behind") {
      if (req.method !== "GET") return deps.json({ error: "Use GET." }, 405);
      // Another site's page must not read which threads are stuck.
      if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return deps.json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
      return deps.json(answer());
    }
    if (req.method !== "POST") return deps.json({ error: "Use POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return deps.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const result = nudge(body);
    return deps.json({ ...answer(), ...result });
  };

  return { route, answer, nudge };
}
