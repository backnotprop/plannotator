/**
 * The `coordinator` switch's record in the window (docs/agent-guides/inbox-coordinator.md). Only while the switch is
 * on (`setCoordinatorSwitch`, from the settings): read from `GET /api/inbox/coordinators` when something first draws
 * it, again when the switch turns on, and on each `event: coordinators`. Off, nothing is requested. The route's 404
 * (off on the server) or 403 (a device door) still leave `on` false, and nothing coordinator-shaped draws. Writes are the person's (the window's routes); each answer replaces its
 * coordinator here at once. The read asks `machines=1`: a linked computer's coordinators come with `machine`, and their
 * writes go there through the forward (`/api/inbox/m/<machine>/…`).
 */
import { useSyncExternalStore } from 'react';
import { replaceEqualDeep } from '@tanstack/react-query';
import type { InboxAgent, InboxListSection } from '@plannotator/core/inbox-types';
import type { CoordinatorLinkedProject, InboxCoordinator, InboxCoordinatorHidden, InboxCoordinatorSettings, InboxCoordinatorsWire } from '../../shared/inbox/coordinator-types';
import { get, post } from '../api';
import { InboxApiError } from '../apiError';
import { inboxUrl, onLinkedMachines } from '../inboxUrl';
import { coordinatorEvents } from './coordinatorEvents';
import { tabsByCoordinator } from './coordinatorFiles';
// Type only: the clear rules never load with the window (kept for older windows' summary lines; Recap is gone).
import type { clearedKey, withCleared } from '../../shared/inbox/coordinator-cleared';
import type { CoordinatorFacePick } from '../../shared/inbox/coordinator-tot';

/** The clear rules (coordinator-cleared.ts), from the lazy part that draws the lines. */
export interface ClearRules {
  withCleared: typeof withCleared;
  clearedKey: typeof clearedKey;
}

export interface CoordinatorsState {
  on: boolean;
  /** Every coordinator not ended, oldest first. */
  live: readonly InboxCoordinator[];
  /** `live` by its chat's thread and by its own id, made once per change: every face and message mark looks itself up. */
  byChat: ReadonlyMap<string, InboxCoordinator>;
  byId: ReadonlyMap<string, InboxCoordinator>;
}

const OFF: CoordinatorsState = { on: false, live: [], byChat: new Map(), byId: new Map() };
let state: CoordinatorsState = OFF;
const none: ReadonlySet<string> = new Set();
let owned = none;

/** `agent` is the one in this coordinator's chat: its owner (`chat_agent`), else, `byLaunch`, the one its chat launched. */
export function chatAgentIs(coordinator: InboxCoordinator, agent: InboxAgent, byLaunch = true): boolean {
  const owner = coordinator.chat_agent?.session;
  if (owner && (agent.session === owner || agent.continues?.includes(owner))) return true;
  // The chat's launches are also those of a former agent and of one still starting: never its agent by that alone.
  return byLaunch && !coordinator.switched && !coordinator.switching && agent.launch?.thread_id === coordinator.thread_id;
}

/**
 * The threads a live coordinator holds, until released (Done included): they live in its Threads panel, not in the main
 * list. Its own chat is never among them: in the list it is a thread like any other (the owner, 2026-12-14).
 */
export function coordinatorListIds(live: readonly InboxCoordinator[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const chat of live) {
    for (const entry of chat.managed) if (!entry.released_at) ids.add(entry.thread_id);
  }
  return ids;
}

export function useCoordinatorListIds() {
  return useSyncExternalStore(subscribe, () => owned, () => none);
}

export function withoutCoordinators(sections: readonly InboxListSection[], ids: ReadonlySet<string>) {
  return !ids.size ? sections : sections.map((section) => ({
    ...section, threads: section.threads.filter((row) => !ids.has(row.thread_id)),
  }));
}
/** The record as its owners last said it: an answer or a read, never a Tot still on its way (`picks`). */
let all: InboxCoordinator[] = [];
/** The Tot last picked for a coordinator, until its save is answered: drawn over the record. */
const picks = new Map<string, { tot: CoordinatorFacePick | null; saved: Promise<unknown> }>();
/** Hides and Unhides not answered yet, per coordinator by `kind:id`, drawn over the record so a row never flickers back. */
const hides = new Map<string, Map<string, { what: InboxCoordinatorHidden; hidden: boolean }>>();
function withHides(coordinator: InboxCoordinator): InboxCoordinator {
  const pending = hides.get(coordinator.id);
  if (!pending?.size) return coordinator;
  const kept = (coordinator.hidden ?? []).filter((h) => !pending.has(`${h.kind}:${h.id}`));
  return { ...coordinator, hidden: [...kept, ...[...pending.values()].filter((p) => p.hidden).map((p) => p.what)] };
}
const withPick = (given: InboxCoordinator): InboxCoordinator => {
  const coordinator = withHides(given);
  const pick = picks.get(coordinator.id);
  if (!pick) return coordinator;
  const { tot: _saved, ...rest } = coordinator;
  return pick.tot ? { ...rest, tot: pick.tot } : rest;
};
const listeners = new Set<() => void>();
let started = false;
let reading: Promise<void> | null = null;
let again = false;
/** Reads drawn so far: one drawn while a save was out may be newer than the save's answer. */
let reads = 0;

/** Each read and answer is new JSON: what did not change keeps its object, so only the coordinator that did is worked out again. */
function publish(on: boolean, list: InboxCoordinator[]) {
  const held = new Map(all.map((c) => [c.id, c]));
  all = list.map((c) => replaceEqualDeep(held.get(c.id), c));
  const live = on ? all.filter((c) => !c.ended_at).map(withPick) : [];
  state = on ? { on: true, live, byChat: new Map(live.map((c) => [c.thread_id, c])), byId: new Map(live.map((c) => [c.id, c])) } : OFF;
  for (const id of tabsByCoordinator.keys()) if (!state.byId.has(id)) tabsByCoordinator.delete(id);
  const next = coordinatorListIds(state.live);
  if (owned.size !== next.size || [...next].some((id) => !owned.has(id))) owned = next;
  for (const listener of listeners) listener();
}

/** Reads the record again; a read asked for while one runs runs once more after it. */
export function readCoordinators(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    try {
      const wire = await get<InboxCoordinatorsWire>(inboxUrl('/coordinators', 'machines=1'));
      // Turned off while the read ran: it stays off.
      if (switchOn) {
        reads += 1;
        publish(true, wire.coordinators);
      }
    } catch (error) {
      // Off (404), or not this computer's window (403): nothing draws. Any other failure keeps what was read.
      if (error instanceof InboxApiError && (error.status === 404 || error.status === 403)) publish(false, []);
    } finally {
      reading = null;
      if (again) {
        again = false;
        if (switchOn) void readCoordinators();
      }
    }
  })();
  return reading;
}

/**
 * Whether the switch is on, from the window's settings (`experimental.coordinator.on`, its Settings row; an older Inbox sent it only while on: the
 * settings answer and the `capabilities` frame). Off, nothing is asked: no read, no timer, the record is empty.
 */
let switchOn = false;
export function setCoordinatorSwitch(on: boolean): void {
  if (on === switchOn) return;
  switchOn = on;
  if (!on) {
    started = false;
    publish(false, []);
  } else if (listeners.size > 0) {
    started = true;
    void readCoordinators();
  }
}

coordinatorEvents.subscribe(() => {
  if (switchOn && started) void readCoordinators();
});
// A linked computer linked, unlinked, asleep or back: its coordinators come or go with it.
onLinkedMachines(() => {
  if (switchOn && started) void readCoordinators();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (switchOn && !started) {
    started = true;
    void readCoordinators();
  }
  return () => listeners.delete(listener);
}

export function useCoordinators(): CoordinatorsState {
  return useSyncExternalStore(subscribe, () => state, () => OFF);
}

export const isCoordinatorChat = (thread: string | null | undefined) => !!thread && state.byChat.has(thread);

/** The coordinator, not ended, whose chat is this thread. */
export const coordinatorOfChat = (list: CoordinatorsState, threadId: string | null | undefined): InboxCoordinator | null =>
  (threadId && list.byChat.get(threadId)) || null;

/**
 * Its name, wherever it shows (the presence, the header, the sidebar entry, its page, the reply box): the person's,
 * else the chat's thread name, else its subject; blank ones skipped. `chat`: the chat's thread or its list row (none: ''
 * until read).
 */
export const coordinatorName = (coordinator: InboxCoordinator, chat: { thread_name?: string | null; subject?: string | null } | null | undefined): string =>
  coordinator.name?.trim() || chat?.thread_name?.trim() || chat?.subject?.trim() || '';

/**
 * The name of the coordinator whose chat this thread is (as its header says it), or null when it is no coordinator's
 * chat. Only a new name draws the caller again, never another change of the record.
 */
export function useCoordinatorChatName(thread: { thread_id: string; thread_name?: string | null; subject?: string | null } | null | undefined): string | null {
  const name = () => {
    const coordinator = coordinatorOfChat(state, thread?.thread_id);
    return coordinator ? coordinatorName(coordinator, thread) || null : null;
  };
  return useSyncExternalStore(subscribe, name, () => null);
}

/** The session of the coordinator's own agent in this chat, or null (no coordinator's chat, or not said). */
export function useCoordinatorChatSession(threadId: string | null | undefined): string | null {
  return useSyncExternalStore(subscribe, () => coordinatorOfChat(state, threadId)?.chat_agent?.session ?? null, () => null);
}

/** Subscribe the window to a change of layout only, never to every status update. */
export function useIsCoordinatorChat(threadId?: string | null): boolean {
  return useSyncExternalStore(subscribe, () => !!coordinatorOfChat(state, threadId), () => false);
}

async function write(path: string, body: Record<string, unknown>): Promise<InboxCoordinator> {
  // A linked computer's coordinator: the press goes to it, and its answer stays named as its.
  const machine = all.find((c) => path.startsWith(`/coordinators/${c.id}/`))?.machine ?? null;
  const before = reads;
  const answer = await post<{ coordinator: InboxCoordinator }>(inboxUrl(path, undefined, machine), body);
  const coordinator = machine ? { ...answer.coordinator, machine } : answer.coordinator;
  created(coordinator);
  // Another device's change may have been read before this answer came: ask its owner again what it keeps now.
  if (reads !== before && switchOn) void readCoordinators();
  return coordinator;
}

function created(coordinator: InboxCoordinator) {
  const next = all.some((c) => c.id === coordinator.id) ? all.map((c) => (c.id === coordinator.id ? coordinator : c)) : [...all, coordinator];
  publish(true, next);
}

/** Who a coordinator goes to: an agent running now, or a new one; `cancel`: the start under way. */
export type CoordinatorSwitchTo = { session: string } | { launch: { agent: string; model?: string; effort?: string; primary_agent?: string } } | { cancel: true };

/** The person's writes. Each throws the route's `InboxApiError` on a refusal. */
export const coordinatorWrites = {
  created,
  welcome: (id: string, before: import('./welcomeValue').WelcomeValue, next: import('./welcomeValue').WelcomeValue, finish: boolean) =>
    write(`/coordinators/${id}/settings`, {
      settings: {
        ...(next.workers !== before.workers ? { workers: next.workers ?? null } : {}),
        ...(next.cloud !== before.cloud ? { cloud: next.cloud ?? null } : {}),
      },
      ...(next.instructions !== before.instructions ? { instructions: next.instructions || null } : {}),
      // The chat's card: the person's message follows and carries it. Setup's own Save is told by a note.
      ...(finish ? { welcome: 'done', with_message: true } : {}),
    }),
  make: (threadId: string, scope?: 'all' | 'ticked', linked?: readonly CoordinatorLinkedProject[]) => write('/coordinators', { thread_id: threadId, ...(scope ? { looks_after: scope } : {}), ...(linked?.length ? { linked } : {}) }),
  end: (id: string) => write(`/coordinators/${id}/end`, {}),
  files: (id: string, change: { add?: string[]; remove?: string[] }) => write(`/coordinators/${id}/files`, change),
  instructions: (id: string, text: string | null) => write(`/coordinators/${id}/instructions`, { instructions: text }),
  settings: (id: string, patch: Partial<InboxCoordinatorSettings>) => write(`/coordinators/${id}/settings`, { settings: patch }),
  addFolder: (id: string, folder: string, create: boolean) => write(`/coordinators/${id}/settings`, { settings: {}, add_folder: folder, ...(create ? { create: true } : {}) }),
  clear: (id: string, lines: readonly string[], rules: ClearRules) => clearLines(id, lines, rules),
  /** The person hides a thread or goal in its panel, or shows it again: drawn at once, put back when refused. */
  hide: (id: string, what: InboxCoordinatorHidden, hidden: boolean) => hide(id, what, hidden),
  /** The Tot its face shows, or `agent` for its agent's own icon (null: the automatic one): drawn at once, put back when refused. */
  tot: (id: string, tot: CoordinatorFacePick | null) => pickTot(id, tot),
  picture: (id: string, picture: string | null) => write(`/coordinators/${id}/picture`, { picture }),
  /** Its own session not running: start it again (the answer carries its state after, so the warning goes). */
  restart: (id: string) => write(`/coordinators/${id}/restart`, {}),
  /** Another agent runs it from here on (a running one at once; a new one once it took the chat, `switching` until then). */
  switchAgent: (id: string, to: CoordinatorSwitchTo) => write(`/coordinators/${id}/switch`, { ...to }),
};

/**
 * The face changes at once, on every face of it. Picks for one coordinator are saved in the order they were made, and
 * only the newest is drawn until it is answered: then, or refused, the face is the one its owner last said it kept.
 */
async function pickTot(id: string, tot: CoordinatorFacePick | null): Promise<InboxCoordinator> {
  const before = picks.get(id)?.saved ?? Promise.resolve();
  const saved = before.catch(() => {}).then(() => write(`/coordinators/${id}/tot`, { tot }));
  const pick = { tot, saved };
  const draw = () => {
    if (state.on) publish(true, all);
  };
  picks.set(id, pick);
  draw();
  try {
    const answer = await saved;
    // A read under way says what its owner keeps now: the pick is drawn until then, so no older face shows between.
    while (reading) await reading;
    return answer;
  } finally {
    if (picks.get(id) === pick) {
      picks.delete(id);
      draw();
    }
  }
}

async function hide(id: string, what: InboxCoordinatorHidden, hidden: boolean): Promise<InboxCoordinator> {
  const key = `${what.kind}:${what.id}`;
  const pending = hides.get(id) ?? new Map();
  hides.set(id, pending);
  const mine = { what, hidden };
  pending.set(key, mine);
  const draw = () => {
    if (state.on) publish(true, all);
  };
  const settle = () => {
    if (pending.get(key) !== mine) return;
    pending.delete(key);
    draw();
  };
  draw();
  try {
    return await write(`/coordinators/${id}/hide`, what.kind === 'ask' ? { ask: what.id, hidden } : what.kind === 'part' ? { part: what.id, hidden } : { thread_id: what.id, hidden });
  } finally {
    settle();
  }
}

/**
 * Summary lines the person cleared: gone from the screen at once, then written. Refused, only this press's clears go
 * (the lines that were not cleared before it): another press meanwhile, or a read that came, keeps what it brought; the
 * refusal is thrown for the caller's toast.
 */
async function clearLines(id: string, lines: readonly string[], rules: ClearRules): Promise<InboxCoordinator> {
  const swap = (fn: (c: InboxCoordinator) => InboxCoordinator) => {
    if (state.on) publish(true, all.map((c) => (c.id === id ? fn(c) : c)));
  };
  const had = new Set((all.find((c) => c.id === id)?.cleared ?? []).map((c) => rules.clearedKey(c.text)));
  const added = new Set(lines.map(rules.clearedKey).filter((key): key is string => !!key && !had.has(key)));
  swap((c) => ({ ...c, cleared: rules.withCleared(c.cleared, lines, new Date().toISOString(), c.summary) }));
  try {
    return await write(`/coordinators/${id}/clear`, { lines });
  } catch (error) {
    swap((c) => ({ ...c, cleared: (c.cleared ?? []).filter((x) => !added.has(rules.clearedKey(x.text) ?? '')) }));
    throw error;
  }
}

/** Tests only: the record as a read would leave it, without a read. */
export function setCoordinatorsForTest(on: boolean, list: InboxCoordinator[]): void {
  started = true;
  switchOn = on;
  publish(on, list);
}

/** Tests only: the store as a fresh window has it (switch off, nothing read). */
export function resetCoordinatorsForTest(): void {
  started = false;
  switchOn = false;
  reading = null;
  again = false;
  picks.clear();
  hides.clear();
  publish(false, []);
}
