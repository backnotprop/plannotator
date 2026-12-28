/**
 * A pick is kept in this browser from its save until the Inbox answers, so one that did not land (the page older than
 * its Inbox after an update, the Inbox restarting, a tab closed mid-save) is saved by the next page load. It goes at the
 * revision it was made on: a question answered, closed or picked otherwise since refuses it, and it is let go.
 *
 * At most 50 picks (the oldest go first), 14 days.
 */
import { SERVER_SESSION_MISMATCH_CODE } from '@plannotator/core/server-session';
import { InboxApiError, InboxHeldError } from '../../api';
import { machineOf, rememberMachine } from '../../inboxUrl';
import type { PickSave } from './picks';

const KEY = 'plannotator-inbox-picks-kept';
const MAX = 50;
const MAX_AGE_MS = 14 * 24 * 60 * 60_000;
/** `machine`: the linked computer its thread lives on. A page just loaded has not learned that yet, and would ask this one. */
type Kept = Record<string, { save: PickSave; at: number; machine?: string }>;

const idOf = (save: Pick<PickSave, 'messageId' | 'key'>) => `${save.messageId}/${save.key}`;

function read(): Kept {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Kept;
    return Object.fromEntries(Object.entries(kept).filter(([, one]) => typeof one?.save?.messageId === 'string' && Date.now() - one.at < MAX_AGE_MS));
  } catch {
    return {};
  }
}

function write(kept: Kept): void {
  try {
    const newest = Object.entries(kept).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX);
    if (newest.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    // Storage full or blocked: the pick stays on its card only, and the words say so (`pickKept`).
  }
}

export function keepPick({ keepalive: _k, ...save }: PickSave): void {
  const machine = machineOf(save.messageId);
  write({ ...read(), [idOf(save)]: { save, at: Date.now(), ...(machine ? { machine } : {}) } });
}

export function letPickGo(save: Pick<PickSave, 'messageId' | 'key'>): void {
  const { [idOf(save)]: mine, ...rest } = read();
  if (mine) write(rest);
}

/** The Inbox has the pick, or will never take it: a refusal of the pick itself. Not one of the page, the sign-in or the moment. */
export function pickSettledBy(cause: unknown): boolean {
  if (cause instanceof InboxHeldError) return true;
  return cause instanceof InboxApiError && cause.status >= 400 && cause.status < 500 && cause.code !== SERVER_SESSION_MISMATCH_CODE && cause.code !== 'machine_not_linked' && ![401, 403, 408, 425, 429].includes(cause.status);
}

/** A pick of this message (of its question `key`) is kept for the next load. */
export const pickKept = (messageId: string, key?: string): boolean => Object.values(read()).some(({ save }) => save.messageId === messageId && (key === undefined || save.key === key));

/** Why a pick did not save, on its own card's screen. The Inbox's "nothing was saved" is not true of one kept here. */
export function pickFailedWords(cause: unknown, messageId: string, key: string): string {
  if (!(cause instanceof InboxApiError)) return 'The pick was not saved.';
  return cause.code === SERVER_SESSION_MISMATCH_CODE && pickKept(messageId, key) ? 'This Inbox page is out of date. Your pick is kept: reload the page to save it.' : cause.message;
}

/** The same with its card gone from the screen. */
export const pickAwayWords = (subject: string, kept: boolean): string =>
  kept ? `Pick not saved yet. Your answer in "${subject}" is kept, and saves when you reload the page.` : `Pick not saved. Your answer in "${subject}" did not reach the Inbox.`;

/** What an earlier load kept, oldest first, each routed to its own computer. */
export function keptPicks(): PickSave[] {
  const kept = Object.values(read()).sort((a, b) => a.at - b.at);
  for (const { save, machine } of kept) rememberMachine([save.messageId], machine);
  return kept.map(({ save }) => save);
}
