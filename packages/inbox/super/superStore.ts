/**
 * Super threads' records in the window (`GET /api/inbox/super`, packages/server/inbox-super-routes.ts): read once
 * when the switch is on and something asks (the sidebar group, a super thread's top line, a row's menu, the dialog),
 * and again after each change made here. Never read while the switch is off. The rows themselves carry what the list
 * draws (`InboxListRow.super`), so the list never waits on this read and never draws again for it.
 *
 * The read answers `{ super, counts, sources: { github: { connected, state, via, retry_at?, error? } } }`. The counts then move with the
 * `super-counts` frame (eventFrames.ts): `{ counts }` with only the super threads that changed, at most once per 10 s,
 * sent only while the switch is on. A frame merges into the counts here; it never reads the records again.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { InboxScheduledThread } from '@plannotator/core/inbox-scheduled-types';
import type { InboxSuperApp, InboxSuperComposioTrigger, InboxSuperCountEntry, InboxSuperGitHubStatus, InboxSuperGrouping, InboxSuperQuietPage, InboxSuperWatchTrigger } from '@plannotator/core/inbox-types';
import type { SuperDryRunResult, SuperPollResult } from './superTypes';
import { get, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { superOnNow, useSuperOn } from './superOn';
import { curateSupportedOf, type CurateInput } from './curateApi';

/** One super thread as the server lists it (inbox-super.ts `InboxSuperRow`): a record with triggers, and its counts. */
export type SuperRecord = InboxScheduledThread & { counts?: InboxSuperCountEntry };
/**
 * The GitHub connection as the server says it (`sources.github`, `GET /api/inbox/super/sources/github/status`):
 * `state` ok, gh_missing, signed_out, token_rejected, rate_limited (with `retry_at`) or error (with `error`).
 */
export type SuperGitHub = InboxSuperGitHubStatus;
type Counts = Readonly<Record<string, InboxSuperCountEntry>>;
export interface SuperSnapshot {
  /** The super threads, oldest first; null until read. */
  records: readonly SuperRecord[] | null;
  github: SuperGitHub | null;
  /** Each super thread's counts by id: the read's, then each `super-counts` frame's changed entries. */
  counts: Counts;
  error: string | null;
  /** The server reads events with an agent (`modes` has `needs_me`, curateApi.ts): only then is "An agent curates" offered. */
  curate: boolean;
}

/**
 * What the dialog sends (`POST /api/inbox/super`, `POST /api/inbox/super/:id`): `reach: every`, or the agent mode's
 * fields (curateApi.ts `CurateInput`) while the server says it reads events with an agent.
 */
export type SuperInput = {
  name: string;
  triggers: ({ kind: 'github'; repos?: string[]; reasons?: string[] } | InboxSuperComposioTrigger | InboxSuperWatchTrigger)[];
  grouping: InboxSuperGrouping;
  icon?: string;
  enabled?: boolean;
  apps?: InboxSuperApp[];
} & ({ reach: 'every'; agent?: string; model?: string; effort?: string } | CurateInput);

const NO_COUNTS: Counts = {};
const EMPTY: SuperSnapshot = { records: null, github: null, counts: NO_COUNTS, error: null, curate: false };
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

type ListWire = { super?: SuperRecord[]; counts?: Record<string, InboxSuperCountEntry>; sources?: { github?: SuperGitHub }; modes?: unknown };

/** Read the records (one read at a time; a call during a read reads once more after it). */
export function readSuperThreads(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    try {
      const wire = await get<ListWire>(inboxUrl('/super'));
      emit({ records: wire.super ?? [], github: wire.sources?.github ?? null, counts: { ...snap.counts, ...(wire.counts ?? {}) }, error: null, curate: curateSupportedOf(wire) });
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

/** The `super-counts` frame (eventFrames.ts): the changed super threads' counts, merged. Off: ignored. */
export function superCountsFrame(data: string): void {
  if (!superOnNow()) return;
  let counts: unknown;
  try {
    counts = (JSON.parse(data) as { counts?: unknown }).counts;
  } catch {
    return;
  }
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return;
  const changed = Object.entries(counts as Record<string, unknown>).filter((entry): entry is [string, InboxSuperCountEntry] => !!entry[1] && typeof entry[1] === 'object');
  if (changed.length === 0) return;
  // A check that started or stopped failing changes what the connection line should say: read it again, once the
  // connection was ever read (a window that never showed it asks nothing).
  const turned = changed.some(([id, entry]) => (entry.last_error_code ?? null) !== (snap.counts[id]?.last_error_code ?? null));
  emit({ counts: { ...snap.counts, ...Object.fromEntries(changed) } });
  if (turned && snap.github !== null) void readGitHubStatus();
}

/**
 * The records as last read. `read`: read them now if they never were (the sidebar group opened, the dialog, a row's
 * menu, a super thread's top line). Off: the empty snapshot, no read.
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

/** One super thread's counts, as last read or heard; null before. */
export function useSuperCounts(id: string | null, read = false): InboxSuperCountEntry | null {
  const { counts } = useSuperThreads(read);
  return id ? (counts[id] ?? null) : null;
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
/** A delete's Undo: back as it was. */
export const restoreSuperThread = (id: string) => write<{ super: SuperRecord }>(`/super/${encodeURIComponent(id)}/restore`, {});
/** Ask GitHub now for this super thread (and its siblings). Throttled: `polled: false` with `retry_at`. */
export const pollSuperThread = (id: string) => write<SuperPollResult>(`/super/${encodeURIComponent(id)}/poll`, {});

/**
 * The GitHub connection read again (the dialog's "Check again", the watch after Sign in, a check that turned); the
 * store's `github` takes it. Always asked fresh (`?fresh=1`): the server otherwise answers from what it held for up
 * to half a minute, so a sign-in just finished would still read as signed out.
 */
export async function readGitHubStatus(): Promise<void> {
  try {
    emit({ github: await get<InboxSuperGitHubStatus>(inboxUrl('/super/sources/github/status?fresh=1')) });
  } catch (error) {
    emit({ error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * "Try it": the saved filters against GitHub's recent notifications, writing nothing. Always `dry_run: true`: the
 * same route without it writes a made-up event into the Inbox, which the window never asks for.
 */
export const dryRunSuperThread = (id: string) => post<SuperDryRunResult>(inboxUrl(`/super/${encodeURIComponent(id)}/test`), { dry_run: true });

/** The new-thread dialog's "Try it": filters not saved yet, against GitHub's last day (`POST /api/inbox/super/try`). Writes nothing. */
export const trySuperFilters = (input: Pick<SuperInput, 'triggers'>) => post<SuperDryRunResult>(inboxUrl('/super/try'), { triggers: input.triggers });

/**
 * A super thread's recent events, newest first, a page at a time (`GET /api/inbox/super/:id/quiet`; `before`: the
 * last page's `next`). Step 1 never records `quiet` (every event surfaces), so it asks for what reached the Inbox.
 */
export const readSuperEvents = (id: string, before: string | null, limit = 5): Promise<InboxSuperQuietPage> => {
  const query = new URLSearchParams({ limit: String(limit), verdicts: 'surfaced,digest' });
  if (before) query.set('before', before);
  return get<InboxSuperQuietPage>(inboxUrl(`/super/${encodeURIComponent(id)}/quiet?${query}`));
};

/** Tests only: a window that has read nothing. */
export function resetSuperStoreForTests(): void {
  snap = EMPTY;
  reading = null;
  again = false;
  for (const listener of [...listeners]) listener();
}
