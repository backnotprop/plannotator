/**
 * Tidy's routes (owner-approved design, 2026-10-28; packages/core/inbox-tidy.ts):
 *
 * - `GET /api/inbox/tidy?project=&surface=list|board`: who Tidy would ask in
 *   the list's (or the Board's) scope, and the last run's progress.
 *   `threads=<id>,<id>` (approval "inbox-multi-select"): the threads the person
 *   picked instead, with the picked threads nobody is asked about.
 * - `POST /api/inbox/tidy { sessions, idempotency_key, project?, surface?, thread_ids?, words? }`:
 *   asks the named sessions (each must still be in the plan), writing each
 *   one's Tidy notes. A replay of the key answers the run it wrote. `words`:
 *   the person's own instructions, kept for Recent (`inbox/tidy-words.json`).
 *
 * Bun only, like the rest of the Inbox. The window's guards are the server's
 * own (a write from another site is refused before routing; the read is
 * refused here, as the other read routes do).
 */

import { type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import { commandAsk, commandByOf } from "./inbox-command-by";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxId, inboxTidyWords, isInboxId, type InboxAgentRuntime, type InboxSteps, type InboxTidyAgent, type InboxTidyCombine, type InboxTidyPlan, type InboxTidyReach, type InboxTidyRun } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxTidyBody, inboxTidyPlan, inboxTidyRun, inboxTidyWakeThread, type InboxTidyPlanAgent, type InboxTidySurface } from "@plannotator/shared/inbox/tidy";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { INBOX_WAKE_ONLY_LIVE_MS } from "./inbox-sessions";

export interface InboxTidyDeps {
  store: InboxStore;
  serverSession: string;
  /** A session whose connection (or Codex's queue) delivers to it now; null when none does. */
  deliveryConnectionOf: (session: string) => { busy: boolean | null } | null;
  /** Since when a live session is idle (epoch ms), or null while busy or when it does not say. */
  idleSince: (session: string) => number | null;
  /** The agents that read the Inbox over MCP only, and when they were last seen. */
  mcpAgents: () => { session: string; last_at: string }[];
  boardOn: () => boolean;
  /** Thread steps' staleness (inbox-steps.ts `inboxStepsStale`) while the person's switch is on, read per plan; null when off. */
  stepsStale?: () => ((record: InboxSteps) => boolean) | null;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  now?: () => number;
  /** Projects that are one (inbox-combine-suggestions.ts). */
  combineSuggestions?: () => InboxTidyCombine[];
  /** Whether repositories are still being read, so `combineSuggestions` may be short of a pair. */
  combineLoading?: () => boolean;
  /** A session's title, as Combine's (the sidebar's Agents name). */
  titleOf?: (session: string) => string | null;
  /** The app a session runs in when not its host's own (Oh My Pi): its agent is named after it. */
  runtimeOf?: (session: string) => InboxAgentRuntime | undefined;
}

/** The person's Tidy instructions on disk (Recent, and each run's "You added"), outside the event log. */
const TIDY_WORDS_FILE = "tidy-words.json";
const TIDY_WORDS_KEPT = 20;
const TIDY_RECENT_SHOWN = 3;
/** At most this many picked threads in one Tidy. */
const TIDY_PICKED_MAX = 500;

interface TidyWordsEntry {
  run: string;
  words: string;
  at: string;
}

function readTidyWords(dir: string): TidyWordsEntry[] {
  try {
    const value = JSON.parse(readFileSync(join(dir, TIDY_WORDS_FILE), "utf8")) as { runs?: unknown };
    if (!Array.isArray(value.runs)) return [];
    return value.runs.filter((r): r is TidyWordsEntry => !!r && typeof r.run === "string" && typeof r.words === "string" && r.words !== "" && typeof r.at === "string");
  } catch {
    return [];
  }
}

function writeTidyWords(dir: string, runs: TidyWordsEntry[]): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, TIDY_WORDS_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, runs })}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

/** The last instructions, newest first, each once (compared without case). */
function recentWords(runs: readonly TidyWordsEntry[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of [...runs].reverse()) {
    const key = entry.words.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry.words);
    if (out.length === TIDY_RECENT_SHOWN) break;
  }
  return out;
}

/** `threads=<id>,<id>` or a body's `thread_ids`: the picked threads, or null for the list's (or the Board's) Tidy. */
function pickedOf(value: unknown): Set<string> | null {
  if (value === null || value === undefined || value === "") return null;
  const ids = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : null;
  if (!ids || ids.length === 0 || ids.length > TIDY_PICKED_MAX || ids.some((id) => typeof id !== "string" || !isInboxId("msg", id))) {
    throw new InboxError("validation_error", `thread_ids: the picked threads' ids, at most ${TIDY_PICKED_MAX}.`, { field: "thread_ids" });
  }
  return new Set(ids as string[]);
}

export function createInboxTidy(deps: InboxTidyDeps) {
  const { store } = deps;
  const now = () => deps.now?.() ?? Date.now();

  /** How each session is reached now: woken by its connection, at its next Inbox call (MCP only, seen within the hour), or not (ended). */
  const reachFor = (): ((session: string) => InboxTidyReach | null) => {
    // Presence is the live sessions' clock (the wall clock), as for every other liveness check.
    const t = Date.now();
    const mcp = new Map(deps.mcpAgents().map((agent) => [agent.session, Date.parse(agent.last_at)]));
    return (session) => {
      if (deps.deliveryConnectionOf(session)) return "wakes";
      const seen = mcp.get(session);
      return seen !== undefined && t - seen <= INBOX_WAKE_ONLY_LIVE_MS ? "next_call" : null;
    };
  };

  const scopeOf = (value: unknown): string | null => {
    if (value === null || value === undefined || value === "") return null;
    if (!isInboxId("prj", value)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
    if (!store.project(value)) throw new InboxError("project_not_found", `No project ${value}.`);
    return value;
  };
  const surfaceOf = (value: unknown): InboxTidySurface => (value === "board" ? "board" : "list");

  const runNow = (reachOf: (session: string) => InboxTidyReach | null): InboxTidyRun | null => {
    const run = inboxTidyRun(store, { now: now(), idleSince: deps.idleSince, reachOf, runtimeOf: deps.runtimeOf });
    const words = run ? readTidyWords(store.dir).find((entry) => entry.run === run.id)?.words : undefined;
    return run && words ? { ...run, words } : run;
  };

  const planFor = (inbox: InboxScope, projectId: string | null, surface: InboxTidySurface, reachOf: (session: string) => InboxTidyReach | null, threadIds: ReadonlySet<string> | null = null) =>
    inboxTidyPlan(store, { inbox, projectId, surface, now: now(), reachOf, runtimeOf: deps.runtimeOf, boardOn: deps.boardOn(), stepsStale: deps.stepsStale?.() ?? null, threadIds });

  /** What names an agent in the picker beside its host (`inboxCombineAgentLabel`). */
  const labelParts = (agent: InboxTidyPlanAgent): Pick<InboxTidyAgent, "title" | "thread" | "project"> => {
    const title = deps.titleOf?.(agent.session);
    const first = agent.items[0];
    return { ...(title ? { title } : {}), ...(first ? { thread: first.subject, ...(first.project.name ? { project: first.project.name } : {}) } : {}) };
  };

  const plan = (inbox: InboxScope, projectId: string | null, surface: InboxTidySurface, threadIds: ReadonlySet<string> | null = null): InboxTidyPlan => {
    const reachOf = reachFor();
    const found = planFor(inbox, projectId, surface, reachOf, threadIds);
    // A session that never wrote anywhere has no thread to carry its wake: not offered.
    const agents = found.agents.filter((agent) => inboxTidyWakeThread(store, agent) !== null);
    // The list's Tidy only, and every project: a project filter does not hide a duplicate of it. Never for picked threads.
    const combine = surface === "list" && !threadIds ? (deps.combineSuggestions?.() ?? []) : [];
    return {
      serverSession: deps.serverSession,
      recent: recentWords(readTidyWords(store.dir)),
      ...(found.unreached ? { unreached: found.unreached } : {}),
      ...(combine.length > 0 ? { combine } : {}),
      ...(surface === "list" && !threadIds && deps.combineLoading?.() ? { combine_loading: true as const } : {}),
      count: agents.reduce((n, a) => n + a.items.length, 0) + combine.length,
      agents: agents.map((agent) => ({
        session: agent.session,
        host: agent.host,
        name: agent.name,
        ...labelParts(agent),
        reach: agent.reach,
        items: agent.items.map((item) => ({ thread_id: item.thread_id, subject: item.subject, project: item.project, reasons: item.reasons })),
      })),
      run: runNow(reachOf),
    };
  };

  /** Asks the named sessions; each still in the plan gets its notes. */
  const start = (body: Record<string, unknown>): { run: InboxTidyRun | null; asked: string[] } => {
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!key || key.length > 128) throw new InboxError("validation_error", "idempotency_key: required, at most 128 characters.", { field: "idempotency_key" });
    if (!Array.isArray(body.sessions) || body.sessions.length === 0 || body.sessions.some((s) => typeof s !== "string" || !s)) {
      throw new InboxError("validation_error", "sessions: the sessions to ask, by id.", { field: "sessions" });
    }
    const reachOf = reachFor();
    // A replay: the run this key wrote.
    const replayed = store.tidyNotes().filter((m) => m.idempotency_key === key);
    if (replayed.length > 0) {
      return { run: runNow(reachOf), asked: [...new Set(replayed.map((m) => m.to!.session))] };
    }
    const wanted = new Set(body.sessions as string[]);
    const threadIds = pickedOf(body.thread_ids);
    const words = inboxTidyWords(body.words);
    const by = commandByOf(body);
    const asking = store.inboxes.asked(body.inbox);
    const inbox = asking ? store.inboxes.means(asking) : "all";
    const found = planFor(inbox, scopeOf(body.project), surfaceOf(body.surface), reachOf, threadIds);
    const run = inboxId("tdy");
    const asked: string[] = [];
    for (const agent of found.agents) {
      if (!wanted.has(agent.session)) continue;
      const wake = inboxTidyWakeThread(store, agent);
      if (!wake) continue;
      const threads = [wake, ...agent.items.flatMap((item) => (item.thread_id ? [item.thread_id] : []))];
      // Asked by command: said as that agent's, never as the person's (inbox-command-by.ts).
      const text = inboxTidyBody(agent, { picked: threadIds !== null, words });
      store.sendTidy({ run, to: { host: agent.host ?? "agent", session: agent.session }, threadIds: threads, body: by ? commandAsk(text, by) : text, idempotency_key: key });
      asked.push(agent.session);
    }
    if (asked.length === 0) throw new InboxError("nothing_to_tidy", "None of those sessions has anything to tidy now.");
    // Recent keeps the person's own words, never a command's.
    if (words && !by) writeTidyWords(store.dir, [...readTidyWords(store.dir), { run, words, at: new Date(now()).toISOString() }].slice(-TIDY_WORDS_KEPT));
    return { run: runNow(reachOf), asked };
  };

  /** The routes; null when the path is not one of them. */
  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== "/api/inbox/tidy") return null;
    if (req.method === "GET") {
      // Another site's page must not read who owes the person what.
      if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
        return deps.json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
      }
      return deps.json(plan(store.inboxes.shown(url.searchParams.get("inbox")), scopeOf(url.searchParams.get("project")), surfaceOf(url.searchParams.get("surface")), pickedOf(url.searchParams.get("threads"))));
    }
    if (req.method !== "POST") return deps.json({ error: "Use GET or POST." }, 405);
    const body = await deps.readBody(req);
    if (checkServerSession(body, deps.serverSession) === "mismatch") return deps.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    return deps.json({ serverSession: deps.serverSession, ...start(body) });
  };

  return { route, plan, reachFor };
}
