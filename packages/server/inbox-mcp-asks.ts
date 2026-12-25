/**
 * A thread's asks for agents (shared/inbox/thread-asks.ts): the `asks` field of send_message and `steps`, what their
 * results say of it, and read_thread's lines. Offered where the checklist is (`stepsOn`).
 */
import * as z from "zod";
import { INBOX_ASK_STATES, INBOX_ASK_TEXT_MAX, inboxAskReader, inboxAskStateOf, type InboxAsk, type InboxAuthor } from "@plannotator/core/inbox-types";
import { INBOX_ASKS_FIELD_DESCRIPTION } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { askMarksText } from "@plannotator/shared/inbox/thread-asks";

export const ASKS_FIELD = z
  .array(
    z
      .object({
        key: z.string(),
        name: z.string().optional(),
        state: z.preprocess((value) => inboxAskStateOf(value) ?? value, z.enum(INBOX_ASK_STATES)).optional(),
        now: z.string().optional().describe(`One short line, up to ${INBOX_ASK_TEXT_MAX} characters.`),
      }),
  )
  .describe(INBOX_ASKS_FIELD_DESCRIPTION);

/** Whose thread it is, when a coordinator is in it: its own chat keeps its asks there; in a worker's, only the person's own count. */
export type AskThreadHolder = (threadId: string) => "chat" | "worker" | null;

const { $schema: _schema, ...ASKS_SHAPE } = z.toJSONSchema(ASKS_FIELD, { io: "input" });
/** send_message's: shown as above, taken as it comes, so an ask that does not read never stops the message. */
export const SENT_ASKS_FIELD = z.unknown().meta(ASKS_SHAPE);

const progress = (asks: readonly InboxAsk[]) => `${asks.filter((ask) => ask.state === "complete").length} of ${asks.length} complete`;

export interface AsksInput {
  thread_id: string;
  agent: InboxAuthor;
  asks?: unknown;
  reply_to?: string | null;
  answer?: string | null;
  /** The agent no longer waits for the result: it hears nothing, so no mark counts as told to it. */
  unheard?: boolean;
}

/** Writes a call's asks and says so, led by a space; "" when it carries none and the person marked nothing. Refuses a list that does not read, unless `loose`. */
export function saveAsks(store: InboxStore, holder: AskThreadHolder | undefined, input: AsksInput & { loose?: boolean }): string {
  let said = "";
  let kept: string[] = [];
  const session = input.agent.kind === "agent" ? input.agent.session?.trim() : undefined;
  if (input.asks !== undefined && input.asks !== null && !(Array.isArray(input.asks) && input.asks.length === 0)) {
    const held = holder?.(input.thread_id) ?? null;
    if (held === "chat") said = " Asks not saved: this chat keeps its own, with `coordinator ask`.";
    else if (held === "worker" && store.personWrote(input.thread_id) === false) said = " Asks not saved: the person asked for nothing in this thread; your coordinator keeps track of its own.";
    else {
      const wrote = store.setThreadAsks({ ...input, asks: input.asks });
      kept = wrote.kept;
      const count = Array.isArray(input.asks) ? input.asks.length : 1;
      if (wrote.skipped.length < count) said = ` Asks saved: ${progress(store.threadAsks(input.thread_id))}.`;
      if (wrote.skipped.length > 0) said += ` Asks not saved: ${wrote.skipped.join(" ")} Send them with the steps action.`;
    }
  }
  const marks = session && !input.unheard ? store.takeAskMarks(input.thread_id, inboxAskReader(session, input.agent.kind === "agent" ? input.agent.subagent : null)) : [];
  return marks.length ? `${said} ${askMarksText(marks, kept)}` : said;
}

/** The same for a message that is sent already: whatever its asks are, the send stands. */
export function saveSentAsks(store: InboxStore, holder: AskThreadHolder | undefined, input: AsksInput): string {
  try {
    return saveAsks(store, holder, { ...input, loose: true });
  } catch (error) {
    return ` Asks not saved (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** A read showed the person's marks to `reader`. Never fails the read. */
export function askMarksShown(store: InboxStore, threadId: string, reader: string): void {
  try {
    store.takeAskMarks(threadId, reader);
  } catch {
    // Told again with its next call.
  }
}

const quoted = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line);
};

/** The person's messages since the agent last wrote that no ask was made after, named once in the send's result; "" when none. */
export function unloggedAsksText(store: InboxStore, holder: AskThreadHolder | undefined, input: { thread_id: string; session: string | undefined; sent: string }): string {
  if (!input.session?.trim() || holder?.(input.thread_id) === "chat") return "";
  const { fresh } = store.unloggedWords(input.thread_id, input.session.trim(), input.sent);
  if (fresh.length === 0) return "";
  const words = fresh.slice(-3).map((id) => quoted(store.message(id)?.body ?? ""));
  return `\nNot logged yet: ${words.join(", ")}. The person cannot see where it stands. Log each request in it now: the steps action with thread_id ${JSON.stringify(input.thread_id)} and asks [{ key, name, state, now }]. Only a comment or an answer needs no ask.`;
}

export function threadAsksText(store: InboxStore, threadId: string): string[] {
  const asks = store.threadAsks(threadId);
  if (asks.length === 0) return [];
  return [`Asks (${progress(asks)}):`, ...asks.map((ask) => `- ${ask.state}: ${ask.name} [${ask.key}]${ask.now ? ` · ${ask.now}` : ""}${ask.mark ? ` (the person marked it ${ask.mark.done ? "done" : "not done"})` : ""}`)];
}
