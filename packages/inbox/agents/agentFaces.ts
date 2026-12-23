/**
 * The face each agent's icon shows, everywhere it is drawn (approval "inbox-agent-icon-motion": a swapped icon never
 * goes back by itself). The one owner of the choice in the window: the sidebar's Agents picker writes it, and every
 * icon that knows an agent (a list row's tiles, a message's author, the reply box's recipient, the starred pills, New
 * message's To; icons.tsx `HostMark`'s `agent`) reads it by whatever id it has, a session id or an `InboxAgent.id`.
 *
 * The Inbox keeps it (`GET`/`POST /api/inbox/agent-faces`, core inbox-types.ts, "Agent faces"), so every window, the phone's
 * and the iPad's, shows the same face, and every window open takes a save at once (`event: agent-faces`). An entry
 * is an agent's id (a launch's, else its session's) with every session it was or is, so an icon finds it by any of
 * them; the agents' list adds the sessions a live agent is now (a launch that started, a conversation that went on).
 *
 * This page: what the server said last (kept with this page's changes in `plannotator-inbox-agent-faces-v2`, so a
 * reload paints the faces before the read answers; never the truth), this page's own changes until the server answers them, and the agents'
 * list. Folded into one map of id → face, rebuilt on each change (a few hundred entries at most); only the icons whose
 * face changed hear of it (one listener set per id), so a choice redraws its agent's icons and nothing else.
 *
 * The faces this browser kept before the Inbox kept them (`plannotator-inbox-agent-faces`) show at once and are sent
 * once (`adopt`): the old key goes only when the server has them.
 *
 * An entry also keeps the name the person gave the agent (`keepAgentName`), found by the same ids and folded into
 * agentNames.ts on each change; an entry with a name and no face has `face: 'agent'`.
 *
 * A linked machine's agent (approval "inbox-linked-marks"): its face and name live on that machine. They come with the
 * merged list (its agents group's `faces`) or a save's answer, whichever is newer, and are never kept in this Inbox's
 * file or this page's paint copy. An entry this Inbox's file has for one of its ids is not drawn. A save goes to that
 * machine and shows once it answers: one held while it is away shows when its list brings it.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { isInboxAgentTile, readInboxAgentFaces, type InboxAgentFaceChange, type InboxAgentFaceEntry, type InboxAgentTile } from '@plannotator/core/inbox-types';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { selfMachineId } from '../inboxUrl';
import { inboxAgentsFlat, inboxAgentsNow, onInboxAgentsSet, withPastCap } from '../agentsList';
import { AGENT_FACES, type AgentFace, type OurFace } from './faceChoices';
import { loadAgentFaceArt } from './faceArtLoad';
import { hearOwnIcons, ownFaceShows, ownIconsNow } from './ownIcons';
import { pictureFromFile } from '../projectPictures';
import { errorText } from '../toastError';
import { setAgentNames } from './agentNames';

/** This browser's faces from before the Inbox kept them: `{ [agent id]: face }`. */
export const AGENT_FACES_KEY = 'plannotator-inbox-agent-faces';
/** The paint copy: the last `{ faces, rev }` this page had. */
export const AGENT_FACES_PAINT_KEY = 'plannotator-inbox-agent-faces-v2';

/** An agent as a choice names it: its id, and the sessions it is (an `InboxAgent`, or only an id); `machine`: the computer it is on, said where the list may not carry it. */
export type AgentFaceRef = string | (Pick<InboxAgent, 'id' | 'session' | 'continues'> & { machine?: string });

type Entries = Record<string, InboxAgentFaceEntry>;
/** A face an icon shows in place of the agent's own mark: one of ours, or an uploaded picture. */
type Shown = Exclude<AgentFace, 'agent'>;

let server: { faces: Entries; rev: number } | null = null;
/** Faces of this browser from before, not yet taken by the server. */
let legacy: Record<string, OurFace> | null = null;
/** This page's changes the server has not answered yet, the latest last. */
const pending = new Map<string, { face: AgentFace; sessions: string[] }>();
/** This page's given names the server has not answered yet (null: Reset name). */
const pendingNames = new Map<string, { name: string | null; sessions: string[] }>();
/** A linked machine's faces from its answer to a save here, until its list brings a newer copy. */
const linkedAnswers = new Map<string, { faces: Entries; rev: number }>();
/** Hears a linked machine's refusal of a save, or that the save waits for it, and a started session's name refused (App's toast). */
let refused: ((cause: unknown, fallback?: string) => void) | null = null;
let resolved = new Map<string, Shown>();
let ready = false;
let watching = false;
const listeners = new Map<string, Set<() => void>>();
/** Moves whenever any agent's face or tile choice does (`agentFaceOf`, `agentTakesTiles`): a list's icons hear it once. */
let facesRev = 0;
const anyListeners = new Set<() => void>();

function storageGet(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function readLegacy(): Record<string, OurFace> | null {
  const raw = storageGet(AGENT_FACES_KEY);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, OurFace> = {};
  for (const [id, face] of Object.entries(raw as Record<string, unknown>)) if (face !== 'agent' && (AGENT_FACES as readonly unknown[]).includes(face)) out[id] = face as OurFace;
  return Object.keys(out).length > 0 ? out : null;
}

function boot(): void {
  if (ready) return;
  ready = true;
  const paint = storageGet(AGENT_FACES_PAINT_KEY) as { faces?: unknown; rev?: unknown } | null;
  if (paint && typeof paint === 'object') {
    server = { faces: readInboxAgentFaces(paint.faces), rev: typeof paint.rev === 'number' ? paint.rev : 0 };
    hearOwnIcons((paint as { icons?: unknown }).icons);
  }
  legacy = readLegacy();
  if (!watching) {
    watching = true;
    onInboxAgentsSet(() => queueMicrotask(rebuild));
  }
  rebuild();
}

/** The entries as this page shows them: the server's, then this browser's old ones it lacks, then this page's changes. */
function entries(withLegacy = true): Entries {
  const out = Object.assign(Object.create(null), server?.faces ?? {}) as Entries;
  if (withLegacy) for (const [key, face] of Object.entries(legacy ?? {})) if (!out[key]) out[key] = { face, sessions: [] };
  for (const [key, change] of pending) {
    const before = out[key];
    const name = before?.name ?? change.sessions.map((session) => out[session]?.name).find(Boolean);
    delete out[key];
    for (const session of change.sessions) delete out[session];
    if (change.face !== 'agent' || name) out[key] = { ...stored(change.face), sessions: [...new Set([...(before?.sessions ?? []), ...change.sessions])], ...(name ? { name } : {}) };
  }
  for (const [key, change] of pendingNames) {
    const before = out[key];
    const face = (before ? keptOf(before) : undefined) ?? change.sessions.map((session) => (out[session] ? keptOf(out[session]!) : undefined)).find((found) => found && found !== 'agent') ?? 'agent';
    delete out[key];
    for (const session of change.sessions) delete out[session];
    if (face !== 'agent' || change.name) out[key] = { ...stored(face), sessions: [...new Set([...(before?.sessions ?? []), ...change.sessions])], ...(change.name ? { name: change.name } : {}) };
  }
  return out;
}

const chainOf = (agent: Pick<InboxAgent, 'id' | 'session' | 'continues'>) => [agent.id, agent.session, ...(agent.continues ?? [])];

/**
 * A kept face as the Inbox stores it: a tile choice (`project`, `mark`) rides beside `face: "agent"` in its own field,
 * which a Plannotator from before tiles passes over, keeping the entry and its given name (core `InboxAgentTile`).
 */
function stored(face: AgentFace): { face: Exclude<AgentFace, InboxAgentTile>; tile?: InboxAgentTile } {
  return isInboxAgentTile(face) ? { face: 'agent', tile: face } : { face };
}
/** The face an entry keeps, as this window holds it: its tile choice, else its face. */
const keptOf = (entry: InboxAgentFaceEntry): AgentFace => entry.tile ?? entry.face;

/** The groups of linked machines' agents (the merged list names this Inbox's own group too). */
function linkedGroups(): InboxAgentsGroup[] {
  const self = selfMachineId();
  return self ? (inboxAgentsNow() ?? []).filter((group) => group.machine !== undefined && group.machine !== self) : [];
}

/** A linked machine's faces as this page knows them: its list's copy, or a save's answer that is newer. */
function linkedFaces(group: InboxAgentsGroup): Entries {
  const answer = linkedAnswers.get(group.machine!);
  if (answer && answer.rev > (group.faces_rev ?? -1)) return answer.faces;
  return group.faces ?? {};
}

/** The linked machine an agent is on, by its id (a coordinator's held past the cap too); null for this Inbox's own (or one the list does not name). */
function machineOfAgent(id: string): string | null {
  return linkedGroups().find((group) => [...group.agents, ...(group.past_cap ?? [])].some((agent) => agent.id === id))?.machine ?? null;
}

/** Whether a linked machine keeps its agents' faces: its list sends them (an older one sends none and takes none). */
export function machineKeepsFaces(machine: string): boolean {
  return linkedGroups().some((group) => group.machine === machine && group.faces !== undefined);
}

/** Every id of an agent on a linked machine from before tiles (its group has no `face_tiles`): no tile is kept there. */
let noTiles = new Set<string>();

// `agentFaceChains` changes (the list's Agents view joins an unlisted agent's sessions by them).
let chainsSeen = '';
let chainsRev = 0;
const chainsListeners = new Set<() => void>();
function rebuild(): void {
  const next = new Map<string, Shown>();
  const wasNoTiles = noTiles;
  noTiles = new Set();
  for (const group of linkedGroups()) {
    if (group.face_tiles) continue;
    for (const agent of group.agents) for (const id of chainOf(agent)) noTiles.add(id);
    for (const [key, entry] of Object.entries(group.faces ?? {})) for (const id of [key, ...entry.sessions]) noTiles.add(id);
  }
  const names = new Map<string, string>();
  const linked = linkedGroups().map(linkedFaces);
  // Every id of a linked machine's agents: only that machine's copy draws them.
  const theirs = new Set<string>();
  for (const group of linkedGroups()) for (const agent of group.agents) for (const id of chainOf(agent)) theirs.add(id);
  for (const faces of linked) for (const [key, entry] of Object.entries(faces)) for (const id of [key, ...entry.sessions]) theirs.add(id);
  const fold = (key: string, entry: InboxAgentFaceEntry) => {
    if (entry.name) for (const id of [key, ...entry.sessions]) names.set(id, entry.name);
    // An entry kept only for its name, or an uploaded picture this Inbox does not keep: the agent's own mark.
    const face = keptOf(entry);
    if (face === 'agent' || (face.startsWith('own:') && !ownFaceShows(face))) return;
    next.set(key, face);
    for (const session of entry.sessions) next.set(session, face);
  };
  for (const [key, entry] of Object.entries(entries())) if (![key, ...entry.sessions].some((id) => theirs.has(id))) fold(key, entry);
  for (const faces of linked) for (const [key, entry] of Object.entries(faces)) fold(key, entry);
  // A listed agent is every id of its chain: a launch's session, the session a conversation went on as.
  const direct = new Map(next);
  const directNames = new Map(names);
  for (const agent of inboxAgentsFlat(withPastCap(inboxAgentsNow()))) {
    const chain = chainOf(agent);
    const face = chain.map((id) => direct.get(id)).find((found) => found !== undefined);
    if (face) for (const id of chain) if (!direct.has(id)) next.set(id, face);
    const name = chain.map((id) => directNames.get(id)).find((found) => found !== undefined);
    if (name) for (const id of chain) if (!directNames.has(id)) names.set(id, name);
  }
  setAgentNames(names);
  const was = resolved;
  resolved = next;
  // Our faces' pictures load only when one is shown (an uploaded picture, a set icon, another host's mark or a project's tile needs none of them).
  if ([...next.values()].some((face) => !face.startsWith('own:') && !face.startsWith('set:') && !face.startsWith('mark:') && face !== 'mark' && face !== 'project')) void loadAgentFaceArt().catch(() => {});
  const changed = new Set<string>();
  for (const [id, face] of next) if (was.get(id) !== face) changed.add(id);
  for (const id of was.keys()) if (!next.has(id)) changed.add(id);
  for (const id of noTiles) if (!wasNoTiles.has(id)) changed.add(id);
  for (const id of wasNoTiles) if (!noTiles.has(id)) changed.add(id);
  for (const id of changed) for (const listener of [...(listeners.get(id) ?? [])]) listener();
  if (changed.size > 0) facesChanged();
  const chains = JSON.stringify([entries(), ...linkedGroups().map(linkedFaces)].map((kept) => Object.entries(kept).map(([key, entry]) => [key, entry.sessions])));
  if (chains !== chainsSeen) {
    chainsSeen = chains;
    chainsRev += 1;
    for (const listener of [...chainsListeners]) listener();
  }
}

/** A number that moves whenever `agentFaceChains` would answer differently. */
export function useAgentFaceChainsRev(): number {
  const subscribe = useCallback((listener: () => void) => {
    boot();
    chainsListeners.add(listener);
    return () => void chainsListeners.delete(listener);
  }, []);
  return useSyncExternalStore(subscribe, () => chainsRev, () => 0);
}

/** The paint copy: the server's faces with this page's changes on them, so a reload shows a choice even before it is saved. */
function keepPaint(): void {
  try {
    if (server || pending.size > 0 || pendingNames.size > 0) window.localStorage.setItem(AGENT_FACES_PAINT_KEY, JSON.stringify({ faces: entries(false), rev: server?.rev ?? 0, ...(ownIconsNow() ? { icons: ownIconsNow() } : {}) }));
  } catch {
    // Storage full or off: a reload paints the plain marks until the read answers.
  }
}

/** The server's faces (a read's answer, a save's answer, an event). `force`: a read, which is the truth whatever its count. */
function hear(wire: unknown, force: boolean): boolean {
  const data = wire as { faces?: unknown; rev?: unknown; icons?: unknown } | null;
  if (!data || typeof data !== 'object' || typeof data.rev !== 'number') return false;
  if (!force && server && data.rev <= server.rev) return false;
  server = { faces: readInboxAgentFaces(data.faces), rev: data.rev };
  hearOwnIcons(data.icons);
  keepPaint();
  rebuild();
  return true;
}

/**
 * The face kept for an agent, by any id it has (a session id, an `InboxAgent.id`); its own mark when none is. `mark`
 * (its own mark picked under "From the project name") and `project` come back as kept: projectFace.tsx
 * `shownAgentFace` says what an icon draws.
 */
export function agentFaceOf(id: string | null | undefined): AgentFace {
  boot();
  return (id && resolved.get(id)) || 'agent';
}

/**
 * Every kept entry's chain by each of its ids: the entry's key and every session it was or is (this Inbox's entries,
 * then each linked machine's). The list's Agents view (agentsView/model.ts) finds an agent the list no longer names,
 * an ended one, through it, so its sessions stay one agent.
 */
export function agentFaceChains(): ReadonlyMap<string, { id: string; sessions: readonly string[] }> {
  boot();
  const out = new Map<string, { id: string; sessions: readonly string[] }>();
  for (const kept of [entries(), ...linkedGroups().map(linkedFaces)]) {
    for (const [key, entry] of Object.entries(kept)) {
      const chain = { id: key, sessions: [key, ...entry.sessions] };
      for (const id of chain.sessions) if (!out.has(id)) out.set(id, chain);
    }
  }
  return out;
}

let sending: Promise<void> | null = null;
async function send(): Promise<void> {
  while (true) {
    const next = [...pending].find(([, change]) => !sentNow.has(change));
    if (!next) return;
    const [agent, change] = next;
    sentNow.add(change);
    try {
      const answer = await inboxApi.saveAgentFace({ agent, sessions: change.sessions, ...stored(change.face) });
      if (pending.get(agent) === change) pending.delete(agent);
      if (!hear(answer, false)) rebuild();
    } catch {
      // Not saved (offline, an Inbox from before faces): shown on this page, not sent again, until a read says otherwise.
    }
  }
}
const sentNow = new WeakSet<object>();

/** A save for a linked machine's agent, sent to that machine; shown when it answers (inbox-linked-marks). */
async function saveLinked(machine: string, change: InboxAgentFaceChange): Promise<void> {
  const answer = (await inboxApi.saveAgentFace(change, machine)) as { faces?: unknown; rev?: unknown } | null;
  if (!answer || typeof answer.rev !== 'number') return;
  const held = linkedAnswers.get(machine);
  if (held && held.rev >= answer.rev) return;
  linkedAnswers.set(machine, { faces: readInboxAgentFaces(answer.faces), rev: answer.rev });
  rebuild();
}

/**
 * Keep a face for an agent (its own mark: forget it): every icon of it redraws at once, then the Inbox keeps it. A
 * linked machine's agent's face is drawn once that machine has it.
 */
export function keepAgentFace(agent: AgentFaceRef, face: AgentFace): void {
  boot();
  const ref = typeof agent === 'string' ? { id: agent, session: agent } : agent;
  const sessions = [...new Set(chainOf(ref).filter((id) => id !== ref.id))];
  const self = selfMachineId();
  const said = typeof agent === 'object' && agent.machine && self && agent.machine !== self ? agent.machine : null;
  const machine = said ?? machineOfAgent(ref.id);
  if (machine) {
    // Never a tile to a machine from before tiles: the window offers none there (`agentTakesTiles`), and the own mark
    // is sent as `agent`, which it keeps.
    const change = agentTakesTiles(ref.id) ? stored(face) : { face: stored(face).face };
    saveLinked(machine, { agent: ref.id, sessions, ...change }).catch((cause) => refused?.(cause));
    return;
  }
  pending.delete(ref.id);
  pending.set(ref.id, { face, sessions });
  keepPaint();
  rebuild();
  sending ??= send().finally(() => {
    sending = null;
  });
}

/**
 * Rename… and Reset name (null or blank). Shown on this page at once; throws when the Inbox did not keep it, and the
 * page goes back to the Inbox's name. A linked machine's agent's name shows once that machine has it; throws while
 * the save waits for it (`InboxHeldError`) or when it refused. `on`: the machine the agent is on, when the list does
 * not have it yet (a session New message just started there); else the list says.
 */
export async function keepAgentName(agent: AgentFaceRef, name: string | null, on?: string | null): Promise<void> {
  boot();
  const ref = typeof agent === 'string' ? { id: agent, session: agent } : agent;
  const sessions = [...new Set(chainOf(ref).filter((id) => id !== ref.id))];
  const clean = name?.replace(/\s+/g, ' ').trim() || null;
  const machine = on ?? machineOfAgent(ref.id);
  if (machine) return saveLinked(machine, { agent: ref.id, sessions, name: clean });
  const change = { name: clean, sessions };
  pendingNames.delete(ref.id);
  pendingNames.set(ref.id, change);
  keepPaint();
  rebuild();
  try {
    const answer = await inboxApi.saveAgentFace({ agent: ref.id, sessions, name: clean });
    if (pendingNames.get(ref.id) === change) pendingNames.delete(ref.id);
    if (!hear(answer, false)) rebuild();
  } catch (cause) {
    if (pendingNames.get(ref.id) === change) pendingNames.delete(ref.id);
    keepPaint();
    rebuild();
    throw cause;
  }
}

/**
 * The name typed over To's "New <agent> session" (compose/StartName.tsx), for the session that Send started: kept by
 * its launch's id as Rename… keeps one, on `machine` (null: this Inbox). A refusal is said as Rename…'s is.
 */
export function keepStartedAgentName(launchId: string, name: string, machine: string | null): void {
  keepAgentName(launchId, name, machine).catch((cause) => refused?.(cause, 'Started, but the name was not saved.'));
}

/**
 * "Your own…": keep a picked, dropped or pasted picture with the Inbox. Shown on no agent yet: the answer is its face,
 * or the words a refusal shows (the same as Set picture…'s: too big, not one of the five types).
 */
export async function keepOwnPicture(file: Blob): Promise<{ face: AgentFace } | { refused: string }> {
  boot();
  try {
    const read = await pictureFromFile(file);
    if ('refused' in read) return { refused: read.refused };
    const answer = await inboxApi.uploadAgentIcon(read.picture);
    const id = (answer.icon as { id?: unknown } | undefined)?.id;
    hear(answer, false);
    if (typeof id !== 'string') return { refused: 'The picture did not change.' };
    return { face: `own:${id}` };
  } catch (cause) {
    return { refused: errorText(cause, 'The picture did not change.') };
  }
}

/** Take an uploaded picture away: every agent showing it goes back to its own mark, in every window. */
export async function removeOwnPicture(id: string): Promise<string | null> {
  boot();
  try {
    hear(await inboxApi.removeAgentIcon(id), false);
    return null;
  } catch (cause) {
    return errorText(cause, 'The picture did not change.');
  }
}

/** The page read the faces (on load, and again after its stream was away). Then this browser's old faces go up, once. */
export async function readAgentFaces(): Promise<void> {
  boot();
  let answer: unknown;
  try {
    answer = await inboxApi.agentFaces();
  } catch {
    return;
  }
  for (const [agent, change] of pending) if (sentNow.has(change) && !sending) pending.delete(agent);
  hear(answer, true);
  const old = legacy;
  if (!old) return;
  try {
    const adopted = await inboxApi.saveAgentFace({ adopt: old });
    legacy = null;
    try {
      window.localStorage.removeItem(AGENT_FACES_KEY);
    } catch {
      // Kept: sent again next time, and the server keeps a choice it has.
    }
    if (!hear(adopted, true)) rebuild();
  } catch {
    // Kept here and in this browser until a read that can take them.
  }
}

/**
 * Another window's save (`event: agent-faces`). False for a frame with no faces: a linked machine's agent changed
 * there (inbox-peer-link.ts), and the list read brings it.
 */
export function hearAgentFacesEvent(data: unknown): boolean {
  boot();
  if (!data || typeof data !== 'object' || typeof (data as { rev?: unknown }).rev !== 'number') return false;
  hear(data, false);
  return true;
}

/** Who hears a linked machine's refusal of a face, or that it waits for that machine; `fallback`: words for a cause that has none (a picture's when absent). */
export function onAgentFaceRefused(listener: ((cause: unknown, fallback?: string) => void) | null): void {
  refused = listener;
}

function subscribeTo(id: string, listener: () => void): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) listeners.delete(id);
  };
}
const nothing = () => () => {};
const plain = (): AgentFace => 'agent';

function facesChanged(): void {
  facesRev += 1;
  for (const listener of [...anyListeners]) listener();
}

/** Hear any agent's face change, for a list's icons at once (agents/listFaces.tsx); `agentFacesRev` says which. */
export function subscribeAgentFaces(listener: () => void): () => void {
  anyListeners.add(listener);
  return () => void anyListeners.delete(listener);
}

export const agentFacesRev = (): number => facesRev;

/** How many draws watch one agent's face (an icon outside a list; a list's icons watch all faces once). */
export function agentFaceWatchersForTests(): number {
  let n = 0;
  for (const set of listeners.values()) n += set.size;
  return n;
}

/**
 * Whether the machine an agent is on keeps a tile choice: this Inbox does, and a linked one that says so (its agents
 * group's `face_tiles`). An Inbox from before tiles would keep neither a tile nor the own mark picked back.
 */
export function agentTakesTiles(id: string | null | undefined): boolean {
  boot();
  return !id || !noTiles.has(id);
}

/** `agentTakesTiles`, redrawn when that agent's machine is linked or updated. */
export function useAgentTakesTiles(id: string | null | undefined): boolean {
  const subscribe = useCallback((listener: () => void) => (id ? subscribeTo(id, listener) : nothing()), [id]);
  return useSyncExternalStore(subscribe, () => agentTakesTiles(id), () => true);
}

/** The face kept for an agent, redrawn only when its own face changes; its own mark for no id. */
export function useAgentFace(id: string | null | undefined): AgentFace {
  const subscribe = useCallback((listener: () => void) => (id ? subscribeTo(id, listener) : nothing()), [id]);
  return useSyncExternalStore(subscribe, () => agentFaceOf(id), plain);
}

/**
 * The faces kept for several agents at once, one line per id in order ("agent" for the agent's own mark), redrawn
 * when any of them changes: the thread header's pile, which draws one mark where several sessions look the same.
 */
export function useAgentFacesKey(ids: readonly string[]): string {
  const key = ids.join('\n');
  const subscribe = useCallback(
    (listener: () => void) => {
      const offs = key ? key.split('\n').map((id) => subscribeTo(id, listener)) : [];
      return () => offs.forEach((off) => off());
    },
    [key],
  );
  const read = useCallback(() => (key ? key.split('\n').map((id) => agentFaceOf(id)).join('\n') : ''), [key]);
  return useSyncExternalStore(subscribe, read, () => key.split('\n').map(() => 'agent').join('\n'));
}

/** Tests: forget everything this page had and read the browser again. */
export function resetAgentFaces(): void {
  server = null;
  legacy = null;
  pending.clear();
  pendingNames.clear();
  linkedAnswers.clear();
  refused = null;
  ready = false;
  sending = null;
  const was = resolved;
  resolved = new Map();
  noTiles = new Set();
  for (const id of was.keys()) for (const listener of [...(listeners.get(id) ?? [])]) listener();
  facesChanged();
  setAgentNames(new Map());
}
