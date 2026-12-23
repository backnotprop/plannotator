/**
 * A name typed over To's "New <agent> session" (StartName.tsx) for a start held for another machine (asleep, or slow
 * to answer; the Send button read "Start when <machine> is back"). The held answer names no launch yet, so the name
 * waits here by the held write's outbox key; once that write is delivered, its answer names the launch and the name is
 * kept for it as after any Send (`keepStartedAgentName`, on that machine). Cancelled, refused, given up or forgotten by
 * the outbox: the name is forgotten too.
 *
 * Kept in this browser's localStorage (never a cookie: it would ride every request), so it outlasts a reload: each
 * connect reads every waiting key's entry again (`GET /api/inbox/outbox/:key`), which also catches a delivery while no
 * page was open. A browser that never opens the Inbox again before the outbox lets the entry go (a week after it
 * settles) names nothing.
 */
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import { get } from '../api';
import { InboxApiError } from '../apiError';
import { inboxUrl } from '../inboxUrl';
import { hearOutbox } from '../outboxReceipt';
import { keepStartedAgentName } from '../agents/agentFaces';

export const HELD_START_NAMES_KEY = 'plannotator-inbox-held-start-names';
/** At most this many wait at once; the oldest goes first. */
const KEPT = 20;

interface HeldName {
  key: string;
  name: string;
  machine: string;
}

const isHeldName = (v: unknown): v is HeldName => !!v && typeof (v as HeldName).key === 'string' && typeof (v as HeldName).name === 'string' && typeof (v as HeldName).machine === 'string';

// Private mode or a full store: the name is not kept for a held start, as before this file.
function waiting(): HeldName[] {
  try {
    const value = JSON.parse(localStorage.getItem(HELD_START_NAMES_KEY) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter(isHeldName) : [];
  } catch {
    return [];
  }
}

function keep(list: HeldName[]): void {
  try {
    if (list.length > 0) localStorage.setItem(HELD_START_NAMES_KEY, JSON.stringify(list));
    else localStorage.removeItem(HELD_START_NAMES_KEY);
  } catch {
    // As above.
  }
}

/** The entry as it is now: the frame for it may have come before the held answer reached this page, or while none was open. */
function readAgain(held: HeldName): void {
  void get<{ entry: OutboxView }>(inboxUrl(`/outbox/${encodeURIComponent(held.key)}`)).then(
    ({ entry }) => settle(entry),
    (cause) => {
      // The outbox no longer has it: nothing will say what became of it.
      if (cause instanceof InboxApiError && cause.status === 404) keep(waiting().filter((h) => h.key !== held.key));
    },
  );
}

function settle(entry: OutboxView | undefined): void {
  if (!entry || entry.state === 'queued' || entry.state === 'sending') return;
  const list = waiting();
  const held = list.find((h) => h.key === entry.key);
  if (!held) return;
  keep(list.filter((h) => h !== held));
  const launch = entry.state === 'delivered' ? (entry.answer as { launch?: { id?: unknown } } | null)?.launch?.id : null;
  if (typeof launch === 'string') keepStartedAgentName(launch, held.name, held.machine);
}

/** A named start held for `machine` under the outbox's `key` (ComposeDialog's held Send). */
export function holdStartName(key: string, name: string, machine: string): void {
  const held = { key, name, machine };
  keep([...waiting().filter((h) => h.key !== key), held].slice(-KEPT));
  readAgain(held);
}

/** An `outbox` frame settles its entry; a connect (no entry) reads each waiting one again. */
export function hearHeldStartNames(entry?: OutboxView): void {
  if (entry) settle(entry);
  else waiting().forEach(readAgain);
}

hearOutbox(hearHeldStartNames);
