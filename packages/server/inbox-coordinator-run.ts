/**
 * The coordinator's verbs that run threads (`plannotator inbox coordinator start | tell | adopt | release | done`, and
 * `stop | restart` in inbox-coordinator-stop.ts),
 * behind the experimental switch `coordinator` (docs/agent-guides/inbox-coordinator.md). Called by the commands' route
 * (inbox-coordinator-agent.ts) after its guards: the switch is on, this computer's own request, and the caller is the
 * session that owns a live coordinator's chat now. Bun only (the Inbox).
 *
 * - `start` is New message's own Send with a new session in To (inbox-compose.ts `startForCoordinator`, then the
 *   launch engine's `prepare` and `begin`), never a field for where or how: it starts where the coordinator's own
 *   session runs (its chat's launch: Rex, T3 Code or Orca, `start_in`) when that place can run its agent; else, and
 *   for a coordinator in the background or one whose own start fell back, where "Start new agents in" says. Never a
 *   refusal for the place. Its permission mode is the person's setting. Refused for a folder its agent does not trust
 *   (`folder_untrusted`, asked of the real folder the launch gets, symlinks followed): only the person trusts a
 *   folder. Its first message is marked
 *   `coordinator_note` (the wake and the window say it is the coordinator's, under the name the person gave it).
 * - `start` and `adopt` stay inside the person's "Looks after" (`not_looked_after`).
 * - `tell` is an Inbox note to the thread's agent (store `tellAsCoordinator`), never the person's words; refused for an
 *   agent the person stopped (a note would start it again).
 * - Limits (`COORDINATOR_RUN_LIMITS`): open threads it started, at most the person's "At most open at once"
 *   (`settings.max_open`); 30 starts in any 24 hours; one tell per thread a minute. Adopted threads never count as
 *   starts. Each refusal says when it works again. A start is counted from its checks, before its first await, so two
 *   at once cannot both pass a cap; a start that fails gives its place back.
 * Every text is cleaned and cut as the record's fields are (coordinator-fields.ts).
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isInboxCloudHost, isInboxCloudSession } from "@plannotator/core/inbox-cloud";
import { INBOX_HOST_NAMES, inboxLaunchInOrca, inboxLaunchInRex, inboxLaunchInT3, type InboxComposeProject, type InboxLaunchRecord, type InboxMessage, type InboxStartInPlace } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { addRefusal, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, coordinatorStartAgents } from "@plannotator/shared/inbox/coordinator-fields";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { coordinatorSettings, type InboxCoordinatorStore } from "./inbox-coordinators";
import { readsAsYou } from "./inbox-sessions";
import { createCoordinatorStop, personStoppedRefusal, type CoordinatorLaunches } from "./inbox-coordinator-stop";

export const COORDINATOR_RUN_VERBS = ["projects", "instructions", "start", "agents", "send", "tell", "adopt", "release", "done", "stop", "restart"] as const;
export type CoordinatorRunVerb = (typeof COORDINATOR_RUN_VERBS)[number];
export const isCoordinatorRunVerb = (verb: string): verb is CoordinatorRunVerb => (COORDINATOR_RUN_VERBS as readonly string[]).includes(verb);


export const COORDINATOR_RUN_LIMITS = {
  /** Starts in any 24 hours, per coordinator. */
  starts_per_day: 30,
  /** The store keeps the released starts of this long (inbox-coordinators.ts `STARTS_DAY_MS`). */
  day_ms: 24 * 60 * 60_000,
  /** One tell per thread in this long. */
  tell_ms: 60_000,
  /** Characters: a started thread's name, its first message, a tell. */
  name: 120,
  body: 8000,
} as const;

export interface CoordinatorRunAsk {
  verb: CoordinatorRunVerb;
  thread?: string;
  agent?: string;
  project?: string;
  folder?: string;
  name?: string;
  body?: string;
  text?: string;
  /** `send`: the running agent's session. */
  to?: string;
}

export interface CoordinatorRunDeps {
  coordinators: InboxCoordinatorStore;
  /** A thread's root on this computer (`store.message(threadId)` when it is a root), or null. */
  root: (threadId: string) => InboxMessage | null;
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** This computer's projects. */
  projects: () => { id: string; name: string; root: string }[];
  /**
   * The root of the project a folder files under (the Inbox's own rule, inbox-project-root.ts: a linked worktree is its
   * repository's), or null when it cannot be told. Absent: a folder is a project's only inside its root.
   */
  projectRootOf?: (folder: string) => Promise<string | null>;
  /** Whether the agent starts in the folder without a trust prompt; null: no such agent here. */
  trusts: (agent: string, folder: string) => boolean | null;
  /** Whether New message offers the agent now (its host's `offered()`): a COORDINATOR_WHEN_OFFERED kind is started only then. Absent: never. */
  offered?: (agent: string) => boolean;
  /** Whether `place` can run the agent (inbox-launch-start-in.ts `startInTakes` of its host). Absent: never, so a start goes where the setting says. */
  startsIn?: (place: InboxStartInPlace, agent: string) => boolean;
  /** New message's To list (inbox-compose.ts `sessionsModel`): the live sessions, by project. Absent: none, so `agents` lists none and `send` is refused. */
  sessions?: () => InboxComposeProject[];
  /** The thread a Send with this idempotency key wrote (store `personThreadByKey`), or null: a retried `send` answers it. */
  threadByKey?: (key: string) => string | null;
  /**
   * Whether the session is a cloud agent paired with this Inbox (the cloud agents store, never the session's own id or
   * host, which a local program could choose). Absent: none is.
   */
  pairedCloud?: (session: string) => boolean;
  /** The person's home folder (a `~/…` folder). */
  home: string;
  /** New message's Send with a new session in To, marked as the coordinator's; `replayed`: its key had written the thread already. */
  start: (body: Record<string, unknown>, note: NonNullable<InboxMessage["coordinator_note"]>) => Promise<{ thread_id: string; project?: { name: string }; replayed?: boolean; launch?: { state: string } }>;
  tell: (threadId: string, input: { body: string; to: { host: string; session: string } | null; coordinator_note: NonNullable<InboxMessage["coordinator_note"]> }) => InboxMessage | null;
  /** The newest message the coordinator's agent wrote in its chat: a thread it starts hangs under it. */
  newestChatMessage: (chatId: string, session: string) => string | null;
  /** The launch of the chat's agent now (after a switch, not the root's), or null. Absent: the root's. */
  chatLaunch?: (chatId: string) => InboxLaunchRecord | null;
  /** The launch engine's Stop, Try again and run line for a thread (inbox-coordinator-stop.ts). Absent: `stop` and `restart` are refused. */
  launches?: CoordinatorLaunches;
  /** A folder's real path (symlinks followed), or null when it is not there. Defaults to the file system's. */
  realFolder?: (folder: string) => string | null;
  now: () => number;
}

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
const iso = (ms: number) => new Date(ms).toISOString();
const inWords = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.ceil(ms / 1000))} s` : ms < 90 * 60_000 ? `${Math.ceil(ms / 60_000)} min` : `${Math.ceil(ms / 3_600_000)} h`);

/** A live entry of this coordinator's for the thread: else `thread_not_managed`. */
function ownLive(c: InboxCoordinator, threadId: string): InboxCoordinatorThread {
  const entry = c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m));
  if (!entry) throw new InboxError("thread_not_managed", `${threadId} is not on your list of threads. Your threads: plannotator inbox coordinator list.`);
  return entry;
}

/** An agent named from its host ("Claude Code", "Grok Bot"), never a name it gave itself. */
const hostAgentName = (host: string) => (Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : host);

/** Threads it opened (a start, or a send to an agent already running) still open, and those of the last 24 hours (oldest first), from the record. */
export function coordinatorStartsOf(c: InboxCoordinator, now: number) {
  const started = c.managed.filter((m) => m.how !== "adopted");
  const open = started.filter(isLiveEntry).length;
  const today = started.map((m) => Date.parse(m.added_at)).filter((at) => Number.isFinite(at) && now - at < COORDINATOR_RUN_LIMITS.day_ms).sort((a, b) => a - b);
  return { open, limit: coordinatorSettings(c).max_open, today };
}

export function createCoordinatorRun(deps: CoordinatorRunDeps) {
  const noteOf = (c: InboxCoordinator, kind: "start" | "send" | "tell") => ({ coordinator: c.id, name: coordinatorNoteName(c), host: deps.threadOwner(c.thread_id)?.host ?? null, kind });
  const real = (folder: string) => (deps.realFolder ?? realOrNull)(folder);
  /** A cloud agent paired with this Inbox, by the cloud agents store: a cloud-shaped id and host alone never make one. */
  const pairedCloud = (s: { session: string; host: string }) => isInboxCloudSession(s.session) && isInboxCloudHost(s.host) && deps.pairedCloud?.(s.session) === true;
  /** Starts past their checks and not yet written to the record, per coordinator: two at once cannot both pass a cap. */
  const reserved = new Map<string, number[]>();
  /** Each start's own idempotency key, so two in the same millisecond are two sends, not a replay. */
  let sends = 0;

  /** The person's "Looks after" (one project, or all): null when the place is within it, else its projects' names. */
  const outsideLooksAfter = (c: InboxCoordinator, inside: (p: { id: string; root: string }) => boolean): string | null => {
    const looks = coordinatorSettings(c).looks_after;
    if (looks === "all") return null;
    const projects = deps.projects();
    if (projects.some((p) => looks.includes(p.id) && inside(p))) return null;
    return looks.map((id) => projects.find((p) => p.id === id)?.name ?? id).join(", ");
  };
  const looksAfterError = (names: string, what: string) => new InboxError("not_looked_after", `The person asked you to look after ${names} only; ${what} is not in it.`);
  /**
   * `start_in` for a start: the place the coordinator's own session runs in (its chat's launch, which did not fall back
   * to the background), when that place can run the agent; else none, so "Start new agents in" decides. Never a refusal.
   */
  const ownStartIn = (c: InboxCoordinator, agent: string): { start_in?: InboxStartInPlace } => {
    const own = deps.chatLaunch ? deps.chatLaunch(c.thread_id) : deps.root(c.thread_id)?.launch;
    const place: InboxStartInPlace | null = !own ? null : inboxLaunchInRex(own) ? "rex" : inboxLaunchInT3(own) ? "t3" : inboxLaunchInOrca(own) ? "orca" : null;
    return place && deps.startsIn?.(place, agent) === true ? { start_in: place } : {};
  };

  /** The person's open cap and the day's, for a start or a send: the record as it is now, and those still on their way to it. */
  const capsCheck = (c: InboxCoordinator, t: number) => {
    const pending = reserved.get(c.id) ?? [];
    const starts = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c, t);
    const open = starts.open + pending.length;
    const today = [...starts.today, ...pending].sort((a, b) => a - b);
    if (open >= starts.limit) {
      throw new InboxError("starts_full", `You have ${open} threads you started or sent open, the most the person allows at once (${starts.limit}). Mark one done or release it to start another.`, { limit: starts.limit });
    }
    if (today.length >= COORDINATOR_RUN_LIMITS.starts_per_day) {
      const wait = today[today.length - COORDINATOR_RUN_LIMITS.starts_per_day]! + COORDINATOR_RUN_LIMITS.day_ms - t;
      throw new InboxError("starts_today_full", `You started or sent ${COORDINATOR_RUN_LIMITS.starts_per_day} threads in the last 24 hours, the most a day. It works again in ${inWords(wait)}.`, { retry_after_s: Math.ceil(wait / 1000) });
    }
  };

  /**
   * New message's Send for a start or a send, held as `how` under the coordinator's newest chat message. Its place is
   * reserved before the first await (so two at once cannot both pass a cap) and given back when it fails.
   */
  const opened = async (c: InboxCoordinator, session: string, t: number, how: "started" | "sent", send: () => ReturnType<CoordinatorRunDeps["start"]>) => {
    const from = deps.newestChatMessage(c.thread_id, session);
    reserved.set(c.id, [...(reserved.get(c.id) ?? []), t]);
    try {
      const sent = await send();
      deps.coordinators.add(c.id, { thread_id: sent.thread_id, how, from_message_id: from }, new Date(t));
      return sent;
    } finally {
      const left = (reserved.get(c.id) ?? []).filter((at, i, all) => i !== all.indexOf(t));
      if (left.length) reserved.set(c.id, left);
      else reserved.delete(c.id);
    }
  };

  /**
   * The running agents it may open a thread to (`agents`, and `send`'s check): New message's To list (`sessions`, its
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
      return looksAfterError(looks.map((id) => deps.projects().find((p) => p.id === id)?.name ?? id).join(", "), project.name);
    };
    return { all, whose, outside };
  };

  const agents = (c: InboxCoordinator) => {
    const { all, whose, outside } = reachable(c);
    const list = all
      .filter(({ s, project }) => !whose(s.session) && !outside(s, project))
      .map(({ s, project }) => ({ session: s.session, name: s.label ?? hostAgentName(s.host), host: s.host, project: project.name, cloud: pairedCloud(s), busy: s.busy }));
    const text = list.length
      ? list.map((a) => [a.session, a.name, a.host, a.project, a.cloud && "cloud", a.busy && "busy"].filter(Boolean).join(" · ")).join("\n")
      : "No running agent you can write to. Start one: plannotator inbox coordinator start.";
    return { text, json: { agents: list } };
  };

  /** A new thread to an agent already running: New message's Send with that session in To, marked as the coordinator's. */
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
      const counts = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c, t);
      return { text: `Already sent: ${thread} · ${name}. Nothing new was sent.`, json: { thread, name, to, replayed: true, started_open: counts.open, started_limit: counts.limit } };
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
    capsCheck(c, t);
    const host = found.s.host;
    const sent = await opened(c, session, t, "sent", () => deps.start({ to: { host, session: to }, body, thread_name: name, idempotency_key: key }, noteOf(c, "send")));
    // The same send at the same moment: the first wrote the thread, so this one is its replay (nothing logged twice).
    if (sent.replayed) return replayed(sent.thread_id);
    const label = found.s.label ?? hostAgentName(host);
    deps.coordinators.log(c.id, { kind: "started", thread_id: sent.thread_id, text: `${name} (${label})` }, new Date(t));
    const after = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c, t);
    const json = { thread: sent.thread_id, name, to, agent: label, host, project: sent.project?.name ?? found.project.name, cloud: isInboxCloudHost(host), started_open: after.open, started_limit: after.limit, starts_today: after.today.length };
    return { text: `Sent ${sent.thread_id} · ${name} · to ${label} in ${json.project} · ${after.open} of ${after.limit} started threads open.`, json };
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
    return { text: text ?? "The person wrote no instructions for you.", json: { instructions: text, at: c.instructions?.at ?? null } };
  };

  const start = async (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string) => {
    const agent = ask.agent ?? coordinatorSettings(c).starts_with ?? undefined;
    // The fixed kinds, and Antigravity only while New message offers it (unless its off switch is set): read per start.
    const startable = coordinatorStartAgents((kind) => deps.offered?.(kind) === true);
    if (!agent) throw bad("agent", `which agent to start: ${startable.join(", ")}.`);
    if (!startable.includes(agent)) throw bad("agent", `one of ${startable.join(", ")}.`);
    if ((ask.project === undefined) === (ask.folder === undefined)) throw bad("project", "a project (--project) or a folder (--folder), one of them.");
    const name = cleanLine(ask.name, COORDINATOR_RUN_LIMITS.name);
    if (!name) throw bad("name", "a short name the person will know the thread by.");
    const body = cleanLines(ask.body, COORDINATOR_RUN_LIMITS.body);
    if (!body) throw bad("body", "the goal and what done means.");
    const t = deps.now();
    capsCheck(c, t);
    let launch: Record<string, unknown>;
    let folder: string;
    let outside: string | null;
    if (ask.project !== undefined) {
      const wanted = ask.project.trim().toLowerCase();
      const found = deps.projects().filter((p) => p.id === ask.project || p.name.toLowerCase() === wanted);
      if (found.length !== 1) throw new InboxError("project_not_found", found.length ? `More than one project is named ${ask.project}. Give its id as --project: ${found.map((p) => `${p.id} (${p.root})`).join(", ")}.` : `No project named ${ask.project} on this computer. Use --folder with its path.`);
      launch = { agent, project_id: found[0]!.id, ...ownStartIn(c, agent) };
      // Where the agent really runs: the trust check asks about that folder, not a link to it.
      folder = real(found[0]!.root) ?? found[0]!.root;
      outside = outsideLooksAfter(c, (p) => p.id === found[0]!.id);
    } else {
      const typed = ask.folder!.trim();
      const expanded = typed === "~" ? deps.home : typed.startsWith("~/") ? `${deps.home}/${typed.slice(2)}` : typed;
      // The real folder (symlinks followed) is both what is checked and what is launched; one not there goes on as
      // typed, for the launch's own words.
      folder = real(expanded) ?? expanded;
      launch = { agent, folder, ...ownStartIn(c, agent) };
      outside = outsideLooksAfter(c, (p) => within(folder, real(p.root) ?? p.root));
      // A worktree beside its repository is that project's too, as the Inbox files its threads.
      if (outside !== null && deps.projectRootOf) {
        const root = await deps.projectRootOf(folder).catch(() => null);
        if (root !== null) outside = outsideLooksAfter(c, (p) => (real(p.root) ?? p.root) === (real(root) ?? root));
        // Asked again after the wait: another start may have taken the last place meanwhile.
        capsCheck(c, t);
      }
    }
    if (outside !== null) throw looksAfterError(outside, ask.project ?? ask.folder!);
    // Only the person trusts a folder (New message's Trust and start): a start there is refused, and nothing is written.
    if (deps.trusts(agent, folder) === false) throw new InboxError("folder_untrusted", `${agent} does not trust ${ask.project ?? ask.folder} yet. Only the person can trust a folder: ask them to start one thread there from New message once.`);
    const sent = await opened(c, session, t, "started", () => deps.start({ to: { launch }, body, thread_name: name, idempotency_key: `coordinator-${c.id}-${t}-${++sends}` }, noteOf(c, "start")));
    deps.coordinators.log(c.id, { kind: "started", thread_id: sent.thread_id, text: `${name} (${agent})` }, new Date(t));
    const after = coordinatorStartsOf(deps.coordinators.get(c.id) ?? c, t);
    const json = { thread: sent.thread_id, name, agent, project: sent.project?.name ?? null, state: sent.launch?.state ?? "starting", started_open: after.open, started_limit: after.limit, starts_today: after.today.length };
    return { text: `Started ${sent.thread_id} · ${name} · ${agent}${json.project ? ` in ${json.project}` : ""} · ${after.open} of ${after.limit} started threads open.`, json };
  };

  /** One note to a thread's agent a minute (a `tell`, or a restart's words): else refused, with when it works again. */
  const tellGate = (c: InboxCoordinator, threadId: string, t: number) => {
    const last = (c.activity ?? []).filter((a) => a.kind === "told" && a.thread_id === threadId).at(-1);
    const since = last ? t - Date.parse(last.at) : Number.POSITIVE_INFINITY;
    if (since < COORDINATOR_RUN_LIMITS.tell_ms) {
      const wait = COORDINATOR_RUN_LIMITS.tell_ms - since;
      throw new InboxError("rate_limited", `One tell per thread a minute. It works again in ${inWords(wait)}.`, { retry_after_s: Math.ceil(wait / 1000) });
    }
  };

  const tell = (ask: CoordinatorRunAsk, c: InboxCoordinator) => {
    const threadId = ask.thread!;
    ownLive(c, threadId);
    const body = cleanLines(ask.text, COORDINATOR_RUN_LIMITS.body);
    if (!body) throw bad("text", "your words for the thread.");
    const t = deps.now();
    tellGate(c, threadId, t);
    // A note starts a stopped agent again: never one the person stopped.
    const stopped = personStoppedRefusal(deps.launches?.run(threadId) ?? null);
    if (stopped) throw stopped;
    const owner = deps.threadOwner(threadId);
    const note = deps.tell(threadId, { body, to: owner?.host ? { host: owner.host, session: owner.session } : null, coordinator_note: noteOf(c, "tell") });
    if (!note) throw new InboxError("thread_not_found", `${threadId} is not a thread on this computer.`);
    deps.coordinators.log(c.id, { kind: "told", thread_id: threadId, text: body }, new Date(t));
    const next = iso(t + COORDINATOR_RUN_LIMITS.tell_ms);
    return { text: `Told ${threadId}. Its agent gets it as its next turn.`, json: { thread: threadId, delivered: "queued", message: note.id, next_tell_after: next } };
  };

  const adopt = (ask: CoordinatorRunAsk, c: InboxCoordinator) => {
    const threadId = ask.thread!;
    const root = deps.root(threadId);
    if (!root || root.thread_id !== root.id) throw new InboxError("thread_not_found", `${threadId} is not a thread on this computer. A coordinator looks after this computer's threads only.`);
    if (root.ghost_of) throw new InboxError("ghost_thread", `${threadId} is another agent's copy of a thread (Swarm), not a thread of its own.`);
    if (threadId === c.thread_id) throw new InboxError("already_coordinator", "That thread is your own chat.");
    const outside = outsideLooksAfter(c, (p) => p.id === root.project_id);
    if (outside !== null) throw looksAfterError(outside, threadId);
    const refusal = addRefusal(deps.coordinators.list(), c.id, threadId);
    if (refusal) {
      const { code, message, ...details } = refusal;
      throw new InboxError(code, code === "thread_held" ? "Another coordinator looks after that thread. The person can ask it to release the thread." : message, details);
    }
    const already = c.managed.some((m) => m.thread_id === threadId && isLiveEntry(m));
    const at = new Date(deps.now());
    deps.coordinators.add(c.id, { thread_id: threadId, how: "adopted", from_message_id: null }, at);
    if (!already) deps.coordinators.log(c.id, { kind: "adopted", thread_id: threadId, text: root.thread_name ?? root.subject ?? threadId }, at);
    return { text: already ? `You already look after ${threadId}.` : `Adopted ${threadId}.`, json: { thread: threadId, state: "adopted", started_open: coordinatorStartsOf(deps.coordinators.get(c.id) ?? c, deps.now()).open } };
  };

  const letGo = (ask: CoordinatorRunAsk, c: InboxCoordinator, verb: "release" | "done") => {
    const threadId = ask.thread!;
    ownLive(c, threadId);
    const at = new Date(deps.now());
    if (verb === "release") deps.coordinators.release(c.id, threadId, at);
    else deps.coordinators.done(c.id, threadId, at);
    deps.coordinators.log(c.id, { kind: verb === "release" ? "released" : "done", thread_id: threadId, text: deps.root(threadId)?.thread_name ?? threadId }, at);
    const json = { thread: threadId, state: verb === "release" ? "released" : "done", started_open: coordinatorStartsOf(deps.coordinators.get(c.id) ?? c, deps.now()).open };
    return { text: verb === "release" ? `Released ${threadId}. It and its agent go on unchanged.` : `Marked ${threadId} done. It is off your open list; archiving stays the person's.`, json };
  };

  const stops = deps.launches
    ? createCoordinatorStop({
        launches: deps.launches,
        ownLive,
        name: (threadId) => deps.root(threadId)?.thread_name ?? threadId,
        // A restart's note is a tell: it counts toward one a minute, and is logged as told. It goes to the root launch's
        // own session (`to`), never the thread's owner now.
        note: (c, threadId, body, to) => {
          const t = deps.now();
          tellGate(c, threadId, t);
          const note = deps.tell(threadId, { body, to, coordinator_note: noteOf(c, "tell") });
          if (note) deps.coordinators.log(c.id, { kind: "told", thread_id: threadId, text: body }, new Date(t));
          return note;
        },
        log: (c, kind, threadId, text) => void deps.coordinators.log(c.id, { kind, thread_id: threadId, text }, new Date(deps.now())),
      })
    : null;

  return async (ask: CoordinatorRunAsk, c: InboxCoordinator, session: string): Promise<{ text: string; json: Record<string, unknown> }> => {
    if (ask.verb === "start") return start(ask, c, session);
    if (ask.verb === "agents") return agents(c);
    if (ask.verb === "send") return send(ask, c, session);
    if (ask.verb === "projects") return projects(c);
    if (ask.verb === "instructions") return instructions(c);
    if (ask.verb === "tell") return tell(ask, c);
    if (ask.verb === "adopt") return adopt(ask, c);
    if (ask.verb === "stop" || ask.verb === "restart") {
      if (!stops) throw new InboxError("validation_error", `verb: ${ask.verb} is not taken by this Inbox.`, { field: "verb" });
      if (ask.verb === "stop") return stops.stop(c, ask.thread!);
      const words = ask.text === undefined ? null : cleanLines(ask.text, COORDINATOR_RUN_LIMITS.body);
      return stops.restart(c, ask.thread!, words);
    }
    return letGo(ask, c, ask.verb);
  };
}
