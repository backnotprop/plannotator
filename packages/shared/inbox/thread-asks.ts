/** A thread's asks as agents and the person write them (core inbox-asks.ts); the store keeps what comes out of here. */
import { INBOX_ASK_TEXT_MAX, inboxAskStateOf, type InboxAsk, type InboxAskState, type InboxAuthor } from "@plannotator/core/inbox-types";
import { ASK_KEY_ERROR, isAskKey } from "./coordinator-asks";
import { cleanLine } from "./coordinator-fields";
import { InboxError } from "./schema";

export interface AskWrite {
  key: string;
  name: string | null;
  state: InboxAskState | null;
  /** Undefined: not said. Null: cleared. */
  now: string | null | undefined;
}

const refused = (message: string) => new InboxError("validation_error", `asks: ${message}`, { field: "asks" });

/** The asks a call carries, or a refusal. `known`: the keys the thread has, which need no name again. */
export function askWritesOf(value: unknown, known: (key: string) => boolean): AskWrite[] {
  if (!Array.isArray(value)) throw refused("an array of { key, name, state, now? }.");
  const writes = new Map<string, AskWrite>();
  for (const entry of value as Record<string, unknown>[]) {
    if (!entry || typeof entry !== "object" || !isAskKey(entry.key)) throw refused(ASK_KEY_ERROR);
    const state = entry.state === undefined ? null : inboxAskStateOf(entry.state);
    if (entry.state !== undefined && !state) throw refused(`${entry.key}: state is open, in-progress or complete.`);
    const name = cleanLine(entry.name, INBOX_ASK_TEXT_MAX);
    if (!name && !known(entry.key)) throw refused(`${entry.key} is new here: give it a name.`);
    writes.set(entry.key, { key: entry.key, name, state, now: entry.now === undefined ? undefined : cleanLine(entry.now, INBOX_ASK_TEXT_MAX) });
  }
  return [...writes.values()];
}

/**
 * The person's message a call's new asks came from, only when there is no doubt: the one message of theirs no ask has
 * followed yet, or the one the agent replies to when it adds a single ask and that message alone came since it last wrote.
 */
export function askSourceOf(input: { unlogged: readonly string[]; fresh: readonly string[]; replyTo: string | null; added: number }): string | null {
  const { unlogged, fresh, replyTo } = input;
  if (unlogged.length === 1) return unlogged[0]!;
  return input.added === 1 && fresh.length === 1 && fresh[0] === replyTo ? replyTo : null;
}

export function writtenAsk(before: InboxAsk | null, write: AskWrite, by: { id: string; project_id: string; thread_id: string; agent: Extract<InboxAuthor, { kind: "agent" }>; at: string; source: string | null; answer: string | null }): InboxAsk {
  const said = write.state ?? before?.state ?? "open";
  // The person's mark stands until an agent has heard of it.
  const mark = before?.mark?.pending ? before.mark : undefined;
  const state = mark ? before!.state : said;
  const now = write.now === undefined ? (before?.state === state || write.state === null ? before?.now : undefined) : (write.now ?? undefined);
  const answer = state !== "complete" ? undefined : before?.state === "complete" ? before.answer_id : (by.answer ?? undefined);
  const source = before ? before.message_id : (by.source ?? undefined);
  return {
    id: before?.id ?? by.id,
    project_id: by.project_id,
    thread_id: by.thread_id,
    key: write.key,
    name: write.name ?? before!.name,
    state,
    ...(now ? { now } : {}),
    ...(source ? { message_id: source } : {}),
    ...(answer ? { answer_id: answer } : {}),
    agent: by.agent,
    created_at: before?.created_at ?? by.at,
    updated_at: by.at,
    ...(mark ? { mark } : before?.mark && state === before.state ? { mark: before.mark } : {}),
  };
}

/** The person's press on an ask. Not done takes the agent's line and its answer away: both said it was. */
export function markedAsk(ask: InboxAsk, done: boolean, at: string): InboxAsk {
  const { now, answer_id, mark: _mark, ...rest } = ask;
  return { ...rest, state: done ? "complete" : "open", ...(done && now ? { now } : {}), ...(done && answer_id ? { answer_id } : {}), updated_at: at, mark: { done, at, pending: true } };
}

/** What an agent hears of the person's marks, once. */
export const askMarksText = (asks: readonly InboxAsk[]): string =>
  asks.map((ask) => `The person marked the ask ${JSON.stringify(ask.name)} (${ask.key}) ${ask.mark!.done ? "done" : "not done"}.`).join(" ");
