/**
 * The coordinator's verbs that run threads (`plannotator inbox coordinator start | tell | adopt | release | done`, and
 * `stop | restart` in inbox-coordinator-stop.ts, `close` in inbox-coordinator-close.ts),
 * behind the experimental switch `coordinator` (docs/agent-guides/inbox-coordinator.md). Called by the commands' route
 * (inbox-coordinator-agent.ts) after its guards: the switch is on, this computer's own request, and the caller is the
 * session that owns a live coordinator's chat now. Bun only (the Inbox).
 *
 * - `start` is New thread's own Send with a new session in To (inbox-compose.ts `startForCoordinator`, then the
 *   launch engine's `prepare` and `begin`), never a field for where or how: it starts where the coordinator's own
 *   session runs (its chat's launch: Rex, T3 Code or Orca, `start_in`) when that place can run its agent; else, and
 *   for a coordinator in the background or one whose own start fell back, where "Start new agents in" says. Never a
 *   refusal for the place. `--in boat` starts it on a machine of the person's boat account instead (refused, with how to
 *   link it, while boat isn't linked on this computer). Its permission mode is the person's setting. Refused for a folder its agent does not trust
 *   (`folder_untrusted`, asked of the real folder the launch gets, symlinks followed): only the person trusts a
 *   folder. Its first message is marked
 *   `coordinator_note` (the wake and the window say it is the coordinator's, under the name the person gave it).
 * - `start` and `adopt` stay inside the person's "Looks after" (`not_looked_after`).
 * - `tell` is an Inbox note (store `tellAsCoordinator`), never the person's words, to the agent the thread was started
 *   for or handed to, whoever wrote last (inbox-thread-agent.ts), or to the one `to` names there. Its answer names who
 *   got it. Never to the coordinator itself; refused for an agent the person stopped (a note would start it again).
 * - No limit on how many it starts, sends, tells or holds open, or how often.
 * Every text is cleaned and cut as the record's fields are (coordinator-fields.ts).
 */
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { coordinatorFilesLines } from "@plannotator/shared/inbox/coordinator-setup-words";
import { isInboxCloudHost, isInboxCloudSession } from "@plannotator/core/inbox-cloud";
import { INBOX_HOST_NAMES, inboxRunsInWords, inboxLaunchInOrca, inboxLaunchInRex, inboxLaunchInT3, type InboxComposeProject, type InboxLaunchRecord, type InboxMessage, type InboxStartInPlace } from "@plannotator/core/inbox-types";
import type { CoordinatorWorkerOffers, InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { addRefusal, isLiveCoordinator, isLiveEntry, notOnListWords } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, coordinatorLinked, coordinatorStartAgents, coordinatorStartsWithNow, linkedProjectName } from "@plannotator/shared/inbox/coordinator-fields";
import { coordinatorPage, coordinatorPageLines, holdsWords, tallyWords } from "@plannotator/shared/inbox/coordinator-pages";
import { shellQuoted } from "@plannotator/shared/inbox/thread-agents";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { coordinatorSettings, type InboxCoordinatorStore } from "./inbox-coordinators";
import { readsAsYou } from "./inbox-sessions";
import { createCoordinatorClose, type CoordinatorCloseDeps } from "./inbox-coordinator-close";
import type { InboxRunsInReader } from "./inbox-runs-in";
import type { CoordinatorUnread } from "./inbox-coordinator-unread";
import type { InboxThreadAgents, ThreadAgent } from "./inbox-thread-agent";
import { createCoordinatorStop, personStoppedRefusal, type CoordinatorLaunches } from "./inbox-coordinator-stop";
import { launchOff } from "./inbox-coordinator-linked";

export const COORDINATOR_RUN_VERBS = ["projects", "instructions", "start", "agents", "send", "tell", "adopt", "release", "done", "stop", "close", "restart"] as const;
export type CoordinatorRunVerb = (typeof COORDINATOR_RUN_VERBS)[number];
export const isCoordinatorRunVerb = (verb: string): verb is CoordinatorRunVerb => (COORDINATOR_RUN_VERBS as readonly string[]).includes(verb);


export const COORDINATOR_RUN_LIMITS = {
  /** Characters: a started thread's name, its first message, a tell. */
  name: 120,
  body: 8000,
} as const;

export interface CoordinatorRunAsk {
  verb: CoordinatorRunVerb;
  /** `adopt` of a thread that joins (`coordinators join`), `computer` the linked one it is on; never from a request's body. */
  handed?: boolean;
  /** Another agent that runs this on the coordinator, by every id its conversation had: a tell never goes back to it. */
  asker?: string[];
  thread?: string;
  agent?: string;
  /** `start`: the model and effort, as New thread's pickers name them; absent: the agent's own (or the person's last choice). */
  model?: string;
  effort?: string;
  project?: string;
  folder?: string;
  name?: string;
  body?: string;
  text?: string;
  /** `send`: the running agent's session. `tell`: another agent in the thread, by its name there or its session. */
  to?: string;
  /** `agents`: the session the page before ended with. */
  after?: string;
  /** `start`: the linked computer to start on, by its name or id. Absent: this one. */
  computer?: string;
  /** A linked computer's own key for its start here, so one it sends twice is one thread. */
  idempotency_key?: string;
  /** `start`: where it runs, `boat`; absent: where it starts today (the coordinator's own place, else the setting). */
  in?: string;
  /** `start` on boat: the branch or commit its own branch starts from; absent: `boatFrom`'s own pick (inbox-launch-boat-work.ts). */
  from?: string;
  /** `start` for a linked computer's coordinator: its chat's Inbox. Never from an agent's request. */
  inbox?: string;
}

/** Where an agent on boat starts, at the end of a start's answer. */
const startsFrom = (says: unknown): string => {
  const line = cleanLine(says, 300);
  return line ? ` It starts from ${line}.` : "";
};

export type TellHeldUp = { by: "held" } | { by: "inbox_off" } | { by: "not_taking"; since: number };

const heldUpWords = (held: TellHeldUp): string => {
  if (held.by === "inbox_off") return "the person turned the Inbox off in its session: it gets this once they turn it back on there";
  if (held.by === "held") return "its session takes nothing until the person types there: it gets this after that";
  return `its session has not taken an earlier message since ${new Date(held.since).toISOString()} (a used-up usage limit does this): it gets this once it takes messages again`;
};

export interface CoordinatorRunDeps {
  coordinators: InboxCoordinatorStore;
  /** A thread it opens is in its chat's Inbox. Absent: the chat is on another computer. */
  inboxes?: Pick<InboxStore["inboxes"], "realInboxOf" | "keepWith" | "said" | "places">;
  /** A thread's root on this computer (`store.message(threadId)` when it is a root), or null. */
  root: (threadId: string) => InboxMessage | null;
  /** The session the person's plain reply goes to (`store.threadOwner`): for the coordinator's own chat, and who writes where. */
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** The agent a thread belongs to, whoever wrote last in it, and the others there by name. */
  agents: Pick<InboxThreadAgents, "now" | "others" | "nameOf" | "isMe" | "machineOf" | "ended">;
  /** The person gave the thread to another agent since it started. */
  handedOn: (threadId: string) => boolean;
  /** This computer's projects. */
  projects: () => { id: string; name: string; root: string }[];
  /**
   * The root of the project a folder files under (the Inbox's own rule, inbox-project-root.ts: a linked worktree is its
   * repository's), or null when it cannot be told. Absent: a folder is a project's only inside its root.
   */
  projectRootOf?: (folder: string) => Promise<string | null>;
  /** Whether the agent starts in the folder without a trust prompt; null: no such agent here. */
  trusts: (agent: string, folder: string) => boolean | null;
  /**
   * A linked computer's coordinator starts here (inbox-coordinator-linked.ts), only in folders the person already
   * trusts: where no trust list of the agent's own says so (it keeps none, or it runs on boat), only in a project this
   * Inbox has. Absent: a coordinator of this computer.
   */
  fromLinked?: { keepsTrust: (agent: string) => boolean };
  /** Whether the person lets this Inbox start agents now ("Starting agents"): off, a restart is refused. Absent: yes. */
  launchOn?: () => boolean;
  /** Whether words for this agent may go: off, not to a stopped one this Inbox launched, which they would start again. Absent: yes. */
  mayWake?: (threadId: string, session: string) => boolean;
  /** Why words wait at a session that is there, as its connection last said; null: it takes them. Absent: never known. */
  heldUp?: (session: string) => TellHeldUp | null;
  /** The linked computer's coordinator that started this thread here and looks after it still, or may while it is away (`away`). Absent: none. */
  linkedHolder?: (root: InboxMessage) => Promise<{ name: string | null; computer: string; away: boolean } | null>;
  /** Whether New thread offers the agent now (its host's `offered()`): a COORDINATOR_WHEN_OFFERED kind is started only then. Absent: never. */
  offered?: (agent: string) => boolean;
  /** This Inbox's id. Worker choices are relative to the computer that runs each agent. */
  selfId?: () => string;
  /** The person's local runtime for this agent, when the coordinator must not use boat. */
  localStartIn?: (agent: string) => InboxStartInPlace | "inbox";
  /** Whether `place` can run the agent (inbox-launch-start-in.ts `startInTakes` of its host). Absent: never, so a start goes where the setting says. */
  startsIn?: (place: InboxStartInPlace | "boat", agent: string) => boolean;
  /** Whether boat is linked on this computer now (Settings → Cloud agents). Absent: never. */
  boatLinked?: () => boolean;
  /** New thread's To list (inbox-compose.ts `sessionsModel`): the live sessions, by project. Absent: none, so `agents` lists none and `send` is refused. */
  sessions?: () => InboxComposeProject[];
  /** The thread a Send with this idempotency key wrote (store `personThreadByKey`), or null: a retried `send` answers it. */
  threadByKey?: (key: string) => string | null;
  /**
   * Whether the session is a cloud agent paired with this Inbox (the cloud agents store, never the session's own id or
   * host, which a local program could choose). Absent: none is.
   */
  pairedCloud?: (session: string) => boolean;
  /** The linked computers, and a command run on one by its own Inbox (inbox-coordinator-linked.ts). Absent: `--computer` is refused. */
  linked?: {
    machines: () => { id: string; name: string }[];
    ask: (machine: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    /** Read the threads it holds there again (after one was started, or acted on). */
    refresh: (coordinatorId: string) => Promise<void>;
    /** A start there had no answer: what it started, if anything, is taken on once that computer says so. */
    look: (coordinatorId: string, machine: string) => void;
  };
  /** The person's home folder (a `~/…` folder). */
  home: string;
  /** New thread's Send with a new session in To, marked as the coordinator's; `replayed`: its key had written the thread already. */
  start: (body: Record<string, unknown>, note: NonNullable<InboxMessage["coordinator_note"]>) => Promise<{ thread_id: string; project?: { name: string }; replayed?: boolean; launch?: { state: string; branch?: string; starts_from?: string } }>;
  tell: (threadId: string, input: { body: string; to: { host: string; session: string; machine?: string } | null; answers?: string; coordinator_note: NonNullable<InboxMessage["coordinator_note"]> }) => InboxMessage | null;
  /** Names what a done thread's agent has not had of the coordinator's words. */
  unread?: Pick<CoordinatorUnread, "done">;
  /** The newest message the coordinator's agent wrote in its chat: a thread it starts hangs under it. */
  newestChatMessage: (chatId: string, session: string) => string | null;
  /** The launch of the chat's agent now (after a switch, not the root's), or null. Absent: the root's. */
  chatLaunch?: (chatId: string) => InboxLaunchRecord | null;
  /** The launch engine's Stop, Try again and run line for a thread (inbox-coordinator-stop.ts). Absent: `stop` and `restart` are refused. */
  launches?: CoordinatorLaunches;
  /** What `close` needs (inbox-coordinator-close.ts). Absent: `close` is refused. */
  closing?: Omit<CoordinatorCloseDeps, "coordinators" | "threadOwner" | "threadAgent" | "name" | "log">;
  /** A reader of what each session runs in (inbox-runs-in.ts), made once per call. Absent: not known. */
  runsIn?: () => InboxRunsInReader;
  /** A folder's real path (symlinks followed), or null when it is not there. Defaults to the file system's. */
  realFolder?: (folder: string) => string | null;
  now: () => number;
}

/** The one refusal for a folder the person has not trusted: it says not to get around it. */
export const folderUntrusted = (folder: string, why = "") =>
  new InboxError("folder_untrusted", `${folder} is not a trusted folder, and only the person can trust one.${why ? ` ${why}` : ""} Do not start another agent or use another folder instead. Ask the person in your chat, in one line that names ${folder}, to start one thread there with New thread.`);

/**
 * The name on a coordinator's messages (`coordinator_note.name`, drawn in place of "You"): only the name the person
 * gave it from the window, never anything its agent can set (the chat's thread name is the agent's), and never a
 * name that reads as the person; else "Coordinator".
 */
export function coordinatorNoteName(c: Pick<InboxCoordinator, "name">): string {
  const name = cleanLine(c.name, 80);
  const visible = name?.replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
  return name && visible && !readsAsYou(visible) ? name : "Coordinator";
}

const realOrNull = (folder: string): string | null => {
  try {
    return realpathSync(folder);
  } catch {
    return null;
  }
};
const within = (folder: string, root: string) => folder === root || folder.startsWith(root.endsWith("/") ? root : `${root}/`);

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });

/** A live entry of this coordinator's for the thread: else `thread_not_managed`. */
function ownLive(c: InboxCoordinator, threadId: string): InboxCoordinatorThread {
  const entry = c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m));
  if (!entry) throw new InboxError("thread_not_managed", notOnListWords(c, threadId));
  return entry;
}

/** An agent named from its host ("Claude Code", "Grok Bot"), never a name it gave itself. */
const hostAgentName = (host: string) => (Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : host);

/** How many threads it opened (a start, or a send to an agent already running) are still open, from the record. */
export const coordinatorStartsOf = (c: InboxCoordinator) => ({ open: c.managed.filter((m) => m.how !== "adopted" && isLiveEntry(m)).length });

/** Conductor has its own cloud choice. Other workers are selected separately on each computer. */
function workerAllowed(c: InboxCoordinator, machine: string | undefined, agent: string): boolean {
  const { workers, cloud } = coordinatorSettings(c);
  if (agent === "conductor") return !cloud || cloud.providers.includes("conductor");
  return !workers || workers.some((w) => w.machine === machine && w.agent === agent);
}

/** Shared by `start` and `person`. Only an explicit worker selection supplies a fallback after the chat agent. */
export function coordinatorWorkerDefault(c: InboxCoordinator, machine: string | undefined, chat: string | null, offered: (agent: string) => boolean): string | null {
  const { starts_with, workers } = coordinatorSettings(c);
  const selected = (agent: string | null) => agent && workerAllowed(c, machine, agent) ? agent : null;
  const usual = coordinatorStartsWithNow(selected(starts_with), selected(chat), offered);
  if (usual || !workers) return usual;
  const startable = coordinatorStartAgents(offered);
  return workers.find((w) => w.machine === machine && w.agent !== "conductor" && startable.includes(w.agent))?.agent ?? null;
}

/**
 * The kinds a linked computer can start now. Its `agents` are every kind its Inbox knows how to start; `workers` says
 * which are installed and signed in there. One it has not checked yet stays, as does all an older Inbox names.
 */
export function kindsReadyThere(said: { agents?: unknown; workers?: unknown; workersPending?: unknown }): string[] {
  const kinds = (Array.isArray(said.agents) ? said.agents : []).filter((k): k is string => typeof k === "string");
  if (!Array.isArray(said.workers)) return kinds;
  const workers = new Map((said.workers as NonNullable<CoordinatorWorkerOffers["workers"]>).map((w) => [w.agent, !w.code && !w.notStartable]));
  return kinds.filter((k) => workers.get(k) ?? said.workersPending === true);
}

export function createCoordinatorRun(deps: CoordinatorRunDeps) {
  const noteOf = (c: InboxCoordinator, kind: "start" | "send" | "tell") => ({ coordinator: c.id, name: coordinatorNoteName(c), host: deps.threadOwner(c.thread_id)?.host ?? null, kind });
  const real = (folder: string) => (deps.realFolder ?? realOrNull)(folder);
  /** A cloud agent paired with this Inbox, by the cloud agents store: a cloud-shaped id and host alone never make one. */
  const pairedCloud = (s: { session: string; host: string }) => isInboxCloudSession(s.session) && isInboxCloudHost(s.host) && deps.pairedCloud?.(s.session) === true;
  /** Each start's own idempotency key, so two in the same millisecond are two sends, not a replay. */
  let sends = 0;

  /** The person's "Looks after" (one project, or all): null when the place is within it, else its projects' names. */
  const outsideLooksAfter = (c: InboxCoordinator, inside: (p: { id: string; root: string }) => boolean): string | null => {
    const looks = coordinatorSettings(c).looks_after;
    if (looks === "all") return null;
    const projects = deps.projects();
    if (projects.some((p) => looks.includes(p.id) && inside(p))) return null;
    return looksNames(c);
  };
  /** Every project it looks after, by name: this computer's, then the linked ones'. */
  const looksNames = (c: InboxCoordinator): string => {
    const settings = coordinatorSettings(c);
    const here = settings.looks_after === "all" ? [] : settings.looks_after.map((id) => deps.projects().find((p) => p.id === id)?.name ?? id);
    return [...here, ...coordinatorLinked(settings).map(linkedProjectName)].join(", ");
  };
  const looksAfterError = (names: string, what: string) => new InboxError("not_looked_after", `The person asked you to look after ${names} only; ${what} is not in it.`);
  /**
   * `start_in` for a start: the place the coordinator's own session runs in (its chat's launch, which did not fall back
   * to the background), when that place can run the agent; else none, so "Start new agents in" decides. Never a refusal.
   */
  const ownStartIn = (c: InboxCoordinator, agent: string): { start_in?: InboxStartInPlace | "boat" } => {
    const own = deps.chatLaunch ? deps.chatLaunch(c.thread_id) : deps.root(c.thread_id)?.launch;
    const place: InboxStartInPlace | "boat" | null = !own ? null : own.boat ? "boat" : inboxLaunchInRex(own) ? "rex" : inboxLaunchInT3(own) ? "t3" : inboxLaunchInOrca(own) ? "orca" : null;
    // On boat: only while it is linked still (else where the setting says, never a refusal).
    if (place === "boat" && deps.boatLinked?.() !== true) return {};
    return place && deps.startsIn?.(place, agent) === true ? { start_in: place } : {};
  };
  /** `--in boat`: on a boat machine, refused with why (the agent, or boat not linked). Absent: `ownStartIn`. */
  const askedStartIn = (ask: CoordinatorRunAsk, c: InboxCoordinator, agent: string): { start_in?: InboxStartInPlace | "boat" | "inbox" } => {
    // A linked owner sends "local" when its coordinator may not use boat. We choose the runtime here.
    const local = deps.fromLinked && ask.in === "local";
    if (ask.in === undefined || local) {
      const own = ownStartIn(c, agent);
      // An absent start_in also falls back to boat if the agent is unavailable locally. Make the local choice explicit.
      if ((local || coordinatorSettings(c).cloud?.providers.includes("boat") === false) && (!own.start_in || own.start_in === "boat"))
        return { start_in: deps.localStartIn?.(agent) ?? "inbox" };
      return own;
    }
    if (ask.in.trim().toLowerCase() !== "boat") throw bad("in", "boat, or leave it out to start it where agents start now.");
    if (deps.startsIn?.("boat", agent) !== true) throw new InboxError("agent_unavailable", `${INBOX_HOST_NAMES[agent as keyof typeof INBOX_HOST_NAMES] ?? agent} can't run on boat. Start it without --in, or pick an agent that runs there: claude-code or codex.`);
    if (deps.boatLinked?.() !== true) throw new InboxError("boat_not_linked", "boat isn't linked on this computer, so nothing was started. Ask the person to link their boat account in the Inbox: Settings → Cloud agents. Or start it without --in.");
    return { start_in: "boat" };
  };

  /** New thread's Send for a start or a send, held as `how` under the coordinator's newest chat message. */
  const opened = async (c: InboxCoordinator, session: string, t: number, how: "started" | "sent", send: () => ReturnType<CoordinatorRunDeps["start"]>) => {
    const from = deps.newestChatMessage(c.thread_id, session);
    const was = deps.inboxes?.realInboxOf(c.thread_id);
    const sent = await send();
    deps.coordinators.add(c.id, { thread_id: sent.thread_id, how, from_message_id: from }, new Date(t));
    if (was && !sent.replayed) deps.inboxes!.keepWith(c.thread_id, sent.thread_id, was);
    return sent;
  };

  /**
   * The running agents it may open a thread to (`agents`, and `send`'s check): New thread's To list (`sessions`, its
   * projects as To groups them, a cloud agent under its home), inside "Looks after" (a paired cloud agent always), less its own chat's session, another
   * coordinator's chat session, and a session working on a thread another coordinator holds.
   */
  const reachable = (c: InboxCoordinator) => {
    const coordinators = deps.coordinators.list().filter(isLiveCoordinator);
    const own = deps.threadOwner(c.thread_id)?.session ?? null;
    const chats = new Set(coordinators.filter((o) => o.id !== c.id).map((o) => deps.threadOwner(o.thread_id)?.session).filter(Boolean));
    const held = new Map<string, string>();
    for (const o of coordinators) {
      if (o.id === c.id) continue;
      for (const m of o.managed.filter(isLiveEntry)) {
        const owner = deps.threadOwner(m.thread_id)?.session;
        if (owner && !held.has(owner)) held.set(owner, m.thread_id);
      }
    }
    const looks = coordinatorSettings(c).looks_after;
    const all = (deps.sessions?.() ?? []).flatMap((group) => group.sessions.map((s) => ({ s, project: group.project })));
    /** Whose session it is: refused for its own, another coordinator's chat, or one on another coordinator's thread. */
    const whose = (session: string): InboxError | null => {
      if (session === own) return new InboxError("own_session", "That is your own session. Running agents you can write to: plannotator inbox coordinator agents.");
      if (chats.has(session)) return new InboxError("already_coordinator", "That session is another coordinator's chat agent. Coordinators do not write to each other.");
      const thread = held.get(session);
      if (thread) return new InboxError("thread_held", `That agent works on ${thread}, which another coordinator looks after. The person can ask it to release the thread.`, { thread });
      return null;
    };
    /**
     * Where it works: refused outside "Looks after" (a project To groups it under; a folder no project has is outside
     * unless it looks after everything). A paired cloud agent is every coordinator's, wherever its home is (the owner,
     * 2026-12-06: "Cloud agents are always available to any coordinator").
     */
    const outside = (s: { session: string; host: string }, project: { id: string | null; name: string }): InboxError | null => {
      if (pairedCloud(s)) return null;
      if (looks === "all" || (project.id !== null && looks.includes(project.id))) return null;
      return looksAfterError(looksNames(c), project.name);
    };
    return { all, whose, outside };
  };

  const agents = (ask: CoordinatorRunAsk, c: InboxCoordinator) => {
    const { all, whose, outside } = reachable(c);
    const runsIn = deps.runsIn?.() ?? (() => null);
    const inWords = (session: string, host: string | null) => {
      const runs = runsIn(session, host);
      return runs ? inboxRunsInWords(runs) : null;
    };
    const you = deps.threadOwner(c.thread_id);
    const you_run_in = you ? inWords(you.session, you.host) : null;
    const list = all
      .filter(({ s, project }) => !whose(s.session) && !outside(s, project))
      .map(({ s, project }) => ({ session: s.session, name: s.label ?? hostAgentName(s.host), host: s.host, project: project.name, cloud: pairedCloud(s), busy: s.busy, runs_in: inWords(s.session, s.host) }))
      .filter((a) => (!ask.project || a.project === ask.project) && holdsWords(ask.text, a.name, a.host, a.runs_in));
    const rowText = (a: (typeof list)[number]) => [a.session, a.name, a.host, a.project, a.cloud ? "cloud" : a.runs_in && `in ${a.runs_in}`, a.busy && "busy"].filter(Boolean).join(" · ");
    const none = ask.project || ask.text ? "No running agent you can write to matches." : "No running agent you can write to. Start one: plannotator inbox coordinator start.";
    // One that is free can start at once, so those come first.
    const page = coordinatorPage(list.map((a) => ({ id: a.session, text: rowText(a), rank: a.busy ? 1 : 0 })), {
      command: "agents",
      filter: { project: ask.project, text: ask.text },
      after: ask.after,
      counts: () => `${list.length.toLocaleString("en-US")} running agents you can write to, ${list.filter((a) => a.busy).length.toLocaleString("en-US")} busy. By project: ${tallyWords(list.map((a) => a.project))}. Free ones come first.`,
    });
    const text = list.length || ask.after !== undefined ? coordinatorPageLines(page, ask.after, "agents").join("\n") : none;
    return { text: you_run_in && ask.after === undefined ? `You run in ${you_run_in}.\n${text}` : text, json: { you_run_in, agents: list } };
  };

  /** A new thread to an agent already running: New thread's Send with that session in To, marked as the coordinator's. */
  const send = async (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => {
    // A session's shape, checked by the route (`coordinatorAskOf`) before it gets here.
    const to = ask.to!.trim();
    const name = cleanLine(ask.name, COORDINATOR_RUN_LIMITS.name);
    if (!name) throw bad("name", "a short name the person will know the thread by.");
    const body = cleanLines(ask.body, COORDINATOR_RUN_LIMITS.body);
    if (!body) throw bad("body", "what you want done and what done means.");
    const t = deps.now();
    // The same words to the same agent while that thread is still yours: the thread it already sent (a retry), never a
    // second one, whatever changed since (its session ended, it left "Looks after"): the send went through. Once that
    // thread is done or released, the same words open a new one, under a key chained from it, so a retry of that send
    // lands on it too. Worked out before any refusal.
    const held = (thread: string) => (deps.coordinators.get(c.id) ?? c).managed.some((m) => m.thread_id === thread && isLiveEntry(m));
    const replayed = (thread: string) => {
      const counts = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c);
      return { text: `Already sent: ${thread} · ${name}. Nothing new was sent.`, json: { thread, name, to, replayed: true, started_open: counts.open } };
    };
    const base = `coordinator-${c.id}-send-${createHash("sha256").update(`${to}\n${name}\n${body}`).digest("hex").slice(0, 24)}`;
    let key = base;
    for (let prev = deps.threadByKey?.(key) ?? null; prev; prev = deps.threadByKey?.(key) ?? null) {
      if (held(prev)) return replayed(prev);
      key = `${base}-after-${prev}`;
    }
    const { all, whose, outside } = reachable(c);
    const refused = whose(to);
    if (refused) throw refused;
    const found = all.find(({ s }) => s.session === to);
    if (!found) throw new InboxError("session_not_live", `${to} is not a running agent here now. Running agents you can write to: plannotator inbox coordinator agents.`);
    const away = outside(found.s, found.project);
    if (away) throw away;
    const host = found.s.host;
    const sent = await opened(c, session, t, "sent", () => deps.start({ to: { host, session: to }, body, thread_name: name, idempotency_key: key }, noteOf(c, "send")));
    // The same send at the same moment: the first wrote the thread, so this one is its replay (nothing logged twice).
    if (sent.replayed) return replayed(sent.thread_id);
    const label = found.s.label ?? hostAgentName(host);
    deps.coordinators.log(c.id, { kind: "started", thread_id: sent.thread_id, text: `${name} (${label})` }, new Date(t));
    const after = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c);
    const json = { thread: sent.thread_id, name, to, agent: label, host, project: sent.project?.name ?? found.project.name, cloud: isInboxCloudHost(host), started_open: after.open };
    return { text: `Sent ${sent.thread_id} · ${name} · to ${label} in ${json.project} · ${after.open} started ${after.open === 1 ? "thread" : "threads"} open.`, json };
  };

  /** The projects it looks after on this computer, with the one its own chat is in. */
  const projects = (c: InboxCoordinator) => {
    const looks = coordinatorSettings(c).looks_after;
    const here = deps.root(c.thread_id)?.project_id ?? null;
    const list = deps
      .projects()
      .filter((p) => looks === "all" || looks.includes(p.id))
      .map((p) => ({ id: p.id, name: p.name, folder: p.root, your_chat_is_here: p.id === here }));
    const head = looks === "all" ? "You look after every project on this computer." : "You look after these projects only.";
    const text = [head, ...list.map((p) => [p.name, p.id, p.folder, p.your_chat_is_here && "your chat is here"].filter(Boolean).join(" · "))].join("\n");
    return { text, json: { looks_after: looks === "all" ? "all" : "some", projects: list } };
  };

  const instructions = (c: InboxCoordinator) => {
    const text = c.instructions?.text ?? null;
    const files = (c.files ?? []).map(({ name, path, size }) => ({ name, path, size }));
    return { text: [text ?? "The person wrote no instructions for you.", coordinatorFilesLines(files)].filter(Boolean).join("\n\n"), json: { instructions: text, at: c.instructions?.at ?? null, files } };
  };

  const who = (c: InboxCoordinator) => ({ id: c.id, name: c.name ?? null, host: deps.threadOwner(c.thread_id)?.host ?? null });
  const machineNamed = (named: string): { id: string; name: string } => {
    const all = deps.linked?.machines() ?? [];
    const wanted = named.trim().toLowerCase();
    const found = all.filter((m) => m.id === named.trim() || m.name.toLowerCase() === wanted);
    if (found.length === 1) return found[0]!;
    const names = all.map((m) => (all.filter((o) => o.name === m.name).length > 1 ? `${m.name} (${m.id})` : m.name)).join(", ");
    throw new InboxError("computer_not_found", found.length ? `More than one linked computer is named ${shellQuoted(named)}. Give its id: ${found.map((m) => m.id).join(", ")}.` : `No linked computer is named ${shellQuoted(named)}. ${names ? `Linked: ${names}.` : "No computer is linked to this one."}`);
  };

  /** A start on a linked computer: its own Inbox checks and starts it there; this one holds the thread. */
  const startLinked = async (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string, agent: string, machine: { id: string; name: string }) => {
    // With a list of projects, only that computer's ticked ones: it checks the start against them itself (`only`).
    const only = coordinatorSettings(c).looks_after === "all" ? undefined : coordinatorLinked(coordinatorSettings(c)).filter((one) => one.machine === machine.id).map((one) => one.project);
    if (only?.length === 0) throw looksAfterError(looksNames(c), machine.name);
    const inbox = deps.inboxes?.realInboxOf(c.thread_id);
    const t = deps.now();
    const from = deps.newestChatMessage(c.thread_id, session);
    const { verb, name, body, project, folder, model, effort } = ask;
    // A previous Inbox refuses an unfamiliar place instead of silently starting on boat.
    const place = ask.in ?? (coordinatorSettings(c).cloud?.providers.includes("boat") === false ? "local" : undefined);
    const asked = deps.linked!.ask(machine.id, { op: "run", coordinator: who(c), verb, agent, name, body, project, folder, model, effort, in: place, from: ask.from, only, ...(inbox && deps.inboxes!.said() ? { inbox, inbox_set: deps.inboxes!.places.shared() } : {}), idempotency_key: `coordinator-${c.id}-${t}-${++sends}` });
    const answer = await asked.catch((error) => {
      // No answer: it may have started, and is then taken on as that computer says so.
      if (error instanceof InboxError && error.code === "machine_offline") deps.linked!.look(c.id, machine.id);
      throw error;
    });
    const json = (answer.json ?? {}) as Record<string, unknown>;
    if (typeof json.thread !== "string" || !/^[A-Za-z0-9_]{1,80}$/.test(json.thread)) throw new InboxError("machine_offline", `${machine.name} did not say which thread it started. Look there before you try again.`);
    const thread = json.thread;
    const label = cleanLine(name, COORDINATOR_RUN_LIMITS.name) ?? thread;
    // A reading may have taken it on before this answer came.
    const known = deps.coordinators.get(c.id)?.managed.some((m) => m.thread_id === thread) === true;
    deps.coordinators.add(c.id, { thread_id: thread, how: "started", from_message_id: from, machine: machine.id }, new Date(t));
    if (inbox) deps.inboxes!.keepWith(c.thread_id, thread, inbox, machine.id);
    if (!known) deps.coordinators.log(c.id, { kind: "started", thread_id: thread, text: `${label} (${agent}, on ${machine.name})` }, new Date(t));
    await deps.linked!.refresh(c.id);
    const after = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c);
    const where = typeof json.project === "string" ? ` in ${json.project}` : "";
    return { text: `Started ${thread} · ${label} · ${agent}${where} on ${machine.name} · ${after.open} started ${after.open === 1 ? "thread" : "threads"} open.${startsFrom(json.starts_from)}${ask.from !== undefined && !json.starts_from ? ` ${machine.name} has an older Inbox that does not know --from: it starts from the checkout there as it is.` : ""}`, json: { ...json, computer: machine.name, started_open: after.open } };
  };

  /** A tell, stop, restart or close of a thread on a linked computer, run there; null for one on this computer. */
  const actLinked = async (ask: CoordinatorRunAsk, c: InboxCoordinator): Promise<{ text: string; json: Record<string, unknown> } | null> => {
    const entry = c.managed.find((m) => m.thread_id === ask.thread && m.machine && !m.released_at && (ask.verb === "close" || isLiveEntry(m)));
    if (!entry) return null;
    const name = deps.linked?.machines().find((m) => m.id === entry.machine)?.name;
    if (!name) throw new InboxError("machine_offline", `${ask.thread} is on a computer that is not linked to this one any more. Nothing was done.`);
    const answer = await deps.linked!.ask(entry.machine!, { op: "run", coordinator: who(c), verb: ask.verb, thread: ask.thread, text: ask.text, to: ask.to, ...(ask.asker ? { asker: ask.asker } : {}), ...(entry.done_at ? { done: true } : {}) });
    const text = typeof answer.text === "string" ? answer.text : "Done.";
    const json = (answer.json ?? {}) as Record<string, unknown>;
    const kind = ask.verb === "tell" ? "told" : ask.verb === "stop" && json.stopped === true ? "stopped" : ask.verb === "restart" && json.restarted === true ? "restarted" : ask.verb === "close" && json.closed === true ? "closed" : null;
    if (kind) deps.coordinators.log(c.id, { kind, thread_id: entry.thread_id, text: kind === "told" ? cleanLines(ask.text, COORDINATOR_RUN_LIMITS.body) ?? "" : text }, new Date(deps.now()));
    await deps.linked!.refresh(c.id);
    return { text: `On ${name}: ${text}`, json: { ...json, computer: name } };
  };

  /** The linked computers' projects it looks after: all of them, or the ticked ones. */
  const linkedProjects = async (c: InboxCoordinator): Promise<{ lines: string[]; computers: Record<string, unknown>[] }> => {
    const all = coordinatorSettings(c).looks_after === "all";
    const ticked = coordinatorLinked(coordinatorSettings(c));
    const said = await Promise.all(
      (deps.linked?.machines() ?? []).filter((m) => all || ticked.some((one) => one.machine === m.id)).map(async (m) => {
        try {
          const said = await deps.linked!.ask(m.id, { op: "projects", workers: true });
          const list = said.projects;
          const there = (Array.isArray(list) ? list : []).filter((p): p is { id: string; name: string; folder: string } => !!p && [p.id, p.name, p.folder].every((v) => typeof v === "string")).filter((p) => all || ticked.some((one) => one.machine === m.id && one.project === p.id));
          const agents = kindsReadyThere(said).filter((k) => workerAllowed(c, m.id, k));
          const head = agents.length ? `On ${m.name} (start there with --computer ${shellQuoted(m.name)}; it takes ${agents.join(", ")}):` : `On ${m.name} (no workers available there):`;
          return { lines: [head, ...there.map((p) => `${p.name} · ${p.id} · ${p.folder}`)], computer: { name: m.name, id: m.id, agents, projects: there } };
        } catch (error) {
          const why = error instanceof InboxError && error.code === "machine_needs_update" ? error.message : `${m.name} is away now, so its projects are not listed.`;
          return { lines: [why], computer: { name: m.name, id: m.id, error: why } };
        }
      }),
    );
    return { lines: said.flatMap((one) => one.lines), computers: said.map((one) => one.computer) };
  };

  /** The folder files under a project this Inbox already has (a worktree under its repository's). */
  const inKnownProject = async (folder: string): Promise<boolean> => {
    const root = (await deps.projectRootOf?.(folder).catch(() => null)) ?? folder;
    const at = real(root) ?? root;
    return deps.projects().some((p) => (real(p.root) ?? p.root) === at);
  };

  const start = async (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => {
    // The fixed kinds, and Antigravity only while New thread offers it (unless its off switch is set): read per start.
    const offered = (kind: string) => deps.offered?.(kind) === true;
    const there = ask.computer !== undefined ? machineNamed(ask.computer) : null;
    const machine = there?.id ?? deps.selfId?.();
    const startable = coordinatorStartAgents(offered).filter((kind) => workerAllowed(c, machine, kind));
    // A linked computer checks its own offers. A kind selected there need not also be offered here.
    const available = (kind: string) => !!(there && c.settings?.workers) || startable.includes(kind);
    const agent = ask.agent ?? coordinatorWorkerDefault(c, machine, deps.threadOwner(c.thread_id)?.host ?? null, available);
    if (agent && !workerAllowed(c, machine, agent)) throw new InboxError("agent_unavailable", "The person did not select this worker on that computer. Choose a worker from this coordinator’s settings.");
    if (!agent && !startable.length) throw new InboxError("agent_unavailable", "No worker is selected on that computer for this coordinator.");
    if (!agent) throw bad("agent", `which agent to start: ${startable.join(", ")}.`);
    if (ask.in?.trim().toLowerCase() === "boat" && coordinatorSettings(c).cloud?.providers.includes("boat") === false)
      throw new InboxError("agent_unavailable", "The person turned off boat for this coordinator. Start the worker without --in.");
    if (there) {
      if (ask.in === "local") throw bad("in", "boat, or leave it out to start it where agents start now.");
      return startLinked(ask, c, session, agent, there);
    }
    if (!startable.includes(agent)) throw bad("agent", `one of ${startable.join(", ")}.`);
    if ((ask.project === undefined) === (ask.folder === undefined)) throw bad("project", "a project (--project) or a folder (--folder), one of them.");
    const name = cleanLine(ask.name, COORDINATOR_RUN_LIMITS.name);
    if (!name) throw bad("name", "a short name the person will know the thread by.");
    const body = cleanLines(ask.body, COORDINATOR_RUN_LIMITS.body);
    if (!body) throw bad("body", "the goal and what done means.");
    // The launch engine checks both against what the agent offers (its own words name what it takes).
    const choice: { model?: string; effort?: string } = {};
    for (const field of ["model", "effort"] as const) {
      if (ask[field] === undefined) continue;
      const value = cleanLine(ask[field], 200);
      if (!value) throw bad(field, `the ${field} to start it with, or leave it out.`);
      choice[field] = value;
    }
    // Where it runs, asked before anything else is: a refusal names what to do.
    const startIn = askedStartIn(ask, c, agent);
    const t = deps.now();
    let launch: Record<string, unknown>;
    let folder: string;
    let outside: string | null;
    if (ask.project !== undefined) {
      const wanted = ask.project.trim().toLowerCase();
      const found = deps.projects().filter((p) => p.id === ask.project || p.name.toLowerCase() === wanted);
      if (found.length !== 1) throw new InboxError("project_not_found", found.length ? `More than one project is named ${ask.project}. Give its id as --project: ${found.map((p) => `${p.id} (${p.root})`).join(", ")}.` : `No project named ${ask.project} on this computer. Use --folder with its path.`);
      launch = { agent, project_id: found[0]!.id, ...choice, ...startIn };
      // Where the agent really runs: the trust check asks about that folder, not a link to it.
      folder = real(found[0]!.root) ?? found[0]!.root;
      outside = outsideLooksAfter(c, (p) => p.id === found[0]!.id);
    } else {
      const typed = ask.folder!.trim();
      const expanded = typed === "~" ? deps.home : typed.startsWith("~/") ? `${deps.home}/${typed.slice(2)}` : typed;
      // The real folder (symlinks followed) is both what is checked and what is launched; one not there goes on as
      // typed, for the launch's own words.
      folder = real(expanded) ?? expanded;
      launch = { agent, folder, ...choice, ...startIn };
      outside = outsideLooksAfter(c, (p) => within(folder, real(p.root) ?? p.root));
      // A worktree beside its repository is that project's too, as the Inbox files its threads.
      if (outside !== null && deps.projectRootOf) {
        const root = await deps.projectRootOf(folder).catch(() => null);
        if (root !== null) outside = outsideLooksAfter(c, (p) => (real(p.root) ?? p.root) === (real(root) ?? root));
      }
    }
    if (outside !== null) throw looksAfterError(outside, ask.project ?? ask.folder!);
    // Only the person trusts a folder (New thread's Trust and start): a start there is refused, and nothing is written.
    // On boat it works in its machine's own copy: nothing on this computer to trust.
    if (startIn.start_in !== "boat" && deps.trusts(agent, folder) === false) throw folderUntrusted(folder);
    if (deps.fromLinked && (startIn.start_in === "boat" || !deps.fromLinked.keepsTrust(agent)) && !(await inKnownProject(folder)))
      throw folderUntrusted(folder, `From another computer ${agent} starts only in a project this computer's Inbox has.`);
    const sent = await opened(c, session, t, "started", () => deps.start({ to: { launch }, body, ...(ask.from !== undefined ? { start_at: ask.from } : {}), ...(ask.inbox ? { inbox: ask.inbox } : {}), thread_name: name, idempotency_key: ask.idempotency_key ?? `coordinator-${c.id}-${t}-${++sends}` }, noteOf(c, "start")));
    deps.coordinators.log(c.id, { kind: "started", thread_id: sent.thread_id, text: `${name} (${agent})` }, new Date(t));
    const after = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c);
    const branch = sent.launch?.branch;
    const json = { thread: sent.thread_id, name, agent, project: sent.project?.name ?? null, state: sent.launch?.state ?? "starting", started_open: after.open, ...(branch ? { branch } : {}), ...(sent.launch?.starts_from ? { starts_from: sent.launch.starts_from } : {}) };
    return { text: `Started ${sent.thread_id} · ${name} · ${agent}${json.project ? ` in ${json.project}` : ""} · ${after.open} started ${after.open === 1 ? "thread" : "threads"} open.${branch ? ` In a git repository its commits come back as the branch ${branch}.` : ""}${startsFrom(json.starts_from)}`, json };
  };

  /** Whom a tell is for: the agent the thread belongs to, or the one `to` names there. Never the coordinator itself. */
  const toldAgent = (threadId: string, to: string | undefined, me: string): ThreadAgent => {
    const others = deps.agents.others(threadId, me);
    const names = others.length ? ` Agents there: ${others.map((one) => shellQuoted(one.name)).join(", ")}.` : "";
    if (to !== undefined) {
      const named = to.trim();
      const is = (name: string) => name.trim().toLowerCase() === named.toLowerCase();
      const by = [others.filter((agent) => agent.session === named), others.filter((agent) => is(agent.name)), others.filter((agent) => agent.also?.some(is))].find((found) => found.length > 0) ?? [];
      if (by.length > 1) throw new InboxError("agent_ambiguous", `${shellQuoted(named)} means more than one agent in ${threadId}. Nothing was sent. Name one: ${by.map((agent) => (by.some((other) => other !== agent && is(other.name) && is(agent.name)) ? `${agent.session} (${shellQuoted(agent.name)})` : shellQuoted(agent.name))).join(", ")}.`);
      const one = by[0];
      if (!one) throw new InboxError("agent_not_in_thread", `No other agent in ${threadId} is named ${shellQuoted(named)}. Nothing was sent.${names}`);
      return one;
    }
    const agent = deps.agents.now(threadId);
    if (!agent) throw new InboxError("no_agent", `${threadId} has no agent. Nothing was sent.`);
    if (deps.agents.isMe(agent.session, me)) throw new InboxError("own_session", `${threadId} is your own thread, so a tell would come back to you. Nothing was sent.${names}${others.length ? " Name one with --to." : ""}`);
    return agent;
  };

  const tell = (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => {
    const threadId = ask.thread!;
    ownLive(c, threadId);
    const body = cleanLines(ask.text, COORDINATOR_RUN_LIMITS.body);
    if (!body) throw bad("text", "your words for the thread.");
    const t = deps.now();
    const agent = toldAgent(threadId, ask.to, session);
    if (ask.asker?.some((me) => deps.agents.isMe(agent.session, me))) throw new InboxError("own_session", `You are ${threadId}'s own agent, so a tell would come back to you. Nothing was sent.`);
    // A note starts a stopped agent again: never one the person stopped.
    const stopped = personStoppedRefusal(deps.launches?.run(threadId, agent.session) ?? null);
    if (stopped) throw stopped;
    if (deps.mayWake && !deps.mayWake(threadId, agent.session)) throw launchOff();
    const name = deps.agents.nameOf(threadId, agent);
    const machine = deps.agents.machineOf(threadId, agent.session);
    const to = agent.host ? { host: agent.host, session: agent.session, ...(machine ? { machine } : {}) } : null;
    const note = deps.tell(threadId, { body, to, ...(to ? {} : { answers: agent.session }), coordinator_note: noteOf(c, "tell") });
    if (!note) throw new InboxError("thread_not_found", `${threadId} is not a thread on this computer.`);
    deps.coordinators.log(c.id, { kind: "told", thread_id: threadId, text: body }, new Date(t));
    const json = { thread: threadId, to: { name, session: agent.session }, delivered: "queued", message: note.id };
    if (deps.agents.ended(threadId, agent.session)) return { text: `Left for ${name} in ${threadId}, but its session has ended: it reads this only if that session is opened again.`, json: { ...json, ended: true } };
    const held = deps.heldUp?.(agent.session) ?? null;
    if (held) return { text: `Left for ${name} in ${threadId}, but ${heldUpWords(held)}.`, json: { ...json, held_up: held.by } };
    return { text: `Told ${name} in ${threadId}. It gets it as its next turn.`, json };
  };

  /** A thread has one coordinator at a time: the second is told whose it is. */
  const heldError = (who: string, details: Record<string, unknown> = {}) => new InboxError("thread_held", `${who} looks after that thread. The person can ask it to release the thread.`, details);

  /** A thread of a linked computer joins it: that computer records it, then it holds it as one it started there. */
  const adoptLinked = async (ask: CoordinatorRunAsk, c: InboxCoordinator, machineId: string) => {
    const threadId = ask.thread!;
    const machine = deps.linked?.machines().find((m) => m.id === machineId);
    if (!machine) throw new InboxError("machine_offline", "That thread is on a computer that is not linked to this one. Nothing was done.");
    const only = coordinatorSettings(c).looks_after === "all" ? undefined : coordinatorLinked(coordinatorSettings(c)).filter((one) => one.machine === machine.id).map((one) => one.project);
    if (only?.length === 0) throw looksAfterError(looksNames(c), machine.name);
    const refusal = addRefusal(deps.coordinators.list(), c.id, threadId);
    if (refusal) {
      const { code, message, ...details } = refusal;
      throw new InboxError(code, message, details);
    }
    const answer = await deps.linked!.ask(machine.id, { op: "run", coordinator: who(c), verb: "hand", thread: threadId, ...(only ? { only } : {}) });
    const name = typeof (answer.json as { name?: unknown } | undefined)?.name === "string" ? ((answer.json as { name: string }).name) : threadId;
    const at = new Date(deps.now());
    const already = c.managed.some((m) => m.thread_id === threadId && isLiveEntry(m));
    deps.coordinators.add(c.id, { thread_id: threadId, how: "adopted", from_message_id: null, machine: machine.id, ...(ask.handed ? { handed: true } : {}) }, at);
    if (!already) deps.coordinators.log(c.id, { kind: "adopted", thread_id: threadId, text: name }, at);
    await deps.linked!.refresh(c.id);
    return { text: `Adopted ${threadId} on ${machine.name}.`, json: { thread: threadId, state: "adopted", computer: machine.name } };
  };

  const adopt = async (ask: CoordinatorRunAsk, c: InboxCoordinator) => {
    const threadId = ask.thread!;
    if (ask.handed && ask.computer && deps.linked) return adoptLinked(ask, c, ask.computer);
    const root = deps.root(threadId);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `${threadId} is not a thread on this computer. A coordinator looks after this computer's threads only.`);
    if (root.ghost_of) throw new InboxError("ghost_thread", `${threadId} is another agent's copy of a thread (Swarm), not a thread of its own.`);
    if (threadId === c.thread_id) throw new InboxError("already_coordinator", "That thread is your own chat.");
    const outside = outsideLooksAfter(c, (p) => p.id === root.project_id);
    if (outside !== null) throw looksAfterError(outside, threadId);
    const refusal = addRefusal(deps.coordinators.list(), c.id, threadId);
    if (refusal) {
      const { code, message, ...details } = refusal;
      if (code !== "thread_held") throw new InboxError(code, message, details);
      const holder = deps.coordinators.get(details.coordinator_id!);
      const name = holder && (holder.name ?? deps.root(holder.thread_id)?.thread_name);
      throw heldError(name ? `The coordinator ${shellQuoted(name)}` : "Another coordinator", details);
    }
    const far = await deps.linkedHolder?.(root);
    if (far?.away) throw new InboxError("thread_held", `A coordinator on ${far.computer} started that thread, and ${far.computer} is away now, so whether it still looks after it is not known. Try again once that computer is back.`);
    if (far) throw heldError(`${far.name ? `The coordinator ${shellQuoted(far.name)}` : "A coordinator"} on ${far.computer}`);
    const already = c.managed.some((m) => m.thread_id === threadId && isLiveEntry(m));
    const at = new Date(deps.now());
    deps.coordinators.add(c.id, { thread_id: threadId, how: "adopted", from_message_id: null, ...(ask.handed ? { handed: true } : {}) }, at);
    if (!already) deps.coordinators.log(c.id, { kind: "adopted", thread_id: threadId, text: root.thread_name ?? root.subject ?? threadId }, at);
    return { text: already ? `You already look after ${threadId}.` : `Adopted ${threadId}.`, json: { thread: threadId, state: "adopted", started_open: coordinatorStartsOf(deps.coordinators.get(c.id) ?? c).open } };
  };

  const letGo = async (ask: CoordinatorRunAsk, c: InboxCoordinator, verb: "release" | "done") => {
    const threadId = ask.thread!;
    const entry = ownLive(c, threadId);
    const at = new Date(deps.now());
    if (verb === "release") {
      deps.coordinators.release(c.id, threadId, at);
      deps.coordinators.log(c.id, { kind: "released", thread_id: threadId, text: deps.root(threadId)?.thread_name ?? threadId }, at);
    } else deps.coordinators.done(c.id, threadId, at, deps.root(threadId)?.thread_name ?? threadId);
    const unread = verb === "done" ? await deps.unread?.done(c, entry) : undefined;
    const json = { ...unread?.json, thread: threadId, state: verb === "release" ? "released" : "done", started_open: coordinatorStartsOf(deps.coordinators.get(c.id) ?? c).open };
    return { text: verb === "release" ? `Released ${threadId}. It and its agent go on unchanged.` : `Marked ${threadId} done. It is off your open list; archiving stays the person's.${unread?.text ? ` ${unread.text}` : ""}`, json };
  };

  const stops = deps.launches
    ? createCoordinatorStop({
        launches: deps.launches,
        ownLive,
        name: (threadId) => deps.root(threadId)?.thread_name ?? threadId,
        agent: (threadId) => {
          const agent = deps.agents.now(threadId);
          return agent && { session: agent.session, name: deps.agents.nameOf(threadId, agent) };
        },
        handedOn: deps.handedOn,
        // A restart's note is a tell, logged as told. It goes to the root launch's own session (`to`), never
        // whoever wrote last there.
        note: (c, threadId, body, to) => {
          const t = deps.now();
          const note = deps.tell(threadId, { body, to, coordinator_note: noteOf(c, "tell") });
          if (note) deps.coordinators.log(c.id, { kind: "told", thread_id: threadId, text: body }, new Date(t));
          return note;
        },
        log: (c, kind, threadId, text) => void deps.coordinators.log(c.id, { kind, thread_id: threadId, text }, new Date(deps.now())),
      })
    : null;

  const close = deps.closing
    ? createCoordinatorClose({
        ...deps.closing,
        coordinators: () => deps.coordinators.list(),
        threadOwner: deps.threadOwner,
        threadAgent: deps.agents.now,
        name: (threadId) => deps.root(threadId)?.thread_name ?? threadId,
        log: (c, threadId, text) => void deps.coordinators.log(c.id, { kind: "closed", thread_id: threadId, text }, new Date(deps.now())),
      })
    : null;

  return async (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string): Promise<{ text: string; json: Record<string, unknown> }> => {
    if (ask.verb === "start") return start(ask, c, session);
    if (ask.verb === "agents") return agents(ask, c);
    if (ask.verb === "send") return send(ask, c, session);
    if (ask.verb === "projects") {
      const here = projects(c);
      if (!deps.linked) return here;
      const { lines, computers } = await linkedProjects(c);
      return lines.length ? { text: [here.text, ...lines].join("\n"), json: { ...here.json, computers } } : here;
    }
    if (ask.verb === "instructions") return instructions(c);
    if (ask.verb === "tell" || ask.verb === "stop" || ask.verb === "restart" || ask.verb === "close") {
      const there = await actLinked(ask, c);
      if (there) return there;
    }
    if (ask.verb === "tell") return tell(ask, c, session);
    if (ask.verb === "adopt") return adopt(ask, c);
    if (ask.verb === "close") {
      if (!close) throw new InboxError("validation_error", "verb: close is not taken by this Inbox.", { field: "verb" });
      return close(c, ask.thread!);
    }
    if (ask.verb === "stop" || ask.verb === "restart") {
      if (ask.verb === "restart" && deps.launchOn?.() === false) throw launchOff();
      if (!stops) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
      if (ask.verb === "stop") return stops.stop(c, ask.thread!);
      const words = ask.text === undefined ? null : cleanLines(ask.text, COORDINATOR_RUN_LIMITS.body);
      return stops.restart(c, ask.thread!, words);
    }
    return letGo(ask, c, ask.verb);
  };
}
