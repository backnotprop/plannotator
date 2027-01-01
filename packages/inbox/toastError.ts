/**
 * What an error toast says (design record "inbox-toasts-break-fixes"): the
 * Inbox's own sentence when the Inbox answered with one, plain words when it
 * did not answer at all, and the caller's fallback for anything else. Never a
 * browser's or a program's own words ("Failed to fetch", "Cannot read
 * properties of undefined"): those go to the console, not the toast.
 */
import { InboxApiError, InboxHeldError } from './api';
import type { InboxToastModel } from './components/Toast';
import { linkedMachineFacts, machineOf } from './inboxUrl';

/** A fetch that never reached the Inbox (Chrome, Safari, Firefox each word it their own way). */
export const INBOX_UNREACHABLE = 'The Inbox did not answer. Try again in a moment.';

const NETWORK = /failed to fetch|load failed|networkerror|network request failed|network connection was lost/i;

/** Words written for logs, not people, where the caller says so (`plain`): an id (`att_01K…`, `ini_…`, `msg_…`, `prj_…`, `sch_…`) or a file path. */
const RAW_WORDS = /\b(?:att|ini|msg|prj|sch)_[0-9A-Za-z]+|(?:^|[\s"'(])~?\.{0,2}\/[\w.-]/;

/** A refusal that carried only its status (`readJson`'s "The Inbox answered 404."): a number is plumbing, never words. */
const STATUS_ONLY = /\banswered \d+|\bHTTP \d{3}\b/i;

/** The line for a refusal with no words fit to show, when the caller gave none of its own. */
export const NOT_SAVED = "That didn't save.";

/** `gone`: the words for an artifact no longer there. `plain` (pin and Trash toasts): words carrying an id or a path give way to the fallback. */
export type ErrorWords = { gone?: string; plain?: boolean };

/** The words for `cause`, or `fallback` (else `NOT_SAVED`) when it has none fit to show. */
export function errorText(cause: unknown, fallback: string, { gone = fallback, plain = false }: ErrorWords = {}): string {
  if (cause instanceof InboxApiError && cause.code === 'artifact_not_found') return gone;
  if (cause instanceof Error && NETWORK.test(cause.message)) return INBOX_UNREACHABLE;
  // A program's own error (a TypeError, a SyntaxError from a garbled answer): its words mean nothing to the person.
  const words = cause instanceof InboxApiError || (cause instanceof Error && cause.name === 'Error') ? cause.message.trim() : '';
  return words && !(plain && RAW_WORDS.test((cause as Partial<InboxApiError>).raw ?? words)) && !STATUS_ONLY.test(words) ? words : fallback || NOT_SAVED;
}

/** The window's error toast for `cause` (a held write's clock toast too): what to do, its last sentence, always shows whole. */
export function errorToast(cause: unknown, fallback: string, words: ErrorWords = {}): Omit<InboxToastModel, 'id'> {
  // A write held for another machine did not fail: it waits in the outbox and says so, without the warning.
  if (cause instanceof InboxHeldError) return { icon: 'clock', lead: errorText(cause, fallback, words), wrap: true };
  const lead = errorText(cause, fallback, words);
  // What the toast does not say stays findable: the console has the cause itself.
  if (!(cause instanceof InboxApiError)) console.warn('[inbox] a write failed:', cause);
  return { icon: 'warn', lead, wrap: true, ...(isFinal(cause) ? { final: true as const } : {}) };
}

/** A refusal that stays one however often it is tried: what it was about is gone, or went to the agent. */
function isFinal(cause: unknown): boolean {
  return cause instanceof InboxApiError && (cause.status === 404 || cause.status === 410 || cause.code === 'ack_sent');
}

/** What only an Inbox older than reactions on every message answers to one: an earlier message, or one replied after. */
const OLDER_ACK_REFUSALS = new Set(['ack_stale', 'ack_after_reply']);

/**
 * A reaction's error toast. A linked machine's Inbox older than reactions on every message (approval
 * "inbox-reactions-every-message") still refuses one with `409 ack_stale` / `ack_after_reply`, which no Inbox of this
 * version says: the toast names that machine and that it needs an update, as a Delete such a machine refuses does
 * ("<name> needs an update to delete words"), never that store's own words.
 */
export function ackErrorToast(cause: unknown, messageId: string): Omit<InboxToastModel, 'id'> {
  if (cause instanceof InboxApiError && cause.status === 409 && OLDER_ACK_REFUSALS.has(cause.code)) {
    const home = machineOf(messageId);
    const name = (home ? linkedMachineFacts(home)?.name : null) ?? 'That machine';
    return { icon: 'warn', lead: `${name} needs an update to react to this message`, wrap: true, final: true };
  }
  return errorToast(cause, 'The thread did not change.');
}
