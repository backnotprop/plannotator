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
 * - a write names only a thread on that coordinator's own list (also done for steps and close) (`409 thread_not_managed`), a question waiting on
 *   the person in such a thread (`404 question_not_found`, `409 question_not_open`).
 * Every text is cleaned and capped as the record's store does (packages/shared/inbox/coordinator-fields.ts).
 *
 * Verbs: `steps` (`thread`, `steps`, `as`, `why`, `to`), `list` (`state`), `show` (`thread`, `any`), `person` (`thread`), `agent` (`thread`), `status` (`thread`,
 * `line`), `summary` (`text` or `clear`), `point` (`thread`), `open` (`thread` or `path`), `pass`
 * (`pass`: "start" or "done"; done only while one runs, `409 pass_not_running`), `usage` (this computer's load, and
 * the Accounts page's readings, read again when 15 minutes old; coordinator-usage.ts, inbox-usage-refresh.ts), the run verbs
 * (inbox-coordinator-run.ts), and `pass-up` (`item`, `why`), `take-back` (`item`), `answer` (`question`, `pick` or
 * `words`, `why`) and `plan` (`message`, `outcome`, `comments`) (inbox-coordinator-answer.ts). Each answers `{ text, … }`: `text` is the plain lines the command prints; the rest is its
 * `--json` value under `json`.
 */
import { permissionThreadForReader } from "@plannotator/shared/inbox/permission-reader";
import { COORDINATOR_MANAGE_VERBS, isCoordinatorManageVerb, type CoordinatorManage, type CoordinatorManageVerb } from "./inbox-coordinator-manage";
import { lookUnchosen, type InboxLookItem } from "@plannotator/core/inbox-looks";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { inboxHostName, inboxRunsInWords, isInboxActionReport, isInboxNote, isInboxSessionId, isT3ThreadId, type InboxAgent, type InboxCloudFacts, type InboxListRow, type InboxSteps, type InboxThread, isPersonAuthor } from "@plannotator/core/inbox-types";
import { basename, isAbsolute } from "node:path";
import type { InboxCoordinatorSwitching, InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorOpenedWhat, InboxCoordinatorSettings, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { ASK_KEY_ERROR, ASK_STATES, ASK_USAGE, goalOf, isAskKey, isAskState, isAskThreads } from "@plannotator/shared/inbox/coordinator-asks";
import { coordinatorGoalFlags, coordinatorGoalLine, GOAL_SETTLE_WORDS, type GoalFlag, type GoalQuestionFact, type GoalThreadFact } from "@plannotator/shared/inbox/coordinator-goal-flags";
import { coordinatorHolding, isLiveCoordinator, isLiveEntry, notOnListWords } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, COORDINATOR_CAPS, COORDINATOR_PASS_STALE_MS, coordinatorLinked, linkedProjectName, passOf, passRunning } from "@plannotator/shared/inbox/coordinator-fields";
import { cloudFactsLines, cloudFactsRow, inboxCloudFactsChecked } from "@plannotator/shared/inbox/cloud-facts";
import { agentOf, ageWords, chatPersonOf, COORDINATOR_LIST_STATES, COORDINATOR_STATES, doingOf, personOf, questionId, showOf, stuckReadingOf, threadName, threadOf, workStateOf, type CoordinatorAgentPlace, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { correctedWords, COORDINATOR_CORRECTIONS, type CoordinatorCorrectionAs } from "@plannotator/shared/inbox/coordinator-correct";
import { itemNumber } from "@plannotator/shared/inbox/coordinator-items";
import { coordinatorPage, coordinatorPageLines, holdsWords, tallyWords } from "@plannotator/shared/inbox/coordinator-pages";
import { COORDINATOR_REVIEW_OPS, lookRelease, lookWords, reviewHomes } from "@plannotator/shared/inbox/coordinator-review";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { COORDINATOR_ACTOR_MAX, coordinatorSettings, type InboxCoordinatorStore } from "./inbox-coordinators";
import { createGoalWriter, type GoalGiven } from "./inbox-coordinator-goal";
import { coordinatorNoteName, COORDINATOR_RUN_VERBS, coordinatorWorkerDefault, isCoordinatorRunVerb, type CoordinatorRunAsk } from "./inbox-coordinator-run";
import { shellQuoted } from "@plannotator/shared/inbox/thread-agents";
import { checklistText, type CoordinatorChecklist, type CoordinatorSteps } from "./inbox-coordinator-steps";
import type { InboxThreadAgents } from "./inbox-thread-agent";
import { COORDINATOR_REMIND_VERBS, isCoordinatorRemindVerb, type CoordinatorRemindAsk } from "./inbox-coordinator-remind";
import { COORDINATOR_ANSWER_VERBS, isCoordinatorAnswerVerb, type CoordinatorAnswerAsk } from "./inbox-coordinator-answer";
import { computerLine, computersText } from "@plannotator/shared/inbox/coordinator-computers";
import { createCoordinatorWrite } from "./inbox-coordinator-write";
import { createCoordinatorComputers, type CoordinatorComputersDeps } from "./inbox-coordinator-computers";
import { cloudAgentsLine, computerAgents, coordinatorUsage, coordinatorUsageText, type ComputerLoad, type CoordinatorUsage, type CoordinatorUsageReads } from "@plannotator/shared/inbox/coordinator-usage";
import { actedOnItems, createCoordinatorInbox, questionOfItem, threadOfItem, type CoordinatorInboxAsk } from "./inbox-coordinator-inbox";
import { coordinatorFollow, type CoordinatorFollowDeps } from "./inbox-coordinator-choices";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";
import { passedUpLine, passedUpNow, type PassedUpNow } from "@plannotator/shared/inbox/coordinator-pass-up";
import { actedWords, actsOnCoordinator, managesCoordinator, inFull, inFullText, inListState, namedCoordinator, overviewAway, overviewOf, overviewsText, readsCoordinator, type CoordinatorOverview, type NamedCoordinator } from "./inbox-coordinator-named";

export const INBOX_COORDINATOR_AGENT_ROUTE = "/api/inbox/coordinator";

export const COORDINATOR_VERBS = ["coordinators", "machines", "list", "show", "steps", "person", "agent", "ask", "asks", "review", "status", "summary", "point", "open", "quiet", "unquiet", "correct", "pass", "usage", "inbox", "write", "follow", "unfollow", "join", ...COORDINATOR_RUN_VERBS, ...COORDINATOR_REMIND_VERBS, ...COORDINATOR_ANSWER_VERBS, ...COORDINATOR_MANAGE_VERBS] as const;
export type CoordinatorVerb = (typeof COORDINATOR_VERBS)[number];

/** How long `usage` waits for the cloud accounts' lines. */
const COORDINATOR_CLOUD_WAIT_MS = 5_000;

export interface CoordinatorAgentDeps {
  /** The experimental switch, read on every request. */
  on: () => boolean;
  /** What the threads linked to its goals came to, for the goals to check (coordinator-goal-flags.ts). Absent: none is read, so only goals with no thread or the same name are named. */
  goalFacts?: (c: InboxCoordinator) => (threadId: string) => GoalThreadFact | null;
  /** The question a goal waits on (`--waits-on`), in any thread here or on a linked computer. Absent: none is known. */
  goalQuestion?: (c: InboxCoordinator, id: string) => GoalQuestionFact | null;
  /** The same, asked on its computer now; rejects when that one cannot be read. */
  readGoalQuestion?: (c: InboxCoordinator, id: string) => Promise<GoalQuestionFact | null>;
  coordinators: InboxCoordinatorStore;
  /** The session that owns a thread now (`store.threadOwner`). */
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** The agent a held thread belongs to, whoever wrote last in it (inbox-thread-agent.ts). Absent: its owner. */
  threadAgent?: (threadId: string) => { host: string | null; session: string } | null;
  /** The names a thread shows its agents under: its own, and the others `tell --to` takes. Absent: not said. */
  agentNames?: Pick<InboxThreadAgents, "nameOf" | "others">;
  /** Read again the threads a coordinator holds on linked computers (inbox-coordinator-linked.ts); one that is away keeps its last reading. `look`: they look at their cloud machines too. */
  linked?: (coordinatorId: string, look: boolean, about?: string) => Promise<void>;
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
  checklists?: CoordinatorSteps;
  /** A thread's latest checklist. */
  steps: (threadId: string) => InboxSteps | null;
  /** This computer's projects: `person` names the ones the person's "Looks after" holds. */
  projects: () => { id: string; name: string }[];
  /** Whether New message offers the agent now (as `createCoordinatorRun`'s): `person` names only an agent `start` can start. Absent: never. */
  offered?: (agent: string) => boolean;
  selfId?: () => string;
  /** The project a folder here is in, making none. Absent: not known. */
  projectAt?: (folder: string) => Promise<string | null>;
  /**
   * The thread's agent is stopped now: its newest launch's run line, a session the person started there too (whose
   * thread `stop` and `restart` refuse, `person_took_over`). Absent: never read as stopped.
   */
  stopped?: (threadId: string) => boolean;
  /** Its agent failed now (the same run line). Absent: never. */
  failed?: (threadId: string) => boolean;
  /** The session runs an older Plannotator that a reload replaces. */
  oldPlugin?: (threadId: string, session: string) => boolean;
  /** Its newest launch's run line (`launch.threadRun`). Absent: not known, so none is known to hang. */
  runLine?: (threadId: string) => CoordinatorThreadIn["run"];
  /** The Inbox started moments ago (`COORDINATOR_RECONNECT_MS`). Absent: no. */
  reconnecting?: () => boolean;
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
  cloudLook?: (threadIds: readonly string[], about?: readonly string[]) => Promise<void>;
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
  /** What each of this computer's agents runs in, for `machines`. Absent: not said. */
  runsIn?: CoordinatorComputersDeps["runsIn"];
  /** Since when the person's words in a coordinator's chat wait for its agent. Absent: not said. */
  personWaits?: CoordinatorComputersDeps["personWaits"];
  /** This computer first, then the linked ones, for `machines` and `usage`. Absent: `machines` is refused. */
  computers?: CoordinatorComputersDeps["machines"];
  /** `usage`: one line per linked cloud account, what room it has. Absent: no line. */
  cloud?: () => Promise<string[]>;
  /** Tests: how long `usage` waits for those lines (`COORDINATOR_CLOUD_WAIT_MS`). */
  cloudWaitMs?: number;
  /** The linked computers' coordinators as each last said them, and a command run by one's own Inbox. Absent: this computer's only. */
  far?: {
    list: () => Promise<{ machine: { id: string; name: string }; coordinators: InboxCoordinator[] }[]>;
    ask: (machine: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  /** Its items in Review with the linked computers' (inbox-looks.ts), the ones the person said are good too; `away`: the names of those that did not answer. Absent: `review` is refused. */
  review?: (coordinatorId: string) => Promise<{ items: InboxLookItem[]; away: string[] }>;
  /** The release each merged pull request of these items' threads is in (a tag, "next", or null: unknown), by thread. */
  releasesOf?: (items: readonly InboxLookItem[]) => Promise<Record<string, (string | null)[]>>;
  /** A live coordinator's session ran a command now, one that only reads too (the watch's `acted`). */
  acted?: (coordinatorId: string) => void;
  /** The agent it was given to that has not taken it yet (inbox-coordinator-switch.ts). Absent: none. */
  switching?: (c: InboxCoordinator) => InboxCoordinatorSwitching | null;
  /** What the window says while its agent is not running; null: nothing. */
  notRunning?: (coordinatorId: string) => unknown;
  /** The person's presses, by command (inbox-coordinator-manage.ts). Absent: they are refused. */
  manage?: CoordinatorManage;
  /** The computers linked to this one, for `create --computer`. */
  machines?: () => { id: string; name: string }[];
  /** The ids a session's conversation had before this one (`/clear`, a resume). Absent: none. */
  continues?: (session: string) => readonly string[];
  now?: () => number;
}

const STATUS: Record<string, number> = {
  validation_error: 422,
  not_a_coordinator: 403,
  coordinator_not_found: 404,
  only_itself: 403,
  own_setup: 403,
  not_a_chat: 409,
  not_restarted: 409,
  already_its_agent: 409,
  agent_at_work: 409,
  own_question: 403,
  session_unknown: 403,
  several_coordinators: 409,
  thread_not_managed: 409,
  thread_not_found: 404,
  question_not_found: 404,
  ask_not_found: 404,
  nothing_to_keep: 409,
  nothing_to_unfold: 409,
  goal_complete: 409,
  key_taken: 409,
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
  agent_ambiguous: 409,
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
  ambiguous: 409,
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
  not_saved: 503,
  goal_holds_folds: 409,
  correction_refused: 409,
};

const FIELDS = ["steps", "verb", "of", "kind", "after", "until", "long", "items", "except", "handled", "op", "every", "kinds", "thread", "threads", "key", "from", "line", "text", "clear", "question", "why", "state", "any", "by", "agent", "model", "effort", "project", "folder", "computer", "name", "body", "to", "pass", "in", "at", "on", "quiet", "note", "reminder", "all", "timeout", "path", "item", "pick", "words", "message", "outcome", "comments", "remove", "hold", "details", "result", "show", "answer", "now", "quote", "links", "unlinks", "as", "keep", "waits_on", "into", "check", "unfold", "pause", "cancel", "starts_with", "instructions", "tot", "cloud_rule", "looks_after", "workers", "cloud", "lines"];
const THREAD_RE = /^[A-Za-z0-9_]{1,80}$/;
const QUESTION_RE = /^([A-Za-z0-9_]{1,80})\/([A-Za-z0-9_-]{1,80})$/;
const ITEM_RE = /^[A-Za-z0-9_]{1,80}(\/[A-Za-z0-9_-]{1,80})?$/;

interface Ask {
  verb: CoordinatorVerb;
  /** The coordinator meant, by name or id; absent: the one whose chat the session owns. */
  of?: string;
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
  steps?: string[];
  /** `ask --thread`: the held threads working on the request; none clears them (`--no-thread`). */
  threads?: string[];
  /** `ask --remove`: take the ask off the list (one that was never work). */
  remove?: boolean;
  /** `review add --hold`: not merged until the person says so. */
  hold?: boolean;
  /** `ask <key> --keep "<why>"`: keeps the goal open through the flag named on it now. */
  keep?: string;
  /** With `keep`: the question or action item of the person's it waits on. */
  waits_on?: string;
  /** `ask <key> --pause "<why>"`: paused on purpose; any `--state` resumes it. */
  pause?: string;
  /** `ask <key> --into <other>`: folds the goal into the one it repeats. */
  into?: string;
  /** `asks --check`: the goals the Inbox names as looking settled. */
  check?: boolean;
  /** `ask <key> --unfold`: undoes the last `--into` on this goal. */
  unfold?: boolean;
  /** `ask --details`: what the person wants, what was decided, what is left; blank clears them. */
  details?: string;
  result?: string;
  show?: string;
  /** `ask --answer`: the message that told the person; blank clears. */
  answer?: GoalGiven["answer"];
  /** `ask --now`, `--quote`; blank clears. `--link`, `--unlink`, one entry each (inbox-coordinator-goal.ts). */
  now?: GoalGiven["now"];
  quote?: GoalGiven["quote"];
  links?: GoalGiven["links"];
  unlinks?: GoalGiven["unlinks"];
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
  /** Empty: nobody named, which only a command with `of`, or `coordinators`, takes. */
  session: string;
  /** With a named coordinator: every id the caller's conversation had, `session` first. */
  asker?: string[];
  /** The caller's agent by its host's name ("Codex"), for the activity of a coordinator it acts on. */
  caller?: string;
  /** That agent's host, for the mark on a chat it makes. */
  caller_host?: string | null;
  /** `switch`, `set`, `clear` (inbox-coordinator-manage.ts). */
  cancel?: boolean;
  starts_with?: string;
  instructions?: string;
  tot?: string;
  cloud_rule?: string;
  looks_after?: string[];
  workers?: string[];
  cloud?: string[];
  lines?: string[];
}

/** The lists that come a page at a time (shared coordinator-pages.ts). */
const LONG_LISTS: ReadonlySet<string> = new Set(["list", "person", "asks", "review", "agents"]);
/** The most threads an ask's row names; `asks <key>` names them all. */
const ASK_ROW_THREADS = 3;

/** Anyone's, with no coordinator named: a shell that names no session too. */
const OPEN: ReadonlySet<unknown> = new Set(["coordinators", "machines", "create"]);

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });

export function coordinatorAskOf(body: Record<string, unknown>): Ask {
  const extra = Object.keys(body).find((field) => !FIELDS.includes(field));
  if (extra) throw bad(extra, "not taken here.");
  if (!(COORDINATOR_VERBS as readonly unknown[]).includes(body.verb)) throw bad("verb", `one of ${COORDINATOR_VERBS.join(", ")}.`);
  const by = body.by && typeof body.by === "object" && !Array.isArray(body.by) ? (body.by as Record<string, unknown>) : null;
  const session = typeof by?.session === "string" ? by.session.trim() : "";
  const named = body.of !== undefined || OPEN.has(body.verb);
  if (!session && !named) throw bad("by.session", "the agent's session (run it from your agent session, or pass --session).");
  const ask: Ask = { verb: body.verb as CoordinatorVerb, session };
  const caller = cleanLine(by?.name, COORDINATOR_ACTOR_MAX) ?? (typeof by?.host === "string" ? inboxHostName(by.host) : null);
  if (named && session) {
    ask.caller = caller || "Another agent";
    ask.caller_host = typeof by?.host === "string" ? by.host : null;
  }
  for (const field of ["looks_after", "workers", "cloud", "lines"] as const) {
    const said = body[field];
    if (said === undefined) continue;
    if (!Array.isArray(said) || !said.length || said.length > 100 || !said.every((one) => typeof one === "string" && one.trim())) throw bad(field, "one or more, each a string.");
    ask[field] = said as string[];
  }
  if (body.pass !== undefined && body.pass !== "start" && body.pass !== "done") throw bad("pass", '"start" or "done".');
  if (body.pass !== undefined) ask.pass = body.pass as "start" | "done";
  for (const field of ["of", "thread", "key", "from", "line", "text", "question", "why", "state", "agent", "model", "effort", "project", "folder", "computer", "name", "body", "to", "in", "at", "on", "quiet", "note", "reminder", "timeout", "path", "item", "words", "message", "comments", "details", "result", "show", "answer", "now", "quote", "kind", "after", "until", "op", "every", "as", "keep", "waits_on", "into", "pause", "starts_with", "instructions", "tot", "cloud_rule"] as const) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") throw bad(field, "a string.");
    ask[field] = value;
  }
  for (const field of ["clear", "any", "all", "remove", "handled", "long", "hold", "check", "unfold", "cancel"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") throw bad(field, "true or false.");
    ask[field] = body[field] as boolean;
  }
  if (ask.of !== undefined && (!ask.of.trim() || ask.of.length > 200)) throw bad("of", "a coordinator's name or id (plannotator inbox coordinators lists them).");
  if (ask.thread !== undefined && !THREAD_RE.test(ask.thread)) throw bad("thread", "a thread's id (msg_…).");
  if (body.outcome !== undefined && body.outcome !== "start" && body.outcome !== "send_back") throw bad("outcome", '"start" or "send_back".');
  if (body.outcome !== undefined) ask.outcome = body.outcome as "start" | "send_back";
  if (body.threads !== undefined) {
    const { threads } = body;
    if (Array.isArray(threads) && !threads.length) ask.threads = [];
    else if (isAskThreads(threads)) ask.threads = [...new Set(threads)];
    else throw bad("threads", "thread ids (msg_…) on your list, or none to clear them.");
  }
  for (const field of ["links", "unlinks"] as const) {
    const given = body[field];
    if (given === undefined) continue;
    if (!Array.isArray(given) || given.length > 100 || !given.every((one) => typeof one === "string" && one.trim() !== "" && one.length <= 2200)) throw bad(field, "one or more links.");
    ask[field] = given as string[];
  }
  for (const field of ["now", "quote", "links", "unlinks"] as const) if (ask[field] !== undefined && ask.verb !== "ask") throw bad(field, "only coordinator ask takes it.");
  if (body.steps !== undefined) {
    if (ask.verb !== "steps" || !Array.isArray(body.steps) || !body.steps.length || !body.steps.every((s) => typeof s === "string" && s.trim())) throw bad("steps", "one or more step labels.");
    ask.steps = body.steps;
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
  for (const field of ["kind", "kinds", "until", "long", "items", "except", "handled", "op", "every"] as const) if (ask[field] !== undefined && ask.verb !== "inbox" && !(field === "op" && ask.verb === "review") && !(field === "kind" && ask.verb === "write")) throw bad(field, "only coordinator inbox takes it.");
  if (ask.item !== undefined && !ITEM_RE.test(ask.item)) throw bad("item", "a message's id (msg_…), or a question's (<message id>/<key>).");
  if (ask.verb === "correct") {
    if ((ask.as === undefined) === (ask.clear !== true)) throw bad("as", "coordinator correct takes --as waiting or --as working, or --clear.");
    if (ask.as !== undefined && !(COORDINATOR_CORRECTIONS as readonly string[]).includes(ask.as)) throw bad("as", "waiting or working.");
    if (ask.clear && ask.why !== undefined) throw bad("why", "goes with --as, not --clear.");
  } else if (ask.verb !== "steps" && ask.as !== undefined && (ask.verb !== "pass-up" || !QUESTION_RE.test(ask.as))) throw bad("as", "goes with pass-up: your own question's id, <message id>/<key>.");
  if (ask.message !== undefined && !THREAD_RE.test(ask.message)) throw bad("message", "a message's id (msg_…).");
  if (ask.verb === "answer" && ask.question !== undefined && itemNumber(ask.question) === null && !QUESTION_RE.test(ask.question)) throw bad("question", "a question's id, <message id>/<key> (show lists them).");
  // `send`: a session's shape (a T3 Code thread's included, at most its 4096 characters), never echoed back when it is not.
  if (ask.to !== undefined) ask.to = ask.to.trim();
  if (ask.verb === "tell" && ask.to !== undefined && (!ask.to || ask.to.length > 200)) throw bad("to", "an agent's name in the thread (plannotator inbox coordinator show lists them).");
  if (ask.verb === "write" && ask.to !== undefined && (!ask.to || ask.to.length > 200)) throw bad("to", "a coordinator's name or id (plannotator inbox machines lists them).");
  if (ask.verb !== "steps" && ask.verb !== "tell" && ask.verb !== "write" && ask.to !== undefined && !isInboxSessionId(ask.to) && !isT3ThreadId(ask.to)) throw bad("to", "a running agent's session (plannotator inbox coordinator agents).");
  if (ask.verb === "ask") {
    if (!isAskKey(ask.key)) throw bad("key", ASK_KEY_ERROR);
    if (ask.state !== undefined && !isAskState(ask.state)) throw bad("state", ASK_USAGE);
    if (ask.unfold && [ask.from, ask.name, ask.state, ask.threads, ask.details, ask.result, ask.show, ask.answer, ask.now, ask.quote, ask.links, ask.unlinks, ask.remove, ask.keep, ask.into, ask.pause].some((v) => v !== undefined)) throw bad("unfold", "goes alone with the goal's key.");
    if (ask.pause !== undefined && [ask.from, ask.name, ask.state, ask.threads, ask.details, ask.result, ask.show, ask.answer, ask.now, ask.quote, ask.links, ask.unlinks, ask.remove, ask.keep, ask.into].some((v) => v !== undefined)) throw bad("pause", "goes alone with the goal's key.");
    if (ask.pause !== undefined && !cleanLine(ask.pause, COORDINATOR_CAPS.status_line)) throw bad("pause", "why it is paused, one sentence.");
    if ((ask.keep !== undefined || ask.into !== undefined) && [ask.from, ask.name, ask.state, ask.threads, ask.details, ask.result, ask.show, ask.answer, ask.now, ask.quote, ask.links, ask.unlinks, ask.remove].some((v) => v !== undefined)) throw bad(ask.keep !== undefined ? "keep" : "into", "goes alone with the goal's key.");
    if (ask.keep !== undefined && ask.into !== undefined) throw bad("keep", "keep or into, not both.");
    if (ask.keep !== undefined && !cleanLine(ask.keep, COORDINATOR_CAPS.status_line)) throw bad("keep", "why you keep it open, one sentence.");
    if (ask.waits_on !== undefined && !QUESTION_RE.test(ask.waits_on)) throw bad("waits_on", "a question's or an action item's id, <message id>/<key>.");
    if (ask.into !== undefined && !isAskKey(ask.into)) throw bad("into", ASK_KEY_ERROR);
    if (ask.remove && (ask.from !== undefined || ask.name !== undefined || ask.state !== undefined || ask.threads !== undefined || ask.details !== undefined || ask.now !== undefined || ask.quote !== undefined || ask.answer !== undefined || ask.links !== undefined || ask.unlinks !== undefined)) throw bad("remove", "takes the ask off the list; give it the key alone.");
  } else if (ask.verb === "asks") {
    if (ask.state !== undefined && !isAskState(ask.state)) throw bad("state", `one of ${ASK_STATES.join(", ")}.`);
  } else if (ask.verb === "review") {
    if (ask.op !== undefined && !(COORDINATOR_REVIEW_OPS as readonly string[]).includes(ask.op)) throw bad("op", `one of ${COORDINATOR_REVIEW_OPS.join(", ")}.`);
    if (ask.op !== undefined && !ask.threads?.length) throw bad("threads", "the ids of what to choose about (msg_…).");
    if ((ask.op === "add" || ask.op === "skip") !== !!cleanLine(ask.why, COORDINATOR_CAPS.why)) throw bad("why", "one line, with add and skip.");
  } else if (ask.verb !== "inbox" && ask.state !== undefined && !(COORDINATOR_LIST_STATES as readonly string[]).includes(ask.state)) throw bad("state", `one of ${COORDINATOR_LIST_STATES.join(", ")}.`);
  if (ask.hold !== undefined && (ask.verb !== "review" || ask.op !== "add")) throw bad("hold", "goes with review add.");
  if (ask.verb === "asks" && ask.key !== undefined && !isAskKey(ask.key)) throw bad("key", ASK_KEY_ERROR);
  if (ask.show !== undefined && ask.verb !== "ask") throw bad("show", ASK_USAGE);
  if (ask.answer !== undefined && ask.verb !== "ask") throw bad("answer", ASK_USAGE);
  if (ask.result !== undefined && (ask.verb !== "ask" || ask.state !== "complete" || !cleanLine(ask.result, 320))) throw bad("result", ASK_USAGE);
  if (ask.details !== undefined && ask.verb !== "ask") throw bad("details", "only coordinator ask takes it.");
  if (ask.waits_on !== undefined && ask.keep === undefined) throw bad("waits_on", "goes with keep.");
  for (const field of ["keep", "into", "unfold", "pause"] as const) if (ask[field] !== undefined && ask.verb !== "ask") throw bad(field, "only coordinator ask takes it.");
  if (ask.check !== undefined && (ask.verb !== "asks" || ask.key !== undefined || ask.state !== undefined || ask.after !== undefined)) throw bad("check", "only coordinator asks takes it, alone.");
  const needs: Partial<Record<CoordinatorVerb, (keyof Ask)[]>> = { steps: ["thread"], show: ["thread"], agent: ["thread"], status: ["thread", "line"], point: ["thread"], quiet: ["thread"], unquiet: ["thread"], correct: ["thread"], pass: ["pass"], start: ["name", "body"], send: ["to", "name", "body"], tell: ["thread", "text"], write: ["text"], adopt: ["thread"], release: ["thread"], done: ["thread"], stop: ["thread"], close: ["thread"], restart: ["thread"], "pass-up": ["item"], "take-back": ["item"], answer: ["question"], plan: ["message", "outcome"] };
  if (ask.remove !== undefined && ask.verb !== "ask") throw bad("remove", "only coordinator ask takes it.");
  for (const field of needs[ask.verb] ?? []) if (ask[field] === undefined) throw bad(field, `coordinator ${ask.verb} needs it.`);
  if (ask.verb === "summary" && (ask.text === undefined) === !ask.clear) throw bad("text", "the summary's lines, or clear.");
  if (ask.verb === "open" && (ask.thread === undefined) === (ask.path === undefined)) throw bad("thread", "a thread's or a message's id, or a path.");
  if (ask.path !== undefined && !isAbsolute(ask.path)) throw bad("path", "an absolute path on this computer.");
  if (ask.verb === "forget" && (ask.reminder === undefined) === !ask.all) throw bad("reminder", "a reminder's id, or all.");
  for (const [field, verb] of [["cancel", "switch"], ["lines", "clear"], ["starts_with", "set"], ["instructions", "set"], ["tot", "set"], ["cloud_rule", "set"], ["looks_after", "set"], ["workers", "set"], ["cloud", "set"]] as const) if (ask[field] !== undefined && ask.verb !== verb) throw bad(field, `only coordinator ${verb} takes it.`);
  if (isCoordinatorManageVerb(ask.verb) && ask.verb !== "create" && ask.of === undefined) throw bad("of", `which coordinator (--of "<name>").`);
  if (ask.verb === "create" && ask.of !== undefined) throw bad("of", "not taken by create: it makes a new one.");
  return ask;
}

/** The coordinator whose chat the session owns now. */
function coordinatorOfSession(deps: CoordinatorAgentDeps, session: string): InboxCoordinator {
  const mine = deps.coordinators.list().filter((c) => isLiveCoordinator(c) && deps.threadOwner(c.thread_id)?.session === session);
  if (mine.length === 0) throw new InboxError("not_a_coordinator", "Your session is not a coordinator's chat agent. To read a coordinator, name it: --of \"<name>\". Which there are: plannotator inbox coordinators.");
  if (mine.length > 1) throw new InboxError("several_coordinators", "Your session owns more than one coordinator's chat; these commands cannot tell which one you mean.");
  return mine[0]!;
}

/**
 * One held thread and what the Inbox keeps of it, as the commands read it (and the Inbox's watch,
 * inbox-coordinator-watch.ts). `list`: one read for every thread of the call; `managed`: the threads it holds live.
 */
export function coordinatorThreadReader(
  deps: Pick<CoordinatorAgentDeps, "threadOwner" | "threadAgent" | "thread" | "steps" | "stopped" | "failed" | "runLine" | "reconnecting" | "oldPlugin">,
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
    return { entry, thread: permissionThreadForReader(deps.thread(id)), row: rows.get(id) ?? null, owner, agent, agentHere, steps: deps.steps(id), stopped: deps.stopped?.(id) === true, failed: deps.failed?.(id) === true, run: deps.runLine?.(id) ?? null, ...(owner && deps.oldPlugin?.(id, owner.session) ? { old_plugin: true } : {}), ...(deps.reconnecting?.() ? { reconnecting: true } : {}) };
  };
}

const liveEntry = (c: InboxCoordinator, threadId: string): InboxCoordinatorThread | null => c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m)) ?? null;

/** `asks <key>`: one ask in full, as plain lines. */
function askText(ask: { answer: { id: string } | null; result: InboxCoordinatorAsk["result"] | null; now: InboxCoordinatorAsk["now"] | null; quote: string | null; key: string; state: string; name: string; details: { text: string; at: string } | null; threads: { id: string; name: string }[]; message: { id: string; at: string | null; words: string | null } }, links: readonly string[], t: number): string {
  const indent = (text: string) => text.split("\n").map((line) => (line ? `  ${line}` : ""));
  const ago = (before: string, at: string | null) => (at && Number.isFinite(Date.parse(at)) ? `${before}${ageWords(t - Date.parse(at))} ago` : "");
  return [
    `${ask.key}  ${ask.state}  ${ask.name}`,
    ...(ask.result ? [ask.result.text] : []),
    ...(ask.answer ? [`Answered in ${ask.answer.id}.`] : []),
    ...(ask.now ? [`Now${ago(", written ", ask.now.at)}: ${ask.now.text}`] : []),
    ...(ask.details ? [`Details${ago(", written ", ask.details.at)}:`, ...indent(ask.details.text)] : ["No details."]),
    ...(ask.threads.length ? ["Threads:", ...ask.threads.map((one) => `  ${one.id}  ${one.name}`)] : ["No threads."]),
    ...links,
    ...(ask.quote ? ["Their words it answers:", ...indent(ask.quote)] : []),
    `The person's message (${ask.message.id}${ago(", ", ask.message.at)}):`,
    ...(ask.message.words === null ? ["  It is not in this chat any more."] : indent(ask.message.words)),
  ].join("\n");
}

/** `review`: one thing an agent made, why it is on the list, and what the person said of it. */
function reviewLines(item: InboxLookItem, releases: readonly (string | null)[] | undefined, t: number): string {
  const ago = (at: string) => `${ageWords(t - Date.parse(at))} ago`;
  const said = item.said ?? (item.asked?.sent_back ? item.asked.text : null);
  const saw = item.seen_at ? `seen ${ago(item.seen_at)}` : item.seen_at === null ? "new to them" : "seen or not: unknown";
  const words = { waiting: "redone as they asked", finished: "", picked: "as they picked", sent_back: "sent back, no new version yet", good: "they said it looks good" }[item.state];
  const merged = item.pulls.some((p) => p.state === "merged");
  const release = lookRelease(releases);
  const where = item.ships ? "not merged" : release === "next" ? "in the next release" : release ? `released in ${release}` : merged ? "merged" : "";
  return [
    [item.id, item.list ? (item.list.choice === "show" ? "on the list" : "skipped") : "not chosen", saw, item.list?.holds && item.ships && item.state !== "good" ? "waits for their yes" : "", words, item.title, `thread ${item.thread.id}`, `made ${ago(item.at)}`, where].filter(Boolean).join("  "),
    ...(item.list ? [`  Why: ${item.list.why}`] : []),
    ...(said ? [`  They said: ${said.replace(/\s+/g, " ").trim()}`] : []),
  ].join("\n");
}

/** The commands that say how its threads are now, and how long they wait for a linked computer to say it. */
const LINKED_READS: ReadonlySet<string> = new Set(["list", "show", "person", "agent", "pass-up", "take-back", "answer", "plan"]);
const LINKED_READ_WAIT_MS = 4_000;
/** The commands that say how an agent's cloud machine is. */
const CLOUD_LOOKS: ReadonlySet<string> = new Set(["list", "show", "agent"]);
/** The one agent it asks about, whose machine is asked how busy it is too: a call for that machine alone. */
const aboutOne = (ask: Ask): string | undefined => (ask.verb === "agent" ? ask.thread : undefined);
/** How long `coordinators` waits for a linked computer's own counts: past it, what its record last said. */
const FAR_OVERVIEW_WAIT_MS = 6_000;
/** How the commands' own words name one of them. */
const OWN_COMMAND = "plannotator inbox coordinator ";
/** The commands whose words say "you" to the coordinator. */
const SAYS_YOU: ReadonlySet<string> = new Set(["person", "agents", "projects", "instructions", "list", "inbox"]);

/** A thread's name, else the one the record kept when it was started or done: one on a linked computer is not read any more once done. */
function recordName(c: InboxCoordinator, line: { id: string; name: string }): string {
  if (line.name !== line.id) return line.name;
  const kept = [...(c.activity ?? [])].reverse().find((a) => a.thread_id === line.id && (a.kind === "done" || a.kind === "started" || a.kind === "adopted"));
  return kept?.text ?? line.name;
}

export function createCoordinatorAgentRoute(deps: CoordinatorAgentDeps) {
  const now = deps.now ?? Date.now;

  const goals = createGoalWriter({ thread: deps.thread, threadOfMessage: deps.threadOfMessage, rows: () => deps.list().rows });
  const nameOf = (c: InboxCoordinator): string | null => c.name ?? deps.thread(c.thread_id)?.thread_name ?? null;
  const settingsNow = (c: InboxCoordinator) => {
    const { starts_with, looks_after, opens, linked, workers, cloud } = coordinatorSettings(c);
    const starts_with_now = coordinatorWorkerDefault(c, deps.selfId?.(), deps.threadOwner(c.thread_id)?.host ?? null, (kind) => deps.offered?.(kind) === true);
    return { starts_with, starts_with_now, looks_after, opens, ...(linked?.length ? { linked } : {}), ...(workers ? { workers } : {}), ...(cloud ? { cloud } : {}) };
  };

  const linkedSteps = (entry: InboxCoordinatorThread, c: InboxCoordinator, ask: Pick<Ask, "steps" | "as" | "why" | "to">) =>
    deps.far!.ask(entry.machine!, { op: "run", verb: "steps", coordinator: { id: c.id, name: coordinatorNoteName(c) }, thread: entry.thread_id, done: !!entry.done_at, steps: ask.steps, as: ask.as, why: ask.why, to: ask.to });

  const answer = async (ask: Ask, c: InboxCoordinator, outside: boolean): Promise<Record<string, unknown>> => {
    const of = outside ? `--of ${c.id} ` : "";
    const t = now();
    const live = c.managed.filter(isLiveEntry);
    const ids = live.map((m) => m.thread_id);
    const chat = { thread: deps.thread(c.thread_id), session: deps.threadOwner(c.thread_id)?.session ?? ask.session, former: (deps.formerAgents?.(c.thread_id) ?? []).map((a) => a.session), summary: c.summary ?? null, activity: c.activity ?? [] };
    const managedEntry = (threadId: string) => {
      const entry = liveEntry(c, threadId);
      if (!entry) throw new InboxError("thread_not_managed", notOnListWords(c, threadId));
      return entry;
    };
    if (ask.verb === "review") {
      if (!deps.review) throw new InboxError("validation_error", "verb: review is not taken by this Inbox.", { field: "verb" });
      const read = await deps.review(c.id);
      const away = read.away.length ? [`Not answering now, so theirs are missing: ${read.away.join(", ")}.`] : [];
      if (ask.op) {
        const picked = (ask.threads ?? []).map((id) => {
          const own = read.items.find((item) => item.id === id || item.earlier.some((e) => e.id === id));
          const there = own ? [own] : read.items.filter((item) => item.thread.id === id);
          if (there.length > 1) throw new InboxError("validation_error", `${id} made ${there.length} things. Name one: ${there.map((item) => `${item.id} (${item.title})`).join(", ")}.`, { field: "threads" });
          if (own && own.id !== id && ask.op === "skip") throw new InboxError("look_replaced", `${id} was made again since: look at ${own.id} (${own.title}), then skip that one.`, { field: "threads" });
          if (!there[0]) throw new InboxError("look_not_found", [`${id} shows nothing to review: give a message of one of your threads that has pictures or a page in it. What there is: plannotator inbox coordinator review --all.`, ...away].join(" "));
          return there[0];
        });
        const choice = ask.op === "add" ? ("show" as const) : ask.op === "skip" ? ("skip" as const) : null;
        const homeOf = reviewHomes(read.items);
        const instead = new Set((c.review ?? []).filter((r) => picked.includes(homeOf(r)!)).map((r) => r.version));
        deps.coordinators.setReview(c.id, picked.map((item) => ({ item: item.key, version: item.id })), instead, choice && { choice, why: cleanLine(ask.why, COORDINATOR_CAPS.why)!, ...(ask.hold ? { holds: true as const } : {}) });
        const at = new Date(t).toISOString();
        const items = picked.map((item): InboxLookItem => ({ ...item, list: choice && { coordinator: c.id, choice, why: cleanLine(ask.why, COORDINATOR_CAPS.why)!, at, ...(ask.hold ? { holds: true as const } : {}) } }));
        const lines = items.map((item) => !choice ? `Choice taken back: ${item.id}  ${item.title}`
          : `${reviewLines(item, undefined, t)}${ask.hold && !item.ships ? "\n  Nothing waits for their yes: its thread has no open pull request." : ""}`);
        return { text: lines.join("\n"), json: { items } };
      }
      const releases = await deps.releasesOf?.(read.items.filter((item) => item.pulls.some((p) => p.state === "merged") && (ask.all || item.list?.choice === "show" || lookUnchosen(item)))) ?? {};
      const out = (item: InboxLookItem) => ![null, "next"].includes(lookRelease(releases[item.thread.id]));
      const shown = read.items.filter((item) => item.list?.choice === "show");
      const unchosen = read.items.filter((item) => lookUnchosen(item) && !out(item));
      const rest = ask.all ? read.items.filter((item) => !shown.includes(item) && !unchosen.includes(item)) : [];
      const items = [...shown.filter((item) => !item.seen_at), ...shown.filter((item) => item.seen_at), ...unchosen, ...rest];
      const head = [
        shown.length ? `On their Review list: ${shown.length} (${tallyWords(shown.map((item) => (item.seen_at ? "seen" : "new to them")))}).` : away.length ? "Nothing on their Review list from the computers that answer now." : "Their Review list is empty.",
        ...(unchosen.length ? [`Merged, never seen by them, and ${outside ? "it has" : "you have"} not chosen: ${unchosen.length}.${outside ? "" : ' Before you call a release ready, put each on the list (review add <id> --why "...") or skip it (review skip <id> --why "...").'}`] : []),
      ];
      const page = coordinatorPage(items.map((item, i) => ({ id: item.id, text: reviewLines(item, releases[item.thread.id], t), rank: i })), { command: `${of}review${ask.all ? " --all" : ""}`, after: ask.after, counts: () => "The list first, then what is not chosen." });
      const lines = items.length || ask.after !== undefined ? coordinatorPageLines(page, ask.after, "review") : [];
      const said = lookWords(read.items, new Date(t - 30 * 86_400_000).toISOString()).slice(0, 5);
      const learned = said.length ? ["What they said about things made in the last 30 days. Where it corrects something, show them that kind again:", ...said.map((one) => `  ${one.title}: ${cleanLine(one.text, COORDINATOR_CAPS.why)}`)] : [];
      const json = { they_said: said, on_list: shown.map((item) => item.id), not_chosen: unchosen.map((item) => item.id), items, away: read.away };
      return { text: [...(ask.after === undefined ? [...head, ...learned] : []), ...lines, ...away].join("\n"), json };
    }
    if (ask.verb === "steps") {
      const entry = c.managed.find((m) => m.thread_id === ask.thread && !m.released_at) ?? managedEntry(ask.thread!);
      const holder = coordinatorHolding(deps.coordinators.list(), entry.thread_id);
      if (holder && holder.id !== c.id) throw new InboxError("thread_held", "Another coordinator looks after this thread now.");
      if (entry.machine) return linkedSteps(entry, c, ask);
      if (!deps.checklists) throw bad("verb", "steps is not taken by this Inbox.");
      return deps.checklists.run(entry.thread_id, coordinatorNoteName(c), ask);
    }
    if (ask.verb === "asks" || ask.verb === "ask") {
      const rows = () => deps.list().rows;
      const nameIn = (list: readonly InboxListRow[]) => (id: string) => threadName({ row: list.find((r) => r.thread_id === id) ?? null, thread: deps.thread(id), entry: { thread_id: id, how: "adopted", from_message_id: null, added_at: "" } });
      const threadsOf = (ids: readonly string[] | undefined) => (ids && ids.length > ASK_ROW_THREADS ? `${ids.slice(0, ASK_ROW_THREADS).join(" ")} and ${ids.length - ASK_ROW_THREADS} more threads` : ids?.join(" "));
      // The goals that look settled now, from the record as it is (a write in this call included): one read of what
      // their threads came to, their messages dated from the chat.
      let flagsRead: { asks: string; flags: GoalFlag[] } | null = null;
      let facts: ((threadId: string) => GoalThreadFact | null) | null = null;
      const goalFlags = () => {
        const asks = deps.coordinators.get(c.id)?.asks ?? [];
        const key = JSON.stringify(asks);
        if (flagsRead?.asks !== key) {
          facts ??= deps.goalFacts?.(c) ?? (() => null);
          flagsRead = { asks: key, flags: coordinatorGoalFlags({ asks, fact: facts, askedAt: (id) => Date.parse(chat.thread?.messages.find((m) => m.id === id)?.created_at ?? "") || null, question: (id) => deps.goalQuestion?.(c, id) ?? null, at: t }) };
        }
        return flagsRead.flags;
      };
      const flagOf = (key: string) => goalFlags().find((f) => f.key === key) ?? null;
      const row = (item: InboxCoordinatorAsk) => [item.key, item.state, item.message_id, item.name, threadsOf(item.threads), item.details_at && "[details]", item.paused && "[paused]", flagOf(item.key) && `[check: ${flagOf(item.key)!.kind}]`].filter(Boolean).join("  ");
      const noAsk = () => new InboxError("ask_not_found", `No ask has the key ${ask.key}. Your asks: plannotator inbox coordinator asks.`);
      if (ask.verb === "asks" && ask.key) {
        const item = c.asks?.find((one) => one.key === ask.key);
        if (!item) throw noAsk();
        const source = chat.thread?.messages.find((message) => message.id === item.message_id);
        const goal = goalOf(item, nameIn(rows()));
        const details = deps.coordinators.askDetails(c.id, [item.key]);
        // A key may be any word, `constructor` too.
        const json = { ...goal, details: Object.hasOwn(details, item.key) ? details[item.key]! : null, message: { ...goal.message, at: source?.created_at ?? null, words: source?.body ?? null } };
        return { text: askText(json, goals.lines(c, item), t), json };
      }
      if (ask.verb === "asks" && ask.check) {
        const flags = goalFlags();
        const json = { check: flags.map(({ key, kind, detail, other, times }) => ({ key, kind, detail, ...(other ? { other } : {}), times })) };
        if (!flags.length) return { text: "No goal to check: each open goal still has work going.", json };
        return { text: [`${flags.length} ${flags.length === 1 ? "goal looks" : "goals look"} settled. ${GOAL_SETTLE_WORDS}`, ...flags.map(coordinatorGoalLine)].join("\n"), json };
      }
      if (ask.keep !== undefined) {
        if (!c.asks?.some((one) => one.key === ask.key)) throw noAsk();
        const waitsOn = ask.waits_on;
        if (waitsOn !== undefined) {
          const question = await (deps.readGoalQuestion?.(c, waitsOn) ?? Promise.resolve(null)).catch((error) => {
            throw error instanceof InboxError ? new InboxError("question_not_found", `${waitsOn} could not be read. ${error.message} Nothing changed.`) : error;
          });
          if (!question) throw new InboxError("question_not_found", `No question or action item ${waitsOn} is known here. Nothing changed.`);
          if (!question.open) throw new InboxError("question_not_open", `${waitsOn} does not wait for the person any more. Nothing changed.`);
        }
        // Naming what it waits on is a keep of its own, also when nothing is named on the goal now.
        const fact = flagOf(ask.key!)?.fact ?? (waitsOn && `waits:${waitsOn}`);
        if (!fact) throw new InboxError("nothing_to_keep", `Nothing is named on ${ask.key} now, so there is nothing to keep. Nothing changed.`);
        const why = cleanLine(ask.keep, COORDINATOR_CAPS.status_line)!;
        const item = deps.coordinators.keepAsk(c.id, ask.key!, { fact, why, at: new Date(t).toISOString(), ...(waitsOn ? { waits_on: waitsOn } : {}) });
        if (!item) throw noAsk();
        deps.coordinators.log(c.id, { kind: "note", thread_id: null, text: `Kept "${item.name}" open: ${why}` }, new Date(t));
        const noNow = item.now ? "" : `\n--keep is not shown on the Goal page. To set what the person sees: plannotator inbox coordinator ask ${item.key} --now "…"`;
        const again = waitsOn
          ? `It is named again when something new happens, or a day after ${waitsOn} is answered or closed.`
          : "It is named again when something new happens, or after a day with nothing new. If it waits on the person, add --waits-on <message>/<question>: it then stays quiet until they answer.";
        return { text: `Kept ${item.key} open: ${/[.!?]$/.test(why) ? why : `${why}.`} ${again}${noNow}`, json: goalOf(item, nameIn(rows())) };
      }
      if (ask.pause !== undefined) {
        const goal = c.asks?.find((one) => one.key === ask.key);
        if (!goal) throw noAsk();
        if (goal.state === "complete") throw new InboxError("goal_complete", `${goal.key} is complete. Reopen it with --state first, or leave it complete.`);
        const why = cleanLine(ask.pause, COORDINATOR_CAPS.status_line)!;
        const item = deps.coordinators.pauseAsk(c.id, goal.key, why, new Date(t))!;
        deps.coordinators.log(c.id, { kind: "note", thread_id: null, text: `Paused "${item.name}": ${why}` }, new Date(t));
        return { text: `Paused ${item.key}: ${why}\nAny --state resumes it.`, json: goalOf(item, nameIn(rows())) };
      }
      if (ask.into !== undefined) {
        const from = c.asks?.find((one) => one.key === ask.key);
        if (!from) throw noAsk();
        const into = c.asks?.find((one) => one.key === ask.into);
        if (!into) throw new InboxError("ask_not_found", `No ask has the key ${ask.into}. Your asks: plannotator inbox coordinator asks.`);
        if (into.key === from.key) throw bad("into", "another goal's key.");
        // An open duplicate never disappears into a closed goal (ops, 2026-12-16).
        if (into.state === "complete") throw new InboxError("goal_complete", `${into.key} is complete. Fold into a goal still open or in progress, or complete this one with its own result.`);
        // Its description goes with it, line for line; and nothing the person asked for may vanish (the coordinator,
        // 2026-12-16): the folded goal's name and their own words, one statement per line, its message in brackets at the
        // end, so the goal page links it and hides the id. The goal it joins keeps its own message, name and state.
        const details = deps.coordinators.askDetails(c.id, [from.key, into.key]);
        const moved = Object.hasOwn(details, from.key) ? details[from.key]!.text : "";
        const words = chat.thread?.messages.find((m) => m.id === from.message_id)?.body?.replace(/\s+/g, " ").trim();
        const folded = [`Folded in: "${from.name}". [${from.message_id}]`, words && `Their words: ${words} [${from.message_id}]`, moved].filter(Boolean).join("\n");
        const noted = [from.key, into.key].flatMap((key) => (Object.hasOwn(details, key) ? [details[key]!] : []));
        const sources = goals.sourcesThere(c, [folded, ...noted.map((one) => one.text)].join("\n"), noted.flatMap((one) => one.from ?? []));
        const item = deps.coordinators.foldAsk(c.id, from.key, into.key, folded, new Date(t), sources)!;
        deps.coordinators.log(c.id, { kind: "note", thread_id: null, text: `Merged "${from.name}" into "${into.name}"` }, new Date(t));
        return { text: `Merged ${from.key} into ${into.key}: ${row(item)}\nTo undo it: plannotator inbox coordinator ask ${into.key} --unfold`, json: { merged: from.key, into: goalOf(item, nameIn(rows())) } };
      }
      if (ask.unfold) {
        const into = c.asks?.find((one) => one.key === ask.key);
        if (!into) throw noAsk();
        const fold = into.folded?.at(-1);
        if (!fold) throw new InboxError("nothing_to_unfold", `No goal was folded into ${into.key}. Nothing changed.`);
        if (c.asks?.some((one) => one.key === fold.goal.key)) throw new InboxError("key_taken", `Another goal has the key ${fold.goal.key} now, so "${fold.goal.name}" cannot come back under it. Nothing changed.`);
        const { into: item, back } = deps.coordinators.unfoldAsk(c.id, into.key, new Date(t))!;
        deps.coordinators.log(c.id, { kind: "note", thread_id: null, text: `Took "${back.name}" back out of "${item.name}"` }, new Date(t));
        return { text: `Took ${back.key} back out of ${item.key}.\n${row(item)}\n${row(back)}`, json: { into: goalOf(item, nameIn(rows())), back: goalOf(back, nameIn(rows())) } };
      }
      if (ask.verb === "asks") {
        const asks = (c.asks ?? []).filter((item) => !ask.state || item.state === ask.state);
        if (!asks.length && ask.after === undefined) return { text: ask.state ? `No ask is ${ask.state}.` : "No asks yet.", json: { asks: [] } };
        const name = nameIn(rows());
        const json = { asks: asks.map((item) => goalOf(item, name)) };
        const page = coordinatorPage(asks.map((item) => ({ id: item.key, text: row(item), rank: ASK_STATES.indexOf(item.state) })), {
          command: `${of}asks`,
          filter: { state: ask.state },
          after: ask.after,
          counts: () => `${asks.length} asks: ${tallyWords(asks.map((item) => item.state))}. Work still to do comes first.`,
        });
        return { text: coordinatorPageLines(page, ask.after, "asks").join("\n"), json };
      }
      if (ask.remove) {
        // A goal holding folds holds other goals the person asked for: removing it would lose them (ops, 2026-12-16).
        const folds = c.asks?.find((item) => item.key === ask.key)?.folded;
        if (folds?.length) throw new InboxError("goal_holds_folds", `${ask.key} holds ${folds.length === 1 ? "a goal" : `${folds.length} goals`} folded into it: ${folds.map((f) => `"${f.goal.name}"`).join(", ")}. Take ${folds.length === 1 ? "it" : "each"} back out first (plannotator inbox coordinator ask ${ask.key} --unfold), then remove what is not work.`);
        const removed = deps.coordinators.removeAsk(c.id, ask.key!);
        if (!removed) throw noAsk();
        return { text: `Removed ${removed.key}: ${removed.name}`, json: { removed: goalOf(removed, nameIn(rows())) } };
      }
      const existing = c.asks?.find((item) => item.key === ask.key);
      const messageId = ask.from ?? existing?.message_id;
      const name = cleanLine(ask.name ?? existing?.name, COORDINATOR_CAPS.status_line);
      if (!messageId || !name) throw bad("ask", "A new ask needs --from and --name.");
      const source = chat.thread?.messages.find((message) => message.id === messageId);
      // Permission answers live only on the permission card. They have no message of their own to jump to.
      const permissionAnswer = chat.thread?.messages.some((m) => m.author.kind === "agent" && isInboxPermissionSession(m.author.session) &&
        m.questions?.some((question) => question.sent_reply_id === messageId));
      if (!source || !isPersonAuthor(source.author) || permissionAnswer || (source.coordinator_note && source.coordinator_note.kind !== "made") || source.scheduled_run || isInboxNote(source) || isInboxActionReport(source)) {
        throw bad("from", "Use a message from the person in this coordinator chat.");
      }
      const state = ask.state ?? existing?.state;
      if (!isAskState(state)) throw bad("state", ASK_USAGE);
      const held = new Set(ask.threads?.length ? c.managed.filter((m) => !m.released_at).map((m) => m.thread_id) : []);
      const notHeld = ask.threads?.find((thread) => !held.has(thread));
      if (notHeld) throw new InboxError("thread_not_managed", `${notHeld} is not on your list of threads. Your threads: plannotator inbox coordinator list.`);
      const given = goals.given(c, existing, state, ask, source.body, new Date(t));
      // `media` is what a linked computer's older window draws: two pictures at most.
      const result = ask.result ? { text: cleanLine(ask.result, 320)!, media: (given.pictures ?? []).slice(0, 2).map((picture) => picture.id) } : undefined;
      const noted = deps.coordinators.askDetails(c.id, [ask.key!]);
      const from = ask.details ? goals.sources(c, ask.details, (Object.hasOwn(noted, ask.key!) && noted[ask.key!]!.from) || []) : undefined;
      // Any --state resumes a paused goal.
      if (ask.state !== undefined && existing?.paused) deps.coordinators.pauseAsk(c.id, ask.key!, null, new Date(t));
      const item = deps.coordinators.setAsk(c.id, { ...(result ? { result } : {}), ...given, key: ask.key!, state, message_id: messageId, name, ...(ask.threads ? { threads: ask.threads } : {}) }, ask.details, new Date(t), from);
      // The person reads an ask's description by pointing at it, so one still worked on without it is asked for here.
      const missing = ask.details === undefined && item.state !== "complete" && !item.details_at;
      if (ask.state === "complete") return { text: [row(item), ...goals.left(deps.coordinators.get(c.id) ?? c, item, existing?.state !== "complete" && ask.answer === undefined)].join("\n"), json: goalOf(item, nameIn(rows())) };
      return { text: missing ? `${row(item)}\nThis ask has no description yet. Write what the person wants, what is decided and what is left: plannotator inbox coordinator ask ${item.key} --details -` : row(item), json: goalOf(item, nameIn(rows())) };
    }
    /** The linked computer its agent is on; nothing for this one. */
    const placeOf = (entry: InboxCoordinatorThread): { computer?: string; away?: true } => {
      const on = deps.computerOf?.(entry) ?? null;
      return on ? { computer: on.name, ...(on.away ? { away: true } : {}) } : {};
    };
    if (ask.verb === "list") {
      const entries = c.managed.filter((m) => !m.released_at);
      // Only the live ones say where an agent is now: one that last wrote in a done thread still works on its live one.
      const read = coordinatorThreadReader(deps, deps.list(), ids);
      const lines = entries
        .filter((entry) => ask.state === "done" || isLiveEntry(entry))
        .map((entry) => ({ entry, one: read(entry) }))
        .filter(({ one }) => inListState(one, ask.state, t))
        .map(({ entry, one }) => {
          const line = threadOf(one, t);
          const place = placeOf(entry);
          const cloud = place.computer ? inboxCloudFactsChecked(one.agent?.cloud) : one.owner ? (deps.cloudOf?.(one.owner.session) ?? null) : null;
          return { ...line, name: recordName(c, line), ...place, ...(cloud ? { cloud } : {}), passed_up: passedUpOf(one) };
        })
        .filter((line) => (!ask.project || line.project === ask.project) && holdsWords(ask.text, line.name, line.line?.text, line.questions[0]?.prompt));
      const json = { coordinator: { id: c.id, name: nameOf(c) }, open: live.length, done: entries.length - live.length, person_last_here: chatPersonOf(chat).last_here, threads: lines };
      const prWords = (p: (typeof lines)[number]["prs"][number]) => `${p.ref} ${p.state}${p.checks ? `, checks ${p.checks}` : ""}`;
      const rowText = (l: (typeof lines)[number]) => [l.id, stateWords(l), l.quiet && l.state !== "quiet" && "[quiet]", l.name, l.agent.host, l.computer && `on ${l.computer}${l.away ? " (away now; this is how it last was)" : ""}`, l.cloud && cloudFactsRow(l.cloud), l.steps && `steps ${l.steps.done}/${l.steps.total}`, l.prs[0] && prWords(l.prs[0]), l.questions[0] && `asks: ${l.questions[0].prompt} (${l.questions[0].age})`, l.line && `line: ${l.line.text}`, passedUpCount(l.passed_up)].filter(Boolean).join(" · ");
      const filtered = ask.project !== undefined || ask.text !== undefined;
      if (!lines.length && ask.after === undefined) return { text: filtered ? "No thread you coordinate matches." : ask.state ? `No thread you coordinate is ${ask.state}.` : "You coordinate no open threads.", json };
      const states: readonly string[] = COORDINATOR_STATES;
      const page = coordinatorPage(lines.map((l) => ({ id: l.id, text: rowText(l), rank: l.questions.length ? 0 : states.includes(l.state) ? states.indexOf(l.state) : states.length })), {
        command: `${of}list`,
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
          return { ...personOf(one, chat, t), ...placeOf(entry), passed_up: passedUpOf(one) };
        });
        // The summary lines the person cleared, newest first: the window draws none of them, nor the same words written again.
        const cleared = [...(c.cleared ?? [])].reverse();
        // What the person wrote for it and chose on its page.
        const instructions = c.instructions ?? null;
        const settings = settingsNow(c);
        const json = { ...chatPersonOf(chat), instructions, settings, cleared, threads };
        const head = `In your chat: last here ${json.last_here ? `${ageWords(t - Date.parse(json.last_here))} ago` : "never"}.`;
        // A saved time the file holds but no clock can read: the words without when.
        const savedAt = instructions ? Date.parse(instructions.at) : Number.NaN;
        const wrote = instructions
          ? [`Their instructions for you${Number.isFinite(savedAt) ? ` (saved ${ageWords(t - savedAt)} ago)` : ""}:`, ...instructions.text.split("\n").map((l) => (l ? `  ${l}` : ""))]
          : ["They gave you no instructions."];
        const clears = cleared.map((x) => `  summary line they cleared (${x.at}): ${x.text}`);
        const asksThem = (p: (typeof threads)[number]) => p.questions.length > 0 || p.passed_up.some((x) => x.state === "waiting");
        const page = coordinatorPage(threads.map((p) => ({ id: p.id, text: personText(p), rank: p.would_wonder.length ? 0 : asksThem(p) ? 1 : p.unseen > 0 ? 2 : 3 })), {
          command: `${of}person`,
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
      if (!entry) {
        // `show --any`: another thread on this computer, read only.
        const done = ask.verb === "show" ? c.managed.find((m) => m.thread_id === ask.thread && !m.released_at) : undefined;
        const follows = !!done || deps.items?.prefs(c.id).followed.some((f) => f.thread === ask.thread) === true;
        if (ask.verb !== "show" || !(ask.any || follows)) managedEntry(ask.thread!);
        if (!done && !deps.thread(ask.thread!)) throw new InboxError("thread_not_found", `${ask.thread} is not a thread on this computer.`);
        entry = done ?? { thread_id: ask.thread!, how: "adopted", from_message_id: null, added_at: new Date(t).toISOString() };
      }
      const on = deps.computerOf?.(entry);
      const away = on?.away ? { away: true } : {};
      const awayText = on?.away ? `\n${on.name} is away now; this is how it last was.` : "";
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
        const line = `${json.thread} · ${name ? `${name} · ` : ""}${json.host ?? "agent not known"} · ${runsWords(json)} · session ${json.session ?? "not known"} · ${json.doing ?? "not known"}${json.blocked_on ? ` on ${json.blocked_on}` : ""}`;
        return { text: `${[line, ...cloudText(json.cloud, t)].join("\n")}${awayText}`, json };
      }
      if (ask.verb === "person") {
        const json = { ...personOf(one, chat, t), ...placeOf(entry), passed_up: passedUpOf(one) };
        return { text: personText(json), json };
      }
      const shown = showOf(one, t, place);
      const mine = c.managed.some((m) => m.thread_id === entry.thread_id && !m.released_at);
      // Done threads no longer travel in the watch's readings. Fetch their lists on demand.
      let checklists = deps.checklists?.read(entry.thread_id);
      let stepsUnavailable = false;
      if (entry.machine && entry.done_at && deps.far) {
        try {
          const result = await linkedSteps(entry, c, {});
          checklists = (result.json as { checklists: CoordinatorChecklist[] }).checklists;
        } catch {
          // The thread and any last reading still make sense without a fresh checklist.
          stepsUnavailable = true;
        }
      }
      const json = { ...shown, checklists, ...(stepsUnavailable ? { steps_unavailable: true } : {}), agent: { name, ...shown.agent }, ...(on ? { computer: on.name } : {}), others, you_run_in, passed_up: passedUpOf(one), ...(mine ? {} : { yours: false }), ...away };
      const missing = stepsUnavailable && !on?.away ? `\n${on?.name ?? "The linked computer"} did not return current steps.` : "";
      return { text: `${showText(json)}${awayText}${missing}`, json };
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
    if (ask.verb === "correct") {
      const thread = ask.thread!;
      const entry = managedEntry(thread);
      const read = coordinatorThreadReader(deps, deps.list(), [thread]);
      if (ask.clear) {
        const had = !!entry.corrected;
        deps.coordinators.setCorrected(c.id, thread, null);
        const state = workStateOf(read({ ...entry, corrected: null }), t);
        return { text: had ? `Took back your correction of ${thread}. It reads ${state}.` : `${thread} had no correction of yours. It reads ${state}.`, json: { thread, corrected: null, state } };
      }
      // Read as the Inbox reads it, without a correction of the coordinator's.
      const one = read({ ...entry, corrected: null });
      const state = workStateOf(one, t);
      const as = ask.as as CoordinatorCorrectionAs;
      const refuse = (why: string) => {
        throw new InboxError("correction_refused", `${thread} is not corrected: ${why}`);
      };
      if (state === "needs_person") refuse("it needs the person (a question, an action item or a plan waits on them). A correction never hides that.");
      if (one.failed) refuse("its agent failed. A correction never hides that; look at it, or start it again (coordinator restart).");
      if (as === "waiting" && state !== "stuck") refuse(`--as waiting is for a thread that reads stuck, and it reads ${state}.`);
      const stuck = as === "waiting" ? stuckReadingOf(one, t) : null;
      // Only an agent that finished and waits on something outside itself: not a hung turn, its own "stuck", or words it cannot take.
      if (stuck?.real) refuse("it reads stuck for a real problem (a hung turn, its agent says it is stuck, or words wait that its ended session cannot take). A correction never hides that; look at it.");
      if (as === "working" && state !== "merged") refuse(`--as working is for a thread that reads merged, and it reads ${state}.`);
      const why = cleanLine(ask.why, COORDINATOR_CAPS.status_line) || undefined;
      const saved = deps.coordinators.setCorrected(c.id, thread, { as, ...(why ? { why } : {}), at: new Date(t).toISOString(), ...(stuck ? { stuck: stuck.key } : {}) });
      const words = correctedWords({ as, why });
      return {
        text: `${thread} reads ${words}. It stands under Working until its agent does something new or fails${as === "waiting" ? ", or it reads stuck for another reason" : ""}; --clear takes it back.`,
        json: { thread, corrected: saved?.corrected ? { as, why: why ?? null, at: saved.corrected.at } : null, state: "working" },
      };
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
    const [load, cloud, others] = await Promise.all([
      deps.computerLoad?.().catch(() => null) ?? null,
      cloudLines(),
      computers?.linked() ?? [],
      deps.refreshUsage?.(),
    ]);
    const { agents } = deps.list();
    const computer = load && { ...load, agents: computerAgents(agents) };
    const connected = cloudAgentsLine(agents);
    const t = now();
    const usage: CoordinatorUsage = coordinatorUsage(deps.usage?.() ?? { claude: null, codex: null, opencode: null, antigravity: null }, computer, connected ? [connected, ...cloud] : cloud, t, agents.flatMap((a) => (a.live && a.state !== "ended" && a.runs_on ? [a.runs_on] : [])));
    if (others.length) usage.linked = others.map((one) => ({ name: one.name, line: computerLine(one, false), ...(one.unread ? { unread: one.unread } : {}), load: one.load, agents: one.agents }));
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

  /** Reads its threads on linked computers again, for at most `LINKED_READ_WAIT_MS`. `ask`: the command, whose thread it may only follow. */
  const freshen = async (c: InboxCoordinator, ask?: Ask) => {
    const follows = () => !!ask?.thread && deps.items?.prefs(c.id).followed.some((f) => f.thread === ask.thread && f.machine);
    if (deps.linked && (c.managed.some((m) => m.machine && isLiveEntry(m)) || follows())) await Promise.race([deps.linked(c.id, !!ask && CLOUD_LOOKS.has(ask.verb), ask && aboutOne(ask)), new Promise((done) => setTimeout(done, LINKED_READ_WAIT_MS))]);
  };

  const overviews = async (ask: Ask): Promise<CoordinatorOverview[]> => {
    const own = deps.coordinators.list().filter((c) => ask.all || isLiveCoordinator(c));
    await Promise.all(own.map((c) => freshen(c)));
    const t = now();
    const list = deps.list();
    return own.map((c) => overview(c, list, ask.state, t).overview);
  };
  const overview = (c: InboxCoordinator, list: ReturnType<CoordinatorAgentDeps["list"]>, state: string | undefined, t: number) => {
    const entries = c.managed.filter((m) => !m.released_at);
    const read = coordinatorThreadReader(deps, list, entries.filter(isLiveEntry).map((m) => m.thread_id));
    const threads = entries.map(read);
    const chat = isLiveCoordinator(c) ? read({ thread_id: c.thread_id, how: "adopted", from_message_id: null, added_at: c.created_at }) : null;
    const agent = chat?.owner ? { host: chat.owner.host, doing: doingOf(chat).doing } : null;
    const made = overviewOf(c, { name: nameOf(c), agent, threads, state, now: t });
    return { overview: made.matching ? { ...made, matching: made.matching.map((one) => ({ ...one, name: recordName(c, one) })) } : made, threads };
  };
  const computers = deps.computers && createCoordinatorComputers({
    machines: deps.computers,
    load: async () => (await deps.computerLoad?.()) ?? Promise.reject(new Error("not read")),
    agents: () => deps.list().agents,
    runsIn: deps.runsIn ?? (() => () => null),
    coordinators: () => (deps.on() ? deps.coordinators.list() : []),
    nameOf,
    team: (c) => {
      const entries = c.managed.filter(isLiveEntry);
      const { overview: one, threads } = overview(c, deps.list(), undefined, now());
      const running = new Map(threads.flatMap((t) => (isLiveEntry(t.entry) && t.owner && t.agent?.live && t.agent.state !== "ended" && !t.stopped ? [[t.owner.session, doingOf(t).doing === "working"] as const] : [])));
      return { host: one.agent?.host ?? null, doing: one.agent?.doing ?? null, agents: { open: entries.length ? running.size : 0, working: [...running.values()].filter(Boolean).length } };
    },
    personWaits: deps.personWaits,
    threadSession: (id) => (deps.threadAgent ?? deps.threadOwner)(id)?.session ?? null,
    far: async () => (await deps.far?.list()) ?? [],
    ask: (machine, body) => deps.far!.ask(machine, body),
  });

  const write = deps.items && createCoordinatorWrite({
    coordinators: deps.coordinators,
    items: deps.items,
    nameOf,
    running: (c) => ["working", "idle", "blocked"].includes(overview(c, deps.list(), undefined, now()).overview.agent?.doing ?? ""),
    far: deps.far,
    changed: (id) => deps.followed?.(id),
    now,
  });

  /** The linked computers' coordinators, each as its own Inbox counts it; one that does not answer, as its record last was. */
  const farOverviews = async (ask: Pick<Ask, "state" | "all">): Promise<CoordinatorOverview[]> => (await farSaid(ask)).map(({ one }) => one);
  const farSaid = async (ask: Pick<Ask, "state" | "all">): Promise<{ machine: { id: string; name: string }; one: CoordinatorOverview }[]> => {
    const live = (await deps.far?.list()) ?? [];
    // A computer whose coordinators have all ended is in no list of running ones.
    const far = deps.far && ask.all ? [...live, ...(deps.machines?.() ?? []).filter((m) => !live.some((one) => one.machine.id === m.id)).map((machine) => ({ machine, coordinators: [] }))] : live;
    const said = await Promise.all(
      far.map(async ({ machine, coordinators }) => {
        const kept = coordinators.map((c) => overviewAway(c, machine.name));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), FAR_OVERVIEW_WAIT_MS)));
        const answer = await Promise.race([deps.far!.ask(machine.id, { op: "command", ask: { verb: "coordinators", state: ask.state, all: ask.all } }).catch(() => null), late]).finally(() => clearTimeout(timer));
        const list = (answer?.json as { coordinators?: CoordinatorOverview[] } | undefined)?.coordinators;
        return (Array.isArray(list) ? list.filter((one) => typeof one?.id === "string").map((one) => ({ ...one, computer: machine.name })) : kept).map((one) => ({ machine, one }));
      }),
    );
    const own = new Set(deps.coordinators.list().map((c) => c.id));
    return said.flat().filter(({ one }) => !own.has(one.id));
  };

  /**
   * One command. `there`: a linked computer's Inbox asks for someone on it, so `of` names one of this computer's, and
   * the words that name it are the asker's to add.
   */
  const run = async (ask: Ask, there: boolean, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    if (ask.session && ask.of === undefined && !OPEN.has(ask.verb)) deps.arrived?.(ask.session);
    if (ask.verb === "machines") {
      if (!computers) throw new InboxError("validation_error", "verb: machines is not taken by this Inbox.", { field: "verb" });
      const all = there ? [await computers.here(ask.all === true)] : ask.computer !== undefined ? [await computers.one(ask.computer, ask.session || null)] : await computers.all(ask.session || null);
      return { text: computersText(all, deps.computers!()[0]?.id ?? "", now()), json: { machines: all } };
    }
    if (ask.verb === "write") {
      if (!write) throw new InboxError("validation_error", "verb: write is not taken by this Inbox.", { field: "verb" });
      if (there) {
        if (!ask.caller) throw new InboxError("session_unknown", "Only a coordinator writes to another one.");
        return write.take(ask, ask.caller);
      }
      if (ask.of !== undefined) throw new InboxError("only_itself", "write is how a coordinator speaks for itself, so only its own agent runs it.");
      const me = coordinatorOfSession(deps, ask.session);
      deps.acted?.(me.id);
      return write.send(ask, me);
    }
    if (ask.verb === "coordinators" && ask.of === undefined) {
      const all = [...(await overviews(ask)), ...(there ? [] : await farOverviews(ask))];
      return { text: overviewsText(all, ask.state), json: { coordinators: all } };
    }
    if (ask.verb === "create") return make(ask, there);
    if (ask.of === undefined) return perform(ask, coordinatorOfSession(deps, ask.session), false, signal);
    const own = deps.coordinators.list();
    const byId = own.find((c) => c.id === ask.of!.trim());
    const here: NamedCoordinator[] = own.filter(isLiveCoordinator).map((c) => ({ id: c.id, name: nameOf(c) }));
    const far = byId || there ? [] : ((await deps.far?.list()) ?? []).flatMap(({ machine, coordinators }) => coordinators.map((c): NamedCoordinator => ({ id: c.id, name: c.name, machine })));
    const live = [...here, ...far.filter((one) => !own.some((c) => c.id === one.id))];
    const ended: NamedCoordinator[] = own.filter((c) => !isLiveCoordinator(c)).map((c) => ({ id: c.id, name: nameOf(c) }));
    const find = async (): Promise<NamedCoordinator> => {
      try {
        return namedCoordinator(ask.of!, live, ended);
      } catch (error) {
        if (there || !deps.far || !(error instanceof InboxError) || error.code !== "coordinator_not_found") throw error;
        // Not a running one: perhaps one that ended on a linked computer.
        const gone = (await farSaid({ all: true })).filter(({ one }) => !live.some((c) => c.id === one.id));
        return namedCoordinator(ask.of!, live, [...ended, ...gone.map(({ machine, one }) => ({ id: one.id, name: one.name, machine }))]);
      }
    };
    const named: NamedCoordinator = byId ? { id: byId.id, name: nameOf(byId) } : await find();
    // An ended one is nobody's: it can only be read.
    const mine = !there && !named.machine && !!ask.session && own.some((c) => c.id === named.id && isLiveCoordinator(c)) && deps.threadOwner(deps.coordinators.get(named.id)!.thread_id)?.session === ask.session;
    const manages = managesCoordinator(ask);
    const acts = manages || (!mine && !readsCoordinator(ask));
    if (acts) mayAct(ask);
    if (acts && !there) {
      ask.caller = callerName(ask);
      ask.asker = [ask.session, ...(deps.continues?.(ask.session) ?? [])];
    }
    if (ask.verb === "join") return join(ask, named, mine, there);
    let result: Record<string, unknown>;
    if (named.machine) {
      const { session, caller, caller_host, asker, of: _of, ...rest } = ask;
      result = await deps.far!.ask(named.machine.id, { op: "command", ask: { ...rest, of: named.id }, ...(acts ? { acts: true, by: { session, name: caller, host: caller_host, continues: asker } } : {}) });
    } else {
      try {
        const c = deps.coordinators.get(named.id)!;
        result = manages ? await manage(ask, c) : acts ? await act(ask, c) : await perform(ask, c, !mine, signal);
      } catch (error) {
        // The commands its words name are its own agent's: an outsider's name the coordinator.
        if (error instanceof InboxError && !mine) throw new InboxError(error.code, error.message.replaceAll(OWN_COMMAND, `${OWN_COMMAND}--of ${named.id} `), error.details);
        throw error;
      }
    }
    if (ask.verb === "coordinators" && named.machine) return { text: `On ${named.machine.name}: ${typeof result.text === "string" ? result.text : ""}`, json: { ...(result.json as object), computer: named.machine.name } };
    if (mine || there || ask.verb === "coordinators") return result;
    const head = `Coordinator ${shellQuoted(named.name ?? "Coordinator")}${named.machine ? ` on ${named.machine.name}` : ""}${acts || SAYS_YOU.has(ask.verb) ? ' ("you" below is the coordinator)' : ""}:`;
    // A page names the command for the next one; what it names must be one this reader can run.
    const words = (typeof result.text === "string" ? result.text : "").replace(acts ? /(plannotator inbox coordinator )(?!--of )/g : /( more: plannotator inbox coordinator )(?!--of )/g, `$1--of ${named.id} `);
    return { ...result, text: `${head}\n${words}` };
  };

  /**
   * `join`: the asker's thread goes under that coordinator, as if it had started it. Asked first with a folder and no
   * thread: whether one opened there could join, so none is opened to be refused. For a coordinator on a linked computer,
   * that one records it, and asks the thread's own computer (`hand`, inbox-coordinator-linked.ts).
   */
  const join = async (ask: Ask, named: NamedCoordinator, mine: boolean, there: boolean): Promise<Record<string, unknown>> => {
    if (mine) throw new InboxError("own_session", "You are that coordinator's own agent, so there is nothing to join.");
    if (!there) {
      const at = ask.thread === undefined ? { machine: null } : deps.where?.(ask.thread);
      if (!at) throw new InboxError("thread_not_found", `${ask.thread} is not a thread here or on a linked computer.`);
      ask.computer = at.machine ?? deps.selfId?.();
      if (ask.thread === undefined) ask.project = (ask.folder && (await deps.projectAt?.(ask.folder))) || undefined;
    }
    const computer = named.machine?.name ?? null;
    if (named.machine) await deps.far!.ask(named.machine.id, { op: "command", acts: true, ask: { verb: "join", of: named.id, thread: ask.thread, project: ask.project, computer: ask.computer }, by: { session: ask.session, name: ask.caller, host: ask.caller_host, continues: ask.asker } });
    else await joinHere(ask, deps.coordinators.get(named.id)!);
    const name = named.name ?? "Coordinator";
    const json = { coordinator: named.id, name, computer, thread: ask.thread ?? null };
    return { text: ask.thread ? `${ask.thread} is now under the coordinator ${shellQuoted(name)}${computer ? ` on ${computer}` : ""}. Keep posting in it as usual: send_message with reply_to ${ask.thread}. The coordinator reads it and may write to you there.` : "", json };
  };
  const joinHere = async (ask: Ask, c: InboxCoordinator): Promise<void> => {
    if (!isLiveCoordinator(c)) throw new InboxError("coordinator_ended", "That coordinator has ended: nothing can join it.");
    const machine = ask.computer === undefined || ask.computer === deps.selfId?.() ? undefined : ask.computer;
    if (ask.thread === undefined) {
      const settings = coordinatorSettings(c);
      const inside = settings.looks_after === "all" || (machine ? coordinatorLinked(settings).some((one) => one.machine === machine && one.project === ask.project) : !!ask.project && settings.looks_after.includes(ask.project));
      if (!inside) throw new InboxError("not_looked_after", `The person has that coordinator look after ${looksWords(settings, deps.projects)} only, and this folder's project is not in it. Nothing was opened.`);
      return;
    }
    if (!deps.run) throw new InboxError("validation_error", "verb: join is not taken by this Inbox.", { field: "verb" });
    const thread = ask.thread;
    await deps.coordinators.actAs(c.id, ask.caller ?? "Another agent", () => deps.run!({ verb: "adopt", thread, handed: true, ...(machine ? { computer: machine } : {}) }, c, ""));
    // It is news: the watch reads it now, not at its next look.
    deps.followed?.(c.id);
  };

  /** "Codex, "Fix the links"": its host's name, and which of that host's sessions it is, as the Inbox lists it. */
  const callerName = (ask: Ask): string => {
    const agent = deps.list().agents.find((one) => one.session === ask.session || one.continues?.includes(ask.session));
    const title = cleanLine(agent?.label ?? agent?.title ?? agent?.first_thread?.name, 48);
    return `${ask.caller}${title ? `, ${shellQuoted(title)}` : ""}`;
  };
  /** Whether another agent may run this on a coordinator that is not it. */
  const mayAct = (ask: Ask) => {
    if ((!actsOnCoordinator(ask) && !managesCoordinator(ask)) || ask.op === "brief") throw new InboxError("only_itself", `${ask.verb} is how that coordinator speaks to the person or waits, so only its own agent runs it.`);
    if (!ask.session) throw new InboxError("session_unknown", "Only an agent's session can change a coordinator: its activity names who did it. Run this from your agent's shell, or pass --session <id>. Reading takes none.");
    if ((ask.verb === "answer" || (ask.verb === "plan" && ask.outcome === "start")) && !ask.why?.trim()) throw new InboxError("validation_error", `why: say where the person decided this: the rule of theirs, or the answer they gave, to you or before (--why). If they did not, leave it to them.`, { field: "why" });
  };
  /** For another agent, as the coordinator does it itself: the same checks, its name on the words, and who it was in its activity. */
  const act = async (ask: Ask, c: InboxCoordinator): Promise<Record<string, unknown>> => {
    if (!isLiveCoordinator(c)) throw new InboxError("coordinator_ended", "That coordinator has ended: it can be read, not changed.");
    const asked = ask.verb === "answer" ? (deps.items ? questionOfItem(deps.items, c, ask.question!) : ask.question!).split("/")[0]! : ask.verb === "plan" ? ask.message! : null;
    const asker = ask.asker ?? [ask.session];
    // Read first: on a linked computer it may have been asked a moment ago.
    if (asked && !deps.threadOfMessage(asked)) await freshen(c);
    if (asked && askedBy(c, asked, asker)) throw new InboxError("own_question", "You asked that yourself, or it is your own thread: the person answers it, or the coordinator.");
    const owner = deps.threadOwner(c.thread_id)?.session ?? "";
    // `asker`: a tell never goes back to who asks. `perform` puts threads where items were named.
    const own: Ask = { ...ask, session: owner, asker };
    const { result, logged } = await deps.coordinators.actAs(c.id, ask.caller ?? "Another agent", () => perform(own, c, true));
    if (!logged && isLiveCoordinator(deps.coordinators.get(c.id) ?? c)) await deps.coordinators.actAs(c.id, ask.caller ?? "Another agent", async () => void deps.coordinators.log(c.id, { kind: "note", thread_id: own.thread ?? null, text: actedWords(own) }, new Date(now())));
    return result;
  };
  /** For another agent the person asked: their own press on the coordinator. Its name and face it may also change itself. */
  const manage = async (ask: Ask, c: InboxCoordinator): Promise<Record<string, unknown>> => {
    if (!deps.manage) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
    if (!isLiveCoordinator(c)) throw new InboxError("coordinator_ended", "That coordinator has ended: it can be read, not changed.");
    const agentOf = deps.threadAgent ?? deps.threadOwner;
    const asker = ask.asker ?? [ask.session];
    // Whose its threads on linked computers are, as those say now.
    await freshen(c);
    const itself = asker.includes(deps.threadOwner(c.thread_id)?.session ?? "");
    const looks = ask.verb === "set" && [ask.starts_with, ask.looks_after, ask.workers, ask.cloud, ask.cloud_rule, ask.instructions].every((one) => one === undefined);
    if ((itself && !looks) || (!itself && c.managed.some((m) => isLiveEntry(m) && asker.includes(agentOf(m.thread_id)?.session ?? ""))))
      throw new InboxError("own_setup", "What a coordinator works by is the person's: neither it nor an agent under it changes that. They do it in the Inbox, or ask another agent.");
    const by = ask.caller ?? "Another agent";
    const say = (did: string) => deps.coordinators.actAs(c.id, by, async () => void deps.coordinators.log(c.id, { kind: "note", thread_id: null, text: did }, new Date(now())));
    // An ended one takes no more lines, so who ended it is written first.
    if (ask.verb === "end") await say("Ended it");
    const runs = ask.verb === "wake" && !deps.notRunning?.(c.id) && coordinatorThreadReader(deps, deps.list(), [c.thread_id])({ thread_id: c.thread_id, how: "adopted", from_message_id: null, added_at: c.created_at }).agent?.live === true;
    const { text, did } = runs ? { text: "Its agent is running already: nothing was started.", did: null } : await deps.manage.on(ask as Ask & { verb: CoordinatorManageVerb }, c);
    if (did && ask.verb !== "end") await say(did);
    const after = deps.coordinators.get(c.id) ?? c;
    return { text, json: { id: c.id, name: nameOf(after), ended_at: after.ended_at ?? null, settings: settingsNow(after), instructions: after.instructions ?? null } };
  };
  const make = async (ask: Ask, there: boolean): Promise<Record<string, unknown>> => {
    mayAct(ask);
    if (!there) ask.caller = callerName(ask);
    const { session, caller, caller_host, computer, ...rest } = ask;
    const at = ask.thread !== undefined && computer === undefined ? deps.where?.(ask.thread)?.machine : undefined;
    const machines = deps.machines?.() ?? [];
    const wanted = computer?.trim().toLowerCase();
    const found = wanted !== undefined ? machines.filter((m) => m.id === computer!.trim() || m.name.toLowerCase() === wanted) : at ? machines.filter((m) => m.id === at) : [];
    if (wanted !== undefined && found.length !== 1) throw new InboxError("computer_not_found", `${found.length ? "More than one linked computer is" : "No linked computer is"} named ${shellQuoted(computer!)}. Linked: ${machines.map((m) => `${m.name} (${m.id})`).join(", ") || "none"}.`);
    if (found[0]) {
      if (there) throw bad("computer", "ask that computer itself.");
      const result = await deps.far!.ask(found[0].id, { op: "command", ask: rest, acts: true, by: { session, name: caller, host: caller_host } });
      return { text: `On ${found[0].name}: ${typeof result.text === "string" ? result.text : "Done."}`, json: { ...(result.json as object), computer: found[0].name } };
    }
    if (!deps.manage) throw new InboxError("validation_error", "verb: create is not taken by this Inbox.", { field: "verb" });
    const made = await deps.manage.make(ask as Ask & { verb: CoordinatorManageVerb }, { session, name: caller ?? "Another agent", host: caller_host ?? null }, there);
    await deps.coordinators.actAs(made.id, caller ?? "Another agent", async () => void deps.coordinators.log(made.id, { kind: "note", thread_id: null, text: "Made this coordinator" }, new Date(now())));
    const name = nameOf(deps.coordinators.get(made.id) ?? made);
    return { text: `Made ${made.id} · ${name ?? "Coordinator"} · its chat is ${made.thread_id}. It looks after every project. To limit it, or give it the person's instructions: plannotator inbox coordinator --of ${made.id} set`, json: { id: made.id, name, thread: made.thread_id, computer: null } };
  };
  /** The message is the asker's, or in a thread whose agent it is. One not read here is refused: whose it is cannot be told. */
  const askedBy = (c: InboxCoordinator, messageId: string, asker: readonly string[]): boolean => {
    const here = deps.threadOfMessage(messageId);
    for (const id of here ? [here] : c.managed.filter((m) => m.machine && isLiveEntry(m)).map((m) => m.thread_id)) {
      const message = deps.thread(id)?.messages.find((m) => m.id === messageId);
      if (message) return (message.author.kind === "agent" && asker.includes(message.author.session ?? "")) || asker.includes((deps.threadAgent ?? deps.threadOwner)(id)?.session ?? "");
    }
    throw new InboxError("question_not_found", `${messageId} is not in a thread this coordinator looks after, as far as its computer has read. Its threads' open questions: plannotator inbox coordinator list.`);
  };

  /** A command on one of this computer's coordinators. `outside`: for someone else, so it leaves no mark on it. */
  const perform = async (ask: Ask, c: InboxCoordinator, outside: boolean, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    if (!outside) deps.acted?.(c.id);
    if ((isCoordinatorRunVerb(ask.verb) && !deps.run) || (isCoordinatorRemindVerb(ask.verb) && !deps.remind) || (isCoordinatorAnswerVerb(ask.verb) && !deps.answers)) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
    if (ask.verb === "coordinators") {
      await freshen(c);
      const t = now();
      const { overview: one, threads } = overview(c, deps.list(), ask.state, t);
      const settings = settingsNow(c);
      const full = inFull(c, one, { project: deps.thread(c.thread_id)?.project.name ?? null, session: deps.threadOwner(c.thread_id)?.session ?? null, switching: isLiveCoordinator(c) ? (deps.switching?.(c) ?? null) : null, settings, threads });
      return { text: inFullText(full, settingsText(settings, deps.projects), t), json: full };
    }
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
      return inbox(ask as CoordinatorInboxAsk, c, outside);
    }
    if (ask.verb === "follow" || ask.verb === "unfollow") {
      if (!follow) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
      const said = follow(ask, c);
      deps.followed?.(c.id);
      return said;
    }
    const about = aboutOne(ask);
    if (CLOUD_LOOKS.has(ask.verb)) await deps.cloudLook?.(ask.thread ? [ask.thread] : c.managed.flatMap((m) => (!m.machine && isLiveEntry(m) ? [m.thread_id] : [])), about ? [about] : []);
    if (LINKED_READS.has(ask.verb)) await freshen(c, ask);
    const result = isCoordinatorRunVerb(ask.verb)
      ? await deps.run!({ ...ask, verb: ask.verb }, c, ask.session)
      : isCoordinatorRemindVerb(ask.verb)
        ? await deps.remind!({ ...ask, verb: ask.verb }, c, signal)
        : isCoordinatorAnswerVerb(ask.verb)
          ? await deps.answers!({ ...ask, verb: ask.verb }, c)
          : ask.verb === "open"
            ? await open(ask, c)
            : ask.verb === "usage"
              ? await usageNow()
              : await answer(ask, c, outside);
    if (deps.items && !outside) actedOnItems(deps.items, c, ask, now());
    return result;
  };

  const route = async (req: Request, url: URL, fromDeviceDoor: boolean): Promise<Response | null> => {
    if (url.pathname !== INBOX_COORDINATOR_AGENT_ROUTE) return null;
    const notFound = () => Response.json({ error: "Not found", code: "not_found" }, { status: 404 });
    if (!deps.on() || fromDeviceDoor) return notFound();
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return Response.json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, { status: 403 });
    }
    if (req.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
    try {
      return Response.json(await run(coordinatorAskOf(await deps.readBody(req)), false, req.signal));
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      return Response.json({ code: error.code, error: error.message, ...error.details }, { status: STATUS[error.code] ?? 422 });
    }
  };
  return Object.assign(route, {
    /** `op: "command"` of the linked door: someone on a linked computer reads one of this computer's coordinators, or acts on it (`by`, with that computer's name). */
    fromLinked: async (raw: unknown, by: { session: string; name: string; host: string | null; continues: string[] } | null): Promise<Record<string, unknown>> => {
      const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      const ask = coordinatorAskOf({ ...body, by: by ?? undefined });
      // How busy this computer is holds with the switch off too; it has no coordinators then.
      if (!deps.on() && ask.verb !== "machines") return ask.verb === "coordinators" && ask.of === undefined ? { text: "", json: { coordinators: [] } } : Promise.reject(new InboxError("coordinator_not_found", "Coordinators are turned off there."));
      if (ask.of === undefined && !OPEN.has(ask.verb)) throw new InboxError("validation_error", "of: the coordinator's id.", { field: "of" });
      if (by) ask.asker = [...new Set([by.session, ...by.continues])];
      return run(ask, true);
    },
  });
}

/** The person's settings in the words of their page; a project not on this computer reads as its id. */
function settingsText(s: InboxCoordinatorSettings & { starts_with_now: string | null }, projects: CoordinatorAgentDeps["projects"]): string {
  const startsWith = s.starts_with_now;
  return `Their settings: ${startsWith ? `start new threads with ${inboxHostName(startsWith)} · ` : ""}look after ${looksWords(s, projects)}`;
}
function looksWords(s: InboxCoordinatorSettings, projects: CoordinatorAgentDeps["projects"]): string {
  const known = s.looks_after === "all" ? [] : projects();
  return s.looks_after === "all" ? "every project" : [...s.looks_after.map((id) => known.find((p) => p.id === id)?.name ?? id), ...coordinatorLinked(s).map(linkedProjectName)].join(", ");
}

const passedUpOf = (one: CoordinatorThreadIn): PassedUpNow[] => (one.entry.passed_up ?? []).map((p) => passedUpNow(p, one.thread));

function passedUpCount(items: readonly PassedUpNow[]): string | null {
  if (items.length === 0) return null;
  const waiting = items.filter((p) => p.state === "waiting").length;
  const answered = items.filter((p) => p.state === "answered").length;
  return `passed up: ${waiting} waiting, ${answered} answered`;
}

function personText(p: ReturnType<typeof personOf> & { passed_up: readonly PassedUpNow[] }): string {
  const head = `${p.id} · ${p.name} · ${p.never_opened ? "never opened" : `seen up to ${p.seen_up_to ?? "not known"}`} · ${p.unseen} new to them${p.line ? ` · line: ${p.line.text}` : ""}`;
  const told = p.last_told ? `  last told (${p.last_told.where}, ${p.last_told.at}): ${p.last_told.words}` : "  never told";
  const questions = [...p.questions, ...p.past_questions].map((q) => `  question ${q.id} ${q.state}${"answered_by" in q && q.answered_by === "coordinator" ? " by you" : ""}${q.age ? ` ${q.age}` : ""}: ${q.prompt}`);
  return [head, told, ...questions, ...p.passed_up.map((x) => `  ${passedUpLine(x)}`), ...p.would_wonder.map((w) => `  would wonder: ${w}`)].join("\n");
}

/** "in Rex", "in Herdr on Mac mini", or that it is not known. */
const runsWords = (a: { runs_in: string | null; machine: string | null }) => `${a.runs_in ? `in ${a.runs_in}` : "where it runs not known"}${a.machine ? ` on ${a.machine}` : ""}`;

const cloudText = (cloud: ReturnType<typeof showOf>["cloud"], now = Date.now()): string[] =>
  cloud ? [...cloudFactsLines(cloud, now), ...(cloud.trouble ? [`last trouble: ${shellQuoted(cloud.trouble.words)} (${ageWords(now - Date.parse(cloud.trouble.at))} ago)`] : [])] : [];

/** A thread's state in `list` and `show`: "waiting (corrected by you: why)" while a correction of the coordinator's places it. */
const stateWords = (t: { state: string; corrected?: { as: string; why: string | null } }): string => (t.corrected && t.state === "working" ? correctedWords({ as: t.corrected.as as CoordinatorCorrectionAs, why: t.corrected.why ?? undefined }) : t.state);

function showText(s: ReturnType<typeof showOf> & { checklists?: CoordinatorChecklist[]; steps_unavailable?: boolean; agent: { name: string | null }; others: readonly string[]; passed_up: readonly PassedUpNow[] }): string {
  return [
    `${s.id} · ${s.name} · ${stateWords(s)}${s.quiet ? " [quiet]" : ""} · ${s.how}`,
    `agent: ${s.agent.name ? `${shellQuoted(s.agent.name)}, ` : ""}${s.agent.host ?? "not known"}, ${runsWords(s.agent)}, session ${s.agent.session ?? "not known"}, ${s.agent.doing ?? "not known"}${s.agent.blocked_on ? ` on ${s.agent.blocked_on}` : ""}`,
    ...cloudText(s.cloud),
    s.others.length ? `also in it: ${s.others.map(shellQuoted).join(", ")} (tell --to)` : null,
    s.project ? `project: ${s.project}` : null,
    s.checklists?.length ? checklistText(s.checklists) : s.steps ? `steps ${s.steps.done}/${s.steps.total}: ${s.steps.list.map((x) => `[${x.state}] ${x.text}`).join("; ")}` : s.steps_unavailable ? "steps: unavailable" : "steps: none",
    ...s.prs.map((p) => `pr ${p.ref} ${p.state}${p.checks ? `, checks ${p.checks}` : ""}${p.review ? `, review ${p.review}` : ""}${p.merged_at ? `, merged ${p.merged_at}` : ""}, release: none known`),
    ...s.questions.map((q) => `question ${q.id} ${q.state}${q.age ? ` ${q.age}` : ""}: ${q.prompt} (since asked: ${q.since_asked.steps_done} steps done, ${q.since_asked.messages} messages${q.since_asked.prs.length ? `, ${q.since_asked.prs.join(", ")}` : ""})${q.choices.length ? `\n  choices: ${q.choices.map((choice) => `"${choice}"`).join(", ")}${q.recommended ? `; its agent recommends "${q.recommended}"` : ""}` : ""}`),
    ...s.passed_up.map(passedUpLine),
    s.last_activity ? `last: ${s.last_activity.by} ${s.last_activity.at}: ${s.last_activity.words}` : null,
    `line: ${s.line ? `${s.line.text} (set ${s.line.set})` : "none"}`,
  ]
    .filter(Boolean)
    .join("\n");
}
