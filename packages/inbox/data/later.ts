/**
 * Send later in the window (docs/agent-guides/inbox-later.md): the waiting messages, read from the computer that owns
 * each thread, and the time picked in a box before its Send (`armed`, by box: a thread's id, or a New message's draft id).
 *
 * A thread on another computer schedules there (`/api/inbox/m/<machine>/later…`), so it waits on the computer that
 * owns it. One whose Inbox is too old to have it answers 404: the box says so before anything is scheduled.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { InboxLaterRow } from '@plannotator/core/inbox-later';
import type { InboxDraft } from '@plannotator/core/inbox-types';
import { get, post } from '../api';
import { InboxApiError } from '../apiError';
import { hasMachineMark, inboxUrl, linkedMachineFacts, machineOf } from '../inboxUrl';
import { machineAsleep } from './heard';
import { pollThread } from './shownPoll';

export type LaterArm = { at: string } | { blocked: string };

const listeners = new Set<() => void>();
const armed = new Map<string, LaterArm>();
/** Waiting messages: this Inbox's under '', a linked thread's under its id. */
const rows = new Map<string, InboxLaterRow[]>();
/** The keys of Sends that became scheduled ones: their "Sending…" bubble is not drawn (sendDraw.ts). */
const scheduledKeys = new Set<string>();
let version = 0;
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const urlFor = (threadId: string | null, rest = '', query?: string) => inboxUrl(`/later${rest}`, query, threadId ? machineOf(threadId) : null);

/** Read again: this Inbox's list, and each linked thread a window shows. */
export async function laterRefresh(threadId?: string | null): Promise<void> {
  const far = threadId && machineOf(threadId) ? threadId : null;
  // An older computer has no scheduled messages to read (its 404 would be a console error on every thread opened).
  if (far && !hasMachineMark(machineOf(far), 'send-later')) return void (rows.set(far, []), changed());
  try {
    const { later } = await get<{ later: InboxLaterRow[] }>(far ? urlFor(far, '', `thread=${encodeURIComponent(far)}`) : urlFor(null));
    rows.set(far ?? '', later);
  } catch {
    // What is shown stays: a computer that is away still sends it at its time.
    if (far && !rows.has(far)) rows.set(far, []);
  }
  changed();
}

/** An `event: later` frame (eventFrames.ts): this Inbox's list changed. */
export function onLaterFrame(): void {
  void laterRefresh(null);
  for (const id of one.keys()) void laterRecordRead(id);
  for (const key of rows.keys()) if (key && !machineAsleep(machineOf(key))) void laterRefresh(key);
}

function useLaterVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** The waiting, late and failed messages of one thread (`null`: the New messages, which have no thread yet). */
export function useLaterRows(threadId: string | null): InboxLaterRow[] {
  useLaterVersion();
  const far = threadId && machineOf(threadId) ? threadId : null;
  useEffect(() => {
    // The clock on that computer sends without telling this window: read again now and then while it is shown.
    return pollThread(far ?? '', 'later', () => laterRefresh(far), (answer) => answer, 20_000);
  }, [far]);
  const list = rows.get(far ?? '') ?? [];
  const mine = threadId ? list.filter((row) => row.thread_id === threadId && !(row.state === 'sent' && !row.sent?.late)) : list.filter((row) => row.kind === 'new' && row.state !== 'sent');
  return mine.sort((a, b) => a.send_at.localeCompare(b.send_at));
}

/** The time picked in a box, or why it cannot be picked there. */
export function useLaterArmed(box: string): LaterArm | null {
  useLaterVersion();
  return armed.get(box) ?? null;
}
/** The time picked in a box, read at its Send. A box that says why it cannot (another computer too old or away) refuses
 * the Send with those words, so nothing goes now that the person meant for later; the words stay in the box. */
export const laterArmedAt = (box: string): string | null => {
  const arm = armed.get(box);
  if (arm && 'blocked' in arm) throw new InboxApiError(409, 'later_blocked', arm.blocked);
  return arm ? arm.at : null;
};
export function laterDisarm(box: string): void {
  if (armed.delete(box)) changed();
}

/**
 * A time picked. On another computer's thread it waits there, so that computer must take it now: one too old to have
 * Send later says "Update Laptop to send later there", one away says it cannot be reached (it would otherwise wait on
 * the wrong computer). Read from what this window already knows of it: no request.
 */
export function laterArm(box: string, at: string): void {
  const machine = machineOf(box);
  armed.set(box, (machine && laterRefusalFor(machine)) ? { blocked: laterRefusalFor(machine)! } : { at });
  changed();
}

/** Why another computer cannot keep a scheduled message now, in the words the box shows; null when it can. */
export function laterRefusalFor(machine: string): string | null {
  const facts = linkedMachineFacts(machine);
  const name = facts?.name ?? 'that computer';
  if (!hasMachineMark(machine, 'send-later')) return `Update ${name} to send later there`;
  return facts && facts.state !== 'online' ? `${name} cannot be reached now.` : null;
}

export const isScheduledKey = (key: string) => scheduledKeys.has(key);

/** A New message scheduled in this window: the person's own act, so its row goes into the list at once (App.tsx). */
const ownNew = new Set<(id: string) => void>();
export function onOwnLaterNew(listener: (id: string) => void): () => void {
  ownNew.add(listener);
  return () => void ownNew.delete(listener);
}

/** A scheduled New message became its thread while its page was open: that thread's row comes in at once, as a Send's own. */
export function laterBecameThread(threadId: string): void {
  for (const listener of ownNew) listener(threadId);
}

/** A Send pressed with a time picked: kept on the thread's computer instead of sent. Answers as a reply that went. */
export async function laterSchedule(kind: 'reply' | 'new', target: { messageId?: string; threadId?: string; machine?: string | null }, request: Record<string, unknown>, sendAt: string): Promise<InboxLaterRow> {
  if (typeof request.idempotency_key === 'string') scheduledKeys.add(request.idempotency_key);
  const machine = target.machine ?? (target.threadId ? machineOf(target.threadId) : target.messageId ? machineOf(target.messageId) : null);
  const refused = machine ? laterRefusalFor(machine) : null;
  if (refused) throw new InboxApiError(409, 'later_blocked', refused);
  const { later } = await post<{ later: InboxLaterRow }>(inboxUrl('/later', undefined, machine), { idempotency_key: crypto.randomUUID(), kind, ...(target.messageId ? { message_id: target.messageId } : {}), request, send_at: sendAt }).catch((cause: unknown) => {
    // An older Inbox on that computer has no Send later: nothing was scheduled, and the box says what to do.
    if (machine && cause instanceof InboxApiError && cause.status === 404 && cause.code !== 'message_not_found') throw new InboxApiError(409, 'later_blocked', `Update ${linkedMachineFacts(machine)?.name ?? 'that computer'} to send later there`);
    // Gone away since the time was picked: nothing was scheduled, said in the box's own line, the words kept.
    if (machine && cause instanceof InboxApiError && cause.code === 'machine_offline') throw new InboxApiError(409, 'machine_offline', cause.message);
    throw cause;
  });
  if (kind === 'new') for (const listener of ownNew) listener(later.id);
  // New message takes its own time back (compose/composeLater.tsx).
  if (kind === 'reply') laterDisarm(target.threadId ?? later.thread_id ?? '');
  await laterRefresh(target.threadId && machineOf(target.threadId) ? target.threadId : null);
  return later;
}

export type LaterOp = 'send_now' | 'retry' | 'ok' | 'cancel';

/** A reply's words this window just put back as its box's draft (Edit, Cancel): reading them back is the person's own act. */
const putBackHere = new Map<string, { words: string; at: number }>();
export const laterPutBackHere = (threadId: string, body: string): boolean => {
  const own = putBackHere.get(threadId);
  return !!own && Date.now() - own.at < 15_000 && body.startsWith(own.words);
};

/** A reply's Edit or Cancel opens its thread's box, then reads the draft it put back into it (set by thread/ThreadSlot.tsx). */
let editedReply: ((threadId: string) => void) | null = null;
export const laterOnEditedReply = (open: (threadId: string) => void) => void (editedReply = open);

/** Send now, Try again, OK, Cancel (its words and files back in the box), or Edit: Cancel, and the time back on Send. */
export async function laterAct(row: InboxLaterRow, op: LaterOp | 'edit'): Promise<{ draft?: InboxDraft }> {
  // A New message's row is known by its own id (the list named its computer): it acts on that computer.
  const threadId = row.thread_id ?? (row.kind === 'new' ? row.id : null);
  // A key, as every write another computer's door takes.
  const body = { ...(op === 'edit' || op === 'cancel' ? { op: 'cancel', put_back: true } : { op }), idempotency_key: crypto.randomUUID() };
  if ((op === 'edit' || op === 'cancel') && row.kind === 'reply' && threadId) putBackHere.set(threadId, { words: row.words, at: Date.now() });
  const answer = await post<{ draft?: InboxDraft }>(urlFor(threadId, `/${encodeURIComponent(row.id)}`), body);
  // A New message's time goes to the draft it became: the box that opens with it (compose/composeLater.tsx).
  const box = row.kind === 'new' ? answer.draft?.id : threadId;
  if (op === 'edit' && box && Date.parse(row.send_at) > Date.now()) armed.set(box, { at: row.send_at });
  if (row.kind === 'new') void laterRecordRead(row.id);
  // An agent's own scheduled words are not the person's reply: its Cancel opens nothing.
  if ((op === 'edit' || (op === 'cancel' && !row.needs_ok)) && row.kind === 'reply' && threadId) editedReply?.(threadId);
  await laterRefresh(threadId && machineOf(threadId) ? threadId : null);
  return answer;
}

/** One scheduled message by id, read on the computer that keeps it: `gone` once it was cancelled. */
const one = new Map<string, InboxLaterRow | 'gone'>();
async function laterRecordRead(id: string): Promise<void> {
  if (one.get(id) === 'gone') return;
  try {
    // A cancelled one answers `later: null` (with `cancelled`, as it last was): gone.
    one.set(id, (await get<{ later: InboxLaterRow | null }>(urlFor(id, `/${encodeURIComponent(id)}`))).later ?? 'gone');
  } catch (cause) {
    if (cause instanceof InboxApiError && cause.status === 404) one.set(id, 'gone');
    else return;
  }
  changed();
}

/** A scheduled New message's page (compose/LaterThread.tsx): its record, read again now and then and on every `later` frame. */
export function useLaterRecord(id: string): InboxLaterRow | 'gone' | null {
  useLaterVersion();
  useEffect(() => {
    void laterRecordRead(id);
    const timer = setInterval(() => void laterRecordRead(id), 4_000);
    return () => clearInterval(timer);
  }, [id]);
  return one.get(id) ?? null;
}
