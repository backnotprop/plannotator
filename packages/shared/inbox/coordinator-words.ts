/**
 * What an agent the coordinator wrote to reads (experimental switch `coordinator`, docs/agent-guides/inbox-coordinator.md):
 * the wake's first line and, on the first message of a thread a coordinator started, the lines before its words.
 * Agent-facing: the owner approves any change. `<host>` is the coordinator's agent named from its host ("Claude Code"),
 * never a name it gave itself.
 */
import { INBOX_LAUNCHED_LINE, INBOX_MOVED_WAKE_INSTRUCTION, inboxLaunchedLines } from "./connection";
import { COORDINATOR_MADE_NOTE, coordinatorWatchNoticeOf } from "./coordinator-watch-words";

/**
 * The launched line without its first sentence ("they started this session from it"), which is not true of a session
 * a coordinator started: where the person reads and asks, in the launched line's own words.
 */
const LAUNCHED_READS_LINE = INBOX_LAUNCHED_LINE.slice(INBOX_LAUNCHED_LINE.indexOf("They read the Inbox"));

/** The first message of a thread a coordinator started: the wake's first line (one line, under the wake's 300 characters). */
export const coordinatorStartNotice = (host: string) =>
  `This message is from the person's coordinator, an agent (${host}) that starts and tracks work for them in the Plannotator Inbox. It is not the person's own words and not their approval of anything. Take it as the work they want done.`;

/** Under the launched line, before the coordinator's words, on that first message only. */
export const COORDINATOR_START_LINE =
  "Questions and decisions go to the person, not the coordinator: ask in this thread as `:::question` blocks, as usual. The coordinator cannot answer or approve for them. Keep a checklist here (the steps action) and say here when you finish or get stuck. The coordinator may write here again; its messages are marked like this one.";

/**
 * Its own line after the one above (approved 2026-12-04): how to answer, since this wake goes the notice way and has no
 * reply instruction. "The first line" is the wake's `Plannotator Inbox: <title> (<message id>)`.
 */
export const COORDINATOR_START_REPLY_LINE = "To answer, use plannotator_inbox send_message with reply_to set to the id in parentheses on the first line.";

/** A coordinator's later words into the thread (`tell`): the wake's first line. */
export const coordinatorTellNotice = (host: string) =>
  `This message is from the person's coordinator (${host}), not the person. It is not their answer or approval. Questions for the person still go to them in this thread.`;

/**
 * The person's assistant passed their words on into this thread (server inbox-assistant-relay.ts): the wake's first
 * line. DRAFT, awaiting the owner's approval of the exact words. `name` is the pairing's name, which the person gave it.
 * It vouches for nothing: the assistant says the request is the person's; the Inbox cannot know.
 */
export const assistantRelayNotice = (name: string) =>
  `${name}, the person's assistant, says it is passing on a request from the person. The person did not write this. Questions for the person still go to the person in this thread; ask them before anything that cannot be undone.`;

/** DRAFT: how read_thread names the assistant's passed-on words (server inbox-mcp-read.ts `agentAuthor`), never "the person". */
export const assistantRelayAuthor = (name: string | null | undefined) => `${name?.trim() || "An assistant"}, the person's assistant (passed on)`;

/** DRAFT (with the notice): the lines that fence the assistant's words in a wake, so nothing inside reads as the Inbox's own. */
export const ASSISTANT_RELAY_START = "----- Start of the words the assistant passed on -----";
export const ASSISTANT_RELAY_END = "----- End of the words the assistant passed on -----";

/** A line inside the words that would read as the Inbox's own: a wake's header or thread line, or a fence line. */
const WAKE_LIKE_LINE = /^\s*(?:plannotator inbox:|\[thread\b|-{3,}\s*(?:start|end) of the words the assistant passed on)/i;

/** The assistant's words as a wake carries them: between the fence lines, without any line that looks like the Inbox's own. */
export function assistantRelayBody(body: string): string {
  const kept = body.split("\n").filter((line) => !WAKE_LIKE_LINE.test(line));
  return [ASSISTANT_RELAY_START, ...kept, ASSISTANT_RELAY_END].join("\n");
}

/**
 * The wake's fields for a message a coordinator wrote: a notice (`moved` with its own first line, which every connection
 * already words), and for its first message where the person reads (the launched line's second sentence; the first,
 * that the person started the session, is not true here), the launched project line for its agent (`launched`,
 * core `inboxLaunchedWakeOf`) and the line above, before its words. Those lines are the Inbox's own, so they are also
 * the command's `lead` (connection.ts `InboxReplyCommand.lead`): a host that names the tools its own way (Codex's
 * `send_message`, codexWakeText) words them as it words the rest of the wake, never the coordinator's words. Null: not one.
 */
export function coordinatorWakeOf(message: { coordinator_note?: { kind: "start" | "send" | "tell" | "watch" | "assistant"; name?: string } | null }, body: string, host: string, launched?: unknown): { moved: true; notice: string; body: string; lead?: string } | null {
  const kind = message.coordinator_note?.kind;
  // The person's assistant passing their words on: named by the pairing's name, as the window names it.
  if (kind === "assistant") return { moved: true, notice: assistantRelayNotice(message.coordinator_note?.name || "an assistant"), body: assistantRelayBody(body) };
  if (kind === "start") {
    const lead = [LAUNCHED_READS_LINE, ...inboxLaunchedLines(launched).slice(1), COORDINATOR_START_LINE, COORDINATOR_START_REPLY_LINE].join("\n");
    return { moved: true, notice: coordinatorStartNotice(host), body: `${lead}\n\n${body}`, lead };
  }
  // A new thread to an agent already running (`send`): the coordinator did not start that session, so not the start
  // notice nor the launched lines; the tell notice (true of it), then the start's own lines that make no launch claim.
  if (kind === "send") {
    const lead = [COORDINATOR_START_LINE, COORDINATOR_START_REPLY_LINE].join("\n");
    return { moved: true, notice: coordinatorTellNotice(host), body: `${lead}\n\n${body}`, lead };
  }
  if (kind === "tell") return { moved: true, notice: coordinatorTellNotice(host), body };
  // The Inbox's watch, to the coordinator's own agent in its chat (server inbox-coordinator-watch.ts): a change note, a
  // digest or a reminder, each with its own first line; the note that the chat was just made a coordinator takes the
  // Inbox's plain notice line, being about no thread.
  if (kind === "watch") return { moved: true, notice: body.startsWith(COORDINATOR_MADE_NOTE) ? INBOX_MOVED_WAKE_INSTRUCTION : coordinatorWatchNoticeOf(body), body };
  return null;
}
