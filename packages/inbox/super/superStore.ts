/**
 * Super threads' records in the window (`GET /api/inbox/super`, packages/server/inbox-super-routes.ts): read once
 * when the switch is on and something asks (the sidebar group, a super thread's top line, a row's menu, the dialog),
 * and again after each change made here and on a linked computer's change (`readAgain`). Never read while the switch is off. The rows themselves carry what the list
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
import { get, InboxHeldError, post, type InboxEvent, type MachineView, type OutboxView } from '../api';
import { inboxUrl, linkedMachinesWith, rememberMachine } from '../inboxUrl';
import { superDialogMachine } from './dialogState';
import { superHereUrl, superIdUrl, type SuperComputer } from './superWhere';
import { superOnNow, useSuperOn } from './superOn';
import { curateSupportedOf, type CurateInput } from './curateApi';

/**
 * One super thread as the server lists it (inbox-super.ts `InboxSuperRow`): a record with triggers, and its counts.
 * `machine`: a linked computer's (the merged read, server inbox-super-machines.ts), read and changed there.
 */
export type SuperRecord = InboxScheduledThread & { counts?: InboxSuperCountEntry; machine?: string; inbox?: string };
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
  /** Each linked computer that takes super threads, as the merged read last said it (superWhere.ts). */
  computers: readonly SuperComputer[];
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
const EMPTY: SuperSnapshot = { records: null, github: null, counts: NO_COUNTS, error: null, curate: false, computers: [] };
let snap: SuperSnapshot = EMPTY;
let reading: Promise<void> | null = null;
let again = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  if (listeners.size === 0 && typeof document !== 'undefined') document.addEventListener('visibilitychange', onShown);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onShown);
  };
};
const emit = (next: Partial<SuperSnapshot>) => {
  snap = { ...snap, ...next };
  for (const listener of [...listeners]) listener();
};

type ListWire = { super?: SuperRecord[]; counts?: Record<string, InboxSuperCountEntry>; sources?: { github?: SuperGitHub }; modes?: unknown; computers?: SuperComputer[] };

/** Read the records (one read at a time; a call during a read reads once more after it). */
export function readSuperThreads(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    // This computer's own rows show at once: the merged read waits up to 2.5 s on a slow linked computer.
    let merged = false;
    if (linkedMachinesWith('super').length > 0)
      void get<ListWire>(inboxUrl('/super'))
        .then((wire) => {
          if (merged) return;
          const far = (snap.records ?? []).filter((record) => record.machine);
          emit({ records: [...(wire.super ?? []), ...far], github: wire.sources?.github ?? null, counts: { ...snap.counts, ...(wire.counts ?? {}) }, error: null, curate: curateSupportedOf(wire) });
        })
        .catch(() => {});
    try {
      const wire = await get<ListWire>(inboxUrl('/super', 'machines=1'));
      merged = true;
      const records = wire.super ?? [];
      // A linked computer's super thread is read and changed there (superWhere.ts `superIdUrl`).
      for (const record of records) if (record.machine) rememberMachine([record.id], record.machine);
      emit({ records, github: wire.sources?.github ?? null, counts: { ...snap.counts, ...(wire.counts ?? {}) }, error: null, curate: curateSupportedOf(wire), computers: Array.isArray(wire.computers) ? wire.computers : [] });
    } catch (error) {
      merged = true;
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
 * Read again once read, on what Routines read again on (scheduled/store.ts): the stream back after a break, a linked
 * computer's change (a super thread's record or event there, a held write for one taken or refused, the computer
 * going away or coming back) and the window shown again. Nothing else brings a linked computer's rows, counts or
 * away state here (its `super-counts` frames stay there).
 */
const readAgain = () => {
  if (superOnNow() && snap.records !== null) void readSuperThreads();
};
function onShown() {
  if (document.visibilityState === 'visible') readAgain();
}
/** From the event stream (eventFrames.ts): `connect`, a (re)connect's `hello`; a record, a linked computer's `machine` frame. */
export function superMachineFrame(record: InboxEvent | null | 'connect'): void {
  if (record === 'connect') return readAgain();
  if (snap.computers.length > 0 && record && (record.kind === 'scheduled' || (record.kind === 'message' && !!record.message.super_event))) readAgain();
}
/** A `machines` frame: a linked computer that went away or came back since the last read. */
export function superMachinesFrame(machines: readonly Pick<MachineView, 'id' | 'state'>[]): void {
  if (snap.computers.some((c) => c.on && machines.some((m) => m.id === c.id && (m.state !== 'online') !== c.away))) readAgain();
}
/** An `outbox` frame: a held write for a super thread moved (taken, refused, dropped), so its row is laid on again or not. */
export function superOutboxFrame(entry: Pick<OutboxView, 'route' | 'state'>): void {
  if (entry.route.startsWith('super/') && entry.state !== 'queued' && entry.state !== 'sending') readAgain();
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
  if (turned && snap.github !== null) void readGitHubStatus(null);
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

/**
 * A write, on the computer it is for (`url`, superWhere.ts). One held for a linked computer that is away (an edit, a
 * turn, a delete: the outbox's) did not fail: the merged read lays it on that computer's rows until it lands, so the
 * stand-in (the record as it stands) answers in its place.
 */
let heldSay: ((cause: InboxHeldError) => void) | null = null;
const said = new Set<string>();
/** The window's waiting toast for a write held for a computer that is away, once per held write (Routines' `onRoutineHeld`). */
export function onSuperHeld(say: ((cause: InboxHeldError) => void) | null): void {
  heldSay = say;
}
const write = async <T>(url: string, body: Record<string, unknown>, held?: () => T): Promise<T> => {
  try {
    return await post<T>(url, body);
  } catch (cause) {
    if (!(cause instanceof InboxHeldError) || !held) throw cause;
    if (!said.has(cause.outbox.key)) {
      said.add(cause.outbox.key);
      heldSay?.(cause);
    }
    return held();
  } finally {
    void readSuperThreads();
  }
};
const asItStands = (id: string) => () => ({ super: snap.records?.find((record) => record.id === id) ?? ({ id } as SuperRecord) });

/**
 * `machine`: the linked computer it is made on (null: this one), at the press or not at all. `key`: the dialog's, the
 * same on each press, so a press after a lost answer gets the one super thread the first made.
 */
export const createSuperThread = (input: SuperInput, machine: string | null = null, key?: string) =>
  write<{ super: SuperRecord }>(inboxUrl('/super', undefined, machine), { ...input, ...(key ? { idempotency_key: key } : {}) }).then((answer) => (rememberMachine([answer.super.id], machine), answer));
export const saveSuperThread = (id: string, input: Partial<SuperInput>) => write<{ super: SuperRecord }>(superIdUrl(id), { ...input }, asItStands(id));
export const turnSuperThread = (id: string, on: boolean) => write<{ super: SuperRecord }>(superIdUrl(id, `/${on ? 'on' : 'off'}`), {}, asItStands(id));
export const deleteSuperThread = (id: string) => write<{ deleted: true }>(superIdUrl(id, '/delete'), {}, () => ({ deleted: true }));
/** A delete's Undo: back as it was, on the computer it lives on. */
export const restoreSuperThread = (id: string) => write<{ super: SuperRecord }>(superIdUrl(id, '/restore'), {}, asItStands(id));
/** Ask GitHub now for this super thread (and its siblings). Throttled: `polled: false` with `retry_at`. */
export const pollSuperThread = (id: string) => write<SuperPollResult>(superIdUrl(id, '/poll'), {});

/**
 * The GitHub connection read again (the dialog's "Check again", the watch after Sign in, a check that turned); the
 * store's `github` takes it. Always asked fresh (`?fresh=1`): the server otherwise answers from what it held for up
 * to half a minute, so a sign-in just finished would still read as signed out.
 */
export async function readGitHubStatus(machine: string | null = superDialogMachine()): Promise<void> {
  // `machine`: whose connection, the asking dialog's by default (a `super-counts` frame asks for this computer's); a
  // linked one's is kept with that computer.
  try {
    const github = await get<InboxSuperGitHubStatus>(inboxUrl('/super/sources/github/status', 'fresh=1', machine));
    emit(machine ? { computers: snap.computers.map((c) => (c.id === machine ? { ...c, github } : c)) } : { github });
  } catch (error) {
    emit({ error: error instanceof Error ? error.message : String(error) });
  }
}

/** The GitHub connection and the modes of the computer a super thread lives on (null: this one), as last read. */
export function useSuperSources(machine: string | null): { github: SuperGitHub | null; curate: boolean } {
  const read = useSuperThreads(true);
  if (!machine) return { github: read.github, curate: read.curate };
  const far = read.computers.find((c) => c.id === machine);
  return { github: (far?.github as SuperGitHub | null | undefined) ?? null, curate: curateSupportedOf(far ?? null) };
}

/**
 * "Try it": the saved filters against GitHub's recent notifications, writing nothing. Always `dry_run: true`: the
 * same route without it writes a made-up event into the Inbox, which the window never asks for.
 */
export const dryRunSuperThread = (id: string) => post<SuperDryRunResult>(superIdUrl(id, '/test'), { dry_run: true });

/** The new-thread dialog's "Try it": filters not saved yet, against GitHub's last day (`POST /api/inbox/super/try`). Writes nothing. */
export const trySuperFilters = (input: Pick<SuperInput, 'triggers'>) => post<SuperDryRunResult>(superHereUrl('/try'), { triggers: input.triggers });

/**
 * A super thread's recent events, newest first, a page at a time (`GET /api/inbox/super/:id/quiet`; `before`: the
 * last page's `next`). Step 1 never records `quiet` (every event surfaces), so it asks for what reached the Inbox.
 */
export const readSuperEvents = (id: string, before: string | null, limit = 5): Promise<InboxSuperQuietPage> => {
  const query = new URLSearchParams({ limit: String(limit), verdicts: 'surfaced,digest' });
  if (before) query.set('before', before);
  return get<InboxSuperQuietPage>(superIdUrl(id, '/quiet', String(query)));
};

/** Tests only: a window that has read nothing. */
export function resetSuperStoreForTests(): void {
  snap = EMPTY;
  reading = null;
  again = false;
  for (const listener of [...listeners]) listener();
}
