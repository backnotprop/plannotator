import { useEffect, useSyncExternalStore } from 'react';
import { INBOX_RUN_TURNS_MARK } from '@plannotator/core/inbox-types';
import { readInboxRunSteps, readInboxRunTurns, type InboxRunSteps, type InboxRunTurnSummary } from '@plannotator/core/inbox-run-steps';
import { apiGet } from '../api';
import { hasMachineMark, inboxUrl, linkedMachinesRev, onLinkedMachines, selfMachineId } from '../inboxUrl';

/**
 * A launch's finished turns, kept by its Inbox (server inbox-run-turns.ts): a small list per launch for the chat's folded
 * lines, each turn's steps read only when its log opens. Both caches are bounded and drop the least recently used;
 * clearing them costs a read, never someone's work.
 */

const LISTS_KEPT = 24;
const TURNS_KEPT = 48;

const far = (machine: string | null): string | null => (machine && machine !== selfMachineId() ? machine : null);
const keyOf = (launchId: string, machine: string | null) => `${far(machine) ?? ''}/${launchId}`;

const lists = new Map<string, { version: string; turns: readonly InboxRunTurnSummary[] }>();
const listReads = new Map<string, Promise<void>>();
const held = new Map<string, InboxRunSteps>();
const turnReads = new Map<string, Promise<InboxRunSteps | null>>();
let epoch = 0;
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

function touch<V>(map: Map<string, V>, key: string, value: V, max: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value!);
}

function readList(launchId: string, machine: string | null, version: string) {
  const key = keyOf(launchId, machine);
  const asking = `${key}@${version}`;
  if (listReads.has(asking)) return;
  const read = apiGet<{ turns: unknown }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/turns`, undefined, far(machine)))
    .then((answer) => {
      touch(lists, key, { version, turns: readInboxRunTurns(answer.turns) }, LISTS_KEPT);
      tell();
    })
    .catch(() => {})
    .finally(() => listReads.delete(asking));
  listReads.set(asking, read);
}

/**
 * The launch's kept turns, oldest first. `version` names what the list should already hold (the live turn's start and
 * end): when it changes, the list is read again, and the one held stays on screen until the new one arrives.
 */
export function useRunTurns(launchId: string | null, machine: string | null, version: string): readonly InboxRunTurnSummary[] | null {
  const rev = useSyncExternalStore(onLinkedMachines, linkedMachinesRev, () => 0);
  const served = !far(machine) || hasMachineMark(far(machine), INBOX_RUN_TURNS_MARK);
  const value = useSyncExternalStore(subscribe, () => (launchId && served ? lists.get(keyOf(launchId, machine))?.turns ?? null : null), () => null);
  const back = useSyncExternalStore(subscribe, () => epoch, () => 0);
  useEffect(() => {
    if (!launchId || !served) return;
    if (lists.get(keyOf(launchId, machine))?.version !== version) readList(launchId, machine, version);
  }, [launchId, machine, served, version, rev, back]);
  return value;
}

/** One kept turn's steps; `detail` adds each step's output, patch and thought. Two asking at once share one read. */
export function readRunTurn(launchId: string, machine: string | null, turnAt: number, detail: boolean): Promise<InboxRunSteps | null> {
  const key = `${keyOf(launchId, machine)}@${turnAt}${detail ? '+' : ''}`;
  const have = held.get(key);
  if (have) {
    touch(held, key, have, TURNS_KEPT);
    return Promise.resolve(have);
  }
  const going = turnReads.get(key);
  if (going) return going;
  const read = apiGet<{ steps: unknown }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`, `turn=${turnAt}${detail ? '&detail=1' : ''}`, far(machine)))
    .then((answer) => {
      const turn = readInboxRunSteps(answer.steps);
      if (turn && turn.ended_at !== undefined) touch(held, key, turn, TURNS_KEPT);
      return turn;
    })
    .catch(() => null)
    .finally(() => turnReads.delete(key));
  turnReads.set(key, read);
  return read;
}

/** The window's stream came back, or this Inbox restarted: each list on screen is read again, and shows until the new one arrives. */
export function runTurnsReconnected() {
  for (const list of lists.values()) list.version = '';
  epoch += 1;
  tell();
}
