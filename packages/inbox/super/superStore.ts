/**
 * Super threads' records in the window (`GET /api/inbox/super`, packages/server/inbox-super-routes.ts): read once
 * when the switch is on and something asks (the sidebar group, a super thread's top line, a row's menu, the dialog),
 * and again after each change made here. Never read while the switch is off. The rows themselves carry what the list
 * draws (`InboxListRow.super`), so the list never waits on this read and never draws again for it.
 *
 * Routines live in the same records (`scheduled.jsonl`): only records with triggers are super threads.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { InboxScheduledThread } from '@plannotator/core/inbox-scheduled-types';
import type { InboxSuperCountEntry, InboxSuperGrouping } from '@plannotator/core/inbox-super-types';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { useSuperOn } from './superOn';

export type SuperRecord = InboxScheduledThread & { counts?: InboxSuperCountEntry };
export interface SuperGitHub {
  connected: boolean;
  via: 'keychain' | 'env' | 'gh' | null;
}
export interface SuperSnapshot {
  /** The super threads (records with triggers), oldest first; null until read. */
  records: readonly SuperRecord[] | null;
  github: SuperGitHub | null;
  error: string | null;
}

/** What the dialog sends (`POST /api/inbox/super`, `POST /api/inbox/super/:id`). */
export interface SuperInput {
  name: string;
  triggers: { kind: 'github'; repos?: string[]; reasons?: string[] }[];
  reach: 'every';
  grouping: InboxSuperGrouping;
  icon?: string;
  enabled?: boolean;
}

const EMPTY: SuperSnapshot = { records: null, github: null, error: null };
let snap: SuperSnapshot = EMPTY;
let reading: Promise<void> | null = null;
let again = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const emit = (next: Partial<SuperSnapshot>) => {
  snap = { ...snap, ...next };
  for (const listener of [...listeners]) listener();
};

type ListWire = { super?: SuperRecord[]; sources?: { github?: SuperGitHub } };
const isSuper = (record: SuperRecord) => Array.isArray(record.triggers) && record.triggers.length > 0;

/** Read the records (one read at a time; a call during a read reads once more after it). */
export function readSuperThreads(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    try {
      const wire = await get<ListWire>(inboxUrl('/super'));
      emit({ records: (wire.super ?? []).filter(isSuper), github: wire.sources?.github ?? null, error: null });
    } catch (error) {
      emit({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      reading = null;
      if (again) {
        again = false;
        void readSuperThreads();
      }
    }
  })();
  return reading;
}

/**
 * The records as last read. `read`: read them now if they never were (the sidebar group opened, the dialog, a row's
 * menu). The server's list read can take seconds (it asks the GitHub CLI whether it is signed in), so nothing reads it
 * on a list refresh: only a person's opening does, once, and each change made here. Off: the empty snapshot, no read.
 */
export function useSuperThreads(read = false): SuperSnapshot {
  const on = useSuperOn();
  const now = useSyncExternalStore(subscribe, () => snap, () => EMPTY);
  useEffect(() => {
    if (on && read && snap.records === null && !reading) void readSuperThreads();
  }, [on, read]);
  return on ? now : EMPTY;
}

/** One record by id, from a Map built once per read (never a scan per caller). */
export function useSuperRecord(id: string | null, read = false): SuperRecord | null {
  const { records } = useSuperThreads(read);
  const byId = useMemo(() => new Map((records ?? []).map((record) => [record.id, record])), [records]);
  return id ? (byId.get(id) ?? null) : null;
}

const write = async <T>(path: string, body: Record<string, unknown>): Promise<T> => {
  const answer = await post<T>(inboxUrl(path), body);
  void readSuperThreads();
  return answer;
};

export const createSuperThread = (input: SuperInput) => write<{ super: SuperRecord }>('/super', { ...input });
export const saveSuperThread = (id: string, input: Partial<SuperInput>) => write<{ super: SuperRecord }>(`/super/${encodeURIComponent(id)}`, { ...input });
export const turnSuperThread = (id: string, on: boolean) => write<{ super: SuperRecord }>(`/super/${encodeURIComponent(id)}/${on ? 'on' : 'off'}`, {});
export const deleteSuperThread = (id: string) => write<{ deleted: true }>(`/super/${encodeURIComponent(id)}/delete`, {});
export const testSuperThread = (id: string) => write<{ queued: number; deduped: number }>(`/super/${encodeURIComponent(id)}/test`, {});

/** Tests only: a window that has read nothing. */
export function resetSuperStoreForTests(): void {
  snap = EMPTY;
  reading = null;
  again = false;
  for (const listener of [...listeners]) listener();
}
