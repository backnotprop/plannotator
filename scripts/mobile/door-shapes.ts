/**
 * The door's shapes the product declares no TypeScript type for: the pair
 * exchange, the error body, the stream's hello and record frames, and the
 * request bodies of the writes the first app slice sends. Each cites the code
 * that builds or reads it; everything else in the schema is the product's own
 * types (schema.ts ROOTS). When the product gains a type for one of these,
 * use it there and delete it here.
 *
 * Types only: nothing imports this file at run time.
 */
import type { InboxDevicePublic } from '../../packages/shared/inbox/devices';
import type { InboxBoxId, InboxColour, InboxDef } from '../../packages/shared/inbox/inbox-set';
import type { InboxAnnotationRecord, InboxAttachmentState } from '../../packages/core/inbox-attachments';
import type { InboxRowSnooze } from '../../packages/core/inbox-snooze';
import type { InboxReaction, InboxComposeProject, InboxDraft, InboxListRow, InboxMessageWire, InboxProject, InboxQuestion, InboxRecordKind, InboxReplyDraft, InboxUpload } from '../../packages/core/inbox-types';
import type { QuestionAnswer } from '../../packages/core/question-block';
import type { inboxPickBody } from '../../packages/core/inbox-answers';

/** Every refusal: `{ error, code, ...details }`. Act on `code`, never the words (packages/server/inbox-devices.ts `refuse`). */
export interface DoorError {
  error: string;
  code: string;
  /** The body field at fault, on `422 validation_error`. */
  field?: string;
  /** `401 pairing_code_wrong`: tries left before the offer closes. */
  tries_left?: number;
  /** `413 upload_too_large`, `413 markup_too_large`. */
  max_bytes?: number;
  /** `409 question_already_sent`: the question's key. */
  key?: string;
}

/** `POST pair`: by the QR's secret, or by the six digits typed (inbox-devices.ts, the pair handler). */
export interface DoorPairRequest {
  secret?: string;
  code?: string;
  name: string;
  /** `ios` or `android`. */
  platform: string;
}

/** `201` to `POST pair` (inbox-devices.ts: `json({ device, token, secret, computer, addresses, relay }, 201)`). */
export interface DoorPairAnswer {
  device: InboxDevicePublic;
  /** `tok_` and 43 characters; returned once. */
  token: string;
  /** The pairing secret, also when paired by the digits. */
  secret: string;
  computer: { name: string };
  addresses: { tailnet: string | null; lan: string | null; fingerprint: string | null };
  /** Null when the relay could not be reached at pairing. */
  relay: { url: string; mailbox_id: string } | null;
}

/** `POST revoke`: the device, with `revoked_at` set. */
export interface DoorRevokeAnswer {
  device: InboxDevicePublic;
}

/** The stream's first frame, `event: hello` (packages/server/inbox.ts, the events handler). */
export interface DoorHelloFrame {
  serverSession: string;
  /** The store's highest seq now. */
  cursor: number;
}

/**
 * `event: record`, with `id: <seq>` (packages/server/inbox.ts `eventPayload`). Kinds are added over time: skip
 * one you do not know.
 */
export interface DoorRecordFrame {
  seq: number;
  kind: InboxRecordKind;
  id: string;
  /** `message`: true on the message's first line. */
  first?: boolean;
  message?: InboxMessageWire;
  /** `message`: every message of its thread whose file waits for approval as of this record; absent while none does. */
  approval_waits?: string[];
  /** `question`, `steps`, `thread_pull`, `swarm` (a swarm line or a ghost thread's message: the swarm thread's id). */
  thread_id?: string;
  question?: InboxQuestion;
}

/** `POST threads/:id/seen`. */
export interface DoorSeenBody {
  idempotency_key: string;
  /** The seq of the newest message the phone showed; absent: every agent message so far. */
  through_seq?: number | null;
}

/** One question in a pick or a reply. */
export interface DoorQuestionPick {
  /** Another message of the same thread and session (a reply only). */
  message_id?: string;
  key: string;
  revision: number;
  /** Null takes the pick back (a pick only). */
  answer?: QuestionAnswer | null;
}

/** `POST messages/:id/picks`: the window's own body (packages/core/inbox-answers.ts inboxPickBody), with the door's key. */
export type DoorPicksBody = ReturnType<typeof inboxPickBody> & { idempotency_key: string };

/** `POST messages/:id/picks` answers. */
export interface DoorPicksAnswer {
  message_id: string;
  questions: InboxQuestion[];
  reply: null;
}

/** `POST messages/:id/reply` (docs/agent-guides/server-and-storage.md, the reply row). */
export interface DoorReplyBody {
  idempotency_key: string;
  words?: string;
  questions?: DoorQuestionPick[];
  /** Only questions the person chose to skip. */
  skip?: (string | { message_id?: string; key: string })[];
  actions?: { message_id?: string; key: string }[];
  feedback?: string;
  annotation_ids?: string[];
  /** `upl_` ids. */
  uploads?: string[];
  tags?: { host?: string; session: string; label?: string; mode?: 'add' | 'handoff' }[];
  /** The agent the reply goes to anyway, when the person picked it with `@` too: kept on the reply, no second delivery. */
  recipient_tag?: { host: string | null; session: string; label: string };
  /** One live session the reply goes to instead of the message's author (`409 session_not_live` when it is not). */
  to?: { host?: string; session: string };
  /**
   * A plan card's Start, Start anyway or Send back (packages/shared/inbox/plan-reply.ts): `message_id` is the plan's
   * message. The reply then carries `plan_result`. Refused, nothing written: `409 plan_settled`, `409 plan_superseded`,
   * `422 validation_error` (field `plan`). See adr/implementation/inbox-mobile.md 7.68. `decisions`: the plan's key
   * decisions the person switched, each by its `key` (from 1) to one of the choices the agent turned down (`to`, as
   * written); `title` and `from`, when sent, must be the plan's own. Optional: none sent is no switch.
   */
  plan?: { outcome: 'start' | 'start_anyway' | 'send_back'; message_id: string; decisions?: { key: number; to: string; title?: string; from?: string }[] };
  quote?: { of: string; words?: string; time?: string };
  /** The reply draft's `updated_at`, only for words prefilled from that draft. */
  clear_draft?: string;
  /** Add `thread_read` to the answer. */
  with_thread?: boolean;
  /** The `cursor` of the thread read the person saw (`409 thread_moved_on` when an agent wrote after it). */
  seen_through_seq?: number;
}

// The thread actions (packages/server/inbox.ts, inbox-pins.ts, inbox-snooze.ts, inbox-priority.ts): each body is the
// window's own (packages/inbox/api.ts) with the door's key. None compares and sets: each writes a state, and writing
// the state a thread already has changes nothing.

/** `POST messages/:id/resolve`: archive (`true`) or unarchive (`false`) the message's thread. */
export interface DoorResolveBody {
  idempotency_key: string;
  resolved: boolean;
}

/** `POST threads/:id/read` (Mark read), `unread` (Mark read's Undo, `E` again) and `mark-unread`: the key alone. */
export interface DoorKeyBody {
  idempotency_key: string;
}

/**
 * `POST threads/:id/mark-unread`. On a thread marked read it ends the Mark read too (its set-aside questions reopen;
 * a 👍 stays), then takes the look back. `wrote: false`: nothing to make new. `through_seq`: what a `seen` puts back.
 * Its exact Undo is the same route with `undo: true` (answer `{ thread, wrote }`; `wrote: false`: put back with a
 * `seen` capped at `through_seq`, then `read` when it was marked read). `look_only: true` takes the look alone, a
 * standing Mark read left as it is (Mark read's Undo on a row whose look was taken back). An Inbox without the linked
 * mark `unread-ends-read` ignores both flags and only takes the look back. See docs/agent-guides/mobile.md.
 */
export interface DoorMarkUnreadAnswer {
  thread: InboxListRow;
  wrote: boolean;
  through_seq: number;
}

/** `POST threads/:id/pin`: star or unstar (a new star goes last). */
export interface DoorPinBody {
  idempotency_key: string;
  pinned: boolean;
}

/** `POST pins`: one of `order` (the stars' new order) or `restore` (Unstar's Undo, at its place). */
export interface DoorPinsBody {
  idempotency_key: string;
  order?: string[];
  restore?: { thread_id: string; index: number; pinned_at: string };
}

/** `POST threads/:id/snooze`: until a time (ISO, UTC), or `null` to unsnooze. `at`: an Undo's earlier snooze's own time. */
export interface DoorSnoozeBody {
  idempotency_key: string;
  until: string | null;
  at?: string;
}

/** `POST threads/:id/snooze` answers the snooze as it stands (`null`: none, or a held time already past). */
export interface DoorSnoozeAnswer {
  snoozed: InboxRowSnooze | null;
}

/** `POST threads/:id/priority`: one of `priority` (true: Add to Priority; false: Remove from Priority) or `restore` (an Undo puts back what was). */
export interface DoorPriorityBody {
  idempotency_key: string;
  priority?: boolean;
  restore?: DoorPriorityBefore;
}

/** What a priority write found: its Undo's `restore`. */
export interface DoorPriorityBefore {
  at: string | null;
  off_at: string | null;
}

/** `POST threads/:id/tags`: one of `tag` (a tag's id in the list's `tags`) or `name` (made when no tag has it and `on`). */
export interface DoorThreadTagsBody {
  idempotency_key: string;
  tag?: string;
  name?: string;
  on: boolean;
}

/** The thread's tags after, by the ids of the list's `tags`. */
export interface DoorThreadTagsAnswer {
  tags: string[];
}

/** `GET reactions`: the person's saved reaction emoji in order, and how many times they were saved (packages/server/inbox.ts `reactionsWire`). */
export interface DoorReactionsAnswer {
  reactions: InboxReaction[];
  reactions_rev: number;
}

export interface DoorPriorityAnswer {
  before: DoorPriorityBefore;
}

/** `GET threads/:id/draft` (packages/server/inbox-reply-drafts.ts): the thread's reply draft on the computer, or none. */
export interface DoorThreadDraftAnswer {
  serverSession: string;
  draft: InboxReplyDraft | null;
}

/** `GET threads/:id/attachments` (packages/server/inbox-attachments.ts): every file the thread carries, as it is now. */
export interface DoorThreadAttachmentsAnswer {
  serverSession: string;
  attachments: InboxAttachmentState[];
  inline_images?: InboxAttachmentState[];
  /** The person's comments that wait for a Send (on files, on messages' words, on guided reviews). */
  annotations?: InboxAnnotationRecord[];
}

/** `POST annotations` (packages/server/inbox-attachments.ts): a comment on a file's version, new or edited (the same annotation id). */
export interface DoorAnnotationBody {
  idempotency_key: string;
  attachment_id: string;
  /** `current`, or the sent version's sha256. */
  version: string;
  /** Plannotator's annotation, as the viewer made it. */
  annotation: Record<string, unknown>;
}

/** `POST annotations` answers. */
export interface DoorAnnotationAnswer {
  annotation: InboxAnnotationRecord;
}

/** `POST annotations/:id/remove`. */
export interface DoorAnnotationRemoveBody {
  idempotency_key: string;
}

/** `POST markups` answers (packages/shared/inbox/markups.ts): where the drawing is kept, and the name a comment shows it by. */
export interface DoorMarkupAnswer {
  path: string;
  name: string;
  url?: string;
}

/** `GET sessions` (packages/server/inbox-compose.ts): every live agent session, grouped by project, for New message's To. */
export interface DoorSessionsAnswer {
  serverSession: string;
  /** This Inbox's stable id (linked machines). */
  machine?: string;
  projects: InboxComposeProject[];
}

/** One session of `GET threads/:id/sessions` (packages/server/inbox-sessions.ts `InboxLiveSession`, a server type the
 * schema does not read): a live session of the thread's project, or one that wrote or was tagged in the thread. */
export interface DoorThreadSession {
  session: string;
  host: string;
  /** The session's own title, when it has one. */
  label?: string;
  started_at: string;
  last_seen_at: string;
  busy: boolean | null;
  idle_since: string | null;
  /** It wrote in this thread. */
  wrote_thread: boolean;
  send_now: boolean;
}

/** `GET threads/:id/sessions[?asker=<session>]` answers (7.23): who a reply can go to (`to`), the thread's writers first. */
export interface DoorThreadSessionsAnswer {
  serverSession: string;
  home: string;
  project: InboxProject;
  sessions: DoorThreadSession[];
  /** With `?asker=`: whether that session is still there (`live: false`: it ended; pick one of `sessions`). */
  asker?: { session: string; live: boolean };
}

/** `POST messages` (packages/server/inbox-compose.ts `startThread`): a new thread to one live session. */
export interface DoorComposeBody {
  idempotency_key: string;
  /** A live session (`409 session_not_live` otherwise, nothing written). */
  to: { host?: string; session: string };
  /** The words; may be empty when `uploads` holds a file. */
  body: string;
  /** `upl_` ids from `POST uploads`. */
  uploads?: string[];
}

/** `POST messages` answers: the new thread and its first message. */
export interface DoorComposeAnswer {
  thread_id: string;
  message: InboxMessageWire;
  /** The project it was written in. A Send the Inbox replays from its own store (the key known, not the door's
   * record of it) answers without it. */
  project?: { id: string; name: string; root: string };
  replayed: boolean;
}

/** `GET threads/:id/taggable` (packages/server/inbox-tags.ts `InboxTaggableSession`, a server type the schema does
 * not read): who the person can tag with `@` in this thread's reply box. */
export interface DoorTaggableSession {
  session: string;
  host: string | null;
  /** `live`: its connection polls (woken); `mcp`: it reads the Inbox only (not woken). */
  kind: 'live' | 'mcp';
  /** The name an MCP agent gave itself; null otherwise. */
  name: string | null;
  /** A live session's own title, when it has one. */
  label?: string;
  project: { id: string | null; name: string; root: string | null } | null;
  started_at: string | null;
  last_at: string;
  busy: boolean | null;
  idle_since: string | null;
  /** False: a live session on an older Plannotator (update it to tag it). */
  taggable: boolean;
  /** The session the reply goes to anyway. */
  owner: boolean;
  /** It wrote in this thread. */
  wrote_thread: boolean;
}

/** `GET threads/:id/taggable` answers. */
export interface DoorTaggableAnswer {
  serverSession: string;
  owner: { host: string | null; session: string } | null;
  sessions: DoorTaggableSession[];
}

/** `POST messages/:id/ack` (packages/server/inbox.ts, the 👍 Looks good route): `ack: false` takes it back; `reaction`
 * is the tray's emoji (null: 👍 Looks good again; absent: the ack's emoji as it is). */
export interface DoorAckBody {
  idempotency_key: string;
  ack?: boolean;
  reaction?: { emoji: string; label?: string } | null;
}

/** `POST messages/:id/ack` answers (`InboxStore.ackMessage`): the message with its ack, and its thread's row. */
export interface DoorAckAnswer {
  message: InboxMessageWire;
  thread: InboxListRow;
}

/** `POST messages/:id/take-back` answers (packages/server/inbox-take-back.ts): the message, and the draft its words went
 * back to on the computer: the thread's reply draft, or, for a thread's lone first message, a New message draft. Both
 * null when it was taken back already. */
export interface DoorTakeBackAnswer {
  message: InboxMessageWire;
  draft: InboxReplyDraft | null;
  compose: InboxDraft | null;
}

/** `POST uploads?name=&idempotency_key=` (the file's own bytes) answers the pending upload a Send names. */
export interface DoorUploadAnswer {
  upload: InboxUpload;
}

/** One thread, card or routine of a move. `after`: its row's `moved` as the phone last read it, null for none. */
export interface DoorMoveItem {
  id: string;
  after: string | null;
}

/** `POST threads/inbox` (packages/server/inbox-move.ts): `items` and `inbox`, or `undo`. `move`: a new id the phone makes, 8 to 100 of `\w` and `-`. */
export interface DoorMoveBody {
  idempotency_key: string;
  move: string;
  items?: DoorMoveItem[];
  inbox?: InboxBoxId;
  /** The `move` of the move to take back. */
  undo?: string;
}

/** `POST threads/inbox` answers. An item that was in that Inbox already may be in neither list. */
export interface DoorMoveAnswer {
  serverSession: string;
  move: string;
  moved: { id: string; from: InboxBoxId }[];
  /** `why`: `moved_again` or `not_here` (deleted) today. */
  skipped: { id: string; why: string }[];
  /** The moved threads' rows; may be left out. */
  threads?: InboxListRow[];
}

/** A linked computer as a phone reads it (7.70): in `machines` of a list asked with `machines=1`, and beside a write that waits. */
export interface DoorLinkedMachine {
  id: string;
  name: string;
  /** The computer the phone asked. */
  self: boolean;
  state: 'online' | 'connecting' | 'offline' | 'needs_update' | 'revoked';
  /** When it entered that state. */
  since: string;
  version: string | null;
  /** Writes that wait for it. */
  waiting: number;
  snoozes: boolean;
  /** What it takes for its own threads; empty for an older Inbox. */
  marks: string[];
  launch: boolean | null;
  message_deletions: boolean;
}

/** `202` to any write on a linked computer's thread while that computer is away (7.70). The same key again answers how it ended. */
export interface DoorWaitingAnswer {
  outbox: { key: string; machine: string; state: string; queued_at: string };
  machine: DoorLinkedMachine | null;
}

/** `POST inboxes` (packages/server/inbox-inboxes.ts): make one. */
export interface DoorInboxMakeBody {
  idempotency_key: string;
  name: string;
  colour: InboxColour;
}

/** `POST inboxes/:id`: at least one of the three. `deleted`: true deletes it, false brings it back with its threads. */
export interface DoorInboxChangeBody {
  idempotency_key: string;
  name?: string;
  colour?: InboxColour;
  deleted?: boolean;
}

/** `POST inboxes/order`: one it does not name keeps its place after them. */
export interface DoorInboxOrderBody {
  idempotency_key: string;
  order: InboxBoxId[];
}

/** The three `inboxes` writes answer the whole list, as `GET threads` has it. `id`: the one just made. */
export interface DoorInboxesAnswer {
  id?: InboxBoxId;
  inboxes: InboxDef[];
}
