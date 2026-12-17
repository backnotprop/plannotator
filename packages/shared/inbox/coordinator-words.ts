/**
 * What an agent the coordinator wrote to reads (experimental switch `coordinator`, docs/agent-guides/inbox-coordinator.md):
 * the wake's first line and, on the first message of a thread a coordinator started, the lines before its words.
 * Agent-facing: the owner approves any change. `<host>` is the coordinator's agent named from its host ("Claude Code"),
 * never a name it gave itself.
 */
import { INBOX_LAUNCHED_LINE, INBOX_MOVED_WAKE_INSTRUCTION, inboxLaunchedLines } from "./connection";
import { isCoordinatorSetupNote } from "./coordinator-setup-words";
import { COORDINATOR_SWITCH_NOTICE } from "./coordinator-switch-words";
import { coordinatorWatchNoticeOf, isCoordinatorMadeNote } from "./coordinator-watch-words";
import { assistantRelayFenced } from "@plannotator/core/inbox-cloud";

/**
 * The launched line without its first sentence ("they started this session from it"), which is not true of a session
 * a coordinator started: where the person reads and asks, in the launched line's own words.
 */
const LAUNCHED_READS_LINE = INBOX_LAUNCHED_LINE.slice(INBOX_LAUNCHED_LINE.indexOf("They read the Inbox"));

/** The first message of a thread a coordinator started: the wake's first line (one line, under the wake's 300 characters). */
export const coordinatorStartNotice = (host: string) =>
  `This message is from the person's coordinator, an agent (${host}) that starts and tracks work for them in the Plannotator Inbox. It is not the person's own words and not their approval of anything. Take it as the work they want done.`;

/** The first words of a coordinator's chat that another agent made for the person: one line, under the wake's 300 characters. */
export const coordinatorMadeByNotice = (host: string) =>
  `The person asked another agent of theirs (${host}) to start you as a coordinator in the Plannotator Inbox. The words below are that agent's, not the person's own and not their approval of anything.`;

/** Under the launched line, before the coordinator's words, on that first message only. */
export const COORDINATOR_START_LINE =
  "Questions and decisions go to the person, not the coordinator: ask in this thread as `:::question` blocks, as usual. The coordinator may answer or start a plan for them; its answer says so. When how it should look is open, show the person two or three pictures to pick from before you build it; when they picked, or said what to change, just build that. Show what you built here, before and after, with send_message's `look`. Keep a checklist here (the steps action) and say here when you finish or get stuck. The coordinator may write here again; its messages are marked like this one.";

/**
 * Its own line after the one above (approved 2026-12-04): how to answer, since this wake goes the notice way and has no
 * reply instruction. "The first line" is the wake's `Plannotator Inbox: <title> (<message id>)`.
 */
export const COORDINATOR_START_REPLY_LINE = "To answer, use plannotator_inbox send_message with reply_to set to the id in parentheses on the first line.";

/**
 * The wake's first line on what another agent started or wrote by command (`plannotator inbox agents start|message`,
 * `subagents message`; the note's `agent`). Approved by the owner, 2026-12-16. One line, under the wake's 300 characters.
 */
export const agentCommandNotice = (host: string) =>
  `This message is from another agent (${host}) working with the person, sent through their Plannotator Inbox. It is not the person's own words and not their approval of anything. Questions and decisions still go to the person in this thread.`;

/** The notice above another agent's words by command where the words go as they are (Conductor), or null: not one. `names`: its host's name. */
export const agentCommandLeadOf = (message: { coordinator_note?: { host?: string | null; agent?: true } | null }, names: Readonly<Record<string, string>>): string | null => {
  const note = message.coordinator_note;
  return note?.agent ? agentCommandNotice(note.host && Object.hasOwn(names, note.host) ? names[note.host]! : "an agent") : null;
};

/** A coordinator's later words into the thread (`tell`): the wake's first line. */
export const coordinatorTellNotice = (host: string) =>
  `This message is from the person's coordinator (${host}), not the person. It is not their answer or approval. Questions for the person still go to them in this thread.`;

/** The wake's first line: one line, under its 300 characters. */
export const coordinatorAnswerNotice = (host: string) =>
  `The person's coordinator (${host}) answered this for them; the person did not write it. Go on with it as their answer.`;

/** The wake's first line: one line, under its 300 characters. */
export const coordinatorPlanNotice = (host: string) =>
  `The person's coordinator (${host}) answered your plan for them; the person did not press it. Go on as the line below says.`;

/**
 * The line the thread's agent reads above the words the person's assistant passed on (server inbox-assistant-relay.ts):
 * the wake's first line. DRAFT, awaiting the owner's choice of wording: swap it here, in this one constant. `{name}` is
 * the pairing's name, which the person gave it ("Charlie's dot"). One line, under the wake's 300 characters.
 */
export const ASSISTANT_RELAY_NOTICE_TEMPLATE = "{name}, the person's assistant, is passing this on for the person.";

/** The notice for one pairing: the template with its name. */
export const assistantRelayNotice = (name: string) => ASSISTANT_RELAY_NOTICE_TEMPLATE.replace("{name}", () => name);

/** DRAFT: how read_thread names the assistant's passed-on words (server inbox-mcp-read.ts `agentAuthor`), never "the person". */
export const assistantRelayAuthor = (name: string | null | undefined) => `${name?.trim() || "An assistant"}, the person's assistant (passed on)`;

/** DRAFT: stored in the person's place, but never read as the person's. */
export const coordinatorReplyAuthor = (host: string | null) => (host ? `the person's coordinator (${host})` : "the person's coordinator");

/**
 * DRAFT (with the notice): the assistant's words as a wake carries them, fenced by lines with the note's own tag and
 * each line started by "> ", so nothing inside reads as the Inbox's own (core inbox-assistant-fence.ts).
 */
export const assistantRelayBody = assistantRelayFenced;

/**
 * The wake's fields for a message a coordinator wrote: a notice (`moved` with its own first line, which every connection
 * already words), and for its first message where the person reads (the launched line's second sentence; the first,
 * that the person started the session, is not true here), the launched project line for its agent (`launched`,
 * core `inboxLaunchedWakeOf`) and the line above, before its words. Those lines are the Inbox's own, so they are also
 * the command's `lead` (connection.ts `InboxReplyCommand.lead`): a host that names the tools its own way (Codex's
 * `send_message`, codexWakeText) words them as it words the rest of the wake, never the coordinator's words. Null: not one.
 */
export function coordinatorWakeOf(message: { id?: string; coordinator_note?: { kind: "start" | "send" | "tell" | "watch" | "assistant" | "switch" | "answer" | "plan" | "made"; name?: string; agent?: true } | null; launch?: unknown }, body: string, host: string, launched?: unknown): { moved: true; notice: string; body: string; lead?: string } | null {
  const kind = message.coordinator_note?.kind;
  // Another agent's start or words by command: its own notice, and none of the coordinator's lines (it is no coordinator).
  // A session it started reads where the person reads and its folder; every first message says how to answer.
  if (message.coordinator_note?.agent && (kind === "start" || kind === "send" || kind === "tell")) {
    const lines = kind === "start" ? [LAUNCHED_READS_LINE, ...inboxLaunchedLines(launched).slice(1), COORDINATOR_START_REPLY_LINE] : kind === "send" ? [COORDINATOR_START_REPLY_LINE] : [];
    const lead = lines.join("\n");
    return lead ? { moved: true, notice: agentCommandNotice(host), body: `${lead}\n\n${body}`, lead } : { moved: true, notice: agentCommandNotice(host), body };
  }
  // The person's assistant passing their words on: named by the pairing's name, as the window names it; the words fenced
  // with the note's own tag.
  if (kind === "assistant") return { moved: true, notice: assistantRelayNotice(message.coordinator_note?.name || "an assistant"), body: assistantRelayBody(body, message.id ?? "") };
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
  if (kind === "made") {
    const lead = [LAUNCHED_READS_LINE, ...inboxLaunchedLines(launched).slice(1), COORDINATOR_START_REPLY_LINE].join("\n");
    return { moved: true, notice: coordinatorMadeByNotice(host), body: `${lead}\n\n${body}`, lead };
  }
  if (kind === "tell") return { moved: true, notice: coordinatorTellNotice(host), body };
  if (kind === "answer") return { moved: true, notice: coordinatorAnswerNotice(host), body };
  if (kind === "plan") return { moved: true, notice: coordinatorPlanNotice(host), body };
  // The person gave a coordinator's chat to this agent (server inbox-coordinator-switch.ts). One just started for it also
  // reads where the person reads (the launched line's second sentence) and its folder, as a thread a coordinator starts.
  if (kind === "switch") {
    const lead = [...(message.launch ? [LAUNCHED_READS_LINE, ...inboxLaunchedLines(launched).slice(1)] : []), COORDINATOR_START_REPLY_LINE].join("\n");
    return { moved: true, notice: COORDINATOR_SWITCH_NOTICE, body: `${lead}\n\n${body}`, lead };
  }
  // The Inbox's watch, to the coordinator's own agent in its chat (server inbox-coordinator-watch.ts): a change note, a
  // digest or a reminder, each with its own first line; the note that the chat was just made a coordinator takes the
  // Inbox's plain notice line, being about no thread.
  if (kind === "watch") return { moved: true, notice: isCoordinatorMadeNote(body) || isCoordinatorSetupNote(body) ? INBOX_MOVED_WAKE_INSTRUCTION : coordinatorWatchNoticeOf(body), body };
  return null;
}
