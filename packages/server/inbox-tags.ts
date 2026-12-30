/**
 * Plannotator Inbox: who the person can tag with `@` in a reply or a comment
 * (approval "inbox-tag-agents", Lines variant; design record not in this repo).
 *
 *   GET /api/inbox/threads/:id/taggable
 *
 * Every live session in any project (its connection polls the bridge) and,
 * apart, every agent that reads the Inbox through MCP only (it is never woken
 * and sees a tag the next time it reads the thread). The thread's owner (the
 * session the person's next plain Send goes to: the latest agent writer, or
 * the session a thread the person started is addressed to) comes first and is
 * marked, because it gets the reply anyway. A live session whose connection
 * does not understand tags (`tags` on its poll) is listed with `taggable:
 * false`: the window says to update Plannotator to tag it, and the reply route
 * refuses it (`tag_needs_update`).
 *
 * Read only, the window's own read guards (same origin; the Inbox runs every
 * route behind them). Tags themselves ride the reply route (`tags`), checked
 * by `tagTargets` in inbox-sessions.ts.
 */

import { basename } from "node:path";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { INBOX_CONDUCTOR_HOST } from "@plannotator/core/inbox-types";
import { FAR_WOKEN_HOSTS } from "./inbox-far-host-wakes";
import { syncSection } from "./inbox-perf";
import type { createInboxLiveSessions } from "./inbox-sessions";

/** A plain `@` (an Ask), not Add or Hand off: it never stops a reply. */
export const isPlainTag = (item: unknown): boolean => ["ask", null, undefined].includes((item as { mode?: string | null } | null)?.mode);

/** Add and Hand off need a running agent; `names`: the ones that ended. */
export const endedTagRefusal = (names: readonly string[], sessions: readonly string[]): InboxError =>
  new InboxError("session_not_live", `${names.join(" and ")} ${names.length > 1 ? "are" : "is"} not running any more: nothing was sent. Remove the tag, or tag another agent.`, { sessions });

/** One session the person may tag, as the window reads it. */
export interface InboxTaggableSession {
  session: string;
  host: string | null;
  /** `live`: its connection polls (woken); `mcp`: it reads the Inbox only (not woken). */
  kind: "live" | "mcp";
  /** The name an MCP agent gave itself; null otherwise. */
  name: string | null;
  /**
   * A live session's label as its latest poll sent it (issue #2450: the To picker's label, from `/rename` or
   * the transcript's title in Claude Code, and Pi's and OpenCode's session names). On the window's route, for
   * every reader; absent when it has none, so an unnamed session reads as before.
   */
  label?: string;
  /** The name the thread keeps for it (agent_names): never in `label`, which a window that numbers for itself shows as the agent's own. */
  agent_name?: string;
  /** Where it works, or where it last wrote; null when unknown. */
  project: { id: string | null; name: string; root: string | null } | null;
  /** A live session's start; null for an MCP agent. */
  started_at: string | null;
  /** When it last polled, wrote or called a tool. */
  last_at: string;
  busy: boolean | null;
  idle_since: string | null;
  /** It can be tagged: false for a live session on an older Plannotator (update it to tag it). */
  taggable: boolean;
  /** The session the reply goes to anyway. */
  owner: boolean;
  /** It wrote in this thread. */
  wrote_thread: boolean;
  /** Its connection takes Send now (a reply into the running turn): in a far computer's list (`taggable-agents`) only. */
  send_now?: boolean;
  inbox_off?: boolean;
  /** Never polls, woken because its Inbox started it: a swarm does not take it as one it wakes. */
  started?: true;
  /** Its connection ended and a message starts it again: New message offers it, the `@` list does not. */
  resting?: true;
  /** A session on another linked computer (inbox-far-tags.ts): that computer's Inbox id and its name here. */
  machine?: string;
  machine_name?: string;
  /** The thread it last wrote in, by name: the window's list finds it by that too. */
  thread?: string;
  /** The thread this Inbox started it for, by name: what an agent with no name of its own reads by. */
  started_thread?: string;
}

/** The far part of the route (inbox-far-tags.ts): each linked computer's agents this Inbox can wake there. */
export interface InboxTaggableFar {
  rows: (threadId: string, owner: string | null, writers: ReadonlySet<string>) => Promise<InboxTaggableSession[]>;
  /** This computer, named as its linked computers name it; null while nothing is linked. */
  self: () => { id: string; name: string } | null;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** An agent this Inbox started, as the Agents list has it (inbox-launch.ts `agents`). */
export interface InboxStartedAgent {
  session: string;
  host: string;
  project_id: string;
  started_at: string;
  /** What the Agents list calls it: its host's name or title for it, else its thread's name. */
  name: string | null;
  busy: boolean;
  /** Its start failed, or its CLI or session is gone: no message starts it. */
  ended: boolean;
  /** Not connected, heard lately, its thread not archived, no routine's run: a message starts it again. */
  resting: boolean;
}

export function createInboxTagsRoute(options: {
  store: InboxStore;
  serverSession: string;
  live: ReturnType<typeof createInboxLiveSessions>;
  json: (body: unknown, status?: number) => Response;
  far?: InboxTaggableFar;
  /** A session with no poll this Inbox wakes itself, so a linked computer's tag reaches it. Default: Codex, Qwen, T3, Antigravity. */
  wokenHere?: (session: string, host: string) => boolean;
  /** A session this Inbox started and wakes itself though it never polls (inbox-far-host-wakes.ts `startedAndWoken`). */
  started?: (session: string) => boolean;
  /** Every agent this Inbox started, the newest launch of a session last. */
  startedAgents?: () => InboxStartedAgent[];
}) {
  const { store, live, json } = options;

  type Wakeable = ReturnType<typeof live.allLive>[number] & { started?: true; resting?: true; name?: string | null };
  const startedNow = () => new Map(options.startedAgents?.().map((agent) => [agent.session, agent]));
  /** The agents this Inbox started and wakes itself that have written nothing yet: nothing but their launch names them. */
  const unheard = (launches?: ReturnType<typeof startedNow>): InboxStartedAgent[] => {
    const wrote = store.latestAgentMessages();
    const silent = (session: string | undefined) => !!session && !wrote.has(session) && options.started?.(session) === true;
    if (!launches && !store.launchedRoots().some((root) => silent(root.to?.session))) return [];
    return [...(launches ?? startedNow()).values()].filter((agent) => agent.resting && !agent.ended && silent(agent.session));
  };
  /** The live sessions, and the agents this Inbox started that never poll: a tag wakes each. Given `all` of those agents, the `resting` ones too. */
  const wakeable = (all?: ReturnType<typeof startedNow>): Wakeable[] => {
    const now = live.allLive();
    const listed = new Set(now.map((entry) => entry.session));
    const agents = live.mcpAgents().filter((agent) => !listed.has(agent.session) && options.started?.(agent.session));
    const known = new Set(agents.map((agent) => agent.session));
    const silent = unheard(all).filter((agent) => !listed.has(agent.session) && !known.has(agent.session));
    if (agents.length + silent.length === 0 && !all) return now;
    const launches = all ?? startedNow();
    const row = (session: string, host: string, projectId: string | null, lastAt: string, launch: InboxStartedAgent | undefined): Wakeable => ({
      session,
      host,
      // Where it was started, not the thread it last wrote in.
      root: store.project(launch?.project_id ?? projectId ?? "")?.root ?? null,
      startedAt: Date.parse(launch?.started_at ?? lastAt),
      lastSeen: Date.parse(lastAt),
      busy: null,
      idleSince: null,
      tags: true,
      sendNow: false,
      inboxOff: false,
      label: launch?.name ?? null,
      polls: false,
      started: true,
    });
    const started = [
      ...agents.flatMap((agent) => (agent.host ? [{ ...row(agent.session, agent.host, agent.project_id, agent.last_at, launches.get(agent.session)), name: agent.name }] : [])),
      ...silent.map((agent) => row(agent.session, agent.host, null, agent.started_at, agent)),
    ];
    if (!all) return [...now, ...started];
    for (const entry of started) listed.add(entry.session);
    const resting = [...launches.values()].filter((agent) => agent.resting && !agent.ended && !listed.has(agent.session));
    return [...now, ...started, ...resting.map((agent) => ({ ...row(agent.session, agent.host, null, agent.started_at, agent), resting: true as const }))];
  };

  /**
   * Who New message's To offers and reaches: every one of `wakeable`, with its state. Not one in Conductor's cloud,
   * whose answers go to its own thread only, nor one whose start failed.
   */
  const offered = (): Wakeable[] => {
    const launches = startedNow();
    return wakeable(launches).flatMap((entry) => {
      if (!entry.started) return [entry];
      const launch = launches.get(entry.session);
      return entry.host === INBOX_CONDUCTOR_HOST || launch?.ended ? [] : [{ ...entry, busy: launch?.busy ?? null }];
    });
  };

  /** The thread's owner now: the session it was last handed to, else its latest agent writer, else the session a thread the person started is addressed to. */
  // A hand-off (approval "inbox-tag-handoff") makes its new owner the owner, whoever writes after it.
  const ownerOf = (threadId: string): { host: string | null; session: string } | null => (store.thread(threadId) ? store.threadOwner(threadId, (session) => live.askerLive(session)) : null);

  /** Each session's thread names, less the thread `here`, whose name the person is reading. */
  const threadNames = (lastThreads: ReturnType<InboxStore["lastThreadsBySession"]>, here: string | null) => {
    const startedFor = new Map(store.launchedRoots().flatMap((root) => (root.to ? [[root.to.session, root.thread_id] as const] : [])));
    const nameOf = (id: string) => store.threadShortName(id) ?? store.threadSubject(id);
    return (session: string): Pick<InboxTaggableSession, "thread" | "started_thread"> => {
      const started = startedFor.get(session);
      const startedName = started && started !== here ? nameOf(started) : null;
      const last = lastThreads.get(session);
      const name = last ? (last.id === here ? null : nameOf(last.id)) : startedName;
      return { ...(name ? { thread: name } : {}), ...(startedName ? { started_thread: startedName } : {}) };
    };
  };

  const agentNameIn = (threadId: string): ((session: string) => { agent_name?: string }) => {
    const names = new Map((store.agentNames(threadId) ?? []).map((one) => [one.session, one.name]));
    if (new Set(names.values()).size < 2) return () => ({});
    return (session) => {
      const name = names.get(session) ?? store.cameFrom(session).map((old) => names.get(old)).find((old) => old !== undefined);
      return name ? { agent_name: name } : {};
    };
  };
  const taggable = (threadId: string, withLabels = false): { owner: { host: string | null; session: string } | null; sessions: InboxTaggableSession[] } => {
    const thread = store.thread(threadId);
    if (!thread) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const owner = ownerOf(threadId);
    const writers = new Set(thread.messages.flatMap((m) => (m.author.kind === "agent" && m.author.session ? [m.author.session] : [])));
    const lastThreads = store.lastThreadsBySession();
    const threadOf = withLabels ? threadNames(lastThreads, threadId) : () => ({});
    const nameIn = withLabels ? agentNameIn(threadId) : () => ({});
    const projectOfRoot = (root: string | null, session: string): InboxTaggableSession["project"] => {
      if (root !== null) {
        const known = store.projectByRoot(root);
        // The head's id: the thread's project reads as the head, so a session in another folder of it is "here".
        return known ? { id: store.canonicalProjectId(known.id), name: known.name, root } : { id: null, name: basename(root) || root, root };
      }
      const wrote = lastThreads.get(session);
      const project = wrote ? store.project(wrote.project_id) : null;
      return project ? { id: project.id, name: project.name, root: project.root } : null;
    };
    // An own start's agent (`unlisted`) answers its one thread only: never one to tag.
    const pickable = wakeable().filter((entry) => !entry.unlisted);
    const liveRows: (InboxTaggableSession & { rank: number; activity: number })[] = pickable.map((entry) => {
      const project = projectOfRoot(entry.root, entry.session);
      const isOwner = owner?.session === entry.session;
      const sameProject = !!project?.id && store.sameProject(project.id, thread.project.id);
      return {
        session: entry.session,
        host: entry.host,
        kind: "live" as const,
        name: entry.name ?? null,
        ...(withLabels && entry.label ? { label: entry.label } : {}),
        ...nameIn(entry.session),
        project,
        started_at: iso(entry.startedAt),
        last_at: iso(entry.lastSeen),
        busy: entry.busy,
        idle_since: entry.idleSince === null ? null : iso(entry.idleSince),
        taggable: entry.tags,
        ...threadOf(entry.session),
        ...(entry.started ? { started: true as const } : {}),
        owner: isOwner,
        wrote_thread: writers.has(entry.session),
        rank: isOwner ? 0 : writers.has(entry.session) ? 1 : sameProject ? 2 : 3,
        activity: entry.startedAt,
      };
    });
    liveRows.sort((a, b) => a.rank - b.rank || b.activity - a.activity || a.session.localeCompare(b.session));
    const liveIds = new Set(liveRows.map((row) => row.session));
    const mcpRows: InboxTaggableSession[] = live
      .mcpAgents()
      .filter((agent) => !liveIds.has(agent.session))
      .map((agent) => {
        const project = agent.project_id ? store.project(agent.project_id) : null;
        return {
          session: agent.session,
          host: agent.host,
          kind: "mcp" as const,
          name: agent.name,
          ...nameIn(agent.session),
          project: project ? { id: project.id, name: project.name, root: project.root } : null,
          started_at: null,
          last_at: agent.last_at,
          busy: null,
          idle_since: null,
          taggable: true,
          ...threadOf(agent.session),
          owner: owner?.session === agent.session,
          wrote_thread: writers.has(agent.session),
        };
      })
      // The owner first, then the ones that wrote here, then the newest.
      .sort((a, b) => Number(b.owner) - Number(a.owner) || Number(b.wrote_thread) - Number(a.wrote_thread));
    return { owner, sessions: [...liveRows.map(({ rank: _rank, activity: _activity, ...row }) => row), ...mcpRows] };
  };

  /**
   * This Inbox's own sessions a linked computer may tag in one of its threads (`GET taggable-agents` on the door,
   * inbox-far-tags.ts): the live ones whose connection polls here, and the ones this Inbox wakes itself (Codex, Qwen,
   * T3, Antigravity, a cloud agent with a wake: their wakes send a far wake as a local tag, inbox-far-host-wakes.ts),
   * so each gets that computer's wake.
   */
  const wokenHere = options.wokenHere ?? ((_session: string, host: string) => FAR_WOKEN_HOSTS.has(host));
  const liveHere = (): InboxTaggableSession[] => {
    const threadOf = threadNames(store.lastThreadsBySession(), null);
    return wakeable(startedNow())
      .filter((entry) => !entry.unlisted && (entry.polls || entry.resting || wokenHere(entry.session, entry.host)))
      .map((entry) => {
        const known = entry.root !== null ? store.projectByRoot(entry.root) : null;
        const project = entry.root !== null ? { id: null, name: known?.name ?? (basename(entry.root) || entry.root), root: null } : null;
        return {
          session: entry.session,
          host: entry.host,
          kind: "live" as const,
          name: entry.name ?? null,
          ...(entry.label ? { label: entry.label } : {}),
          project,
          started_at: iso(entry.startedAt),
          last_at: iso(entry.lastSeen),
          busy: entry.busy,
          idle_since: entry.idleSince === null ? null : iso(entry.idleSince),
          taggable: entry.tags,
          ...(entry.started ? { started: true as const } : {}),
          ...(entry.resting ? { resting: true as const } : {}),
          ...(entry.sendNow ? { send_now: true } : {}),
          ...(entry.inboxOff ? { inbox_off: true } : {}),
          ...threadOf(entry.session),
          owner: false,
          wrote_thread: false,
        };
      })
      // A linked computer takes a set number of rows: the ones resting last.
      .sort((a, b) => Number("resting" in a) - Number("resting" in b) || b.started_at.localeCompare(a.started_at) || a.session.localeCompare(b.session));
  };

  /** The route; null when the path is not it. With linked computers, their agents follow this Inbox's own. */
  const route = (req: Request, path: string): Response | Promise<Response> | null => {
    const match = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/taggable$/.exec(path);
    if (!match) return null;
    if (req.method !== "GET") return json({ error: "Use GET." }, 405);
    const here = syncSection("taggable", () => taggable(match[1]!, true));
    const far = options.far;
    const self = far?.self() ?? null;
    if (!far || !self) return json({ serverSession: options.serverSession, ...here });
    const writers = new Set(store.thread(match[1]!)?.messages.flatMap((m) => (m.author.kind === "agent" && m.author.session ? [m.author.session] : [])) ?? []);
    return far.rows(match[1]!, here.owner?.session ?? null, writers).then((rows) => {
      const mine = new Set(here.sessions.map((s) => s.session));
      const nameIn = agentNameIn(match[1]!);
      const farRows = rows.filter((row) => !mine.has(row.session)).map((row) => ({ ...row, ...nameIn(row.session) }));
      return json({ serverSession: options.serverSession, ...here, sessions: [...here.sessions, ...farRows], ...(farRows.length > 0 ? { machine: self } : {}) });
    });
  };

  return { route, taggable, ownerOf, liveHere, offered, unheard };
}
