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

/** One ask as an agent sent it, or why it does not read. */
function askWriteOf(entry: unknown, known: (key: string) => boolean): AskWrite | string {
  const { key, name: named, state: stated, now } = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
  if (!isAskKey(key)) return `${typeof key === "string" ? `${cleanLine(key, 40) ?? "an empty key"}: ` : ""}${ASK_KEY_ERROR}`;
  const state = stated === undefined || stated === null ? null : inboxAskStateOf(stated);
  if (stated !== undefined && stated !== null && !state) return `${key}: state is open, in-progress or complete.`;
  const name = cleanLine(named, INBOX_ASK_TEXT_MAX);
  if (!name && !known(key)) return `${key} is new here: give it a name.`;
  return { key, name, state, now: now === undefined ? undefined : cleanLine(now, INBOX_ASK_TEXT_MAX) };
}

/** The asks a call carries. `known`: the keys the thread has, which need no name again. `loose`: one that does not read is skipped with its reason, never refused. */
export function askWritesOf(value: unknown, known: (key: string) => boolean, loose = false): { writes: AskWrite[]; skipped: string[] } {
  const writes = new Map<string, AskWrite>();
  const skipped: string[] = [];
  const list = Array.isArray(value) ? value.map((entry) => askWriteOf(entry, known)) : ["an array of { key, name, state, now? }."];
  for (const write of list) {
    if (typeof write !== "string") writes.set(write.key, write);
    else if (loose) skipped.push(write);
    else throw refused(write);
  }
  return { writes: [...writes.values()], skipped };
}

/**
 * The person's message a call's new asks came from, as near as can be told: it came since the agent last wrote, no ask
 * followed it, and the call replies to it (the ask may still be about an older one). With no reply named, it must be their only one and the thread's first ask.
 */
export function askSourceOf(input: { unlogged: readonly string[]; fresh: readonly string[]; replyTo: string | null; added: number; first: boolean }): string | null {
  const { unlogged, fresh, replyTo } = input;
  if (fresh.length !== 1 || (unlogged.length !== 1 && input.added !== 1)) return null;
  return replyTo === fresh[0] || (replyTo === null && input.first && unlogged.length === 1) ? fresh[0]! : null;
}

/** Whether `reader` was told of the mark. A mark from this file's first version says nobody. */
export const askMarkTold = (mark: NonNullable<InboxAsk["mark"]>, reader: string): boolean => (mark.told ?? []).includes(reader);

/** The ask after an agent's write, or null: the person marked it otherwise and this agent (`reader`) was not told. */
export function writtenAsk(before: InboxAsk | null, write: AskWrite, by: { id: string; project_id: string; thread_id: string; agent: Extract<InboxAuthor, { kind: "agent" }>; reader: string; at: string; source: string | null; answer: string | null }): InboxAsk | null {
  const state = write.state ?? before?.state ?? "open";
  const stands = !!before?.mark && before.mark.done === (state === "complete");
  // A line with no state may say it is done all the same.
  if (before?.mark && (!stands || (write.state === null && write.now)) && !askMarkTold(before.mark, by.reader)) return null;
  const now = write.now === undefined ? (before?.state === state ? before.now : undefined) : (write.now ?? undefined);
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
    ...(stands ? { mark: before!.mark } : {}),
  };
}

/** The person's press on an ask. Not done takes the agent's line and its answer away: both said it was. */
export function markedAsk(ask: InboxAsk, done: boolean, at: string): InboxAsk {
  const { now, answer_id, mark: _mark, ...rest } = ask;
  return { ...rest, state: done ? "complete" : "open", ...(done && now ? { now } : {}), ...(done && answer_id ? { answer_id } : {}), updated_at: at, mark: { done, at, told: [] } };
}

/** What an agent hears of the person's marks, once. `kept`: the asks whose new state was not taken for it. */
export const askMarksText = (asks: readonly InboxAsk[], kept: readonly string[]): string =>
  asks.map((ask) => `The person marked the ask ${JSON.stringify(ask.name)} (${ask.key}) ${ask.mark!.done ? "done" : "not done"}${kept.includes(ask.key) ? ": kept as the person marked it, your update was not saved. Send it again only if it is true after that" : ""}.`).join(" ");
