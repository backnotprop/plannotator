/**
 * read_thread of a thread on a linked machine (inbox-far-read.ts): the same read, options and text as a local one,
 * with a first line that says which computer it is on. Only for an id this Inbox's store does not hold. A paired cloud
 * agent reads them too (the person's computer asks for it), and its fetch_file of their files comes in pieces the same
 * way (`filePieceOnMachine`).
 */

import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { FAR_READ_WORDS, farAnswerCleaned, farThreadReadText, machineNameWords, type FarReadAnswer, type FarReadAsk } from "./inbox-far-read";
import { farReadForCloud } from "./inbox-far-cloud-read";
import { inboxFullReadAuthor } from "./inbox-mcp-read";
import type { MovedThreadTold } from "./inbox-moved-line";
import type { HeldFarReply } from "./inbox-mcp-far-reply";
import { ok, okComplete, type ToolResult } from "./inbox-mcp-result";
import type { FarFilePiece } from "./inbox-machine-agent-piece";
import type { InboxSendUpload } from "./inbox-cloud-pictures";

export interface InboxFarReadMcpContext {
  store: InboxStore;
  baseUrl: () => string;
  /** Through the agent door: a paired cloud agent. */
  cloudAgent?: { homeRoot: string };
  /** A paired cloud agent's call (inbox-no-local-reads.ts). */
  noLocalReads?: boolean;
  /**
   * A thread a linked machine holds, read there (inbox-machine-agent-read.ts). Null: no linked machine holds it.
   * Throws when it is there and cannot be read now. Absent: no machines here.
   */
  readOnMachine?: (ask: FarReadAsk) => Promise<{ machine: string; name: string; answer: FarReadAnswer } | null>;
  /** `session` read these messages, whole, on `machine`: only this computer keeps it (inbox-far-wakes.ts `noteRead`). */
  noteReadOnMachine?: (session: string, machine: string, ids: readonly string[]) => void;
  /**
   * One piece of a file of a message a linked machine holds, for a paired cloud agent's fetch_file (the pieces
   * protocol, inbox-machine-agent-piece.ts). Null: no machine is linked. Absent: no machines here.
   */
  filePieceOnMachine?: (args: { message_id: string; file: string }, offset: number) => Promise<FarFilePiece | null>;
  /** The name of the linked machine whose list names this thread id, or null. Absent: no machines here. */
  farThreadMachine?: (threadId: string) => string | null;
  /**
   * send_message's answer in a thread on another computer that tagged this session there (inbox-mcp-far-reply.ts).
   * Null: not such a thread (the send goes on as before). Absent: no machines here.
   */
  /** `sent`: a cloud agent's call (`noLocalReads`): the files it sent as bytes, the only ones its reply carries. */
  farReply?: (input: Record<string, unknown> & { body: string }, nextStep: () => Promise<string>, workingFolder: string | undefined, sent?: readonly InboxSendUpload[], wakes?: boolean) => Promise<{ text: string; structured: Record<string, unknown> } | null>;
  /** What `session` sent to a thread on a linked machine that is not there: it waits, or was given up (inbox-mcp-far-reply.ts). Absent: no machines here. */
  heldFarReplies?: (ids: readonly string[], session: string) => HeldFarReply[];
  /** A send run here for a session on another linked computer (inbox-far-send.ts): its message names that computer. */
  farAuthor?: { id: string; name: string | null; project?: string | null };
}

/** Where a thread an id names lives: "<id> is a thread on <machine>." (send_message's and resolve_message's refusals). */
export const farThreadWords = (id: string, machine: string): string => `${id} is a thread on ${machineNameWords(machine)}.`;

/** DRAFT words (the owner's to approve): send_message's reply_to names a thread on a linked machine. */
export const farReplyRefusal = (id: string, machine: string): string =>
  `${farThreadWords(id, machine)} You can read it with read_thread, but replying there is not available from this computer yet.`;

/** Whether a read names an id this store does not hold, so a linked machine may. */
function farCandidate(store: InboxStore, input: FarReadAsk): boolean {
  if (input.thread_id) return !store.message(input.thread_id);
  return !!input.message_id && !store.message(input.message_id);
}

const idsOf = (ids: unknown): string[] => (Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);

/** What the agent does about one given up. */
export const farAgainWords = (key: string | undefined): string =>
  key ? `To send it again, send it unchanged with idempotency_key ${key}. With that key it is never posted twice.` : "Look in the thread before you send it again.";

/** The reader's own messages that are not in the thread yet, a line each: "" for none. */
function heldText(held: readonly HeldFarReply[]): string {
  return held
    .map(({ machine, body, failed }) => {
      const line = body.replace(/\s+/g, " ").trim();
      const words = line.length > 80 ? `${line.slice(0, 80)}…` : line;
      if (failed) return `\nNot delivered: your message "${words}". ${failed}`;
      return `\nWaiting for ${machineNameWords(machine)}, not in the thread yet: your message "${words}". It is sent by itself; don't send it again.`;
    })
    .join("");
}

/** The far read, or null when it is not one (the caller reads here, and says "No thread …" as before). */
export async function farThreadRead(context: InboxFarReadMcpContext, input: FarReadAsk & { agent_session?: string }, wholeTo: (ids: readonly string[], answer: ToolResult) => ToolResult = (_, answer) => answer, shownTo: (machine: string, ids: readonly string[]) => void = () => {}, movedOf: (threadId: string) => MovedThreadTold = () => ({ text: "", fields: {} })): Promise<ToolResult | null> {
  if (!context.readOnMachine || !farCandidate(context.store, input)) return null;
  const session = input.agent_session?.trim();
  const heldOf = (...ids: (string | undefined)[]) => (session ? (context.heldFarReplies?.(ids.filter((id): id is string => !!id), session) ?? []) : []);
  const far = await context.readOnMachine(input).catch((error: unknown) => {
    const waits = heldText(heldOf(input.thread_id, input.message_id));
    throw waits && error instanceof InboxError ? new InboxError(error.code, `${error.message}${waits}`, error.details) : error;
  });
  if (!far) {
    // Its computer is no longer linked.
    const lost = heldText(heldOf(input.thread_id, input.message_id));
    if (lost) throw new InboxError("thread_not_found", `No ${input.thread_id ? `thread ${input.thread_id}` : `message ${input.message_id}`} on this computer or a linked one.${lost}`);
    return null;
  }
  const { machine } = far;
  // What this computer prints of the far read: no far command, escape or control character (inbox-far-read.ts). A
  // paired cloud agent: of a person's message, its attachments and drawings only (inbox-far-cloud-read.ts).
  const cleaned = farAnswerCleaned(far.answer);
  const answer = context.noLocalReads ? await farReadForCloud(cleaned, context.readOnMachine) : cleaned;
  const url = `${context.baseUrl()}#thread=${answer.thread_id}`;
  const where = { id: machine, name: far.name };
  const moved = movedOf(answer.thread_id);
  const held = heldOf(answer.thread_id, input.message_id);
  const waits = held.filter((reply) => !reply.failed);
  const lost = held.filter((reply) => reply.failed);
  const waiting = {
    ...(waits.length > 0 ? { waiting: waits.map(({ body, queued_at }) => ({ body, queued_at })) } : {}),
    ...(lost.length > 0 ? { not_delivered: lost.map(({ body, queued_at, failed, key }) => ({ body, queued_at, reason: failed, ...(key ? { idempotency_key: key } : {}) })) } : {}),
  };
  if ("full" in answer) {
    const full = answer.full as { messages: { id?: unknown; author?: { kind?: string }; coordinator_note?: unknown }[]; subject?: string | null; resolved_at?: string | null };
    // The person's assistant's passed-on words read as the windowed read names them, also from a computer that predates it.
    const thread = { ...full, messages: full.messages.map((m) => inboxFullReadAuthor(m)) };
    const replies = thread.messages.filter((m) => m.author?.kind === "person").length;
    const n = thread.messages.length;
    shownTo(machine, idsOf(full.messages.map((m) => m.id)));
    const subject = typeof thread.subject === "string" ? thread.subject.replace(/\s+/g, " ").trim() : "";
    return ok(
      `${FAR_READ_WORDS.on(machineNameWords(far.name))} Thread ${answer.thread_id}${subject ? ` (${subject})` : ""}: ${n} message${n === 1 ? "" : "s"}, ${replies} from the person${thread.resolved_at ? ", resolved" : ""}.${moved.text}${heldText(held)}`,
      { thread, url, machine: where, ...waiting, ...moved.fields },
    );
  }
  const { text, result } = farThreadReadText(answer, far.name, url);
  // What it showed whole, as its computer says (one that predates it says nothing: none).
  const whole = idsOf(answer.whole);
  // A one-line preview is no read: it would tell that computer the agent has words it never saw.
  shownTo(machine, whole);
  return wholeTo(whole, okComplete(`${text}${moved.text}${heldText(held)}`, { ...result, machine: where, ...waiting, ...(answer.steps ? { steps: answer.steps } : {}), ...(answer.pulls ? { pulls: answer.pulls } : {}), ...moved.fields }));
}
