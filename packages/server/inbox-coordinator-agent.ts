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
 *   the person in such a thread (`404 question_not_found`, `409 question_not_open`);
 * - rate caps (`COORDINATOR_AGENT_RATES`): `429 rate_limited`, whose words say when it works again.
 * Every text is cleaned and capped as the record's store does (packages/shared/inbox/coordinator-fields.ts).
 *
 * Verbs: `list` (`state`), `show` (`thread`, `any`), `person` (`thread`), `agent` (`thread`), `status` (`thread`,
 * `line`), `summary` (`text` or `clear`), `flag` (`question`, `why`), `unflag` (`question`), `point` (`thread`), `pass`
 * (`pass`: "start" or "done"; done only while one runs, `409 pass_not_running`), the run verbs
 * (inbox-coordinator-run.ts), and `pass-up` (`item`, `why`), `take-back` (`item`), `answer` (`question`, `pick` or
 * `words`, `why`) and `plan` (`message`, `outcome`, `comments`) (inbox-coordinator-answer.ts). Each answers `{ text, … }`: `text` is the plain lines the command prints; the rest is its
 * `--json` value under `json`.
 */
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { isInboxActionReport, isInboxNote, isInboxSessionId, isT3ThreadId, type InboxAgent, type InboxListRow, type InboxSteps, type InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { ASK_KEY_ERROR, ASK_USAGE, isAskKey, isAskState } from "@plannotator/shared/inbox/coordinator-asks";
import { isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, COORDINATOR_CAPS, COORDINATOR_PASS_STALE_MS, passOf, passRunning } from "@plannotator/shared/inbox/coordinator-fields";
import { agentOf, ageWords, chatPersonOf, COORDINATOR_STATES, listLineOf, personOf, questionId, showOf, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import type { InboxCoordinatorStore } from "./inbox-coordinators";
import { COORDINATOR_RUN_VERBS, isCoordinatorRunVerb, type CoordinatorRunAsk } from "./inbox-coordinator-run";
import { COORDINATOR_REMIND_VERBS, isCoordinatorRemindVerb, type CoordinatorRemindAsk } from "./inbox-coordinator-remind";
import { COORDINATOR_ANSWER_VERBS, isCoordinatorAnswerVerb, type CoordinatorAnswerAsk } from "./inbox-coordinator-answer";
import { passedUpLine, passedUpNow, type PassedUpNow } from "@plannotator/shared/inbox/coordinator-pass-up";

export const INBOX_COORDINATOR_AGENT_ROUTE = "/api/inbox/coordinator";

export const COORDINATOR_VERBS = ["list", "show", "person", "agent", "ask", "asks", "status", "summary", "flag", "unflag", "point", "pass", ...COORDINATOR_RUN_VERBS, ...COORDINATOR_REMIND_VERBS, ...COORDINATOR_ANSWER_VERBS] as const;
export type CoordinatorVerb = (typeof COORDINATOR_VERBS)[number];

/**
 * Per minute: reads of all kinds per coordinator; status lines per thread; summaries, flags, points and pass marks per
 * coordinator; starts (with sends), adopts, releases, dones, stops and restarts per coordinator (a tell has its own one per thread a
 * minute).
 */
export const COORDINATOR_AGENT_RATES = { read: 60, ask: 60, status: 6, summary: 6, flag: 10, point: 10, pass: 6, start: 6, adopt: 10, release: 10, done: 10, stop: 10, restart: 6, remind: 10, forget: 10 } as const;
const WINDOW_MS = 60_000;

export interface CoordinatorAgentDeps {
  /** The experimental switch, read on every request. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** The session that owns a thread now (`store.threadOwner`). */
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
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
  /**
   * The thread's agent is stopped now: its newest launch's run line, a session the person started there too (whose
   * thread `stop` and `restart` refuse, `person_took_over`). Absent: never read as stopped.
   */
  stopped?: (threadId: string) => boolean;
  /** Its agent failed now (the same run line). Absent: never. */
  failed?: (threadId: string) => boolean;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The verbs that run threads (inbox-coordinator-run.ts `createCoordinatorRun`). Absent: they are refused. */
  run?: (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => Promise<{ text: string; json: Record<string, unknown> }>;
  /** `remind`, `reminders`, `forget`, `wait` (inbox-coordinator-remind.ts `createCoordinatorRemind`). Absent: they are refused. */
  remind?: (ask: CoordinatorRemindAsk, c: InboxCoordinator, signal?: AbortSignal) => Promise<{ text: string; json: unknown }>;
  /** `pass-up`, `take-back`, `answer`, `plan` (inbox-coordinator-answer.ts `createCoordinatorAnswer`). Absent: they are refused. */
  answers?: (ask: CoordinatorAnswerAsk, c: InboxCoordinator) => Promise<{ text: string; json: Record<string, unknown> }>;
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
  question_not_open: 409,
  flag_decided: 409,
  flag_not_found: 404,
  flags_full: 409,
  coordinator_ended: 409,
  rate_limited: 429,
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
  pass_not_running: 409,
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
  reminders_full: 409,
  reminder_not_found: 404,
  wait_replaced: 409,
  wait_interrupted: 503,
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

const FIELDS = ["verb", "thread", "key", "from", "line", "text", "clear", "question", "why", "state", "any", "by", "agent", "model", "effort", "project", "folder", "name", "body", "to", "pass", "in", "at", "on", "quiet", "note", "reminder", "all", "timeout", "item", "pick", "words", "message", "outcome", "comments"];
const THREAD_RE = /^[A-Za-z0-9_]{1,80}$/;
const QUESTION_RE = /^([A-Za-z0-9_]{1,80})\/([A-Za-z0-9_-]{1,80})$/;
/** `pass-up`, `take-back`: a message's id, or a question's (`<message id>/<key>`). */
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
  state?: string;
  any?: boolean;
  agent?: string;
  model?: string;
  effort?: string;
  project?: string;
  folder?: string;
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
  /** `pass-up`, `take-back`, `answer`, `plan` (inbox-coordinator-answer.ts). */
  item?: string;
  pick?: string[];
  words?: string;
  message?: string;
  outcome?: "start" | "send_back";
  comments?: string;
  session: string;
}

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
  for (const field of ["thread", "key", "from", "line", "text", "question", "why", "state", "agent", "model", "effort", "project", "folder", "name", "body", "to", "in", "at", "on", "quiet", "note", "reminder", "timeout", "item", "words", "message", "comments"] as const) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") throw bad(field, "a string.");
    ask[field] = value;
  }
  for (const field of ["clear", "any", "all"] as const) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") throw bad(field, "true or false.");
    ask[field] = body[field] as boolean;
  }
  if (ask.thread !== undefined && !THREAD_RE.test(ask.thread)) throw bad("thread", "a thread's id (msg_…).");
  if (body.outcome !== undefined && body.outcome !== "start" && body.outcome !== "send_back") throw bad("outcome", '"start" or "send_back".');
  if (body.outcome !== undefined) ask.outcome = body.outcome as "start" | "send_back";
  if (body.pick !== undefined) {
    if (!Array.isArray(body.pick) || body.pick.length === 0 || !body.pick.every((p) => typeof p === "string" && p.trim() !== "")) throw bad("pick", "one or more choices' labels.");
    ask.pick = body.pick as string[];
  }
  if (ask.item !== undefined && !ITEM_RE.test(ask.item)) throw bad("item", "a message's id (msg_…), or a question's (<message id>/<key>).");
  if (ask.message !== undefined && !THREAD_RE.test(ask.message)) throw bad("message", "a message's id (msg_…).");
  if (ask.verb === "answer" && ask.question !== undefined && !QUESTION_RE.test(ask.question)) throw bad("question", "a question's id, <message id>/<key> (show lists them).");
  // `send`: a session's shape (a T3 Code thread's included, at most its 4096 characters), never echoed back when it is not.
  if (ask.to !== undefined) ask.to = ask.to.trim();
  if (ask.to !== undefined && !isInboxSessionId(ask.to) && !isT3ThreadId(ask.to)) throw bad("to", "a running agent's session (plannotator inbox coordinator agents).");
  if (ask.verb === "ask") {
    if (!isAskKey(ask.key)) throw bad("key", ASK_KEY_ERROR);
    if (!isAskState(ask.state)) throw bad("state", ASK_USAGE);
  } else if (ask.state !== undefined && !(COORDINATOR_STATES as readonly string[]).includes(ask.state)) throw bad("state", `one of ${COORDINATOR_STATES.join(", ")}.`);
  const needs: Partial<Record<CoordinatorVerb, (keyof Ask)[]>> = { show: ["thread"], agent: ["thread"], status: ["thread", "line"], flag: ["question", "why"], unflag: ["question"], point: ["thread"], pass: ["pass"], start: ["name", "body"], send: ["to", "name", "body"], tell: ["thread", "text"], adopt: ["thread"], release: ["thread"], done: ["thread"], stop: ["thread"], restart: ["thread"], "pass-up": ["item"], "take-back": ["item"], answer: ["question"], plan: ["message", "outcome"] };
  for (const field of needs[ask.verb] ?? []) if (ask[field] === undefined) throw bad(field, `coordinator ${ask.verb} needs it.`);
  if (ask.verb === "summary" && (ask.text === undefined) === !ask.clear) throw bad("text", "the summary's lines, or clear.");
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
export function coordinatorThreadIn(
  deps: Pick<CoordinatorAgentDeps, "threadOwner" | "thread" | "steps" | "stopped" | "failed">,
  entry: InboxCoordinatorThread,
  list: ReturnType<CoordinatorAgentDeps["list"]>,
  managed: readonly string[],
): CoordinatorThreadIn {
  const row = list.rows.find((r) => r.thread_id === entry.thread_id) ?? null;
  const owner = deps.threadOwner(entry.thread_id);
  const agent = owner ? (list.agents.find((a) => a.session === owner.session || a.continues?.includes(owner.session)) ?? null) : null;
  // The thread its agent moved in last, among those this coordinator holds: where its turn or prompt is.
  const at = (id: string) => Date.parse(list.rows.find((r) => r.thread_id === id)?.last_agent_at ?? "") || 0;
  const agentHere = !!owner && !managed.some((id) => id !== entry.thread_id && deps.threadOwner(id)?.session === owner.session && at(id) > at(entry.thread_id));
  return { entry, thread: deps.thread(entry.thread_id), row, owner, agent, agentHere, steps: deps.steps(entry.thread_id), stopped: deps.stopped?.(entry.thread_id) === true, failed: deps.failed?.(entry.thread_id) === true };
}

const liveEntry = (c: InboxCoordinator, threadId: string): InboxCoordinatorThread | null => c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m)) ?? null;

export function createCoordinatorAgentRoute(deps: CoordinatorAgentDeps) {
  const now = deps.now ?? Date.now;
  const hits = new Map<string, number[]>();
  /** One more under `key`, at most `max` a minute: else refused, with when it works again. */
  const take = (key: string, max: number) => {
    const t = now();
    const recent = (hits.get(key) ?? []).filter((at) => t - at < WINDOW_MS);
    if (recent.length >= max) {
      const wait = Math.ceil((recent[0]! + WINDOW_MS - t) / 1000);
      throw new InboxError("rate_limited", `Too many in a minute. It works again in ${wait} s.`, { retry_after_s: wait });
    }
    recent.push(t);
    hits.set(key, recent);
  };

  const inOf = (entry: InboxCoordinatorThread, list: ReturnType<CoordinatorAgentDeps["list"]>, managed: readonly string[]) => coordinatorThreadIn(deps, entry, list, managed);

  const answer = (ask: Ask, c: InboxCoordinator): Record<string, unknown> => {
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
      const row = (item: InboxCoordinatorAsk) => [item.key, item.state, item.message_id, item.name].join("  ");
      if (ask.verb === "asks") {
        take(`read:${c.id}`, COORDINATOR_AGENT_RATES.read);
        const asks = c.asks ?? [];
        return { text: asks.map(row).join("\n") || "No asks yet.", json: { asks } };
      }
      take(`ask:${c.id}`, COORDINATOR_AGENT_RATES.ask);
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
      if (!isAskState(ask.state)) throw bad("state", ASK_USAGE);
      const item = deps.coordinators.setAsk(c.id, { key: ask.key!, state: ask.state, message_id: messageId, name });
      return { text: row(item), json: item };
    }
    if (ask.verb === "list") {
      take(`read:${c.id}`, COORDINATOR_AGENT_RATES.read);
      const list = deps.list();
      const lines = live
        .map((entry) => {
          const one = inOf(entry, list, ids);
          return { ...listLineOf(one, t), passed_up: passedUpOf(one) };
        })
        .filter((line) => !ask.state || line.state === ask.state);
      const json = { open: live.length, person_last_here: chatPersonOf(chat).last_here, threads: lines };
      const text = lines.length
        ? lines.map((l) => [l.id, l.state, l.name, l.agent, l.steps && `steps ${l.steps}`, l.pr, l.question && `asks: ${l.question} (${l.question_age})`, l.line && `line: ${l.line}`, passedUpCount(l.passed_up)].filter(Boolean).join(" · ")).join("\n")
        : ask.state ? `No thread you coordinate is ${ask.state}.` : "You coordinate no open threads.";
      return { text, json };
    }
    if (ask.verb === "show" || ask.verb === "agent" || ask.verb === "person") {
      take(`read:${c.id}`, COORDINATOR_AGENT_RATES.read);
      const list = deps.list();
      if (ask.verb === "person" && !ask.thread) {
        const threads = live.map((entry) => {
          const one = inOf(entry, list, ids);
          return { ...personOf(one, chat, t), passed_up: passedUpOf(one) };
        });
        // The summary lines the person cleared, newest first: the window draws none of them, nor the same words written again.
        const cleared = [...(c.cleared ?? [])].reverse();
        const json = { ...chatPersonOf(chat), cleared, threads };
        const head = `In your chat: last here ${json.last_here ? `${ageWords(t - Date.parse(json.last_here))} ago` : "never"}.`;
        const clears = cleared.map((x) => `  summary line they cleared (${x.at}): ${x.text}`);
        return { text: [head, ...clears, ...threads.map(personText)].join("\n"), json };
      }
      let entry = liveEntry(c, ask.thread!);
      if (!entry) {
        // `show --any`: another thread on this computer, read only.
        if (ask.verb !== "show" || !ask.any) managedEntry(ask.thread!);
        if (!deps.thread(ask.thread!)) throw new InboxError("thread_not_found", `${ask.thread} is not a thread on this computer.`);
        entry = { thread_id: ask.thread!, how: "adopted", from_message_id: null, added_at: new Date(t).toISOString() };
      }
      const one = inOf(entry, list, ids);
      if (ask.verb === "agent") {
        const json = agentOf(one);
        return { text: `${json.thread} · ${json.host ?? "agent not known"} · session ${json.session ?? "not known"} · ${json.doing ?? "not known"}${json.blocked_on ? ` on ${json.blocked_on}` : ""}`, json };
      }
      if (ask.verb === "person") {
        const json = { ...personOf(one, chat, t), passed_up: passedUpOf(one) };
        return { text: personText(json), json };
      }
      const json = { ...showOf(one, t), passed_up: passedUpOf(one), ...(liveEntry(c, entry.thread_id) ? {} : { yours: false }) };
      return { text: showText(json), json };
    }
    if (ask.verb === "status") {
      managedEntry(ask.thread!);
      take(`status:${c.id}:${ask.thread}`, COORDINATOR_AGENT_RATES.status);
      const was = liveEntry(c, ask.thread!)!.status_line?.text ?? null;
      const line = cleanLine(ask.line, COORDINATOR_CAPS.status_line);
      deps.coordinators.setStatusLine(c.id, ask.thread!, line);
      if (line) deps.coordinators.log(c.id, { kind: "status", thread_id: ask.thread!, text: line });
      return { text: line ? `Status line set: ${line}` : "Status line cleared.", json: { thread: ask.thread, line, was } };
    }
    if (ask.verb === "summary") {
      take(`summary:${c.id}`, COORDINATOR_AGENT_RATES.summary);
      const text = ask.clear ? null : cleanLines(ask.text, COORDINATOR_CAPS.summary, COORDINATOR_CAPS.summary_lines);
      const saved = deps.coordinators.setSummary(c.id, text);
      if (saved.summary) deps.coordinators.log(c.id, { kind: "summary", thread_id: null, text: `Summary: ${saved.summary.text.split("\n").length} lines` });
      const lines = saved.summary ? saved.summary.text.split("\n").length : 0;
      return { text: lines ? `Summary set: ${lines} line${lines === 1 ? "" : "s"}.` : "Summary cleared.", json: { lines, at: saved.summary?.at ?? null } };
    }
    if (ask.verb === "pass") {
      // The window says "checking N threads" while it runs, then "up to date" with its age (coordinator-fields.ts).
      take(`pass:${c.id}`, COORDINATOR_AGENT_RATES.pass);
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
    if (ask.verb === "point") {
      managedEntry(ask.thread!);
      take(`point:${c.id}`, COORDINATOR_AGENT_RATES.point);
      const pointed = deps.coordinators.point(c.id, ask.thread!);
      return { text: `Pointed the person at ${ask.thread}.`, json: { thread: ask.thread, pointed: true, at: pointed?.pointed?.at ?? null } };
    }
    // flag, unflag: a question waiting on the person, in a thread on its own live list.
    const match = QUESTION_RE.exec(ask.question!);
    if (!match) throw bad("question", "a question's id, <message id>/<key> (show lists them).");
    const threadId = deps.threadOfMessage(match[1]!);
    if (!threadId || !liveEntry(c, threadId)) {
      if (threadId) managedEntry(threadId);
      throw new InboxError("question_not_found", `No question ${ask.question} in a thread you coordinate.`);
    }
    const entry = liveEntry(c, threadId)!;
    const flag = entry.flagged?.find((f) => f.question_id === ask.question) ?? null;
    if (ask.verb === "unflag") {
      if (!flag) throw new InboxError("flag_not_found", `You have not flagged ${ask.question}.`);
      if (flag.decision) throw new InboxError("flag_decided", `The person already answered that flag (${flag.decision === "kept" ? "It still matters" : "dismissed"}).`);
      deps.coordinators.unflag(c.id, threadId, ask.question!);
      return { text: `Unflagged ${ask.question}.`, json: { question: ask.question, flagged: false } };
    }
    const question = deps.thread(threadId)?.messages.find((m) => m.id === match[1])?.questions?.find((q) => questionId(q) === ask.question) ?? null;
    if (!question) throw new InboxError("question_not_found", `No question ${ask.question} in a thread you coordinate.`);
    if (question.state !== "open" && question.state !== "picked") throw new InboxError("question_not_open", `${ask.question} is not waiting on the person (${question.state}).`);
    if (flag?.decision) throw new InboxError("flag_decided", `The person already answered your flag on it (${flag.decision === "kept" ? "It still matters" : "dismissed"}).`);
    const why = cleanLine(ask.why, COORDINATOR_CAPS.why);
    if (!why) throw bad("why", "one sentence: why it may no longer matter.");
    take(`flag:${c.id}`, COORDINATOR_AGENT_RATES.flag);
    const saved = deps.coordinators.flag(c.id, threadId, { question_id: ask.question!, why, question: question.prompt });
    deps.coordinators.log(c.id, { kind: "flagged", thread_id: threadId, text: why });
    return { text: `Flagged ${ask.question}: ${why}`, json: { question: ask.question, flagged: true, why: saved?.why ?? why } };
  };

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
      if (ask.verb === "start" || ask.verb === "adopt" || ask.verb === "release" || ask.verb === "done" || ask.verb === "stop" || ask.verb === "restart" || ask.verb === "remind" || ask.verb === "forget") take(`${ask.verb}:${c.id}`, COORDINATOR_AGENT_RATES[ask.verb]);
      // A send opens a thread as a start does: the same starts a minute.
      if (ask.verb === "send") take(`start:${c.id}`, COORDINATOR_AGENT_RATES.start);
      if (ask.verb === "reminders" || ask.verb === "agents") take(`read:${c.id}`, COORDINATOR_AGENT_RATES.read);
      const result = isCoordinatorRunVerb(ask.verb)
        ? await deps.run!({ ...ask, verb: ask.verb }, c, ask.session)
        : isCoordinatorRemindVerb(ask.verb)
          ? await deps.remind!({ ...ask, verb: ask.verb }, c, req.signal)
          : isCoordinatorAnswerVerb(ask.verb)
            ? await deps.answers!({ ...ask, verb: ask.verb }, c)
            : answer(ask, c);
      return Response.json(result);
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      return Response.json({ code: error.code, error: error.message, ...error.details }, { status: STATUS[error.code] ?? 422 });
    }
  };
}

/** A held thread's passed-up items, each with what became of it since (read from the thread, never stored). */
const passedUpOf = (one: CoordinatorThreadIn): PassedUpNow[] => (one.entry.passed_up ?? []).map((p) => passedUpNow(p, one.thread));

/** `list`'s part for them: how many still wait on the person, and how many were answered. */
function passedUpCount(items: readonly PassedUpNow[]): string | null {
  if (items.length === 0) return null;
  const waiting = items.filter((p) => p.state === "waiting").length;
  const answered = items.filter((p) => p.answered).length;
  return `passed up: ${waiting} waiting, ${answered} answered`;
}

function personText(p: ReturnType<typeof personOf> & { passed_up: readonly PassedUpNow[] }): string {
  const head = `${p.id} · ${p.name} · ${p.never_opened ? "never opened" : `seen up to ${p.seen_up_to ?? "not known"}`} · ${p.unseen} new to them${p.line_now ? ` · line: ${p.line_now}` : ""}`;
  const told = p.last_told ? `  last told (${p.last_told.where}, ${p.last_told.at}): ${p.last_told.words}` : "  never told";
  const questions = p.questions.map((q) => `  question ${q.id} ${q.state}${"answered_by" in q && q.answered_by === "coordinator" ? " by you" : ""}${q.age ? ` ${q.age}` : ""}${q.flagged ? " flagged" : ""}: ${q.prompt}`);
  return [head, told, ...questions, ...p.passed_up.map((x) => `  ${passedUpLine(x)}`), ...p.would_wonder.map((w) => `  would wonder: ${w}`)].join("\n");
}

function showText(s: ReturnType<typeof showOf> & { passed_up: readonly PassedUpNow[] }): string {
  return [
    `${s.id} · ${s.name} · ${s.state} · ${s.how}`,
    `agent: ${s.agent.host ?? "not known"}, session ${s.agent.session ?? "not known"}, ${s.agent.doing ?? "not known"}${s.agent.blocked_on ? ` on ${s.agent.blocked_on}` : ""}`,
    s.runs.project ? `project: ${s.runs.project}` : null,
    s.steps ? `steps ${s.steps.done}/${s.steps.total}: ${s.steps.list.map((x) => `[${x.state}] ${x.text}`).join("; ")}` : "steps: none",
    ...s.prs.map((p) => `pr ${p.ref} ${p.state}${p.checks ? `, checks ${p.checks}` : ""}${p.review ? `, review ${p.review}` : ""}${p.merged_at ? `, merged ${p.merged_at}` : ""}, release: none known`),
    ...s.questions.map((q) => `question ${q.id} ${q.state}${q.age ? ` ${q.age}` : ""}${q.flagged ? " flagged" : ""}: ${q.prompt} (since asked: ${q.since_asked.steps_done} steps done, ${q.since_asked.messages} messages${q.since_asked.prs.length ? `, ${q.since_asked.prs.join(", ")}` : ""})`),
    ...s.passed_up.map(passedUpLine),
    s.last_activity ? `last: ${s.last_activity.by} ${s.last_activity.at}: ${s.last_activity.words}` : null,
    `line: ${s.line ? `${s.line.text} (set ${s.line.set})` : "none"}`,
  ]
    .filter(Boolean)
    .join("\n");
}
