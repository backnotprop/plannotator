/**
 * A coordinator's agents on a linked computer (the person, asked 2026-12-15 "May a coordinator start agents on your
 * other linked computers without you pressing anything?", answered "Yes, as on its own computer"). Behind the switch
 * `coordinator` on the coordinator's computer; docs/agent-guides/inbox-coordinator.md, "Agents on a linked computer".
 * Bun only (the Inbox).
 *
 * The thread lives on the computer its agent runs on, as New message's does there. One door route carries all of it,
 * `POST coordinator-linked` (a linked machine's token only; sent by the Inbox itself, never the window's forward, so an
 * agent's bare call through the forward starts nothing there, as before):
 *
 * - `op: "projects"`: that computer's projects and the agents it can start.
 * - `op: "computers"`: for the person's window here, on a coordinator that lives there: its computer's projects and those of
 *   the computers linked to it (`createLinkedComputers`), what its "Looks after" ticks.
 * - `op: "run"`: one command (`start`, `tell`, `steps`, `stop`, `restart`, `close`, `answer`, `plan`), run by that Inbox's own
 *   coordinator code (`createCoordinatorRun`, `createCoordinatorAnswer`) on its own threads: its trust, its sign-ins, its
 *   launch switch, its words. `pass-up` writes only the coordinator's record, so it stays with it, as
 *   does `take-back` of one. `take-back` of a message it sent (`message`) is done there; with `thread` it only lists
 *   those its agent has not had.
 * - `op: "command"`: someone there reads a coordinator that lives here (`--of`, inbox-coordinator-named.ts), answered by
 *   this Inbox's own commands' route. Reading needs no pass and reaches any of this computer's coordinators. An agent
 *   there that acts on one (`acts`, with `by`) carries a pass, as `run` does.
 * - `op: "read"`: what the coordinator's commands and its watch read of the threads it started there, and of those it
 *   follows (`follow`): read only, as the person's own window on that computer reads them. Asked with `ends`, also the
 *   subagents that ended in them since the last one it has (inbox-subagent-ends.ts).
 *
 * Every op but `projects`, `start` and that reading reaches only threads this very coordinator started there: the root's record says
 * which machine (`launch.from`) and which coordinator (`coordinator_note`). Asked now or not at all: a start held for a
 * sleeping computer would begin hours later with nobody looking. So each command carries a pass (`op: "pass"`, asked
 * for just before it): good once, and only for as long as the asker waits, by this computer's clock alone (the two may
 * differ). One that comes later is refused, one that comes twice is done once, and the asker takes back the pass of a
 * command still on its way when it gives up or the person ends the coordinator (`op: "cancel"`).
 *
 * While starting agents is off here, no command starts one: no `start` or `restart`, and no words (`tell`, `answer`,
 * `plan`) for a stopped agent this Inbox launched, which they would start again. One that is running gets them, and for
 * one it never launched they are saved as ever. The same holds for a coordinator of this computer: the commands
 * themselves check it (`launchOn`, `mayWake`).
 *
 * A start whose answer was lost is not: the thread's root says who started it, so the coordinator's computer asks for
 * those it does not have (`read` with `started`) and takes them on.
 */
import { createHash, randomUUID } from "node:crypto";
import type { CoordinatorChecklist, CoordinatorSteps } from "./inbox-coordinator-steps";
import type { InboxAgent, InboxLaunchFrom, InboxListRow, InboxMessage, InboxRun, InboxSteps, InboxThread } from "@plannotator/core/inbox-types";
import type { CoordinatorComputersWire, CoordinatorWorkerOffers, InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_DEFAULT_SETTINGS, isFieldRefusal, settingsPatchOf } from "@plannotator/shared/inbox/coordinator-fields";
import { questionParts } from "@plannotator/shared/inbox/coordinator-pass-up";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxCoordinatorStore } from "./inbox-coordinators";
import { answeredLine, type CoordinatorAnswerAsk } from "./inbox-coordinator-answer";
import type { CoordinatorRunAsk } from "./inbox-coordinator-run";
import type { CoordinatorUnread } from "./inbox-coordinator-unread";
import { SUBAGENT_ENDS_PER_THREAD, subagentEndOf, type SubagentEnds, type SubagentEndsCursor } from "./inbox-subagent-ends";
import type { InboxSubagentEnd } from "./inbox-subagents";

export const COORDINATOR_LINKED_ROUTE = "coordinator-linked";

/** The commands that act on a thread where its agent runs. */
export const LINKED_VERBS = ["steps", "start", "tell", "stop", "restart", "close", "answer", "plan", "take-back", "hand"] as const;
export type LinkedVerb = (typeof LINKED_VERBS)[number];
/** How long the asker waits for one answer (inbox-machines.ts `askCoordinatorLinked`), and so how long a pass is good. */
export const COORDINATOR_LINKED_WAIT_MS = 25_000;
const RUN_FIELDS = ["agent", "model", "effort", "project", "folder", "name", "body", "text", "to", "thread", "in", "from", "inbox", "idempotency_key"] as const;

/** The coordinator as the computer it starts agents on knows it. */
export interface LinkedCoordinator {
  id: string;
  name: string | null;
  host: string | null;
}

/** What that computer says of one thread: everything `CoordinatorThreadIn` holds but the coordinator's own entry, and its run line. */
export interface LinkedThreadReading {
  thread: InboxThread | null;
  row: InboxListRow | null;
  owner: { host: string | null; session: string } | null;
  agent: InboxAgent | null;
  steps: InboxSteps | null;
  checklists?: CoordinatorChecklist[];
  stopped: boolean;
  failed: boolean;
  run: InboxRun | null;
  own_stop: boolean;
  taken_over: boolean;
  old_plugin?: boolean;
}

/** What a thread deleted on that computer reads as, the same as one deleted on this one: no thread, no agent. */
const GONE = "gone";
const GONE_READING: LinkedThreadReading = { thread: null, row: null, owner: null, agent: null, steps: null, stopped: false, failed: false, run: null, own_stop: false, taken_over: false };

const COORDINATOR_ID = /^coo_[0-9A-HJKMNP-TV-Z]{26}$/;
const THREAD_ID = /^[A-Za-z0-9_]{1,80}$/;
const READ_MAX = 200;
/** One answer carries at most about this much new reading; the rest is asked for again (`more`). */
const READ_BYTES = 4 * 1024 * 1024;
/** A longer thread than fits comes with its newest messages. */
const READ_MESSAGES = 200;
const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });
/** A session and the ids its conversation had before. */
const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.slice(0, 50).filter((one): one is string => typeof one === "string" && !!one.trim()) : []);
const textOr = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null);

/** Whether this coordinator of that machine's started the thread here: what its root says. */
export function startedByLinked(root: Pick<InboxMessage, "launch" | "coordinator_note"> | null, machine: string, coordinator: string): boolean {
  return !!root && root.launch?.from?.machine === machine && root.coordinator_note?.coordinator === coordinator && root.coordinator_note.kind === "start" && !root.coordinator_note.agent;
}

export interface LinkedDoorDeps {
  /** A coordinator looks at these threads: how the machines of those in the cloud are is asked first, and of those it asks `about`, how busy each is. Never rejects, and waits a moment at most. */
  cloudLook?: (threadIds: readonly string[], about?: readonly string[]) => Promise<void>;
  machineName: (machine: string) => string | null;
  /** A message here by id (a thread's root has the thread's). */
  root: (messageId: string) => InboxMessage | null;
  projects: () => { id: string; name: string; root: string }[];
  home: () => string;
  computers: () => Promise<CoordinatorComputersWire["computers"]>;
  /** This computer's own coordinator that holds the thread now, by name. */
  holderHere: (threadId: string) => string | null;
  /** Whether starting agents is on here. */
  launchOn: () => boolean;
  /** The threads here this coordinator of that machine's started. */
  startedBy: (machine: string, coordinator: string) => { thread: string; name: string; agent: string }[];
  now?: () => number;
  /** The agents a start here takes now; none while launch is off. */
  agents: () => string[];
  workers: () => CoordinatorWorkerOffers;
  /** This Inbox's coordinator commands over `store`, its starts recorded as `from`'s. */
  run: (store: InboxCoordinatorStore, host: string | null, from: InboxLaunchFrom) => (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => Promise<{ text: string; json: Record<string, unknown> }>;
  /** Its `answer` and `plan` over `store`. */
  answer: (store: InboxCoordinatorStore, host: string | null) => (ask: CoordinatorAnswerAsk, c: InboxCoordinator) => Promise<{ text: string; json: Record<string, unknown> }>;
  threadOfMessage: (messageId: string) => string | null;
  unread?: Pick<CoordinatorUnread, "takeBack" | "waitingHere">;
  checklists: CoordinatorSteps;
  readings: (threadIds: readonly string[]) => Map<string, LinkedThreadReading>;
  /** A coordinator of this computer read for someone on that one, or acted on by an agent there (inbox-coordinator-agent.ts `fromLinked`). */
  command: (ask: unknown, by: { session: string; name: string; host: string | null; continues: string[] } | null) => Promise<Record<string, unknown>>;
  /** The subagents that ended here. Absent: none. */
  subagentEnds?: Pick<SubagentEnds, "after">;
  /** Threads here that joined a coordinator of a linked computer (inbox-coordinator-handed.ts). Absent: none, and `hand` is refused. */
  handed?: { has: (thread: string, machine: string, coordinator: string) => boolean; add: (thread: string, machine: string, coordinator: string) => void };
  /** Another coordinator on a linked computer than this one that holds the thread now, by name. */
  holderThere?: (root: InboxMessage, machine: string, coordinator: string) => Promise<string | null>;
  /** Whether the thread is a live coordinator's chat here. */
  isChat?: (threadId: string) => boolean;
}

/** Why nothing is started, or started again by words, while the person has the switch off there. */
export const launchOff = () => new InboxError("launch_off", `"Starting agents" is off on the agent's computer, so nothing starts an agent there, or starts a stopped one again. Only the person turns it on, in that computer's Settings → Agents.`);

/** How long "Looks after" waits for one linked computer's projects. */
const COMPUTERS_WAIT_MS = 4_000;

/** What "Looks after" lists on this Inbox's coordinators: its own projects, then each linked computer's, read there now. */
export function createLinkedComputers(deps: {
  self: () => CoordinatorComputersWire["computers"][number];
  machines: () => { id: string; name: string }[];
  ask: (machine: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  waitMs?: number;
}) {
  return async (): Promise<CoordinatorComputersWire["computers"]> => {
    const there = deps.machines().map(async (m): Promise<CoordinatorComputersWire["computers"][number]> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), deps.waitMs ?? COMPUTERS_WAIT_MS)));
      const said = await Promise.race([deps.ask(m.id, { op: "projects", workers: true }).catch(() => null), late]).finally(() => clearTimeout(timer));
      if (!said || !Array.isArray(said.projects)) return { machine: m.id, name: m.name, away: true, home: null, projects: [] };
      const projects = (said.projects as Record<string, unknown>[]).flatMap((p) => (p && typeof p.id === "string" && typeof p.name === "string" && typeof p.folder === "string" ? [{ id: p.id, name: p.name, root: p.folder }] : []));
      // An older computer sends only `agents`, the kinds it supports even when they are not installed.
      const workers = Array.isArray(said.workers) ? said.workers.filter((w) => w && typeof w.agent === "string" && typeof w.name === "string") : undefined;
      return {
        machine: m.id, name: m.name, home: textOr(said.home), projects,
        ...(workers ? { workers } : {}),
        ...(said.workersPending === true ? { workersPending: true } : {}),
        ...(said.launchOff === true ? { launchOff: true } : {}),
        ...(typeof said.asksFirst === "boolean" ? { asksFirst: said.asksFirst } : {}),
        ...(said.fullNote === "needs_consent" || said.fullNote === "bypass_off" ? { fullNote: said.fullNote } : {}),
      };
    });
    return [deps.self(), ...(await Promise.all(there))];
  };
}

/** A stand-in record for one call: the coordinator lives on the other computer, which keeps its own. */
function standIn(who: LinkedCoordinator, threads: readonly string[], done: boolean, how: InboxCoordinatorThread["how"] = "started"): { store: InboxCoordinatorStore; c: InboxCoordinator } {
  const at = new Date().toISOString();
  const c: InboxCoordinator = {
    id: who.id,
    // No thread here is its chat.
    thread_id: "",
    name: who.name,
    managed: threads.map((thread_id) => ({ thread_id, how, from_message_id: null, added_at: at, ...(done ? { done_at: at } : {}) })),
    created_at: at,
  };
  const add: InboxCoordinatorStore["add"] = (_id, input) => {
    const entry: InboxCoordinatorThread = { ...input, added_at: at };
    c.managed.push(entry);
    return entry;
  };
  return { c, store: { list: () => [c], get: () => c, add, log: () => c } as unknown as InboxCoordinatorStore };
}

/** The computer the agents run on: what it answers a linked computer's coordinator. */
export function createLinkedCoordinatorDoor(deps: LinkedDoorDeps) {
  // The clock of the wall, not of this process: that one stands still while the computer sleeps.
  const now = deps.now ?? Date.now;
  const passes = new Map<string, { machine: string; until: number; answer?: Promise<Record<string, unknown>> }>();
  const clear = () => {
    for (const [id, pass] of passes) if (pass.until <= now()) passes.delete(id);
  };

  return async (machine: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    clear();
    if (body.op === "pass") {
      const pass = randomUUID();
      passes.set(pass, { machine, until: now() + COORDINATOR_LINKED_WAIT_MS });
      // `only`: a start here keeps to the ticked projects it carries. A build that does not say so is never sent one.
      return { pass, only: true, steps: true, takeBack: !!deps.unread, ...(deps.handed ? { hand: true } : {}) };
    }
    if (body.op === "cancel") {
      // One already being done stays: it came in time.
      const held = typeof body.pass === "string" ? passes.get(body.pass) : undefined;
      if (held?.machine === machine && !held.answer) passes.delete(body.pass as string);
      return {};
    }
    if (body.op !== "run" && !(body.op === "command" && body.acts === true)) return answer(machine, body);
    const pass = typeof body.pass === "string" ? passes.get(body.pass) : undefined;
    if (!pass || pass.machine !== machine) throw new InboxError("too_late", "This came too late to be done. Nothing was done.");
    // Delivered twice: the first one's answer.
    return (pass.answer ??= answer(machine, body));
  };

  async function answer(machine: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (body.op === "projects") return { projects: deps.projects().map(({ id, name, root }) => ({ id, name, folder: root })), agents: deps.agents(), home: deps.home(), ...(body.workers === true ? deps.workers() : {}) };
    if (body.op === "computers") return { computers: await deps.computers() };
    if (body.op === "command") {
      // Only what came with a pass names an agent, and without one nothing is changed (`mayAct`).
      const by = body.acts === true && body.by && typeof body.by === "object" ? (body.by as Record<string, unknown>) : null;
      const session = textOr(by?.session);
      return deps.command(body.ask, session ? { session, name: `${textOr(by?.name) ?? "An agent"} on ${deps.machineName(machine) ?? "a linked computer"}`, host: textOr(by?.host), continues: textsOf(by?.continues) } : null);
    }
    const raw = body.coordinator && typeof body.coordinator === "object" ? (body.coordinator as Record<string, unknown>) : {};
    if (typeof raw.id !== "string" || !COORDINATOR_ID.test(raw.id)) throw bad("coordinator", "a coordinator's id.");
    const who: LinkedCoordinator = { id: raw.id, name: textOr(raw.name), host: textOr(raw.host) };
    const mine = (id: unknown): id is string => typeof id === "string" && THREAD_ID.test(id) && (startedByLinked(deps.root(id), machine, who.id) || deps.handed?.has(id, machine, who.id) === true);
    if (body.op === "read") {
      const known = body.threads && typeof body.threads === "object" && !Array.isArray(body.threads) ? (body.threads as Record<string, unknown>) : {};
      const follow = new Set(Array.isArray(body.follow) ? body.follow.filter((id) => typeof id === "string" && THREAD_ID.test(id) && deps.root(id)?.thread_id === id) : []);
      const ids = Object.keys(known).slice(0, READ_MAX).filter((id) => mine(id) || follow.has(id));
      if (body.look === true) await deps.cloudLook?.(ids, textsOf(body.about).filter((id) => ids.includes(id)));
      const threads: Record<string, unknown> = {};
      // Before they are read: anything dated later there is in a later reading.
      const asOf = Date.now();
      let size = 0;
      let more = false;
      for (const [id, whole] of deps.readings(ids)) {
        let reading = whole;
        let text = JSON.stringify(reading);
        if (text.length > READ_BYTES && reading.thread) {
          reading = { ...reading, thread: { ...reading.thread, messages: reading.thread.messages.slice(-READ_MESSAGES) } };
          text = JSON.stringify(reading);
        }
        // When the cost was asked for changes with every look, and alone is no news: the whole thread would be sent for it.
        const cloud = reading.agent?.cloud;
        const news = cloud?.cost ? JSON.stringify({ ...reading, agent: { ...reading.agent, cloud: { ...cloud, cost: { ...cloud.cost, at: undefined } } } }) : text;
        const hash = createHash("sha256").update(news).digest("hex").slice(0, 24);
        if (hash === known[id]) continue;
        if (size > 0 && size + text.length > READ_BYTES) {
          more = true;
          continue;
        }
        size += text.length;
        threads[id] = { hash, reading };
      }
      // An older computer asks for none.
      const has = body.ends && typeof body.ends === "object" && !Array.isArray(body.ends) ? (body.ends as Record<string, SubagentEndsCursor | null>) : null;
      const ended = has && deps.subagentEnds?.after(new Map(ids.map((id) => [id, Object.hasOwn(has, id) ? has[id]! : null])));
      if (ended?.more) more = true;
      // Deleted here: said each time, so the other computer stops showing it as it last was.
      const gone = Object.keys(known).slice(0, READ_MAX).filter((id) => THREAD_ID.test(id) && !deps.root(id));
      return { threads, as_of: asOf, ...(gone.length ? { gone } : {}), ...(ended && Object.keys(ended.ends).length ? { ends: ended.ends } : {}), ...(more ? { more } : {}), ...(body.started === true ? { started: deps.startedBy(machine, who.id) } : {}) };
    }
    if (body.op !== "run") throw bad("op", "projects, computers, command, pass, cancel, run or read.");
    if (!(LINKED_VERBS as readonly unknown[]).includes(body.verb)) throw bad("verb", `one of ${LINKED_VERBS.join(", ")}.`);
    // A restart, and words for a stopped agent: the commands refuse those themselves, as on this computer (`mayWake`).
    if (body.verb === "start" && !deps.launchOn()) throw launchOff();
    if (body.verb === "hand") return hand(machine, who, body);
    if (body.verb === "take-back") {
      const message = textOr(body.message);
      const threadId = message ? deps.threadOfMessage(message) : textOr(body.thread);
      if (!deps.unread || !mine(threadId)) throw new InboxError("message_not_found", `${message ?? body.thread ?? "That"} is not in a thread this coordinator started there.`);
      return message ? { ...deps.unread.takeBack(message, who.id) } : { json: { thread: threadId, waiting: deps.unread.waitingHere(threadId, who.id) } };
    }
    if (body.verb === "answer" || body.verb === "plan") {
      const ask: CoordinatorAnswerAsk = { verb: body.verb };
      for (const field of ["question", "why", "words", "message", "comments"] as const) if (typeof body[field] === "string") ask[field] = body[field] as string;
      if (Array.isArray(body.pick) && body.pick.every((one) => typeof one === "string")) ask.pick = body.pick as string[];
      if (body.outcome === "start" || body.outcome === "send_back") ask.outcome = body.outcome;
      const message = ask.verb === "plan" ? ask.message : questionParts(ask.question ?? "")?.message;
      const threadId = message ? deps.threadOfMessage(message) : null;
      if (!mine(threadId)) throw new InboxError("thread_not_managed", `${ask.question ?? ask.message ?? "That"} is not in a thread this coordinator started there.`);
      const { store, c } = standIn(who, [threadId], false);
      return { ...(await deps.answer(store, who.host)(ask, c)) };
    }
    const ask = { verb: body.verb as LinkedVerb } as CoordinatorRunAsk;
    for (const field of RUN_FIELDS) if (typeof body[field] === "string") ask[field] = body[field] as string;
    ask.asker = textsOf(body.asker);
    if (ask.verb !== "start" && ask.thread && !deps.root(ask.thread)) throw new InboxError("thread_not_found", `${ask.thread} was deleted there. Release it, so it leaves your list.`);
    if (ask.verb !== "start" && !mine(ask.thread)) throw new InboxError("thread_not_managed", `${ask.thread ?? "That"} is not a thread this coordinator started there.`);
    // Marked done there, then taken on by another coordinator, here or on any linked computer: theirs now.
    const theirs = ask.verb !== "start" && (body.done === true || body.verb === "steps");
    const holder = theirs ? deps.holderHere(ask.thread!) ?? (await deps.holderThere?.(deps.root(ask.thread!)!, machine, who.id)) : null;
    if (holder) throw new InboxError("thread_held", `${holder} looks after ${ask.thread} now. Nothing was done.`);
    if (body.verb === "steps") {
      const { steps, as, why, to } = body;
      return deps.checklists.run(ask.thread!, who.name ?? who.id, { steps, as, why, to });
    }
    const { store, c } = standIn(who, ask.verb === "start" ? [] : [ask.thread!], body.done === true, ask.verb === "start" || startedByLinked(deps.root(ask.thread!), machine, who.id) ? "started" : "adopted");
    // Its "Looks after" here: this Inbox's own check of a start reads it, as for a coordinator of its own.
    if (ask.verb === "start" && body.only !== undefined) {
      const patch = settingsPatchOf({ looks_after: body.only });
      if (isFieldRefusal(patch) || !Array.isArray(patch.looks_after)) throw bad("only", "the ticked projects' ids.");
      c.settings = { ...COORDINATOR_DEFAULT_SETTINGS, ...patch };
    }
    return { ...(await deps.run(store, who.host, { machine, name: deps.machineName(machine) ?? "a linked computer" })(ask, c, "")) };
  }

  /** A thread here joins that computer's coordinator, which reaches it from now on as one it started here. */
  async function hand(machine: string, who: LinkedCoordinator, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const threadId = typeof body.thread === "string" && THREAD_ID.test(body.thread) ? body.thread : null;
    const root = threadId ? deps.root(threadId) : null;
    if (!deps.handed) throw bad("verb", `one of ${LINKED_VERBS.filter((v) => v !== "hand").join(", ")}.`);
    if (!threadId || !root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `${threadId ?? "That"} is not a thread on this computer.`);
    if (root.ghost_of) throw new InboxError("ghost_thread", `${threadId} is another agent's copy of a thread (Swarm), not a thread of its own.`);
    if (deps.isChat?.(threadId)) throw new InboxError("already_coordinator", "That thread is a coordinator's own chat.");
    const holder = deps.holderHere(threadId) ?? (await deps.holderThere?.(root, machine, who.id));
    if (holder) throw new InboxError("thread_held", `${holder} looks after that thread. The person can ask it to release the thread.`);
    if (Array.isArray(body.only) && !body.only.includes(root.project_id)) throw new InboxError("not_looked_after", `That thread's project is not one this coordinator looks after.`);
    deps.handed.add(threadId, machine, who.id);
    const name = root.thread_name ?? root.subject ?? threadId;
    return { text: `Handed ${name}.`, json: { thread: threadId, name } };
  }
}

/** The coordinator's computer: what it last read of the threads its coordinators started on the others. */
export interface LinkedReadingsDeps {
  coordinators: Pick<InboxCoordinatorStore, "list">;
  on: () => boolean;
  /** The threads a coordinator only follows on linked computers (inbox-coordinator-choices.ts). Absent: none. */
  followed?: (c: InboxCoordinator) => readonly { thread: string; machine: string }[];
  ask: (machine: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** That computer's rows as its list last said them (kept in memory here): a row that moved is read again. */
  rowsOf: (machine: string) => readonly InboxListRow[] | null;
  /** The linked computers, by id. */
  machines: () => readonly string[];
  /** That computer says this coordinator started a thread its record here has not: take it on. */
  takeOn: (c: InboxCoordinator, machine: string, started: { thread: string; name: string; agent: string }) => void;
  /** A reading brought something new: the watch looks, the windows read again. */
  changed: () => void;
  now?: () => number;
}

/** How many of a thread's readings are remembered by when they came (`heardAt`). */
const HEARD_MAX = 100;

/** With no row of it moved, a thread is read again after this long (a run line alone moves no row). */
export const LINKED_REREAD_MS = 30_000;
/** After a start no answer came for, that computer is asked what this coordinator started there until this long after. */
export const LINKED_LOOK_MS = 60_000;
const LINKED_LOOK_EVERY_MS = 10_000;

export function createLinkedReadings(deps: LinkedReadingsDeps) {
  const now = deps.now ?? Date.now;
  const kept = new Map<string, { hash: string; reading: LinkedThreadReading }>();
  /** Each thread's readings that brought something: that computer's time as it answered, and this one's as it came. */
  const heard = new Map<string, { asOf: number; at: number }[]>();
  /** The subagents that ended in each thread there, as that computer said them, and the last of them. */
  const subagentEnds = new Map<string, { has: SubagentEndsCursor; ends: InboxSubagentEnd[] }>();
  const asked = new Map<string, { at: number; rows: string }>();
  const inFlight = new Map<string, Promise<void>>();

  /** Which coordinator may have started what on which computer unknown to its record, until a read made after `until` says. */
  const looks = new Map<string, number>();
  const keyOf = (coordinator: string, machine: string) => `${coordinator} ${machine}`;
  /** This Inbox may have stopped with a start on its way, which lands a little later: each pair is asked for a while at its start. */
  let seeded = false;

  /** Done threads whose agent was read ended: not read again (their reading is dropped with the live ones'). */
  const doneEnded = new Set<string>();
  const agentMayRun = (id: string) => {
    if (doneEnded.has(id)) return false;
    const reading = kept.get(id)?.reading;
    if (!reading || (!!reading.agent?.live && reading.agent.state !== "ended" && !reading.stopped)) return true;
    doneEnded.add(id);
    return false;
  };
  /** Each coordinator's live threads on each linked computer, and the computers to ask what it started. */
  const held = () =>
    deps.coordinators.list().flatMap((c) => {
      if (c.ended_at) return [];
      const by = new Map<string, string[]>(deps.machines().flatMap((machine) => (looks.has(keyOf(c.id, machine)) ? [[machine, []]] : [])));
      // Done, while its agent may still run: its coordinator hears of it sitting idle (`idle`) and closes it.
      for (const m of c.managed) if (m.machine && (isLiveEntry(m) || (m.done_at && !m.released_at && agentMayRun(m.thread_id)))) by.set(m.machine, [...(by.get(m.machine) ?? []), m.thread_id]);
      const followed = (deps.followed?.(c) ?? []).filter((f) => !c.managed.some((m) => m.thread_id === f.thread && isLiveEntry(m)));
      for (const f of followed) by.set(f.machine, [...(by.get(f.machine) ?? []), f.thread]);
      return [...by].map(([machine, threads]) => ({ key: keyOf(c.id, machine), c, machine, threads, follow: followed.filter((f) => f.machine === machine).map((f) => f.thread) }));
    });

  /**
   * Where a coordinator looks now: that computer asks its cloud how its machines are, and how busy the ones of these
   * threads are. The next read takes it along for everyone who waits, whoever begins it; the watch never adds to it.
   */
  const looking = new Map<string, Set<string>>();
  const read = (one: ReturnType<typeof held>[number]): Promise<void> => {
    const running = inFlight.get(one.key);
    if (running) return running;
    const about = looking.get(one.key);
    looking.delete(one.key);
    const run = (async () => {
      try {
        for (let more = true; more; ) {
          const until = looks.get(one.key);
          const askedAt = now();
          const answer = await deps.ask(one.machine, { op: "read", ...(about ? { look: true, ...(about.size > 0 ? { about: [...about] } : {}) } : {}), ...(until === undefined ? {} : { started: true }), coordinator: { id: one.c.id }, ...(one.follow.length ? { follow: one.follow } : {}), threads: Object.fromEntries(one.threads.map((id) => [id, kept.get(id)?.hash ?? ""])), ends: Object.fromEntries(one.threads.map((id) => [id, subagentEnds.get(id)?.has ?? null])) });
          const threads = (answer.threads ?? {}) as Record<string, { hash?: unknown; reading?: LinkedThreadReading }>;
          let moved = false;
          for (const id of one.threads) {
            const said = Object.hasOwn(threads, id) ? threads[id] : undefined;
            if (!said || typeof said.hash !== "string" || !said.reading) continue;
            kept.set(id, { hash: said.hash, reading: said.reading });
            const asOf = typeof answer.as_of === "number" ? answer.as_of : now();
            heard.set(id, [...(heard.get(id) ?? []), { asOf, at: now() }].slice(-HEARD_MAX));
            moved = true;
          }
          const ends = (answer.ends ?? {}) as Record<string, { log?: unknown; n?: unknown; ends?: unknown }>;
          for (const id of one.threads) {
            const said = Object.hasOwn(ends, id) ? ends[id] : undefined;
            if (!said || typeof said.log !== "string" || typeof said.n !== "number" || !Array.isArray(said.ends)) continue;
            const before = subagentEnds.get(id);
            // That computer's Inbox started again: what it says now is its whole log.
            const known = before && before.has.log === said.log ? before.ends : [];
            subagentEnds.set(id, { has: { log: said.log, n: said.n }, ends: [...known, ...said.ends.flatMap((end) => subagentEndOf(end) ?? [])].slice(-SUBAGENT_ENDS_PER_THREAD) });
            moved = true;
          }
          for (const id of Array.isArray(answer.gone) ? one.threads.filter((t) => (answer.gone as unknown[]).includes(t)) : []) {
            if (kept.get(id)?.hash === GONE) continue;
            kept.set(id, { hash: GONE, reading: GONE_READING });
            moved = true;
          }
          if (until !== undefined && Array.isArray(answer.started)) {
            for (const said of answer.started as Record<string, unknown>[]) {
              if (typeof said?.thread !== "string" || !THREAD_ID.test(said.thread)) continue;
              // Read again: the start's own answer may have come meanwhile. One released or done has its entry still.
              const c = deps.coordinators.list().find((other) => other.id === one.c.id);
              if (!c || c.ended_at || c.managed.some((m) => m.thread_id === said.thread)) continue;
              deps.takeOn(c, one.machine, { thread: said.thread, name: textOr(said.name) ?? said.thread, agent: textOr(said.agent) ?? "agent" });
            }
            if (askedAt >= until && looks.get(one.key) === until) looks.delete(one.key);
          }
          if (moved) deps.changed();
          more = moved && answer.more === true;
        }
      } catch {
        // Away or too old: what it last said stands.
      } finally {
        inFlight.delete(one.key);
      }
    })();
    inFlight.set(one.key, run);
    return run;
  };

  return {
    get: (threadId: string): LinkedThreadReading | null => kept.get(threadId)?.reading ?? null,
    readings: () => [...kept.values()].map((one) => one.reading),
    /** The subagents that ended in a thread there. Null: not a thread read here. */
    subagentEnds: (threadId: string): readonly InboxSubagentEnd[] | null => (kept.has(threadId) ? (subagentEnds.get(threadId)?.ends ?? []) : null),
    /** The thread a message is in, when it is one of these. */
    threadOfMessage: (messageId: string): string | null => [...kept].find(([, one]) => one.reading.thread?.messages.some((m) => m.id === messageId))?.[0] ?? null,
    /**
     * When this computer heard of something dated `at` on that one: an event comes seconds late, or hours after it was
     * away, and its clock may differ, so a `wait` here would pass it by its own date. What the first reading already
     * held keeps its date. Null: not a thread read here.
     */
    heardAt: (threadId: string, at: number): number | null => {
      const list = heard.get(threadId);
      if (!list) return null;
      if (at <= list[0]!.asOf) return at;
      return (list.find((one) => one.asOf >= at) ?? list.at(-1)!).at;
    },
    /** A start there had no answer: ask that computer what this coordinator started, for a while. */
    look: (coordinatorId: string, machine: string): void => {
      looks.set(keyOf(coordinatorId, machine), now() + LINKED_LOOK_MS);
      asked.delete(keyOf(coordinatorId, machine));
    },
    /** Read them all now (a command), each computer at most as long as `ask` waits. A read already out may predate what it asks about. `look`, and the thread it is `about`: `looking`. */
    refresh: async (coordinatorId: string, look = false, about?: string): Promise<void> => {
      await Promise.all(
        held()
          .filter((one) => one.c.id === coordinatorId)
          .map(async (one) => {
            if (look) looking.set(one.key, new Set([...(looking.get(one.key) ?? []), ...(about && one.threads.includes(about) ? [about] : [])]));
            await inFlight.get(one.key);
            await read(one);
          }),
      );
    },
    /** A look by the clock: only a computer whose rows of these threads moved, or not read for `LINKED_REREAD_MS`. */
    tick: async (): Promise<void> => {
      if (!deps.on()) return;
      if (!seeded) {
        seeded = true;
        for (const c of deps.coordinators.list()) if (!c.ended_at) for (const machine of deps.machines()) looks.set(keyOf(c.id, machine), now() + LINKED_LOOK_MS);
      }
      const all = held();
      const live = new Set(all.flatMap((one) => one.threads));
      for (const id of kept.keys()) {
        if (live.has(id)) continue;
        kept.delete(id);
        heard.delete(id);
        subagentEnds.delete(id);
      }
      await Promise.all(
        all.map((one) => {
          const rows = JSON.stringify((deps.rowsOf(one.machine) ?? []).filter((row) => one.threads.includes(row.thread_id)));
          const last = asked.get(one.key);
          if (last && last.rows === rows && now() - last.at < (looks.has(one.key) ? LINKED_LOOK_EVERY_MS : LINKED_REREAD_MS)) return;
          asked.set(one.key, { at: now(), rows });
          return read(one);
        }),
      );
    },
  };
}
export type LinkedReadings = ReturnType<typeof createLinkedReadings>;

/** `pass-up`, `take-back`, `answer` and `plan` on the coordinator's computer: a linked thread's answer is given there. */
export function createLinkedAnswers(deps: {
  local: (ask: CoordinatorAnswerAsk, c: InboxCoordinator) => Promise<{ text: string; json: Record<string, unknown> }>;
  readings: Pick<LinkedReadings, "threadOfMessage" | "refresh">;
  coordinators: Pick<InboxCoordinatorStore, "log">;
  nameOf: (machine: string) => string | null;
  host: (c: InboxCoordinator) => string | null;
  ask: LinkedReadingsDeps["ask"];
  /** Whether a message is on this computer. */
  isHere?: (messageId: string) => boolean;
}) {
  /** A message it sent on a linked computer: where it is may be unknown here (its thread is done and read no more), so each of its computers is asked. */
  const takeBackThere = async (item: string, c: InboxCoordinator): Promise<{ text: string; json: Record<string, unknown> } | null> => {
    if (questionParts(item) || !deps.isHere || deps.isHere(item) || c.managed.some((m) => m.passed_up?.some((p) => p.id === item || p.id.startsWith(`${item}/`)))) return null;
    const threadId = deps.readings.threadOfMessage(item);
    const known = threadId ? c.managed.find((m) => m.thread_id === threadId && m.machine)?.machine : undefined;
    let failed: unknown = null;
    for (const machine of known ? [known] : new Set(c.managed.flatMap((m) => (m.machine ? [m.machine] : [])))) {
      try {
        const answer = await deps.ask(machine, { op: "run", coordinator: { id: c.id, name: c.name ?? null, host: deps.host(c) }, verb: "take-back", message: item });
        await deps.readings.refresh(c.id);
        return { text: `On ${deps.nameOf(machine) ?? "the linked computer"}: ${typeof answer.text === "string" ? answer.text : "Done."}`, json: (answer.json ?? {}) as Record<string, unknown> };
      } catch (error) {
        if (!(error instanceof InboxError)) throw error;
        if (error.code === "agent_has_it" || error.code === "cannot_take_back") throw error;
        if (error.code !== "message_not_found") failed = error;
      }
    }
    if (failed) throw failed;
    return null;
  };
  return async (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Promise<{ text: string; json: Record<string, unknown> }> => {
    if (ask.verb === "take-back") {
      const there = await takeBackThere(ask.item!, c);
      if (there) return there;
    }
    const message = ask.verb === "plan" ? ask.message : ask.verb === "answer" ? questionParts(ask.question ?? "")?.message : undefined;
    const threadId = message ? deps.readings.threadOfMessage(message) : null;
    const entry = threadId ? c.managed.find((m) => m.thread_id === threadId && m.machine && isLiveEntry(m)) : undefined;
    if (!entry) return deps.local(ask, c);
    const { verb, question, why, pick, words, outcome, comments } = ask;
    const answer = await deps.ask(entry.machine!, { op: "run", coordinator: { id: c.id, name: c.name ?? null, host: deps.host(c) }, verb, question, why, pick, words, message: ask.message, outcome, comments });
    const text = `On ${deps.nameOf(entry.machine!) ?? "the linked computer"}: ${typeof answer.text === "string" ? answer.text : "Done."}`;
    const json = (answer.json ?? {}) as Record<string, unknown>;
    const said = pick?.join(", ") || words?.trim() || "";
    deps.coordinators.log(c.id, verb === "answer" ? { kind: "answered", thread_id: entry.thread_id, text: answeredLine(textOr(json.prompt) ?? question!, said, why?.trim() || null) } : { kind: "planned", thread_id: entry.thread_id, text: outcome === "start" ? `Started the plan in ${ask.message}${why?.trim() ? `: ${why.trim()}` : ""}` : `Sent back the plan in ${ask.message}: ${comments ?? ""}` });
    await deps.readings.refresh(c.id);
    return { text, json };
  };
}
