/**
 * Each machine's agents for the sidebar's Agents section (agents/AgentsSection.tsx, approval "inbox-agents-section").
 * The list read carries them (`agents`, packages/server/inbox-agents-list.ts) and App
 * puts each read here, before the read's own "nothing new" check: an agent's last poll moves on every read, and only
 * what reads this store draws again for it, never the list.
 *
 * The list is read again on `event: deliveries` with `agents` only while something reads this store
 * (`inboxAgentsWatched`), so the frames cost nothing until the section draws.
 *
 * The hooks hand out a named agent with its given name as `label` (agents/agentNames.ts); `agentAsListed` gives back
 * the agent as read, and `inboxAgentsNow` is the list as read.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { inboxBadgeIdsChecked, inboxCardsEndedChecked, inboxAgentNamesChecked, readInboxAgentFaces, type InboxAgent, type InboxAgentsGroup, type InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAgentsTogether } from '@plannotator/core/inbox-list-delta';
import { agentListFilter, type AgentListFilter } from './agents/model';
import { givenName, useAgentNames, type AgentNames } from './agents/agentNames';
import { setListAgents } from './listAsked';
import type { MachinesModel } from './machines';

const STATES = new Set<InboxAgent['state']>(['waiting', 'working', 'idle', 'ended']);

/** Null: the Inbox's list names no agents (an Inbox from before them), or none was read yet. */
let current: readonly InboxAgentsGroup[] | null = null;
let currentJson = 'null';
const listeners = new Set<() => void>();
/**
 * An agents change heard while nothing drew them (`inboxAgentsWatched` with `moved`): the read it did not make, made
 * once something draws them again (`subscribeInboxAgents`). Any list read since brings them, and clears it.
 */
let owed: (() => void) | null = null;
/** `owed` was asked for by an agent's tooltip (`readOwedInboxAgents`) and has not landed. */
let asked = false;


const isAgent = (value: unknown): value is InboxAgent => {
  const agent = value as Partial<InboxAgent> | null;
  return !!agent && typeof agent === 'object' && typeof agent.id === 'string' && typeof agent.session === 'string' && STATES.has(agent.state as InboxAgent['state']);
};

/** An agent that reads as it did keeps its object: its sidebar row is not drawn again. */
function withKeptAgents() {
  const kept = new Map((current ?? []).flatMap((group) => [...group.agents, ...(group.past_cap ?? [])]).map((agent) => [JSON.stringify(agent), agent] as const));
  const same = (agents: readonly InboxAgent[]) => agents.map((agent) => kept.get(JSON.stringify(agent)) ?? agent);
  return (group: InboxAgentsGroup): InboxAgentsGroup => ({ ...group, agents: same(group.agents), ...(group.past_cap ? { past_cap: same(group.past_cap) } : {}) });
}

/** The groups a list read brought (`agents`); a group or agent that does not parse is dropped. Unchanged: no redraw. */
export function setInboxAgents(next: unknown): void {
  const clean = Array.isArray(next)
    ? next
        .filter((group): group is InboxAgentsGroup => !!group && typeof group === 'object' && Array.isArray((group as InboxAgentsGroup).agents))
        .map((group) => {
          // `show` as this Inbox sent it: its own, and a linked machine's as that machine offered it (inboxPeerAgentsGroup).
          const checked = (list: readonly InboxAgent[]) => list.filter(isAgent).map((agent) => inboxAgentNamesChecked(agent, { show: true }));
          const agents = checked(group.agents);
          const pastCap = Array.isArray(group.past_cap) ? checked(group.past_cap) : [];
          return {
            ...(typeof group.machine === 'string' ? { machine: group.machine } : {}),
            agents,
            total: typeof group.total === 'number' && group.total >= agents.length ? group.total : agents.length,
            ended_today: typeof group.ended_today === 'number' && group.ended_today >= 0 ? group.ended_today : 0,
            ...(typeof group.machine === 'string' && typeof group.sessions_rev === 'number' ? { sessions_rev: group.sessions_rev } : {}),
            // A linked machine's faces and given names, kept there (agents/agentFaces.ts draws them).
            ...(typeof group.machine === 'string' && group.faces !== undefined ? { faces: readInboxAgentFaces(group.faces), faces_rev: typeof group.faces_rev === 'number' ? group.faces_rev : 0 } : {}),
            // And whether it keeps a tile choice (agents/projectFace.tsx): only when it says so.
            ...(typeof group.machine === 'string' && group.faces !== undefined && group.face_tiles === true ? { face_tiles: true as const } : {}),
            // The person's "Agent status" setting (agents/agentStatus.ts): this Inbox's own group says it.
            ...(group.status_marks === true ? { status_marks: true as const } : {}),
            // Its boat account is linked there: its agents can move (agents/AgentsSection.tsx, Move to boat).
            ...(group.boat === true ? { boat: true as const } : {}),
            // A coordinator's agents the list leaves out (`useInboxAgents(true)`).
            ...(pastCap.length > 0 ? { past_cap: pastCap } : {}),
            ...inboxBadgeIdsChecked(group),
            ...inboxCardsEndedChecked(group),
          };
        })
    : null;
  const json = JSON.stringify(clean);
  if (json !== currentJson) {
    current = clean === null ? null : Object.freeze(clean.map(withKeptAgents()));
    currentJson = json;
    for (const listener of listeners) listener();
    for (const listener of quiet) listener();
  }
  for (const listener of reads) listener();
}

/** A list read's agents, with the ones it keeps apart (`agents_more`, `boats`, `places`) put back in their groups. */
export const setInboxAgentsRead = (read: Parameters<typeof inboxAgentsTogether>[0]): void => {
  owed = null;
  asked = false;
  setInboxAgents(inboxAgentsTogether(read));
};

const reads = new Set<() => void>();
/** Hear every list read, one that changes nothing included (agents/agentStatus.ts: a landed press yields to the list). */
export function onInboxAgentsRead(listener: () => void): () => void {
  reads.add(listener);
  return () => reads.delete(listener);
}

const quiet = new Set<() => void>();
/**
 * Hear each change without counting as something that draws the agents (`inboxAgentsWatched` stays as it is): the
 * agent icons' faces (agents/agentFaces.ts) find an agent's sessions here, and must not make every list read carry them.
 */
export function onInboxAgentsSet(listener: () => void): () => void {
  quiet.add(listener);
  return () => quiet.delete(listener);
}

/** Hear each change (the hook's subscription; while one is held, `inboxAgentsWatched`). */
export function subscribeInboxAgents(listener: () => void): () => void {
  listeners.add(listener);
  setListAgents(true);
  // The first thing to draw them since an agents change was heard unread: the list is read once now.
  if (owed && listeners.size === 1) {
    const read = owed;
    owed = null;
    read();
  }
  return () => {
    listeners.delete(listener);
    setListAgents(listeners.size > 0);
  };
}

const snapshot = () => current;

/** Show in Rex was refused (the pane is gone, or Rex's app takes no actions now): the item goes until a read offers it again. */
export function dropRexShow(session: string): void {
  if (!current) return;
  setInboxAgents(current.map((group) => ({ ...group, agents: group.agents.map((agent) => (agent.session === session && agent.place ? { ...agent, place: { kind: agent.place.kind, line: agent.place.line } } : agent)) })));
}

/** A named agent (its given name as `label`) → the agent as the list read it. */
const asListed = new WeakMap<InboxAgent, InboxAgent>();
/** An agent as read → it with its given name: the same object while both are the same. */
const namedAs = new WeakMap<InboxAgent, InboxAgent>();
const namedCache = new WeakMap<readonly InboxAgentsGroup[], { names: AgentNames; out: readonly InboxAgentsGroup[] }>();

/** The groups with given names as labels: the same groups and agent objects while neither the list nor the names change. */
export function withGivenNames(groups: readonly InboxAgentsGroup[] | null, names: AgentNames): readonly InboxAgentsGroup[] | null {
  if (!groups || names.size === 0) return groups;
  const kept = namedCache.get(groups);
  if (kept && kept.names === names) return kept.out;
  let changed = false;
  const out = groups.map((group) => {
    let any = false;
    const agents = group.agents.map((agent) => {
      // The whole chain: a continued session is named before the faces store has folded the agents in.
      const name = givenName(names, agent.id, agent.session, ...(agent.continues ?? []));
      if (!name) return agent;
      any = true;
      const before = namedAs.get(agent);
      if (before?.label === name) return before;
      const named = { ...agent, label: name };
      namedAs.set(agent, named);
      asListed.set(named, agent);
      return named;
    });
    if (!any) return group;
    changed = true;
    return { ...group, agents };
  });
  const result = changed ? out : groups;
  namedCache.set(groups, { names, out: result });
  return result;
}

/** The agent as the list read it, before a given name. */
export function agentAsListed(agent: InboxAgent): InboxAgent {
  return asListed.get(agent) ?? agent;
}

/** Whether this agent, as the hooks hand it out, has a given name. */
export function agentIsNamed(agent: InboxAgent): boolean {
  return asListed.has(agent);
}

const wholeCache = new WeakMap<readonly InboxAgentsGroup[], readonly InboxAgentsGroup[]>();
/** The groups with a coordinator's agents past the list's cap (`past_cap`) among the rest: the same groups when there are none. */
export function withPastCap(groups: readonly InboxAgentsGroup[] | null): readonly InboxAgentsGroup[] | null {
  if (!groups?.some((group) => group.past_cap)) return groups;
  const kept = wholeCache.get(groups);
  if (kept) return kept;
  const out = groups.map((group) => (group.past_cap ? { ...group, agents: [...group.agents, ...group.past_cap] } : group));
  wholeCache.set(groups, out);
  return out;
}

/**
 * Each machine's agents now (this Inbox's first), redrawn when a list read changes them; null when the Inbox names none.
 *
 * Plain state, never `useSyncExternalStore`: that draws at once, in the middle of the list read that set the agents,
 * with the read's own rows already in and what the reader does next (a snoozed row moved to its band, App.tsx
 * `moveSnoozedRow`) not yet. The row menu then saw its write landed with the row still on screen, and the row left a
 * draw later with focus on the page (rowMenu.test.tsx). As state, the agents draw in the same pass as the read.
 *
 * `pastCap`: a coordinator's screen, which finds its chat's agent and its threads' past the list's cap too.
 */
export function useInboxAgents(pastCap = false): readonly InboxAgentsGroup[] | null {
  const [groups, setGroups] = useState(snapshot);
  useEffect(() => {
    const read = () => setGroups(snapshot());
    // A read that landed between the first draw and this subscription.
    read();
    return subscribeInboxAgents(read);
  }, []);
  const names = useAgentNames();
  return withGivenNames(pastCap ? withPastCap(groups) : groups, names);
}

/**
 * Who each agent is, never what moves on every read (its state but ended, its last poll, its counts): what the
 * list's agent filter and its title read (agents/model.ts `agentListFilter`).
 */
const whoKey = (groups: readonly InboxAgentsGroup[] | null): string =>
  JSON.stringify((groups ?? []).map((g) => [g.machine ?? null, g.agents.map((a) => [a.id, a.session, a.continues ?? null, a.launch?.thread_id ?? null, a.label ?? null, a.title ?? null, a.first_thread?.name ?? null, a.project?.name ?? null, a.host, a.state === 'ended'])]));

/**
 * The agents while `on` (the list is filtered to one agent; null otherwise), drawn again only when who they are
 * changes (`whoKey`), never for a poll: the window (App) reads this, and must not draw the list on every list read.
 * Heard through `onInboxAgentsSet`, so it does not make `event: deliveries` with `agents` read the list again. A
 * thread with several sessions finds its agents in it too (Thread.tsx, `threadSessions`).
 */
export function useInboxAgentsWho(on: boolean): readonly InboxAgentsGroup[] | null {
  const [groups, setGroups] = useState<readonly InboxAgentsGroup[] | null>(() => (on ? current : null));
  useEffect(() => {
    if (!on) {
      setGroups(null);
      return;
    }
    let key: string | null = null;
    const read = () => {
      const next = whoKey(current);
      if (next === key) return;
      key = next;
      setGroups(current);
    };
    read();
    return onInboxAgentsSet(read);
  }, [on]);
  const names = useAgentNames();
  return on ? withGivenNames(groups, names) : null;
}

/**
 * The list's agent filter for `id` (`#agent=<id>`; null: none), the same object until what it matches or its name
 * changes, so a list read that brings nothing of the agent's never draws the list's rows again.
 */
export function useAgentListFilter(id: string | null, machines: MachinesModel, rows: readonly InboxListRow[]): AgentListFilter | null {
  const groups = useInboxAgentsWho(id !== null);
  const next = useMemo(() => (id ? agentListFilter(id, groups, machines, rows) : null), [id, groups, machines, rows]);
  const kept = useRef<{ key: string; filter: AgentListFilter | null }>({ key: 'null', filter: null });
  const key = JSON.stringify(next);
  if (key !== kept.current.key) kept.current = { key, filter: next };
  return kept.current.filter;
}

/**
 * Something draws the agents: `event: deliveries` with `agents` reads the list again. `moved` (the frame says the
 * agents moved) while nothing draws them: `read` is kept for when something does, so the sidebar is never left stale.
 */
export function inboxAgentsWatched(moved = false, read?: () => void): boolean {
  const watched = listeners.size > 0;
  if (moved && !watched && read) {
    owed = read;
    asked = false;
  }
  return watched;
}

/**
 * The pointer came to an agent's icon (agents/AgentTip.tsx): a change heard while nothing drew the agents is read now,
 * once. With none, nothing is fetched. Never a subscription: that would tell the server on every hover.
 */
export function readOwedInboxAgents(): void {
  if (!owed || asked) return;
  asked = true;
  owed();
}

/** The agents have moved since the list was read: what one is doing now is not known. */
export const inboxAgentsOwed = (): boolean => owed !== null;

/** The agents now, outside React (tests, a handler). */
export function inboxAgentsNow(): readonly InboxAgentsGroup[] | null {
  return current;
}

/** Every agent, each with its machine (absent on an Inbox that is not merging machines). */
export function inboxAgentsFlat(groups: readonly InboxAgentsGroup[] | null): (InboxAgent & { machine?: string })[] {
  return (groups ?? []).flatMap((group) => group.agents.map((agent) => (group.machine ? { ...agent, machine: group.machine } : agent)));
}
