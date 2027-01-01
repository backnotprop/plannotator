import { displayInboxSubject, type InboxLine, type InboxMessage } from "@plannotator/core/inbox-types";
import { isStoredMessageLine, type InboxStore, type InboxStoredMessageLine } from "@plannotator/shared/inbox/store";
import { withoutInboxStoreOnlyFields } from "@plannotator/shared/inbox/supersede-skips";

// A message line as served: its subject as shown (one line, no leaked tool-call text), never as stored, and none of
// the store's own fields: a window holds this record in place of a read, which leaves them out.
const served = (record: InboxMessage): InboxMessage => {
  const sent = withoutInboxStoreOnlyFields(record);
  return sent.subject ? { ...sent, subject: displayInboxSubject(sent.subject) } : sent;
};

/**
 * The messages of the thread whose file waits for the person's approval, on every message record: one record can end or
 * bring back another message's wait. Left out while none waits.
 */
const approvalWaits = (store: InboxStore, threadId: string): { approval_waits?: string[] } => {
  const ids = store.approvalWaitIds(threadId);
  return ids.length > 0 ? { approval_waits: ids } : {};
};

/** `quiet` (additive): a ghost message's later line (a delivery mark): nothing its thread shows changed. */
const ghostLine = (seq: number, id: string, threadId: string, first: boolean) => ({ seq, kind: "swarm" as const, id, thread_id: threadId, ...(first ? {} : { quiet: true as const }) });

/** A store line as the event stream and the phone get it (`event: record`). */
export function inboxEventPayload(store: InboxStore, line: InboxLine) {
  switch (line.kind) {
    case "project":
      // The display name (the folder's real name), as every other read gives it.
      return { seq: line.seq, kind: line.kind, id: line.id, project: { ...line.record, name: store.project(line.id)?.name ?? line.record.name } };
    case "message": {
      // Swarm: a ghost thread's words are never a message a window lists or notifies about; its parent's swarm changed.
      const ghostOf = store.ghostParentOf(line.record.thread_id);
      if (ghostOf) return ghostLine(line.seq, line.id, ghostOf, store.alertsOn(line));
      // Its alert waits (do-it.ts): the thread is read again, and nothing rings until the line that lets it go.
      if (line.record.alert_held_until) return { seq: line.seq, kind: "swarm" as const, id: line.id, thread_id: line.record.thread_id };
      // `first` (additive): this line is the message's first, not a later rewrite (a look, a resolve, an Unarchive).
      return { seq: line.seq, kind: line.kind, id: line.id, first: store.alertsOn(line), message: served(line.record), ...approvalWaits(store, line.record.thread_id) };
    }
    case "question":
      if (store.alertHeld(line.record.message_id)) return { seq: line.seq, kind: "swarm" as const, id: line.id, thread_id: store.threadOfMessage(line.record.message_id)! };
      // The store's one question state: a question an agent asked after the archive line is live (notifications, the sound).
      // `thread_id` (additive): its message's thread, so a window re-reads its open thread only for that thread's records.
      return { seq: line.seq, kind: line.kind, id: line.id, thread_id: store.threadOfMessage(line.record.message_id), question: store.questionWire(line.record) };
    case "annotation":
      return { seq: line.seq, kind: line.kind, id: line.id, annotation: line.record };
    case "card":
      // A Board card (approval "inbox-board"). A reader that does not know the kind skips it.
      return { seq: line.seq, kind: line.kind, id: line.id, card: store.cardWire(line.record) };
    case "steps":
      // A session's steps in a thread (approval "inbox-thread-steps"): silent, never a notification or unread.
      // `thread_id` so a window reads the open thread's steps again only for its own. A reader that does not know the kind skips it.
      return { seq: line.seq, kind: line.kind, id: line.id, thread_id: line.record.thread_id };
    case "initiative":
      // A Board initiative (approval "board-initiatives"): silent. A reader that does not know the kind skips it.
      return { seq: line.seq, kind: line.kind, id: line.id, initiative: line.record };
    case "thread_pull":
      // A thread's PRs changed (approval "inbox-pr-binding"): silent, never a notification or unread. `thread_id` so a
      // window reads that thread's PRs again (and its row). A reader that does not know the kind skips it.
      return { seq: line.seq, kind: line.kind, id: line.id, thread_id: line.record.thread_id };
    case "scheduled":
      // A routine changed: its id only, never its prompt or folder. A reader that does not know the kind skips it.
      return { seq: line.seq, kind: line.kind, id: line.id };
    case "swarm":
      // A thread's swarm changed (docs/agent-guides/inbox-swarm.md), or its ghost thread's words (above): silent, never
      // a notification or unread. `thread_id` so a window reads that thread again. A reader that does not know it skips it.
      return { seq: line.seq, kind: line.kind, id: line.id, thread_id: line.record.thread_id };
  }
}

/**
 * `JSON.stringify(inboxEventPayload(store, line))` in pieces whose UTF-8 is that text: a message line read as stored
 * keeps its record's bytes as written, never decoded, parsed and written again (a phone's first catch-up reads every
 * message). The first piece is text that starts the object.
 */
export function inboxEventPayloadParts(store: InboxStore, line: InboxLine | InboxStoredMessageLine): [string] | [string, Uint8Array, string] {
  if (!isStoredMessageLine(line)) return [JSON.stringify(inboxEventPayload(store, line))];
  const ghostOf = store.ghostParentOf(line.thread);
  if (ghostOf) return [JSON.stringify(ghostLine(line.seq, line.id, ghostOf, line.first))];
  const waits = approvalWaits(store, line.thread);
  return [`{"seq":${line.seq},"kind":"message","id":${JSON.stringify(line.id)},"first":${line.first},"message":`, line.json, waits.approval_waits ? `,"approval_waits":${JSON.stringify(waits.approval_waits)}}` : "}"];
}

const encoder = new TextEncoder();

/** Text and bytes gathered as UTF-8, handed out in chunks (an event stream's pieces). */
export class InboxByteChunks {
  private parts: Uint8Array[] = [];
  private text = "";
  size = 0;

  add(piece: string | Uint8Array): void {
    if (typeof piece === "string") {
      this.text += piece;
      this.size += piece.length;
      return;
    }
    this.flushText();
    this.parts.push(piece);
    this.size += piece.length;
  }

  take(): Uint8Array {
    this.flushText();
    const out = this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts);
    this.parts = [];
    this.size = 0;
    return out;
  }

  private flushText(): void {
    if (!this.text) return;
    this.parts.push(encoder.encode(this.text));
    this.text = "";
  }
}
