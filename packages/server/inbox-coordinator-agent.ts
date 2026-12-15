/**
 * `plannotator inbox coordinator <verb>` (apps/hook/server/inbox-coordinator-command.ts) on the Inbox's side, behind
 * the experimental switch `coordinator` (docs/agent-guides/inbox-coordinator.md). One route, `POST
 * /api/inbox/coordinator`, `{ verb, …, by }`, as `/api/inbox/swarm` is for its command. Bun only (the Inbox).
 *
 * Who may call: the agent session that owns a coordinator's chat now (`store.threadOwner` of the chat: no session id
 * is stored), named by `by.session` as `inbox call` names it. Guards, each answered before anything is read or written:
 * - the switch is off: the plain 404 a route that does not exist answers;
 * - a device door (a phone, a linked computer): the same 404; another site's page: `403 cross_origin`. The cloud
 *   agents' door does not carry this route (inbox-agent-routes.ts `ROUTES` does not name it);
 * - the caller owns no live coordinator's chat: `403 not_a_coordinator`;
 * - a write names only a thread on that coordinator's own live list (`409 thread_not_managed`), a question waiting on
 *   the person in such a thread (`404 question_not_found`, `409 question_not_open`).
 * Every text is cleaned and capped as the record's store does (packages/shared/inbox/coordinator-fields.ts).
 *
 * Verbs: `list` (`state`), `show` (`thread`, `any`), `person` (`thread`), `agent` (`thread`), `status` (`thread`,
 * `line`), `summary` (`text` or `clear`), `point` (`thread`), `open` (`thread` or `path`), `pass`
 * (`pass`: "start" or "done"; done only while one runs, `409 pass_not_running`), `usage` (this computer's load, and
 * the Accounts page's readings, read again when 15 minutes old; coordinator-usage.ts, inbox-usage-refresh.ts), the run verbs
 * (inbox-coordinator-run.ts), and `pass-up` (`item`, `why`), `take-back` (`item`), `answer` (`question`, `pick` or
 * `words`, `why`) and `plan` (`message`, `outcome`, `comments`) (inbox-coordinator-answer.ts). Each answers `{ text, … }`: `text` is the plain lines the command prints; the rest is its
 * `--json` value under `json`.
 */
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { inboxHostName, inboxRunsInWords, isInboxActionReport, isInboxNote, isInboxSessionId, isT3ThreadId, type InboxAgent, type InboxCloudFacts, type InboxListRow, type InboxSteps, type InboxThread } from "@plannotator/core/inbox-types";
import { basename, isAbsolute } from "node:path";
import type { InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorOpenedWhat, InboxCoordinatorSettings, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { ASK_KEY_ERROR, ASK_STATES, ASK_USAGE, isAskKey, isAskState, isAskThreads } from "@plannotator/shared/inbox/coordinator-asks";
import { isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, COORDINATOR_CAPS, COORDINATOR_PASS_STALE_MS, coordinatorLinked, linkedProjectName, passOf, passRunning } from "@plannotator/shared/inbox/coordinator-fields";
import { cloudFactsLines, cloudFactsRow, inboxCloudFactsChecked } from "@plannotator/shared/inbox/cloud-facts";
import { agentOf, ageWords, chatPersonOf, COORDINATOR_STATES, listLineOf, personOf, questionId, showOf, threadName, type CoordinatorAgentPlace, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { itemNumber } from "@plannotator/shared/inbox/coordinator-items";
import { coordinatorPage, coordinatorPageLines, holdsWords, tallyWords } from "@plannotator/shared/inbox/coordinator-pages";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { coordinatorSettings, type InboxCoordinatorStore } from "./inbox-coordinators";
import { COORDINATOR_RUN_VERBS, coordinatorWorkerDefault, isCoordinatorRunVerb, type CoordinatorRunAsk } from "./inbox-coordinator-run";
import { ghostQuoted } from "@plannotator/shared/inbox/ghost-thread";
import type { InboxThreadAgents } from "./inbox-thread-agent";
import { COORDINATOR_REMIND_VERBS, isCoordinatorRemindVerb, type CoordinatorRemindAsk } from "./inbox-coordinator-remind";
import { COORDINATOR_ANSWER_VERBS, isCoordinatorAnswerVerb, type CoordinatorAnswerAsk } from "./inbox-coordinator-answer";
import { cloudAgentsLine, computerAgents, coordinatorUsage, coordinatorUsageText, type ComputerLoad, type CoordinatorUsageReads } from "@plannotator/shared/inbox/coordinator-usage";
import { actedOnItems, createCoordinatorInbox, questionOfItem, threadOfItem, type CoordinatorInboxAsk } from "./inbox-coordinator-inbox";
import { coordinatorFollow, type CoordinatorFollowDeps } from "./inbox-coordinator-choices";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";
import { passedUpLine, passedUpNow, type PassedUpNow } from "@plannotator/shared/inbox/coordinator-pass-up";

export const INBOX_COORDINATOR_AGENT_ROUTE = "/api/inbox/coordinator";

export const COORDINATOR_VERBS = ["list", "show", "person", "agent", "ask", "asks", "status", "summary", "point", "open", "quiet", "unquiet", "pass", "usage", "inbox", "follow", "unfollow", ...COORDINATOR_RUN_VERBS, ...COORDINATOR_REMIND_VERBS, ...COORDINATOR_ANSWER_VERBS] as const;
export type CoordinatorVerb = (typeof COORDINATOR_VERBS)[number];

/** How long `usage` waits for the cloud accounts' lines. */
const COORDINATOR_CLOUD_WAIT_MS = 5_000;

export interface CoordinatorAgentDeps {
  /** The experimental switch, read on every request. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** The session that owns a thread now (`store.threadOwner`). */
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** The agent a held thread belongs to, whoever wrote last in it (inbox-thread-agent.ts). Absent: its owner. */
  threadAgent?: (threadId: string) => { host: string | null; session: string } | null;
  /** The names a thread shows its agents under: its own, and the others `tell --to` takes. Absent: not said. */
  agentNames?: Pick<InboxThreadAgents, "nameOf" | "others">;
  /** Read again the threads a coordinator holds on linked computers (inbox-coordinator-linked.ts); one that is away keeps its last reading. */
  linked?: (coordinatorId: string) => Promise<void>;
  /** The linked computer a held thread is on, and whether it is away now: then what is shown is how it last was. */
  computerOf?: (entry: InboxCoordinatorThread) => { name: string; away: boolean } | null;
  /** A thread on this computer with its messages' seq (`store.windowThread`), or null. */
  thread: (threadId: string) => InboxThread | null;
  /** The sessions that ran a chat before its agent now, after a switch (`store.coordinatorFormerAgents`). Absent: none. */
  formerAgents?: (threadId: string) => readonly { session: string }[];
  /** A command from this session, before its chat is looked up (inbox-coordinator-switch.ts `arrived`). */
  arrived?: (session: string) => void;
  /** The thread a message is in on this computer (`store.message(id)?.thread_id`), or null. */
  threadOfMessage: (messageId: string) => string | null;
  /** The list as the window reads it with Grid's fields, and the Agents list (one read per request). */
  list: () => { rows: InboxListRow[]; agents: InboxAgent[] };
  /** A thread's latest checklist. */
  steps: (threadId: string) => InboxSteps | null;
  /** This computer's projects: `person` names the ones the person's "Looks after" holds. */
  projects: () => { id: string; name: string }[];
  /** Whether New message offers the agent now (as `createCoordinatorRun`'s): `person` names only an agent `start` can start. Absent: never. */
  offered?: (agent: string) => boolean;
  selfId?: () => string;
  /**
   * The thread's agent is stopped now: its newest launch's run line, a session the person started there too (whose
   * thread `stop` and `restart` refuse, `person_took_over`). Absent: never read as stopped.
   */
  stopped?: (threadId: string) => boolean;
  /** Its agent failed now (the same run line). Absent: never. */
  failed?: (threadId: string) => boolean;
  /**
   * What a session runs in, the linked computer it runs on (null: this one), and for one there, its agent as that
   * computer's list has it. Absent: not known.
   */
  place?: (threadId: string, owner: { host: string | null; session: string }) => (CoordinatorAgentPlace & { agent?: InboxAgent | null }) | Promise<CoordinatorAgentPlace & { agent?: InboxAgent | null }>;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The verbs that run threads (inbox-coordinator-run.ts `createCoordinatorRun`). Absent: they are refused. */
  run?: (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => Promise<{ text: string; json: Record<string, unknown> }>;
  /** `remind`, `reminders`, `forget`, `wait` (inbox-coordinator-remind.ts `createCoordinatorRemind`). Absent: they are refused. */
  remind?: (ask: CoordinatorRemindAsk, c: InboxCoordinator, signal?: AbortSignal) => Promise<{ text: string; json: unknown }>;
  /** `open <path>`: a regular file the Inbox's file view shows (`checkInboxReadableFile` under `inboxViewRefusal`). Absent: none is. */
  fileHere?: (path: string) => Promise<"ok" | "missing" | "refused">;
  /** Absent: `pass-up`, `take-back`, `answer` and `plan` are refused. */
  answers?: (ask: CoordinatorAnswerAsk, c: InboxCoordinator) => Promise<{ text: string; json: Record<string, unknown> }>;
  /** Reads usage again where the last reading is 15 minutes old (inbox-usage-refresh.ts), before `usage` below. It never rejects. */
  refreshUsage?: () => Promise<void>;
  /** As `LinkedDoorDeps.cloudLook`, for this computer's threads. */
  cloudLook?: (threadIds: readonly string[]) => Promise<void>;
  /** What is known of a session in the cloud (`InboxCloudFacts`); null: nothing. */
  cloudOf?: (session: string) => InboxCloudFacts | null;
  /** The usage readers' kept answers (the Accounts page's reads). It starts no read. Absent: none was read. */
  usage?: () => CoordinatorUsageReads;
  /** Its own inbox (inbox-coordinator-inbox.ts). Absent: `inbox` is refused and no id of an item is taken. */
  items?: CoordinatorItemStore;
  /** What it follows changed: read it now. */
  followed?: (coordinatorId: string) => void;
  /** The computer a thread is on, for `follow` (inbox-coordinator-choices.ts). Absent: `follow` is refused. */
  where?: CoordinatorFollowDeps["where"];
  /** This computer's load now (inbox-computer-load.ts). Absent: not read. */
  computerLoad?: () => Promise<ComputerLoad>;
  /** `usage`: one line per linked cloud account, what room it has. Absent: no line. */
  cloud?: () => Promise<string[]>;
  /** Tests: how long `usage` waits for those lines (`COORDINATOR_CLOUD_WAIT_MS`). */
  cloudWaitMs?: number;
  /** A live coordinator's session ran a command now, one that only reads too (the watch's `acted`). */
  acted?: (coordinatorId: string) => void;
  now?: () => number;
}

const STATUS: Record<string, number> = {
  validation_error: 422,
  not_a_coordinator: 403,
  several_coordinators: 409,
  thread_not_managed: 409,
  thread_not_found: 404,
  question_not_found: 404,
  ask_not_found: 404,
  not_in_list: 404,
  item_not_found: 404,
  question_not_open: 409,
  coordinator_ended: 409,
  folder_untrusted: 409,
  project_not_found: 404,
  ghost_thread: 409,
  already_coordinator: 409,
  own_session: 409,
  thread_held: 409,
  launch_off: 409,
  agent_unavailable: 409,
  session_not_live: 409,
  thread_name_taken: 409,
  folder_missing: 404,
  folder_unavailable: 409,
  not_looked_after: 409,
  agent_not_in_thread: 404,
  no_agent: 409,
  pass_not_running: 409,
  not_finished: 409,
  agent_working: 409,
  agent_waits_on_person: 409,
  agent_has_other_work: 409,
  message_waiting: 409,
  person_is_there: 409,
  turn_unknown: 409,
  close_unsure: 409,
  close_failed: 502,
  close_not_offered: 409,
  machine_needs_update: 409,
  machine_offline: 503,
  computer_not_found: 404,
  too_late: 409,
  not_started_by_you: 409,
  stopped_by_person: 409,
  person_took_over: 409,
  still_running: 409,
  not_stopped: 409,
  still_starting: 409,
  cannot_restart: 409,
  launch_not_found: 404,
  launch_in_t3: 409,
  launch_in_rex: 409,
  reminder_not_found: 404,
  wait_interrupted: 503,
  file_not_found: 404,
  file_refused: 403,
  no_attachments: 409,
  plan_not_found: 404,
  plan_settled: 409,
  plan_superseded: 409,
  question_picked: 409,
  permission_prompt: 409,
  passed_up_not_found: 404,
  passed_up_answered: 409,
  question_revision_conflict: 409,
  question_superseded: 409,
  question_answered_in_reply: 409,
  question_set_aside: 409,
  question_already_sent: 409,
};

const FIELDS = ["verb", "kind", "after", "until", "long", "items", "except", "handled", "op", "every", "kinds", "thread", "threads", "key", "from", "line", "text", "clear", "question", "why", "state", "any", "by", "agent", "model", "effort", "project", "folder", "computer", "name", "body", "to", "pass", "in", "at", "on", "quiet", "note", "reminder", "all", "timeout", "path", "item", "pick", "words", "message", "outcome", "comments", "remove", "details", "result", "show", "as"];
const THREAD_RE = /^[A-Za-z0-9_]{1,80}$/;
const QUESTION_RE = /^([A-Za-z0-9_]{1,80})\/([A-Za-z0-9_-]{1,80})$/;
const ITEM_RE = /^[A-Za-z0-9_]{1,80}(\/[A-Za-z0-9_-]{1,80})?$/;

interface Ask {
  verb: CoordinatorVerb;
  thread?: string;
  key?: string;
  from?: string;
  line?: string;
  text?: string;
  clear?: boolean;
  question?: string;
  why?: string;
  /** pass-up: the coordinator's own question that stands for the worker's. */
  as?: string;
  state?: string;
  any?: boolean;
  agent?: string;
  model?: string;
  effort?: string;
  project?: string;
  folder?: string;
  computer?: string;
  name?: string;
  body?: string;
  /** `send`: the running agent's session. */
  to?: string;
  /** `pass`: begin a look over its threads, or end it. */
  pass?: "start" | "done";
  /** `remind`, `forget`, `wait` (inbox-coordinator-remind.ts). */
  in?: string;
  at?: string;
  on?: string;
  quiet?: string;
  note?: string;
  reminder?: string;
  all?: boolean;
  timeout?: string;
  /** `open`: an absolute path on this computer. */
  path?: string;
  item?: string;
  pick?: string[];
  /** `ask --thread`: the held threads working on the request; none clears them (`--no-thread`). */
  threads?: string[];
  /** `ask --remove`: take the ask off the list (one that was never work). */
  remove?: boolean;
  /** `ask --details`: what the person wants, what was decided, what is left; blank clears them. */
  details?: string;
  result?: string;
  show?: string;
  words?: string;
  message?: string;
  outcome?: "start" | "send_back";
  comments?: string;
  kind?: string;
  after?: string;
  until?: string;
  long?: boolean;
  items?: string[];
  except?: string[];
  handled?: boolean;
  op?: string;
  every?: string;
  kinds?: string[];
  session: string;
}

/** The lists that come a page at a time (shared coordinator-pages.ts). */
const LONG_LISTS: ReadonlySet<string> = new Set(["list", "person", "asks", "agents"]);
/** The most threads an ask's row names; `asks <key>` names them all. */
const ASK_ROW_THREADS = 3;

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });

export function coordinatorAskOf(body: Record<string, unknown>): Ask {
  const extra = Object.keys(body).find((field) => !FIELDS.includes(field));
  if (extra) throw bad(extra, "not taken here.");
  if (!(COORDINATOR_VERBS as readonly unknown[]).includes(body.verb)) throw bad("verb", `one of ${COORDINATOR_VERBS.join(", ")}.`);
  const by = body.by && typeof body.by === "object" && !Array.isArray(body.by) ? (body.by as Record<string, unknown>) : null;
  const session = typeof by?.session === "string" ? by.session.trim() : "";
  if (!session) throw bad("by.session", "the agent's session (run it from your agent session, or pass --session).");
  const ask: Ask = { verb: body.verb as CoordinatorVerb, session };
  if (body.pass !== undefined && body.pass !== "start" && body.pass !== "done") throw bad("pass", '"start" or "done".');
  if (body.pass !== undefined) ask.pass = body.pass as "start" | "done";
  for (const field of ["thread", "key", "from", "line", "text", "question", "why", "state", "agent", "model", "effort", "project", "folder", "computer", "name", "body", "to", "in", "at", "on", "quiet", "note", "reminder", "timeout", "path", "item", "words", "message", "comments", "details", "result", "show", "kind", "after", "until", "op", "every", "as"] as const) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") throw bad(field, "a string.");
    ask[field] = value;
  }
  for (const field of ["clear", "any", "all", "remove", "handled", "long"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") throw bad(field, "true or false.");
    ask[field] = body[field] as boolean;
  }
  if (ask.thread !== undefined && !THREAD_RE.test(ask.thread)) throw bad("thread", "a thread's id (msg_…).");
  if (body.outcome !== undefined && body.outcome !== "start" && body.outcome !== "send_back") throw bad("outcome", '"start" or "send_back".');
  if (body.outcome !== undefined) ask.outcome = body.outcome as "start" | "send_back";
  if (body.threads !== undefined) {
    const { threads } = body;
    if (Array.isArray(threads) && !threads.length) ask.threads = [];
    else if (isAskThreads(threads)) ask.threads = [...new Set(threads)];
    else throw bad("threads", "thread ids (msg_…) on your list, or none to clear them.");
  }
  if (body.pick !== undefined) {
    if (!Array.isArray(body.pick) || body.pick.length === 0 || !body.pick.every((p) => typeof p === "string" && p.trim() !== "")) throw bad("pick", "one or more choices' labels.");
    ask.pick = body.pick as string[];
  }
  if (body.kinds !== undefined) {
    if (!Array.isArray(body.kinds) || !body.kinds.every((k) => typeof k === "string")) throw bad("kinds", "kinds of event.");
    ask.kinds = body.kinds as string[];
  }
  for (const field of ["items", "except"] as const) {
    const ids = body[field];
    if (ids === undefined) continue;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && itemNumber(id) !== null)) throw bad(field, "items' ids (i4101 …).");
    ask[field] = ids as string[];
  }
  if (ask.after !== undefined && ask.verb !== "inbox" && !LONG_LISTS.has(ask.verb)) throw bad("after", `only ${[...LONG_LISTS].join(", ")} and inbox take it.`);
  for (const field of ["kind", "kinds", "until", "long", "items", "except", "handled", "op", "every"] as const) if (ask[field] !== undefined && ask.verb !== "inbox") throw bad(field, "only coordinator inbox takes it.");
  if (ask.item !== undefined && !ITEM_RE.test(ask.item)) throw bad("item", "a message's id (msg_…), or a question's (<message id>/<key>).");
  if (ask.as !== undefined && (ask.verb !== "pass-up" || !QUESTION_RE.test(ask.as))) throw bad("as", "goes with pass-up: your own question's id, <message id>/<key>.");
  if (ask.message !== undefined && !THREAD_RE.test(ask.message)) throw bad("message", "a message's id (msg_…).");
  if (ask.verb === "answer" && ask.question !== undefined && itemNumber(ask.question) === null && !QUESTION_RE.test(ask.question)) throw bad("question", "a question's id, <message id>/<key> (show lists them).");
  // `send`: a session's shape (a T3 Code thread's included, at most its 4096 characters), never echoed back when it is not.
  if (ask.to !== undefined) ask.to = ask.to.trim();
  if (ask.verb === "tell" && ask.to !== undefined && (!ask.to || ask.to.length > 200)) throw bad("to", "an agent's name in the thread (plannotator inbox coordinator show lists them).");
  if (ask.verb !== "tell" && ask.to !== undefined && !isInboxSessionId(ask.to) && !isT3ThreadId(ask.to)) throw bad("to", "a running agent's session (plannotator inbox coordinator agents).");
  if (ask.verb === "ask") {
    if (!isAskKey(ask.key)) throw bad("key", ASK_KEY_ERROR);
    if (ask.state !== undefined && !isAskState(ask.state)) throw bad("state", ASK_USAGE);
    if (ask.remove && (ask.from !== undefined || ask.name !== undefined || ask.state !== undefined || ask.threads !== undefined || ask.details !== undefined)) throw bad("remove", "takes the ask off the list; give it the key alone.");
  } else if (ask.verb === "asks") {
    if (ask.state !== undefined && !isAskState(ask.state)) throw bad("state", `one of ${ASK_STATES.join(", ")}.`);
  } else if (ask.verb !== "inbox" && ask.state !== undefined && !(COORDINATOR_STATES as readonly string[]).includes(ask.state)) throw bad("state", `one of ${COORDINATOR_STATES.join(", ")}.`);
  if (ask.verb === "asks" && ask.key !== undefined && !isAskKey(ask.key)) throw bad("key", ASK_KEY_ERROR);
  if ((ask.result !== undefined || ask.show !== undefined) && (ask.verb !== "ask" || ask.state !== "complete" || !cleanLine(ask.result, 320))) throw bad("result", ASK_USAGE);
  if (ask.details !== undefined && ask.verb !== "ask") throw bad("details", "only coordinator ask takes it.");
  const needs: Partial<Record<CoordinatorVerb, (keyof Ask)[]>> = { show: ["thread"], agent: ["thread"], status: ["thread", "line"], point: ["thread"], quiet: ["thread"], unquiet: ["thread"], pass: ["pass"], start: ["name", "body"], send: ["to", "name", "body"], tell: ["thread", "text"], adopt: ["thread"], release: ["thread"], done: ["thread"], stop: ["thread"], close: ["thread"], restart: ["thread"], "pass-up": ["item"], "take-back": ["item"], answer: ["question"], plan: ["message", "outcome"] };
  if (ask.remove !== undefined && ask.verb !== "ask") throw bad("remove", "only coordinator ask takes it.");
  for (const field of needs[ask.verb] ?? []) if (ask[field] === undefined) throw bad(field, `coordinator ${ask.verb} needs it.`);
  if (ask.verb === "summary" && (ask.text === undefined) === !ask.clear) throw bad("text", "the summary's lines, or clear.");
  if (ask.verb === "open" && (ask.thread === undefined) === (ask.path === undefined)) throw bad("thread", "a thread's or a message's id, or a path.");
  if (ask.path !== undefined && !isAbsolute(ask.path)) throw bad("path", "an absolute path on this computer.");
  if (ask.verb === "forget" && (ask.reminder === undefined) === !ask.all) throw bad("reminder", "a reminder's id, or all.");
  return ask;
}

/** The coordinator whose chat the session owns now. */
function coordinatorOfSession(deps: CoordinatorAgentDeps, session: string): InboxCoordinator {
  const mine = deps.coordinators.list().filter((c) => isLiveCoordinator(c) && deps.threadOwner(c.thread_id)?.session === session);
  if (mine.length === 0) throw new InboxError("not_a_coordinator", "Your session is not a coordinator's chat agent. Only the agent of a chat the person made a coordinator can use these commands.");
  if (mine.length > 1) throw new InboxError("several_coordinators", "Your session owns more than one coordinator's chat; these commands cannot tell which one you mean.");
  return mine[0]!;
}

/**
 * One held thread and what the Inbox keeps of it, as the commands read it (and the Inbox's watch,
 * inbox-coordinator-watch.ts). `list`: one read for every thread of the call; `managed`: the threads it holds live.
 */
export function coordinatorThreadReader(
  deps: Pick<CoordinatorAgentDeps, "threadOwner" | "threadAgent" | "thread" | "steps" | "stopped" | "failed">,
  list: ReturnType<CoordinatorAgentDeps["list"]>,
  managed: readonly string[],
) {
  // One snapshot per command or watch pass. Reading an owner walks that thread's messages.
  // Keep the first match, including an agent continuing another session.
  const rows = new Map<string, InboxListRow>();
  const agents = new Map<string, InboxAgent>();
  for (const row of list.rows) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
  for (const agent of list.agents) {
    for (const id of [agent.session, ...(agent.continues ?? [])]) if (!agents.has(id)) agents.set(id, agent);
  }
  const at = (id: string) => Date.parse(rows.get(id)?.last_agent_at ?? "") || 0;
  const agentOfThread = deps.threadAgent ?? deps.threadOwner;
  const owners = new Map<string, ReturnType<typeof deps.threadOwner>>();
  const latest = new Map<string, number>();
  for (const id of managed) {
    const owner = agentOfThread(id);
    owners.set(id, owner);
    if (owner) latest.set(owner.session, Math.max(at(id), latest.get(owner.session) ?? -Infinity));
  }
  return (entry: InboxCoordinatorThread): CoordinatorThreadIn => {
    const id = entry.thread_id;
    // show --any may name a thread outside the managed set.
    const owner = owners.has(id) ? owners.get(id)! : agentOfThread(id);
    const agent = owner ? agents.get(owner.session) ?? null : null;
    const agentHere = !!owner && at(id) >= (latest.get(owner.session) ?? -Infinity);
    return { entry, thread: deps.thread(id), row: rows.get(id) ?? null, owner, agent, agentHere, steps: deps.steps(id), stopped: deps.stopped?.(id) === true, failed: deps.failed?.(id) === true };
  };
}

const liveEntry = (c: InboxCoordinator, threadId: string): InboxCoordinatorThread | null => c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m)) ?? null;

/** `asks <key>`: one ask in full, as plain lines. */
function askText(ask: { result?: InboxCoordinatorAsk["result"]; key: string; state: string; name: string; details: { text: string; at: string } | null; threads: { id: string; name: string }[]; message: { id: string; at: string | null; words: string | null } }, t: number): string {
  const indent = (text: string) => text.split("\n").map((line) => (line ? `  ${line}` : ""));
  const ago = (before: string, at: string | null) => (at && Number.isFinite(Date.parse(at)) ? `${before}${ageWords(t - Date.parse(at))} ago` : "");
  return [
    `${ask.key}  ${ask.state}  ${ask.name}`,
    ...(ask.result ? [ask.result.text] : []),
    ...(ask.details ? [`Details${ago(", written ", ask.details.at)}:`, ...indent(ask.details.text)] : ["No details."]),
    ...(ask.threads.length ? ["Threads:", ...ask.threads.map((one) => `  ${one.id}  ${one.name}`)] : ["No threads."]),
    `The person's message (${ask.message.id}${ago(", ", ask.message.at)}):`,
    ...(ask.message.words === null ? ["  It is not in this chat any more."] : indent(ask.message.words)),
  ].join("\n");
}

/** The commands that say how its threads are now, and how long they wait for a linked computer to say it. */
const LINKED_READS: ReadonlySet<string> = new Set(["list", "show", "person", "agent", "pass-up", "take-back", "answer", "plan"]);
const LINKED_READ_WAIT_MS = 4_000;
/** The commands that say how an agent's cloud machine is. */
const CLOUD_LOOKS: ReadonlySet<string> = new Set(["list", "show", "agent"]);

export function createCoordinatorAgentRoute(deps: CoordinatorAgentDeps) {
  const now = deps.now ?? Date.now;

  const answer = async (ask: Ask, c: InboxCoordinator): Promise<Record<string, unknown>> => {
    const t = now();
    const live = c.managed.filter(isLiveEntry);
    const ids = live.map((m) => m.thread_id);
    const chat = { thread: deps.thread(c.thread_id), session: deps.threadOwner(c.thread_id)?.session ?? ask.session, former: (deps.formerAgents?.(c.thread_id) ?? []).map((a) => a.session), summary: c.summary ?? null, activity: c.activity ?? [] };
    const managedEntry = (threadId: string) => {
      const entry = liveEntry(c, threadId);
      if (!entry) throw new InboxError("thread_not_managed", `${threadId} is not on your list of threads. Your threads: plannotator inbox coordinator list.`);
      return entry;
    };
    if (ask.verb === "asks" || ask.verb === "ask") {
      const threadsOf = (ids: readonly string[] | undefined) => (ids && ids.length > ASK_ROW_THREADS ? `${ids.slice(0, ASK_ROW_THREADS).join(" ")} and ${ids.length - ASK_ROW_THREADS} more threads` : ids?.join(" "));
      const row = (item: InboxCoordinatorAsk) => [item.key, item.state, item.message_id, item.name, threadsOf(item.threads), item.details_at && "[details]"].filter(Boolean).join("  ");
      const noAsk = () => new InboxError("ask_not_found", `No ask has the key ${ask.key}. Your asks: plannotator inbox coordinator asks.`);
      if (ask.verb === "asks" && ask.key) {
        const item = c.asks?.find((one) => one.key === ask.key);
        if (!item) throw noAsk();
        const list = deps.list();
        const source = chat.thread?.messages.find((message) => message.id === item.message_id);
        const { details_at: _at, message_id, threads, ...rest } = item;
        const details = deps.coordinators.askDetails(c.id, [item.key]);
        const json = {
          ...rest,
          // A key may be any word, `constructor` too.
          details: Object.hasOwn(details, item.key) ? details[item.key]! : null,
          threads: (threads ?? []).map((id) => ({ id, name: threadName({ row: list.rows.find((r) => r.thread_id === id) ?? null, thread: deps.thread(id), entry: { thread_id: id, how: "adopted", from_message_id: null, added_at: "" } }) })),
          message: { id: message_id, at: source?.created_at ?? null, words: source?.body ?? null },
        };
        return { text: askText(json, t), json };
      }
      if (ask.verb === "asks") {
        const asks = (c.asks ?? []).filter((item) => !ask.state || item.state === ask.state);
        if (!asks.length && ask.after === undefined) return { text: ask.state ? `No ask is ${ask.state}.` : "No asks yet.", json: { asks } };
        const page = coordinatorPage(asks.map((item) => ({ id: item.key, text: row(item), rank: ASK_STATES.indexOf(item.state) })), {
          command: "asks",
          filter: { state: ask.state },
          after: ask.after,
          counts: () => `${asks.length} asks: ${tallyWords(asks.map((item) => item.state))}. Work still to do comes first.`,
        });
        return { text: coordinatorPageLines(page, ask.after, "asks").join("\n"), json: { asks } };
      }
      if (ask.remove) {
        const removed = deps.coordinators.removeAsk(c.id, ask.key!);
        if (!removed) throw noAsk();
        return { text: `Removed ${removed.key}: ${removed.name}`, json: { removed } };
      }
      const existing = c.asks?.find((item) => item.key === ask.key);
      const messageId = ask.from ?? existing?.message_id;
      const name = cleanLine(ask.name ?? existing?.name, COORDINATOR_CAPS.status_line);
      if (!messageId || !name) throw bad("ask", "A new ask needs --from and --name.");
      const source = chat.thread?.messages.find((message) => message.id === messageId);
      // Permission answers live only on the permission card. They have no message of their own to jump to.
      const permissionAnswer = chat.thread?.messages.some((m) => m.author.kind === "agent" && isInboxPermissionSession(m.author.session) &&
        m.questions?.some((question) => question.sent_reply_id === messageId));
      if (!source || source.author.kind !== "person" || permissionAnswer || source.coordinator_note || source.scheduled_run || isInboxNote(source) || isInboxActionReport(source)) {
        throw bad("from", "Use a message from the person in this coordinator chat.");
      }
      const state = ask.state ?? existing?.state;
      if (!isAskState(state)) throw bad("state", ASK_USAGE);
      const held = new Set(ask.threads?.length ? c.managed.filter((m) => !m.released_at).map((m) => m.thread_id) : []);
      const notHeld = ask.threads?.find((thread) => !held.has(thread));
      if (notHeld) throw new InboxError("thread_not_managed", `${notHeld} is not on your list of threads. Your threads: plannotator inbox coordinator list.`);
      const refs = ask.show?.split(",") ?? [];
      if (refs.length > 2) throw bad("show", ASK_USAGE);
      const media = refs.map(ref => {
        const match = /^(msg_\w+)\/([1-9]\d*)$/.exec(ref);
        const message = match && chat.thread?.messages.find(m => m.id === match[1]);
        const files = message && [...(message.inline_images ?? []), ...(message.attachments ?? [])].filter(f => f.kind === "image" || f.kind === "video");
        const file = files && files[Number(match![2]) - 1];
        if (!file || (refs.length === 2 && file.kind !== "image")) throw bad("show", "Use one picture or film, or two pictures, from this chat. Example: msg_ABC/1,msg_ABC/2.");
        return file.id;
      });
      if (new Set(media).size !== media.length) throw bad("show", "Choose distinct before and after pictures.");
      const result = ask.result ? { text: cleanLine(ask.result, 320)!, media } : undefined;
      const item = deps.coordinators.setAsk(c.id, { ...(result ? { result } : {}), key: ask.key!, state, message_id: messageId, name, ...(ask.threads ? { threads: ask.threads } : {}) }, ask.details);
      // The person reads an ask's description by pointing at it, so one still worked on without it is asked for here.
      const missing = ask.details === undefined && item.state !== "complete" && !item.details_at;
      return { text: missing ? `${row(item)}\nThis ask has no description yet. Write what the person wants, what is decided and what is left: plannotator inbox coordinator ask ${item.key} --details -` : row(item), json: item };
    }
    if (ask.verb === "list") {
      const read = coordinatorThreadReader(deps, deps.list(), ids);
      const lines = live
        .map((entry) => {
          const one = read(entry);
          const on = deps.computerOf?.(entry) ?? null;
          const facts = on ? inboxCloudFactsChecked(one.agent?.cloud) : one.owner ? (deps.cloudOf?.(one.owner.session) ?? null) : null;
          const cloud = facts && cloudFactsRow(facts);
          return { ...listLineOf(one, t), ...(cloud ? { cloud } : {}), ...(on ? { computer: on.name, ...(on.away ? { away: true } : {}) } : {}), passed_up: passedUpOf(one) };
        })
        .filter((line) => (!ask.state || line.state === ask.state) && (!ask.project || line.project === ask.project) && holdsWords(ask.text, line.name, line.line, line.question));
      const json = { open: live.length, person_last_here: chatPersonOf(chat).last_here, threads: lines };
      const rowText = (l: (typeof lines)[number]) => [l.id, l.state, l.quiet && "[quiet]", l.name, l.agent, "computer" in l && `on ${l.computer}${"away" in l ? " (away now; this is how it last was)" : ""}`, "cloud" in l && l.cloud, l.steps && `steps ${l.steps}`, l.pr, l.question && `asks: ${l.question} (${l.question_age})`, l.line && `line: ${l.line}`, passedUpCount(l.passed_up)].filter(Boolean).join(" · ");
      const filtered = ask.project !== undefined || ask.text !== undefined;
      if (!lines.length && ask.after === undefined) return { text: filtered ? "No thread you coordinate matches." : ask.state ? `No thread you coordinate is ${ask.state}.` : "You coordinate no open threads.", json };
      const states: readonly string[] = COORDINATOR_STATES;
      const page = coordinatorPage(lines.map((l) => ({ id: l.id, text: rowText(l), rank: l.question ? 0 : states.includes(l.state) ? states.indexOf(l.state) : states.length })), {
        command: "list",
        filter: { state: ask.state, project: ask.project, text: ask.text },
        after: ask.after,
        counts: () => `${lines.length.toLocaleString("en-US")} threads: ${tallyWords(lines.map((l) => l.state))}. By project: ${tallyWords(lines.map((l) => l.project ?? "no project"))}. What needs someone comes first.`,
      });
      return { text: coordinatorPageLines(page, ask.after, "list").join("\n"), json };
    }
    if (ask.verb === "show" || ask.verb === "agent" || ask.verb === "person") {
      const read = coordinatorThreadReader(deps, deps.list(), ids);
      if (ask.verb === "person" && !ask.thread) {
        const threads = live.map((entry) => {
          const one = read(entry);
          return { ...personOf(one, chat, t), passed_up: passedUpOf(one) };
        });
        // The summary lines the person cleared, newest first: the window draws none of them, nor the same words written again.
        const cleared = [...(c.cleared ?? [])].reverse();
        // What the person wrote for it and chose on its page: only this chat's own agent reads them (`coordinatorOfSession`).
        const instructions = c.instructions ?? null;
        const { starts_with, looks_after, opens, linked, workers, cloud } = coordinatorSettings(c);
        const starts_with_now = coordinatorWorkerDefault(c, deps.selfId?.(), deps.threadOwner(c.thread_id)?.host ?? null, (kind) => deps.offered?.(kind) === true);
        const settings = { starts_with, starts_with_now, looks_after, opens, ...(linked?.length ? { linked } : {}), ...(workers ? { workers } : {}), ...(cloud ? { cloud } : {}) };
        const json = { ...chatPersonOf(chat), instructions, settings, cleared, threads };
        const head = `In your chat: last here ${json.last_here ? `${ageWords(t - Date.parse(json.last_here))} ago` : "never"}.`;
        // A saved time the file holds but no clock can read: the words without when.
        const savedAt = instructions ? Date.parse(instructions.at) : Number.NaN;
        const wrote = instructions
          ? [`Their instructions for you${Number.isFinite(savedAt) ? ` (saved ${ageWords(t - savedAt)} ago)` : ""}:`, ...instructions.text.split("\n").map((l) => (l ? `  ${l}` : ""))]
          : ["They gave you no instructions."];
        const clears = cleared.map((x) => `  summary line they cleared (${x.at}): ${x.text}`);
        const asksThem = (p: (typeof threads)[number]) => p.questions.some((q) => q.state === "open" || q.state === "picked") || p.passed_up.some((x) => x.state === "waiting");
        const page = coordinatorPage(threads.map((p) => ({ id: p.id, text: personText(p), rank: p.would_wonder.length ? 0 : asksThem(p) ? 1 : p.unseen > 0 ? 2 : 3 })), {
          command: "person",
          after: ask.after,
          counts: () => {
            const count = (is: (p: (typeof threads)[number]) => boolean) => threads.filter(is).length.toLocaleString("en-US");
            return `${threads.length.toLocaleString("en-US")} threads: they would wonder about ${count((p) => p.would_wonder.length > 0)}, ${count(asksThem)} with an open question, ${count((p) => p.unseen > 0)} with something new to them, ${count((p) => p.never_opened)} never opened. In that order:`;
          },
        });
        const shown = coordinatorPageLines(page, ask.after, "person");
        return { text: (page.ok && !page.first ? shown : [head, ...wrote, settingsText(settings, deps.projects), ...clears, ...shown]).join("\n"), json };
      }
      let entry = liveEntry(c, ask.thread!);
      const on = entry ? (deps.computerOf?.(entry) ?? null) : null;
      const away = on?.away ? { away: true } : {};
      const awayText = on?.away ? `\n${on.name} is away now; this is how it last was.` : "";
      if (!entry) {
        // `show --any`: another thread on this computer, read only.
        const follows = deps.items?.prefs(c.id).followed.some((f) => f.thread === ask.thread) === true;
        if (ask.verb !== "show" || !(ask.any || follows)) managedEntry(ask.thread!);
        if (!deps.thread(ask.thread!)) throw new InboxError("thread_not_found", `${ask.thread} is not a thread on this computer.`);
        entry = { thread_id: ask.thread!, how: "adopted", from_message_id: null, added_at: new Date(t).toISOString() };
      }
      const held = read(entry);
      const place = held.owner ? await deps.place?.(entry.thread_id, held.owner) : undefined;
      const one = held.agent ? held : { ...held, agent: place?.agent ?? null };
      const you = deps.threadOwner(c.thread_id);
      const youIn = (you && (await deps.place?.(c.thread_id, you))?.runs_in) || null;
      const you_run_in = youIn ? inboxRunsInWords(youIn) : null;
      const name = held.owner && deps.agentNames ? deps.agentNames.nameOf(entry.thread_id, held.owner) : null;
      // The others in the thread, which only `tell --to` reaches.
      const others = (deps.agentNames?.others(entry.thread_id, ask.session) ?? []).filter((one) => one.session !== held.owner?.session).map((one) => one.name);
      if (ask.verb === "agent") {
        const json = { ...agentOf(one, place), name, others, you_run_in, ...away };
        return { text: `${json.thread} · ${name ? `${name} · ` : ""}${json.host ?? "agent not known"} · ${runsWords(json)} · session ${json.session ?? "not known"} · ${json.doing ?? "not known"}${json.blocked_on ? ` on ${json.blocked_on}` : ""}${awayText}`, json };
      }
      if (ask.verb === "person") {
        const json = { ...personOf(one, chat, t), passed_up: passedUpOf(one) };
        return { text: personText(json), json };
      }
      const shown = showOf(one, t, place);
      const json = { ...shown, agent: { name, ...shown.agent }, others, you_run_in, passed_up: passedUpOf(one), ...(liveEntry(c, entry.thread_id) ? {} : { yours: false }), ...away };
      return { text: `${showText(json)}${awayText}`, json };
    }
    if (ask.verb === "status") {
      managedEntry(ask.thread!);
      const was = liveEntry(c, ask.thread!)!.status_line?.text ?? null;
      const line = cleanLine(ask.line, COORDINATOR_CAPS.status_line);
      deps.coordinators.setStatusLine(c.id, ask.thread!, line);
      if (line) deps.coordinators.log(c.id, { kind: "status", thread_id: ask.thread!, text: line });
      return { text: line ? `Status line set: ${line}` : "Status line cleared.", json: { thread: ask.thread, line, was } };
    }
    if (ask.verb === "summary") {
      const text = ask.clear ? null : cleanLines(ask.text, COORDINATOR_CAPS.summary, COORDINATOR_CAPS.summary_lines);
      const saved = deps.coordinators.setSummary(c.id, text);
      if (saved.summary) deps.coordinators.log(c.id, { kind: "summary", thread_id: null, text: `Summary: ${saved.summary.text.split("\n").length} lines` });
      const lines = saved.summary ? saved.summary.text.split("\n").length : 0;
      return { text: lines ? `Summary set: ${lines} line${lines === 1 ? "" : "s"}.` : "Summary cleared.", json: { lines, at: saved.summary?.at ?? null } };
    }
    if (ask.verb === "pass") {
      // The window says "checking N threads" while it runs, then "up to date" with its age (coordinator-fields.ts).
      if (ask.pass === "start") {
        const saved = deps.coordinators.setPass(c.id, { threads: live.length }, new Date(t));
        const n = `${live.length} thread${live.length === 1 ? "" : "s"}`;
        if (live.length === 0) return { text: `Pass begun over no threads; the person sees no "checking". Run pass done when you have looked.`, json: { pass: saved.pass ?? null } };
        return { text: `Pass begun over ${n}. The person sees "checking ${n}" until you run pass done (at most ${COORDINATOR_PASS_STALE_MS / 60_000} min).`, json: { pass: saved.pass ?? null } };
      }
      const pass = passOf(c.pass, t);
      if (!passRunning(pass, t)) {
        throw new InboxError(
          "pass_not_running",
          pass && !pass.ended_at
            ? `Your pass began over ${COORDINATOR_PASS_STALE_MS / 60_000} min ago, so it no longer counts as one. Look again: pass start, then pass done.`
            : "No pass is running. Run pass start, look over your threads, then pass done.",
        );
      }
      const saved = deps.coordinators.setPass(c.id, false, new Date(t));
      return { text: 'Pass done. The person sees "up to date" and how long ago.', json: { pass: saved.pass ?? null } };
    }
    if (ask.verb === "quiet" || ask.verb === "unquiet") {
      const thread = ask.thread!;
      const quiet = ask.verb === "quiet";
      // A completed worker may still be folded here. A release ends this coordinator's control of it.
      if (!deps.coordinators.setQuiet(c.id, thread, quiet)) managedEntry(thread);
      return { text: quiet ? `Moved ${thread} to Quiet.` : `Removed ${thread} from Quiet.`, json: { thread, quiet } };
    }
    // point
    managedEntry(ask.thread!);
    const pointed = deps.coordinators.point(c.id, ask.thread!);
    return { text: `Pointed the person at ${ask.thread}.`, json: { thread: ask.thread, pointed: true, at: pointed?.pointed?.at ?? null } };
  };

  /** Another computer's service answers this: a slow or failed read never holds or loses the rest. */
  const cloudLines = (): Promise<string[]> | string[] => {
    if (!deps.cloud) return [];
    const notRead = ["Cloud accounts: could not be read."];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string[]>((done) => {
      timer = setTimeout(() => done(notRead), deps.cloudWaitMs ?? COORDINATOR_CLOUD_WAIT_MS);
    });
    return Promise.race([deps.cloud().catch(() => notRead), late]).finally(() => clearTimeout(timer));
  };

  const usageNow = async () => {
    const [load, cloud] = await Promise.all([
      deps.computerLoad?.().catch(() => null) ?? null,
      cloudLines(),
      deps.refreshUsage?.(),
    ]);
    const { agents } = deps.list();
    const computer = load && { ...load, agents: computerAgents(agents) };
    const connected = cloudAgentsLine(agents);
    const t = now();
    const usage = coordinatorUsage(deps.usage?.() ?? { claude: null, codex: null, opencode: null, antigravity: null }, computer, connected ? [connected, ...cloud] : cloud, t, agents.flatMap((a) => (a.live && a.state !== "ended" && a.runs_on ? [a.runs_on] : [])));
    return { text: coordinatorUsageText(usage, t), json: usage };
  };

  /** `open`: a thread it looks after, a message with attachments in its chat or one of those threads, or a file here. */
  const open = async (ask: Ask, c: InboxCoordinator): Promise<{ text: string; json: unknown }> => {
    let what: InboxCoordinatorOpenedWhat;
    let name: string;
    if (ask.path !== undefined) {
      const file = (await deps.fileHere?.(ask.path)) ?? "missing";
      if (file === "refused") throw new InboxError("file_refused", `${ask.path} does not show in the Inbox: it may hold secrets or Plannotator's own state.`);
      if (file === "missing") throw new InboxError("file_not_found", `${ask.path} is not a file on this computer.`);
      const chat = deps.thread(c.thread_id);
      what = { kind: "path", path: ask.path, message_id: chat?.messages.at(-1)?.id ?? c.thread_id };
      name = basename(ask.path);
    } else {
      const id = ask.thread!;
      const entry = liveEntry(c, id);
      if (entry) {
        what = { kind: "thread", thread_id: id };
        name = threadName({ row: null, thread: deps.thread(id), entry });
      } else {
        const threadId = deps.threadOfMessage(id);
        if (!threadId || (threadId !== c.thread_id && !liveEntry(c, threadId))) {
          throw new InboxError("thread_not_managed", `${id} is not a thread you look after, nor a message in your chat or in one of them. Your threads: plannotator inbox coordinator list.`);
        }
        const message = deps.thread(threadId)?.messages.find((m) => m.id === id);
        const file = [...(message?.attachments ?? []), ...(message?.inline_images ?? [])][0];
        if (!file) throw new InboxError("no_attachments", `${id} has no attachments to open.`);
        what = { kind: "file", thread_id: threadId, attachment_id: file.id };
        name = file.name;
      }
    }
    const opened = deps.coordinators.open(c.id, what, name, new Date(now()));
    return { text: `Opened ${opened.name} in the tabs beside your chat. It opens on the person's screen while your chat is in front of them, or when they come back to it within 2 minutes.`, json: opened };
  };

  const inbox = deps.items && createCoordinatorInbox({
    items: deps.items,
    computerOf: (threadId) => {
      const entry = deps.coordinators.list().flatMap((c) => c.managed).find((m) => m.thread_id === threadId && isLiveEntry(m));
      return entry ? (deps.computerOf?.(entry)?.name ?? null) : null;
    },
    session: (c) => {
      const owner = deps.threadOwner(c.thread_id);
      return owner?.host ? `${owner.host}:${owner.session}` : null;
    },
    now,
  });
  const follow = deps.items && deps.where && coordinatorFollow({ items: deps.items, where: deps.where, now });

  return async (req: Request, url: URL, fromDeviceDoor: boolean): Promise<Response | null> => {
    if (url.pathname !== INBOX_COORDINATOR_AGENT_ROUTE) return null;
    const notFound = () => Response.json({ error: "Not found", code: "not_found" }, { status: 404 });
    if (!deps.on() || fromDeviceDoor) return notFound();
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return Response.json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, { status: 403 });
    }
    if (req.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
    try {
      const ask = coordinatorAskOf(await deps.readBody(req));
      deps.arrived?.(ask.session);
      const c = coordinatorOfSession(deps, ask.session);
      deps.acted?.(c.id);
      if ((isCoordinatorRunVerb(ask.verb) && !deps.run) || (isCoordinatorRemindVerb(ask.verb) && !deps.remind) || (isCoordinatorAnswerVerb(ask.verb) && !deps.answers)) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
      // An item's id stands for its thread, or for its question.
      if (deps.items && ask.verb === "inbox" && ask.threads) ask.threads = [...new Set(ask.threads.map((id) => threadOfItem(deps.items!, c, id)))];
      if (deps.items && ask.verb !== "inbox") {
        if (ask.thread !== undefined) ask.thread = threadOfItem(deps.items, c, ask.thread);
        if (ask.threads) ask.threads = [...new Set(ask.threads.map((id) => threadOfItem(deps.items!, c, id)))];
        if (ask.question !== undefined) ask.question = questionOfItem(deps.items, c, ask.question);
        if (ask.item !== undefined) ask.item = questionOfItem(deps.items, c, ask.item);
      }
      if (ask.verb === "inbox") {
        if (!inbox) throw new InboxError("validation_error", "verb: inbox is not taken by this Inbox.", { field: "verb" });
        return Response.json(inbox(ask as CoordinatorInboxAsk, c));
      }
      if (ask.verb === "follow" || ask.verb === "unfollow") {
        if (!follow) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
        const said = follow(ask, c);
        deps.followed?.(c.id);
        return Response.json(said);
      }
      if (CLOUD_LOOKS.has(ask.verb)) await deps.cloudLook?.(ask.thread ? [ask.thread] : c.managed.flatMap((m) => (!m.machine && isLiveEntry(m) ? [m.thread_id] : [])));
      if (deps.linked && LINKED_READS.has(ask.verb) && c.managed.some((m) => m.machine && isLiveEntry(m))) await Promise.race([deps.linked(c.id), new Promise((done) => setTimeout(done, LINKED_READ_WAIT_MS))]);
      const result = isCoordinatorRunVerb(ask.verb)
        ? await deps.run!({ ...ask, verb: ask.verb }, c, ask.session)
        : isCoordinatorRemindVerb(ask.verb)
          ? await deps.remind!({ ...ask, verb: ask.verb }, c, req.signal)
          : isCoordinatorAnswerVerb(ask.verb)
            ? await deps.answers!({ ...ask, verb: ask.verb }, c)
            : ask.verb === "open"
              ? await open(ask, c)
              : ask.verb === "usage"
                ? await usageNow()
                : await answer(ask, c);
      if (deps.items) actedOnItems(deps.items, c, ask, now());
      return Response.json(result);
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      return Response.json({ code: error.code, error: error.message, ...error.details }, { status: STATUS[error.code] ?? 422 });
    }
  };
}

/** The person's settings in the words of their page; a project not on this computer reads as its id. */
function settingsText(s: InboxCoordinatorSettings & { starts_with_now: string | null }, projects: CoordinatorAgentDeps["projects"]): string {
  const startsWith = s.starts_with_now;
  const known = s.looks_after === "all" ? [] : projects();
  const looks = s.looks_after === "all" ? "every project" : [...s.looks_after.map((id) => known.find((p) => p.id === id)?.name ?? id), ...coordinatorLinked(s).map(linkedProjectName)].join(", ");
  return `Their settings: ${startsWith ? `start new threads with ${inboxHostName(startsWith)} · ` : ""}look after ${looks}`;
}

const passedUpOf = (one: CoordinatorThreadIn): PassedUpNow[] => (one.entry.passed_up ?? []).map((p) => passedUpNow(p, one.thread));

function passedUpCount(items: readonly PassedUpNow[]): string | null {
  if (items.length === 0) return null;
  const waiting = items.filter((p) => p.state === "waiting").length;
  const answered = items.filter((p) => p.state === "answered").length;
  return `passed up: ${waiting} waiting, ${answered} answered`;
}

function personText(p: ReturnType<typeof personOf> & { passed_up: readonly PassedUpNow[] }): string {
  const head = `${p.id} · ${p.name} · ${p.never_opened ? "never opened" : `seen up to ${p.seen_up_to ?? "not known"}`} · ${p.unseen} new to them${p.line_now ? ` · line: ${p.line_now}` : ""}`;
  const told = p.last_told ? `  last told (${p.last_told.where}, ${p.last_told.at}): ${p.last_told.words}` : "  never told";
  const questions = p.questions.map((q) => `  question ${q.id} ${q.state}${"answered_by" in q && q.answered_by === "coordinator" ? " by you" : ""}${q.age ? ` ${q.age}` : ""}: ${q.prompt}`);
  return [head, told, ...questions, ...p.passed_up.map((x) => `  ${passedUpLine(x)}`), ...p.would_wonder.map((w) => `  would wonder: ${w}`)].join("\n");
}

/** "in Rex", "in Herdr on Mac mini", or that it is not known. */
const runsWords = (a: { runs_in: string | null; machine: string | null }) => `${a.runs_in ? `in ${a.runs_in}` : "where it runs not known"}${a.machine ? ` on ${a.machine}` : ""}`;

const cloudText = (cloud: ReturnType<typeof showOf>["cloud"], now = Date.now()): string[] =>
  cloud ? [...cloudFactsLines(cloud, now), ...(cloud.trouble ? [`last trouble: ${ghostQuoted(cloud.trouble.words)} (${ageWords(now - Date.parse(cloud.trouble.at))} ago)`] : [])] : [];

function showText(s: ReturnType<typeof showOf> & { agent: { name: string | null }; others: readonly string[]; passed_up: readonly PassedUpNow[] }): string {
  return [
    `${s.id} · ${s.name} · ${s.state}${s.quiet ? " [quiet]" : ""} · ${s.how}`,
    `agent: ${s.agent.name ? `${ghostQuoted(s.agent.name)}, ` : ""}${s.agent.host ?? "not known"}, ${runsWords(s.agent)}, session ${s.agent.session ?? "not known"}, ${s.agent.doing ?? "not known"}${s.agent.blocked_on ? ` on ${s.agent.blocked_on}` : ""}`,
    ...cloudText(s.cloud),
    s.others.length ? `also in it: ${s.others.map(ghostQuoted).join(", ")} (tell --to)` : null,
    s.runs.project ? `project: ${s.runs.project}` : null,
    s.steps ? `steps ${s.steps.done}/${s.steps.total}: ${s.steps.list.map((x) => `[${x.state}] ${x.text}`).join("; ")}` : "steps: none",
    ...s.prs.map((p) => `pr ${p.ref} ${p.state}${p.checks ? `, checks ${p.checks}` : ""}${p.review ? `, review ${p.review}` : ""}${p.merged_at ? `, merged ${p.merged_at}` : ""}, release: none known`),
    ...s.questions.map((q) => `question ${q.id} ${q.state}${q.age ? ` ${q.age}` : ""}: ${q.prompt} (since asked: ${q.since_asked.steps_done} steps done, ${q.since_asked.messages} messages${q.since_asked.prs.length ? `, ${q.since_asked.prs.join(", ")}` : ""})`),
    ...s.passed_up.map(passedUpLine),
    s.last_activity ? `last: ${s.last_activity.by} ${s.last_activity.at}: ${s.last_activity.words}` : null,
    `line: ${s.line ? `${s.line.text} (set ${s.line.set})` : "none"}`,
  ]
    .filter(Boolean)
    .join("\n");
}
