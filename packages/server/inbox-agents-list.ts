/**
 * Plannotator Inbox: each machine's agents, for the sidebar's Agents section (design record "Agents sidebar
 * section", Option A, PR 1 of 4: the data only). Pure: the list model (packages/server/inbox.ts `listModel`)
 * gathers the evidence from the live sessions (inbox-sessions.ts), the launches (inbox-launch.ts) and its own rows,
 * and this decides who is listed, in which state, and in what order.
 *
 * Who is an agent:
 *  - every live session;
 *  - every session that owns a thread waiting on the person (Stopped on you, Holding up work, Waiting on you), ended
 *    or not: the thread's owner as a plain reply would reach it (`store.threadOwner`);
 *  - every session that ended in the last `INBOX_AGENTS_ENDED_DAYS` days (it was heard from since that day's midnight on
 *    this machine's clock; kept in memory, so an Inbox restart forgets those): the window's sidebar leaves them out,
 *    and the list's Agents view names their threads' agent with them;
 *  - every session the Inbox launched whose launch is not deleted and whose thread is not archived (of a scheduled
 *    thread, only its newest run's: an earlier run's session is listed only while live). One that is
 *    stopped is idle (a reply starts it again); one whose start failed or whose CLI is gone has ended.
 *
 * A launched agent's id is its launch's id, so it keeps its place while its session moves from the placeholder
 * (`launch:<id>`) to the real one; every other agent's id is its session.
 *
 * One conversation, one agent: a conversation that goes on under a new session id (inbox-continuations.ts, a poll's
 * `continues`) is listed once, as the live session that stands in for the old id. The old id's launch and its
 * waiting threads are that agent's, and an old id that no longer polls is no agent of its own (nor "ended today":
 * it did not end). The agent says which ids its conversation continues (`continues`), so the window finds its
 * threads under them. An old id that still polls keeps its own row here (both conversations may go on), unless the
 * host handed it over to the live session (`handed_over`): then it is that agent's, as a gone one is.
 *
 * The order is fixed (owner, 2026-11-15: "each agent stays where it first appeared"): the newest first seen first,
 * ties by session id, never by state or by when it was last heard. First seen is the earliest of what this machine
 * knows of it and of the sessions its conversation continues (a resumed session keeps its place): the first start its
 * connection said or kept (a plugin reload's later start never moves it), its launch, the first message it wrote or
 * got, and what was kept on disk (inbox-first-seen.ts, so an Inbox restart moves nothing). Each machine orders its own
 * agents, so every window, linked machine and phone shows a machine's group in the same order.
 *
 * The cap: at most `INBOX_AGENTS_LISTED_MAX` per machine, `total` counting them all and `ended_today` those of them
 * that ended today (`InboxAgentsEvidence.today`). Past it the
 * agents waiting on the person stay, then the newest live ones, then the newest ended; the kept ones keep their
 * order. Another machine's group comes from its own list (the door's `threads`, read by its PeerLink), capped again
 * here, so a merged list is never longer than the cap per machine.
 *
 * Names (the window's ladder, packages/inbox/agents/model.ts `agentRowName`): `label`, `title` (the host's own title
 * for the session) and `first_thread` (the thread it got first, with that thread's name as it read when first kept: a
 * rename or deletion of the thread later changes neither). A session started for a Board card has the card's title for
 * it; one that ran already has no `first_thread` when that thread is a card's: the name would be another piece of work's.
 */

import type { InboxAgentMoved } from "@plannotator/core/inbox-cloud-accounts";
import { basename } from "node:path";
import type { InboxFirstSeen } from "./inbox-first-seen";
import { INBOX_AGENT_FACES_KEPT, INBOX_AGENTS_LISTED_MAX, inboxAgentBadge, inboxBadgeIdsChecked, inboxCardsEndedChecked, inboxAgentNamesChecked, inboxRunsInChecked, readInboxAgentFaces, type InboxAgent, type InboxLaunchInner, type InboxAgentsGroup, type InboxRunState } from "@plannotator/core/inbox-types";
import type { T3ThreadFacts } from "./inbox-t3-turns";
import type { HostFacts } from "./inbox-host-facts";
import { contextPercentOf, effortLevelOf, modelIdOf, runsOnOf, type InboxAgentSession } from "./inbox-sessions";
import { withAgentStatusMark } from "./inbox-agent-mark";
import { inboxCloudFactsChecked } from "@plannotator/shared/inbox/cloud-facts";

/** A launched session (inbox-launch.ts `agents`). */
export interface InboxAgentLaunch {
  boat?: InboxAgent["boat"];
  /** How full its conversation is, in percent, for one that doesn't say it through the mod (on boat). */
  context?: number;
  launch_id: string;
  session: string;
  thread_id: string;
  host: string;
  project_id: string;
  started_at: string;
  /** The host started it (`session_ref`). */
  started: boolean;
  run: InboxRunState | null;
  /**
   * Its `failed` line is a turn that ended in an error (`InboxRun.turn_error`): its session runs on, so it is no
   * failed start and never ended. Absent: false.
   */
  turn_error?: boolean;
  /** Who stopped its session (`stoppedBy` in inbox-launch.ts); null for one that only reads stopped. */
  stopped?: "you" | "other" | null;
  /** Its scratch folder's name; null in a project. */
  scratch: string | null;
  /** A routine's run (its root is a run divider). */
  scheduled?: boolean;
  /** Started in T3 Code: the agent and model T3 runs its thread on. */
  inner?: InboxLaunchInner;
  /** It runs in a Rex tab whose pane the Inbox never learned, so it offers no Stop. */
  rex?: boolean;
  /** It runs in T3 Code, which has no Stop from outside: no Stop. */
  t3?: boolean;
  /** The T3 Code thread id for a launch running in T3 Code (`session_ref`). */
  t3_thread?: string;
  /** It runs as an Orca chat, which has no public Stop: no Stop. */
  orca?: boolean;
  /** The Inbox only resumed it (the saved line's Resume): a session it did not start, so it offers no Delete. */
  adopted?: boolean;
}

/** One thread waiting on the person, by the session that owns it. */
export interface InboxAgentWait {
  thread_id: string;
  session: string;
  host: string | null;
  project: { id: string; name: string };
  /** The thread's latest agent activity (ISO). */
  at: string;
}

export interface InboxAgentsEvidence {
  /** The live sessions, and the ended ones heard from in the last `INBOX_AGENTS_ENDED_DAYS` days (`live.agentSessions`). */
  sessions: InboxAgentSession[];
  /** The start of today (ms): an ended session last heard before it ended on an earlier day (`ended_today`). Absent: today's only were given. */
  today?: number;
  launches: InboxAgentLaunch[];
  /** The threads in Stopped on you, Holding up work or Waiting on you, with their owner. */
  waits: InboxAgentWait[];
  /** Launched threads that are archived: their agent is done, and not listed unless it is live. */
  archived: ReadonlySet<string>;
  /** Whether a T3 Code thread is settled (settled, archived, or deleted in T3). */
  t3Settled?: (thread: string) => boolean;
  /** What a session's own program said of it, for one whose connection does not poll (inbox-host-facts.ts). */
  hostFactsOf?: (session: string) => HostFacts | null;
  /** What T3 Code says of the agent that runs `session` there; null for one not in T3 or when T3 does not say. */
  t3FactsOf?: (session: string, host: string | null) => T3ThreadFacts | null;
  /** A session's project from its root (`id` null for a folder with no project), or from where it last wrote; null when unknown. */
  projectOf: (root: string | null, session: string) => { id: string | null; name: string } | null;
  /** A project by id, as the person sees it (a combined project's head). */
  projectById: (id: string) => { id: string; name: string } | null;
  /** When this Inbox last heard from a session it does not hold in memory (an Inbox tool call); null when never. */
  lastHeardOf: (session: string) => number | null;
  /** The live session standing in for `session` (its conversation goes on there); null when it is live itself or nobody continues it. */
  continuedBy: (session: string) => string | null;
  /** Every session id `session`'s conversation continues, nearest first. */
  continuesOf: (session: string) => string[];
  /** The thread the first of `sessions` to get one got first (`store.firstThreadsBySession`), with that message's time; null when none. */
  firstThreadOf?: (sessions: readonly string[]) => { id: string; name: string | null; at: string } | null;
  /** A thread's name as the list shows it (its short name, else its subject); null when unknown. */
  threadNameOf?: (threadId: string) => string | null;
  /** The title of the Board card a thread began with; null for any other thread. */
  cardTitleOf?: (threadId: string) => string | null;
  /**
   * A launched session's title from its own host (Antigravity's ACP title update, inbox-launch-antigravity.ts), for a
   * launch no live session names; null when none. Absent: none.
   */
  launchTitleOf?: (launch: InboxAgentLaunch) => string | null;
  /**
   * What is kept of each session across restarts (inbox-first-seen.ts): read for each listed agent and the sessions
   * its conversation continues, and given what this list worked out. Absent: nothing kept.
   */
  kept?: Pick<InboxFirstSeen, "get" | "note">;
  /** The Board cards' agent sessions this Inbox knows ended (`cardAgentEnded` in inbox-sessions.ts). Absent: none. */
  cardSessions?: readonly { session: string; ended: boolean }[];
  /** Now (epoch ms), for `kept`. Default Date.now. */
  now?: () => number;
  /** The Inboxes an agent is in, once there are several: then the cap is each one's. */
  inboxesOf?: ((session: string, projectId: string | null, threadId: string | null) => readonly string[]) | null;
  /** The same as they are kept, when a deleted one is among them (`inboxes_kept`). */
  keptOf?: (session: string) => readonly string[] | null;
  /** This machine's records, before the cap so badges also reach agents with no listed row. */
  movedOf?: (session: string) => InboxAgentMoved | undefined;
  runsIn?: (session: string, host: string | null, full: boolean) => InboxAgent["runs_in"];
  /** Labels are shown (this computer's owner). */
  labels: boolean;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The start of the day `now` falls in, on this machine's clock (ms). */
export function inboxStartOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** How many days of ended sessions the agents list keeps, today included (the list's Agents view names them). */
export const INBOX_AGENTS_ENDED_DAYS = 7;

/** The start of the first day the agents list keeps ended sessions from: `INBOX_AGENTS_ENDED_DAYS - 1` days before today's. */
export function inboxAgentsEndedSince(now: number): number {
  const day = new Date(inboxStartOfDay(now));
  day.setDate(day.getDate() - (INBOX_AGENTS_ENDED_DAYS - 1));
  return day.getTime();
}

/** A folder's project as the person reads it: `id` null and the folder's name when the Inbox has none. */
export function inboxFolderProject(root: string): { id: null; name: string } {
  return { id: null, name: basename(root) || root };
}

const STATES: ReadonlySet<string> = new Set<InboxAgent["state"]>(["waiting", "working", "idle", "ended"]);
const ms = (at: string | null | undefined) => {
  const t = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(t) ? t : null;
};
const earliest = (...times: (number | null | undefined)[]) => {
  const known = times.filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  return known.length > 0 ? Math.min(...known) : null;
};
/** Who stays past the cap: waiting on the person, then live, then ended. */
const keepRank = (agent: InboxAgent) => (agent.state === "waiting" ? 0 : agent.state === "ended" ? 2 : 1);

/**
 * This machine's agents (one group, no `machine`): who is listed, how, and in what order, capped. `keep`: an agent past
 * the cap it answers true for goes in `past_cap`. `apart`: panel-only rows never displace an ordinary agent.
 */
export function inboxAgentsGroup(evidence: InboxAgentsEvidence, cap = INBOX_AGENTS_LISTED_MAX, keep?: (agent: InboxAgent) => boolean, scope?: { apart: (agent: InboxAgent, listed: ReadonlySet<string>) => boolean; machineRead: boolean }): InboxAgentsGroup {
  const bySession = new Map<string, InboxAgent>();
  const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
  /** First seen (ms) by the agent's key in `bySession`; absent: only its threads say. */
  const seen = new Map<string, number>();

  for (const entry of evidence.sessions) {
    const continues = entry.live ? evidence.continuesOf(entry.session) : [];
    bySession.set(entry.session, {
      id: entry.session,
      session: entry.session,
      ...(continues.length > 0 ? { continues } : {}),
      host: entry.host,
      ...(entry.runtime ? { runtime: entry.runtime } : {}),
      ...(evidence.labels && entry.label ? { label: entry.label } : {}),
      ...(evidence.labels && entry.title ? { title: entry.title } : {}),
      project: evidence.projectOf(entry.root, entry.session),
      state: !entry.live ? "ended" : entry.busy === true ? "working" : "idle",
      ...(entry.inboxOff ? { inbox_off: true as const } : {}),
      waiting: 0,
      live: entry.live,
      started_at: iso(entry.startedAt),
      last_seen_at: iso(entry.lastSeen),
      ...(entry.live && entry.model !== null ? { model: entry.model } : {}),
      ...(entry.live && entry.effort !== null ? { effort: entry.effort } : {}),
      ...(entry.live && entry.context !== null ? { context: entry.context } : {}),
      ...(entry.live && entry.runsOn ? { runs_on: entry.runsOn } : {}),
    });
    seen.set(entry.session, entry.firstSeen ?? entry.startedAt);
  }

  // The session a listed one's conversation goes on as: a live, listed session standing in for it.
  const nowAs = (session: string): string => {
    const heir = evidence.continuedBy(session);
    return heir !== null && bySession.get(heir)?.live ? heir : session;
  };
  // An old id whose conversation goes on is no agent of its own: gone, or handed over while it still polls.
  for (const entry of evidence.sessions) if (nowAs(entry.session) !== entry.session) bySession.delete(entry.session);

  // A routine is one agent however many runs it has: its newest run's. An earlier run's session is listed
  // only while it is live.
  const newestRun = new Map<string, InboxAgentLaunch>();
  const done = new Set<string>();
  for (const launch of evidence.launches) {
    const was = launch.scheduled ? newestRun.get(launch.thread_id) : undefined;
    if (launch.scheduled && (!was || launch.started_at > was.started_at)) newestRun.set(launch.thread_id, launch);
  }

  for (const launch of evidence.launches) {
    const session = nowAs(launch.session);
    const known = bySession.get(session);
    if (launch.scheduled && newestRun.get(launch.thread_id) !== launch) {
      if (!known?.live) bySession.delete(session);
      continue;
    }
    // A launch that is done (its thread archived) is listed only while its session is still live.
    if (evidence.archived.has(launch.thread_id) && !known?.live) {
      done.add(launch.session);
      bySession.delete(session);
      continue;
    }
    const run = launch.run;
    // Stopped by the person: its last polls may still say working for a while, which it no longer is.
    const working = run === "starting" || run === "working" || run === "cloning" || (run !== "waiting_limit" && run !== "stopped" && known?.state === "working");
    // A failed start or a settled T3 thread ended it (hidden from sidebar, kept as ended in the Agents view like other settled threads).
    const t3Done = !known?.live && !working && !!launch.t3_thread && evidence.t3Settled?.(launch.t3_thread) === true;
    // A failed start ended it; a failed turn did not (its session runs on, whether or not it is in the live sessions).
    const turnError = run === "failed" && launch.turn_error === true;
    const ended = t3Done || (!known?.live && ((run === "failed" && !turnError) || run === "missing" || run === "clone_failed" || run === "clone_cancelled"));
    if (t3Done) done.add(launch.session);
    const ownTitle = evidence.labels && !known?.label && !known?.title ? (evidence.launchTitleOf?.(launch) ?? null) : null;
    bySession.set(session, {
      ...(known ?? { host: launch.host, project: evidence.projectById(launch.project_id), started_at: launch.started_at, last_seen_at: null }),
      ...(ownTitle ? { title: ownTitle } : {}),
      id: launch.launch_id,
      ...(launch.boat ? { boat: launch.boat } : {}),
      ...(launch.context !== undefined ? { context: launch.context } : {}),
      session,
      launch: { id: launch.launch_id, thread_id: launch.thread_id, started: launch.started, run, ...(turnError ? { turn_error: true as const } : {}), ...(launch.stopped ? { stopped: launch.stopped } : {}), scratch: launch.scratch, ...(launch.inner ? { inner: launch.inner } : {}), ...(launch.rex ? { rex: true as const } : {}), ...(launch.t3 ? { t3: true as const } : {}), ...(launch.orca ? { orca: true as const } : {}), ...(launch.adopted ? { adopted: true as const } : {}) },
      host: known?.host ?? launch.host,
      state: working ? "working" : ended ? "ended" : "idle",
      waiting: 0,
      // A stopped launch is idle: a reply starts it again.
      live: !ended,
    });
    const first = earliest(seen.get(session), ms(launch.started_at));
    if (first !== null) seen.set(session, first);
  }

  for (const wait of evidence.waits) {
    const session = nowAs(wait.session);
    let agent = bySession.get(session);
    if (!agent) {
      const heard = evidence.lastHeardOf(session);
      agent = {
        id: session,
        session,
        host: wait.host,
        project: wait.project,
        state: "ended",
        waiting: 0,
        live: false,
        started_at: null,
        last_seen_at: heard === null ? null : iso(heard),
      };
      bySession.set(session, agent);
    }
    agent.waiting += 1;
    agent.state = "waiting";
    if (!agent.project) agent.project = wait.project;
    if (!agent.live) agent.last_seen_at = later(agent.last_seen_at, wait.at);
  }

  for (const agent of bySession.values()) {
    const t3 = agent.live ? evidence.t3FactsOf?.(agent.session, agent.host) : null;
    if (!t3) continue;
    agent.in_t3 = { agent: t3.agent, name: t3.name };
    // Its own connection says these closer than T3 does.
    const model = agent.model ?? modelIdOf(t3.model);
    const effort = agent.effort ?? effortLevelOf(t3.effort, agent.host);
    const context = agent.context ?? contextPercentOf(t3.context);
    if (model !== null) agent.model = model;
    if (effort !== null) agent.effort = effort;
    if (context !== null) agent.context = context;
    agent.last_seen_at = later(agent.last_seen_at, t3.active_at);
    // The agent T3 runs now, not the one the Inbox started there.
    if (agent.launch?.inner && t3.model) agent.launch = { ...agent.launch, inner: { provider: t3.provider, model: t3.model, agent: t3.name } };
  }

  for (const agent of bySession.values()) {
    const said = agent.live && agent.launch?.run !== "stopped" ? evidence.hostFactsOf?.(agent.session) : null;
    if (said) {
      if (agent.model === undefined && said.model !== null) Object.assign(agent, { model: said.model, ...(said.effort !== null ? { effort: said.effort } : {}) });
      if (agent.context === undefined && said.context !== null) agent.context = said.context;
    }
  }

  const firstSeen = new Map<InboxAgent, number>();
  for (const [key, agent] of bySession) {
    // Its own session and the ones its conversation continues (a resumed session keeps the place it had).
    const sessions = [agent.session, ...(agent.continues ?? [])];
    const kept = sessions.flatMap((session) => evidence.kept?.get(session) ?? []).sort((a, b) => a.first - b.first);
    const first = evidence.firstThreadOf?.(sessions) ?? null;
    const launched = agent.launch ? { id: agent.launch.thread_id, name: evidence.threadNameOf?.(agent.launch.thread_id) ?? null } : null;
    const named = launched ?? first;
    // The first thread's name as it read when first kept: a rename or deletion of that thread later changes nothing.
    const got = kept.find((k) => k.thread)?.thread ?? (named?.name ? { id: named.id, name: named.name } : null);
    const card = got && evidence.cardTitleOf?.(got.id);
    const thread = !got || !card ? got : agent.launch?.thread_id === got.id ? { id: got.id, name: card } : null;
    // Never heard start (it only owns a waiting thread): its first message, else when it last wrote.
    let at = earliest(seen.get(key), ...sessions.map((session) => seen.get(session)), kept[0]?.first, ms(first?.at), ms(agent.started_at)) ?? ms(agent.last_seen_at) ?? 0;
    if (evidence.kept && at > 0) at = evidence.kept.note(agent.session, at, (evidence.now ?? Date.now)(), thread).first;
    if (thread) agent.first_thread = thread;
    firstSeen.set(agent, at);
  }
  const order = (a: InboxAgent, b: InboxAgent) => firstSeen.get(b)! - firstSeen.get(a)! || a.session.localeCompare(b.session) || a.id.localeCompare(b.id);
  const all = [...bySession.values()].sort(order);
  if (evidence.inboxesOf) for (const agent of all) {
    agent.inboxes = [...evidence.inboxesOf(agent.session, agent.project?.id ?? null, agent.launch?.thread_id ?? null)];
    const kept = evidence.keptOf?.(agent.session);
    if (kept) agent.inboxes_kept = [...kept];
  }
  const capped = (list: readonly InboxAgent[]) => {
    if (!evidence.inboxesOf) return list.slice(0, cap);
    const taken = new Map<string, number>();
    return list.filter((agent) => {
      const open = agent.inboxes!.filter((inbox) => (taken.get(inbox) ?? 0) < cap);
      for (const inbox of open) taken.set(inbox, (taken.get(inbox) ?? 0) + 1);
      return open.length > 0;
    });
  };
  // Below the cap keep the full group as before (the window also uses it for filters).
  const apart = new Set<InboxAgent>();
  const kept = all.length <= cap ? all : (() => {
    if (scope) {
      const listed = new Set(all.filter((agent) => agent.state !== "ended").map((agent) => agent.session));
      for (const agent of all) if (scope.apart(agent, listed)) apart.add(agent);
    }
    const ranked = [...all].sort((a, b) => keepRank(a) - keepRank(b) || order(a, b));
    const ordinary = capped(apart.size ? ranked.filter((agent) => !apart.has(agent)) : ranked);
    // A linked reader may have Projects off. Keep its original forty and send any displaced ordinary
    // agents alongside the workers. A Projects window considers both sets before applying its own cap.
    if (scope?.machineRead) for (const agent of ordinary) apart.add(agent);
    const stay = new Set(scope?.machineRead ? capped(ranked) : ordinary);
    return all.filter((agent) => stay.has(agent));
  })();
  // Each agent's status mark (inbox-agent-mark.ts), from what its session's connection says now.
  const facts = new Map(evidence.sessions.map((entry) => [entry.session, { busy: entry.busy, blocked: entry.blocked ?? null }] as const));
  const mark = (agent: InboxAgent) => withAgentStatusMark(agent, facts.get(agent.session) ?? null);
  const listed = new Set(kept);
  const pastCap: InboxAgent[] = [];
  const boats: string[] = [];
  const places: NonNullable<InboxAgentsGroup["places"]> = {};
  for (const agent of all) {
    const visible = listed.has(agent);
    const held = !visible && (apart.has(agent) || keep?.(agent) === true);
    const moved = evidence.movedOf?.(agent.session);
    if (moved) agent.moved = moved;
    const runs = agent.live && evidence.runsIn?.(agent.session, agent.host, visible || held);
    if (runs) agent.runs_in = runs;
    if (visible) continue;
    if (held) pastCap.push(mark(agent));
    const badge = inboxAgentBadge(agent);
    if (!badge) continue;
    const ids = badge === "boat" ? boats : (places[badge] ??= []);
    ids.push(agent.session);
    for (const old of agent.continues ?? []) if (!bySession.has(old)) ids.push(old);
    if (agent.launch) ids.push(`launch:${agent.launch.id}`);
  }
  const marked = kept.map(mark);
  const ended = (evidence.cardSessions ?? []).filter((card) => (card.ended || done.has(card.session)) && !bySession.get(nowAs(card.session))?.live).map((card) => card.session);
  // Ended on an earlier day: heard from last before today (only an ended session the evidence gave is dated).
  const earlier = new Set(evidence.today === undefined ? [] : evidence.sessions.filter((entry) => !entry.live && entry.lastSeen < evidence.today!).map((entry) => entry.session));
  return {
    agents: marked,
    total: all.length,
    ended_today: all.filter((agent) => agent.state === "ended" && !earlier.has(agent.session)).length,
    ...(pastCap.length > 0 ? { past_cap: pastCap } : {}),
    ...(boats.length > 0 ? { boats: [...new Set(boats)] } : {}),
    ...(Object.keys(places).length ? { places } : {}),
    ...(ended.length > 0 ? { cards_ended: [...new Set(ended)].sort() } : {}),
  };
}

/** The merged view's agents: this Inbox's group first, named by its id, then each linked machine's (`machines.agents`). */
export function inboxMergedAgents(self: string, own: InboxAgentsGroup, machines: readonly InboxAgentsGroup[]): InboxAgentsGroup[] {
  return [{ machine: self, ...own }, ...machines.filter((group) => group.machine !== self)];
}

/** A linked machine's word on where its agent moved, kept only as the shape `InboxAgentMoved` has. */
function movedChecked(agent: InboxAgent): InboxAgent {
  const { moved, ...rest } = agent;
  const m = moved as Partial<InboxAgentMoved> | undefined;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  if (!m || m.to !== "boat" || !["moving", "there", "back", "failed"].includes(m.state as string) || typeof m.thread_id !== "string" || typeof m.home !== "string") return rest;
  const count = typeof m.uncommitted === "number" && Number.isSafeInteger(m.uncommitted) && m.uncommitted >= 0 ? m.uncommitted : null;
  return { ...rest, moved: { to: "boat", state: m.state!, thread_id: m.thread_id, home: m.home.slice(0, 80), branch: text(m.branch), uncommitted: count, error: text(m.error) } };
}

function inT3Checked(value: unknown): Pick<InboxAgent, "in_t3"> {
  const { agent, name } = (value ?? {}) as { agent?: unknown; name?: unknown };
  const shown = typeof name === "string" ? name.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 60) : "";
  return shown ? { in_t3: { agent: typeof agent === "string" && /^[\w-]{1,40}$/.test(agent) ? agent : null, name: shown } } : {};
}

function sessionFactsChecked(agent: InboxAgent): InboxAgent {
  const { model, effort, context, runs_on, runs_in, boat, cloud, in_t3, ...rest } = agent;
  const facts = inboxCloudFactsChecked(cloud);
  const machine = boat?.machine;
  const runs = inboxRunsInChecked(runs_in);
  const runsOn = runsOnOf(runs_on);
  const checked = { model: modelIdOf(model), effort: effortLevelOf(effort, agent.host), context: contextPercentOf(context) };
  return {
    ...rest,
    ...(runs ? { runs_in: runs } : {}),
    ...(facts ? { cloud: facts } : {}),
    ...(machine === null || (typeof machine === "string" && machine.trim() !== "") ? { boat: { machine } } : {}),
    ...(checked.model === null ? {} : { model: checked.model }),
    ...(checked.effort === null ? {} : { effort: checked.effort }),
    ...(checked.context === null ? {} : { context: checked.context }),
    ...(runsOn ? { runs_on: runsOn } : {}),
    ...inT3Checked(in_t3),
  };
}

/**
 * Another machine's group as its list sent it (`agents`, one group): only what parses, capped, named by `machine`.
 * Null when its list has none (an older Inbox): the window then knows nothing of its agents.
 */
export function inboxPeerAgentsGroup(value: unknown, machine: string, cap = INBOX_AGENTS_LISTED_MAX): InboxAgentsGroup | null {
  const group = Array.isArray(value) ? value[0] : null;
  if (!group || typeof group !== "object" || !Array.isArray((group as InboxAgentsGroup).agents)) return null;
  const raw = group as Partial<InboxAgentsGroup>;
  // Where it lives in that machine's Rex, its pane's status and mark, as that machine's Inbox read them (checked as
  // sent). Show in Rex as that machine offers it to a linked machine's reader: only while a Rex app is attached to its
  // Rex from another computer, never for its own screen's app (an older Inbox there offers none).
  const checked = (list: readonly InboxAgent[], most?: number) =>
    list.filter((agent): agent is InboxAgent => !!agent && typeof agent === "object" && typeof agent.id === "string" && typeof agent.session === "string" && STATES.has(agent.state)).slice(0, most).map((agent) => movedChecked(sessionFactsChecked(inboxAgentNamesChecked(agent, { show: true }))));
  const agents = checked(raw.agents!, cap);
  // Its coordinators' agents past that machine's cap: as many as it holds, apart from the listed ones.
  const pastCap = Array.isArray(raw.past_cap) ? checked(raw.past_cap) : [];
  const count = (n: unknown, floor: number) => (typeof n === "number" && Number.isSafeInteger(n) && n >= floor ? n : floor);
  // Its agents' faces and given names live there (inbox-linked-marks): passed through as that machine sent them.
  const faces = raw.faces !== undefined ? { faces: Object.fromEntries(Object.entries(readInboxAgentFaces(raw.faces)).slice(-INBOX_AGENT_FACES_KEPT)), faces_rev: count(raw.faces_rev, 0) } : {};
  // Whether it keeps a tile choice (approval "inbox-generated-agent-icons"): only when it says so, never assumed.
  const tiles = raw.faces !== undefined && raw.face_tiles === true ? { face_tiles: true as const } : {};
  // Its boat account, linked there: its agents move from there (mark `cloud-move`).
  const boat = raw.boat === true ? { boat: true as const } : {};
  return { machine, agents, total: count(raw.total, agents.length), ended_today: count(raw.ended_today, 0), ...faces, ...tiles, ...boat, ...(pastCap.length > 0 ? { past_cap: pastCap } : {}), ...inboxBadgeIdsChecked(raw), ...inboxCardsEndedChecked(raw) };
}
