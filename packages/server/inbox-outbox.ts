/**
 * Plannotator Inbox: the outbox for linked machines (docs/agent-guides/
 * inbox-machines.md). Every write the person makes on another machine's
 * thread goes through here, whether that machine is online or asleep: one
 * path, one sender loop per machine. Nothing else in the server queues,
 * retries or tells the person about a write to another machine.
 *
 * The rules (PLAN.md section 12, from the formal model), and where each lives:
 *
 *   1  One key end to end      `submit` keeps the window's own key; a second
 *                              Send under it answers the first one's entry.
 *   2  One queue per machine   `drain`: one sender loop per machine, oldest
 *                              first, one request at a time (FIFO per machine
 *                              is FIFO per thread).
 *   3  Refusals leave          `settle`: a 4xx ends the entry, with a notice.
 *   4  Unlink/revoke empties   `dropMachine`: "not delivered", or "may have
 *                              been delivered" for one that had left.
 *   7  Atomic file             append-only lines; `compact` writes a temp file
 *                              then renames it. Never a rewrite in place.
 *  10  Left is never "not sent" `left` is written before the request goes,
 *                              and taken back only when the machine was not
 *                              reached (`OutboxNotSent`); only an entry that
 *                              never left reads "not delivered".
 *  11  Late words refused      `replyIsStale`, run by the owning machine's
 *                              reply route on `seen_through_seq`.
 *  12  "Sending…" until known  states `queued` and `sending` until the owner
 *                              answers; `delivered` only on its 2xx.
 *  17  Only revoke stops       `classifyAnswer`: 401 device_revoked/invalid
 *                              is `revoked`; every other failure retries.
 *
 * Plus the design review's bound: a write the owner keeps failing with 5xx is
 * parked after OUTBOX_MAX_SERVER_ERRORS tries as "may have been delivered",
 * so one poison entry never blocks a machine's queue for ever. A write this
 * Inbox makes itself (`auto`) that gets a 5xx steps aside until the next try:
 * the person's writes behind it are never held by it.
 *
 * Files: `inbox/outbox/<machine id>.jsonl`, 0600. Each line is a full
 * snapshot of one entry (the store's line rules: the last line per key wins,
 * a torn last line is skipped). Only small JSON is held here, never a file's
 * bytes. A file the window sends (`uploads`, `markups`) never enters the
 * outbox: it streams through while the machine is online. An agent's answer
 * in another computer's thread waits with its files, and so does a new
 * message or a reply of the person's that names this Inbox's own uploads
 * (New message uploads here whatever its To says): its entry names those
 * pending uploads (`files`), whose bytes stay in the store's blob folder,
 * kept while the entry waits or its notice stands. They go up in their own
 * lane (inbox-outbox-file-lane.ts), each id there saved on the entry as it
 * comes (`sent_files`); the write queue passes the entry by until they are
 * all there (`outboxWaitsForFiles`), then sends the write once under its key
 * (inbox-outbox-files.ts). The person's later writes in that thread wait
 * behind it.
 */

import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_AGENT_READER, INBOX_AGENT_READER_HEADER } from "@plannotator/shared/inbox/agent-pairing";
import { JsonLines } from "@plannotator/shared/inbox/devices";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxTidyWords, type InboxSentFromPlace } from "@plannotator/core/inbox-types";
import type { OutboxFile } from "./inbox-outbox-files";

export const INBOX_OUTBOX_DIR = "outbox";
/** The header a linked machine's Inbox sends with a write the person made in its window (`OutboxEntry.window`). */
export const MACHINE_WINDOW_HEADER = "X-Plannotator-Window";
/** A write the owner answered 5xx this many times in a row is parked (not retried again). */
export const OUTBOX_MAX_SERVER_ERRORS = 5;
/** How long a settled entry is kept, so a retried Send under its key still answers it (rule 1). */
export const OUTBOX_KEEP_SETTLED_MS = 7 * 24 * 3600_000;
/** How long a notice nobody dismissed is kept. */
export const OUTBOX_KEEP_NOTICE_MS = 30 * 24 * 3600_000;
/** The largest JSON body the outbox holds. A window's files go straight to the machine; a held agent answer's files are named, not held, here. */
export const OUTBOX_MAX_BODY_BYTES = 256 * 1024;

/**
 * `queued`: never left this Inbox. `sending`: a request left, no answer yet
 * (it may have been applied). `delivered`: the owner answered 2xx.
 * `refused`: the owner answered 4xx. `parked`: repeated 5xx, given up.
 * `dropped`: the link went (Unlink, or the other machine removed this one).
 * `cancelled`: the person cancelled it before it ever left (a launch held for a machine that is asleep); or one of
 * this Inbox's own past its `send_by` (it may have left: `left` says), or behind one that surely did not land (`follows`).
 */
export type OutboxState = "queued" | "sending" | "delivered" | "refused" | "parked" | "dropped" | "cancelled";

export type OutboxNoticeKind = "refused" | "not_delivered" | "may_have_been_delivered";

export interface OutboxEntry {
  v: 1;
  key: string;
  machine: string;
  /** The door route, as `messages/msg_…/reply`. */
  route: string;
  body: Record<string, unknown>;
  /** Queue order within the machine. */
  n: number;
  queued_at: string;
  state: OutboxState;
  /** A request carrying it left this Inbox at least once (rule 10). */
  left: boolean;
  /** 5xx answers in a row. */
  errors: number;
  /** The owner's answer, once there is one (replayed for the same key, rule 1). */
  status: number | null;
  answer: unknown;
  settled_at: string | null;
  /** What the person is told about an entry that did not land (rules 3, 4). */
  notice: { kind: OutboxNoticeKind; at: string } | null;
  dismissed: boolean;
  /**
   * The thread the write is about, as the window that pressed Send named it (`X-Plannotator-Thread`), so the window
   * shows a held answer even when that thread cannot open. Never sent on; absent from an older entry.
   */
  thread?: string | null;
  /** The machine's name, kept when its link went (dropMachine), so what was not sent can still say where it was going. */
  machine_name?: string | null;
  /**
   * A press in this Inbox's window made it (the forward checked the Origin and page session). Sent on as
   * `X-Plannotator-Window`: the other machine answers a permission prompt, or starts, stops or trusts an agent, only for one.
   */
  window?: true;
  /** Where the person was when not at this Inbox's own window (inbox-sent-from.ts). Sent on as `X-Plannotator-Sent-From`. */
  sent_from?: InboxSentFromPlace;
  /**
   * This Inbox made it itself, not a press of the person's (a Combine's archive on that machine, its Undo, its busy
   * mark; inbox-combine-far.ts): never listed as waiting, never a notice. Its maker reads how it ended by its key.
   */
  auto?: true;
  /**
   * This Inbox's own write that undoes another (a Combine's Undo of its archive there), queued right behind it: sent
   * only once that one may have been applied there; one that surely was not (refused, skipped there, taken back before
   * it left) takes this one with it, `cancelled`, never sent.
   */
  follows?: string;
  /** An unlink dropped this write of this Inbox's own: its maker may send it again once linked again. Absent from what an older version dropped. */
  unlinked?: true;
  /**
   * This Inbox's own write that is only worth sending until then (a Combine's archive there: its day): past it, it is
   * never sent again, even one that left once, and ends `cancelled` (`cancel` then takes it back too, unless a request
   * is on its way right now). So nothing of it lands after its maker said it did not.
   */
  send_by?: string;
  /**
   * A held reply's held picks, marks and comments (their keys): the ones on the decisions, and the comments, it names, waiting for that machine when
   * the reply was held (`reliedOn`). Its revisions and staged marks are the ones they make there, so one that surely
   * never applied there takes the reply with it, `refused` with that one's answer, never sent: else the reply could land
   * on another answer made there meanwhile, the agent reading what the person never sent. Kept here only, never sent on.
   */
  after?: string[];
  /** A mark on threads there: each one's newest message time this Inbox knew at the press, sent on as `newest_at` (inbox-held-marks.ts). */
  row_at?: Record<string, string>;
  /**
   * This Inbox's own write the person is told about when it does not land (an agent's answer in another computer's
   * thread, held while that computer was away; inbox-mcp-far-reply.ts): its refusal is a notice, as a window's write's.
   */
  notify?: true;
  /**
   * That answer's files, or the person's files a new message or a reply names (inbox-outbox-files.ts): this Inbox's own
   * pending uploads, sent to the machine's `uploads` route just before the write, their ids there put in
   * `body.args.attachments` (an answer) or in place of these in `body.uploads` (the person's). Never on the wire as they are.
   */
  files?: OutboxFile[];
  /** Their ids on that machine so far, saved as each one lands, so a retry sends no file twice. */
  sent_files?: string[];
  /**
   * Which try of the files those are (their keys there): one more each time a file stalled (a stuck upload there
   * keeps its key busy) and when that machine forgot the ids.
   */
  files_try?: number;
  /** Its files went again once already, after that machine forgot their ids. */
  files_again?: true;
  /** An agent's answer: the key the agent sends it again with, its words as it wrote them (a hash), and the pictures they show that were files here. Kept here only. */
  asked?: { key: string; body: string; pictures?: string[] };
  /** Its agent heard that it did not land, as the answer of its call. */
  told?: true;
  /** How many times it was sent again after it was given up: each goes under a new request key, as that machine keeps its refusal under the old one. */
  again?: number;
}

/** Whether a settled entry may have been applied there: delivered (and not skipped there by its guard), given up after 5xx, or taken back after it left. */
export function outboxMayHaveApplied(entry: OutboxEntry): boolean {
  if (entry.state === "delivered") return typeof (entry.answer as { skipped?: unknown } | null)?.skipped !== "string";
  return entry.state === "parked" || ((entry.state === "dropped" || entry.state === "cancelled") && entry.left);
}

/** Whether it ended without a sign that it landed: only its maker sends it again. */
export const outboxGivenUp = (entry: OutboxEntry): boolean => entry.state === "refused" || entry.state === "parked" || entry.state === "dropped";

/** The keys of the older replies a far wake takes with it (inbox-far-take-back.ts). */
const carriedKeys = (entry: OutboxEntry): string[] => (Array.isArray(entry.body.earlier) ? entry.body.earlier.map((one: { key: string }) => one.key) : []);

/** What one try got back: the owner's status and JSON body, or `null` when the machine could not be reached. */
/** Thrown by a drain's `send`: the machine was not reached, so nothing of the write left. */
export class OutboxNotSent extends Error {}
export type OutboxAnswer = { status: number; body: unknown } | null;

/** A held answer still sending its files (inbox-outbox-file-lane.ts): the write queue passes it by until they are all there. */
export function outboxWaitsForFiles(entry: OutboxEntry): boolean {
  return pending(entry) && !!entry.files && entry.files.length > 0 && (entry.sent_files?.length ?? 0) < entry.files.length;
}

/** `<message id>/<key>` of each decision a reply names (its answers, skips and action items), on its own message by default. */
function decisionsNamed(messageId: string, list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const named = item as { message_id?: unknown; key?: unknown } | null;
    if (!named || typeof named.key !== "string") return [];
    return [`${typeof named.message_id === "string" && named.message_id ? named.message_id : messageId}/${named.key}`];
  });
}

/**
 * The held picks, marks and comments a reply relies on: those waiting for its machine on a decision or a comment it
 * names. A pick names its questions (`messages/<id>/picks`), a mark its action item (`messages/<id>/actions/<key>`), a
 * comment's save its id (`annotations`, `messages/<id>/annotations`).
 */
export function reliedOn(waiting: readonly OutboxEntry[], route: string, body: Record<string, unknown>): string[] {
  const reply = /^messages\/([^/]+)\/reply$/.exec(route);
  if (!reply) return [];
  const answers = new Set([...decisionsNamed(reply[1]!, body.questions), ...decisionsNamed(reply[1]!, body.skip)]);
  const actions = new Set(decisionsNamed(reply[1]!, body.actions));
  const comments = new Set(Array.isArray(body.annotation_ids) ? body.annotation_ids : []);
  if (answers.size === 0 && actions.size === 0 && comments.size === 0) return [];
  return waiting.flatMap((entry) => {
    if (/(^|\/)annotations$/.test(entry.route)) {
      const saved = (entry.body.annotation ?? entry.body.diagram_annotation) as { id?: unknown } | undefined;
      return comments.has(saved?.id) ? [entry.key] : [];
    }
    const pick = /^messages\/([^/]+)\/picks$/.exec(entry.route);
    if (pick) return decisionsNamed(pick[1]!, entry.body.questions).some((id) => answers.has(id)) ? [entry.key] : [];
    const mark = /^messages\/([^/]+)\/actions\/([^/]+)$/.exec(entry.route);
    return mark && actions.has(`${mark[1]}/${mark[2]}`) ? [entry.key] : [];
  });
}

/** An agent's answers in one thread of that machine keep their order among themselves: their session and thread. */
function answerLane(entry: OutboxEntry): string | null {
  return entry.route === "agent-reply" && typeof entry.body.session === "string" ? `${entry.body.session}\u0000${entry.thread ?? ""}` : null;
}

/** The person's writes in one thread keep their order, a reply still sending its files included: the thread. */
function personLane(entry: OutboxEntry): string | null {
  const thread = entry.auto ? null : (entry.thread ?? routeThread(entry.route));
  return thread ? `\u0001${thread}` : null;
}

export type AnswerClass = "delivered" | "refused" | "revoked" | "retry";

/**
 * Rules 3 and 17: what the owner's answer means for the entry. 2xx lands; a
 * 401 that says the link is gone stops the machine's queue; 408 and 429 are
 * transient; any other 4xx is the owner's definite refusal; 5xx and no
 * answer at all are retried.
 */
export function classifyAnswer(answer: OutboxAnswer): AnswerClass {
  if (answer === null) return "retry";
  const { status } = answer;
  if (status >= 200 && status < 300) return "delivered";
  if (status === 401) {
    const code = answer.body && typeof answer.body === "object" ? (answer.body as { code?: unknown }).code : undefined;
    return code === "device_revoked" || code === "device_token_invalid" ? "revoked" : "retry";
  }
  if (status === 408 || status === 429) return "retry";
  if (status >= 400 && status < 500) return "refused";
  return "retry";
}

/**
 * Rule 11, on the owning machine: a held reply carries `seen_through_seq`,
 * the newest event-log seq of the thread the person saw. It is stale when an
 * agent wrote to the thread after that: the person answered a thread that has
 * moved on, so the words are refused rather than land on the new question.
 */
export function replyIsStale(messages: readonly InboxMessage[], seenThroughSeq: number, seqOf: (id: string) => number | null): boolean {
  return messages.some((message) => message.author.kind === "agent" && (seqOf(message.id) ?? 0) > seenThroughSeq);
}

/**
 * Rule 8, scoped by one table: every write the device door takes, and why a
 * second copy of it is safe. A copy can reach the owner twice when the door's
 * per-device log cannot see the first (an Inbox restart between the store
 * line and the log line, or a re-pairing, which makes a new device).
 *
 * - `append` writes a new line, so the owner's STORE dedupes it by the key
 *   (reply: `replyByKey`; reask, a thread's new message and compose: the
 *   key on the line they write).
 * - `set` puts a state (read, archived, a pick under its revision, an
 *   annotation under its own id, a star, an agent's face), so a second copy changes nothing more.
 *   A snooze whose time has passed is the exception: it brings back a snooze
 *   still running there (`setHeldSnooze`), so a copy after a newer snooze would
 *   end that one. The owner's door answers a key it has seen without running it.
 * - `file` is an upload or a drawing: never held, sent only while online.
 * - `forge` writes to GitHub or GitLab as that machine's own gh / glab (a PR's
 *   close, reopen or merge): never held, sent only while online, and only from
 *   a press in this Inbox's window. The forge is asked first there, so a second
 *   copy is refused in the forge's words ("It is already closed."). A review
 *   thread's PRs tied there (`pulls/owner`) go the same way; the window sends
 *   it right after the thread's start.
 * - `now` is a write sent only while online, never held, and only from a press
 *   in this Inbox's window (`forwardsNow`; the other machine refuses it at its
 *   door without the window's mark). Two uses: a file a message names,
 *   attached to that message when the person comments on it (the window needs
 *   the attachment at once; the owner adds a file to its message once, so a
 *   second copy answers the same attachment); and a Combine, or a Tidy with the
 *   person's words, which asks an agent there to act on the person's threads
 *   (one held for days would archive threads nobody is looking at); and Show in
 *   Rex for an agent there (`rex/show`), which moves Rex's app at the click; and a routine's Run once now there
 *   (`scheduled/:id/run`), which starts an agent at the press.
 * - `local` is never forwarded: `doorWriteKind` has no kind for it, so the
 *   forward answers 404. A phone reaches it at this Inbox's own door. Reuse
 *   (`uploads/reuse`) is useful only as its answer, the new upload's id: a held
 *   one answers 202 with no id, so the file never reaches the reply, and is
 *   later run for nobody, perhaps on bytes the person never saw. A second copy
 *   at the door mints a second id; nothing names that upload, and the 24-hour
 *   sweep takes it (the blob stays while anything else uses it).
 * - `draft`: its body or its answer carries draft text, words a person is still typing (a reply draft's save, its
 *   Discard). It is never written to a durable record of finished commands: `submit` below throws for it and writes
 *   nothing, and the door's entry for it (inbox-devices.ts, `carries: "draft"`) is never put in its command log. The
 *   forward hands it to the reply-draft module (inbox-machine-drafts.ts), which keeps one file per thread while that
 *   machine cannot take it. A second copy is safe without a record: a save is a compare-and-set, and the owner's store
 *   answers the key it last applied to the draft (`last_key`) without writing again; a Discard names the version it
 *   throws away (`base`, which that door requires). A new route that carries draft text must be `draft`:
 *   inbox-draft-routes.test.ts fails for a route with a `draft` word in its path that is not.
 *
 * inbox-outbox.test.ts fails when a door write has no entry here.
 */
export type DoorWriteKind = "append" | "set" | "file" | "forge" | "now" | "draft" | "local";

/** What the window says by itself while the person only looks (Review's seen): an `auto` write, so nobody is told it waits, or that an older computer refused it. */
const passive = (entry: Pick<OutboxEntry, "route" | "body">): boolean =>
  /^messages\/[^/]+\/look-seen$/.test(entry.route) || (entry.route === "looks" && Array.isArray((entry.body as { seen?: unknown } | null)?.seen));

export const DOOR_WRITES: Readonly<Record<string, DoorWriteKind>> = {
  "POST threads/:id/seen": "set",
  // Grid's look (inbox-grid-seen.ts): each field keeps its larger value, so a held look lands as of then.
  "POST grid/seen": "set",
  // Grid's Hide and Unhide (inbox-grid-hidden.ts): each time keeps its larger value, so a held one lands as of then.
  "POST grid/hidden": "set",
  "POST threads/:id/read": "set",
  "POST threads/:id/unread": "set",
  "POST threads/:id/mark-unread": "set",
  "POST threads/:id/snooze": "set",
  // A star and the person's Priority live on the thread's own machine (approval "inbox-linked-marks"), like a snooze.
  "POST threads/:id/pin": "set",
  "POST pins": "set",
  "POST threads/:id/priority": "set",
  // Threads moved to another Inbox, or that undone: a move names itself, so a copy changes nothing. A linked Inbox's own word of one.
  "POST threads/inbox": "set",
  "POST inbox-follow": "set",
  // The Inboxes are one set on every linked computer: each is told of a change by this one's list.
  "POST inboxes": "local",
  "POST inboxes/order": "local",
  "POST inboxes/:id": "local",
  // The person's tick says in or out, never "the other one", so a copy changes nothing.
  "POST agents/inboxes": "set",
  // Done, Not done and their Undo, each named by its press.
  "POST threads/:id/done": "set",
  "POST threads/:id/agent-done": "set",
  // An agent's face or given name lives on the agent's own machine (approval "inbox-linked-marks"), keyed by its id.
  "POST agent-faces": "set",
  // A thread's tag lives on the thread's own machine, named by the tag's name, and a tag's rename, delete and
  // Undo go to each machine that holds it (approval "inbox-thread-tags").
  "POST threads/:id/tags": "set",
  "POST initiatives/:id": "set",
  // A project's tags live on the project's own machine, named by the tag's name, as a thread's do.
  "POST projects/:id/tags": "set",
  // A tag's colour and "Show tag colors" carry the time the person chose, so a held one lands as of then.
  "POST tag-colours": "set",
  // A Board card lives on its project's machine (mark `cards`): a move, an edit, a link or a tag puts a state there,
  // and a link already on the card is kept once. The look never moves back; a drop seen stays seen.
  "POST cards/(crd_[^/]+)": "set",
  // A New card for an agent there: made while that machine is online or not at all. One held would land later in its
  // Backlog, with the message it was made for never sent.
  "POST cards": "now",
  // The card is already on another machine: it leaves here now, or the person is told; a held one could drop an edit unseen.
  "POST cards/(crd_[^/]+)/moved": "now",
  // The Board's bulk move (select mode): every card named to its column on that machine, every one or none.
  "POST cards/move": "set",
  "POST cards/seen": "set",
  "POST cards/dropped/seen": "set",
  // A linked machine's PR (mark `pulls`): closed, reopened or merged by the gh / glab of the machine that lists it.
  "POST pulls/close": "forge",
  "POST pulls/reopen": "forge",
  "POST pulls/merge": "forge",
  "POST pulls/owner": "forge",
  // Ship (approval "inbox-ship-mode"): shipped or stopped on the machine of the agent's thread, from a press in a
  // window, now or not at all (a Ship held for days would start an agent nobody is looking at).
  "POST ships": "now",
  "POST ships/stop": "now",
  // This Inbox's own word to each linked computer that it started shipping a PR: held until it lands, so a computer
  // asleep at the Ship stops its older ship of that PR when it is back.
  "POST ships/newer": "set",
  // The PR page's look at a linked machine's PR (approval "inbox-pr-dashboard"): kept there; the newer look wins.
  "POST pulls/looked": "set",
  // A file a linked machine's agent message names, attached there when the person comments on it (approval "inbox-file-refs-open-viewer").
  "POST open-in/file/attach": "now",
  // A thread's PRs live on the thread's machine: an add of one it holds, or a remove of one it does not, changes nothing.
  "POST threads/:id/pulls": "set",
  // A pinned artifact lives on its thread's machine (mark `artifact-pins`): a pin or an unpin puts a state there.
  "POST artifact-pins": "set",
  // Key, archive and trash live on the thread's machine (mark `artifact-marks`): each puts a state there; an Empty
  // names its keys, so a copy empties what it named and nothing trashed after.
  "POST artifact-marks": "set",
  "POST trash/empty": "set",
  // A thread's canvas lives on the thread's machine (mark `canvas`). A save names only what the person changed
  // (`partial`), each element under its version, and the higher version wins there: a copy puts the same state again.
  // An Undo names the revision it takes back; a second one is answered `already` and changes nothing. A window holds
  // one save at a time for that machine (packages/inbox/canvas/farSave.ts). Pictures' files (sent ahead of the save
  // that names them), the board's picture and an answer to a drawing job are bytes or useful only now: never held.
  "POST threads/:id/canvas": "set",
  "POST threads/:id/canvas/undo": "set",
  "POST threads/:id/canvas/files": "file",
  "POST threads/:id/canvas/picture": "file",
  "POST canvas/jobs/:id": "file",
  "POST messages/:id/picks": "set",
  "POST messages/:id/reopen": "set",
  "POST messages/:id/reply": "append",
  // A person's click in an agent's page (inbox-artifact-actions.ts, experimental `views`): the row on the thread's machine.
  "POST messages/:id/action": "append",
  "POST messages/:id/resolve": "set",
  "POST messages/:id/to": "set",
  "POST messages/:id/ack": "set",
  // Review's Looks good (mark `looks`): a state on the message; a second copy changes nothing.
  "POST messages/:id/look": "set",
  // Review: it was on their screen (mark `looks-seen`). About that one version, so one held for days is still true.
  "POST messages/:id/look-seen": "set",
  "POST messages/:id/approval": "set",
  "POST looks": "set",
  "POST messages/:id/send-now": "set",
  "POST messages/:id/take-back": "set",
  // The saved line's Resume: a launch put on the saved reply there; a second copy finds it under way and starts nothing.
  "POST messages/:id/resume": "set",
  "POST messages/:id/reask": "append",
  "POST messages/:id/handoff/undo": "set",
  // Remove an agent from a thread and its Undo (approval "inbox-remove-agent-from-thread"): a mark on the thread's
  // own machine; a second press writes nothing.
  "POST threads/:id/remove-agent": "set",
  "POST threads/:id/remove-agent/undo": "set",
  // A move to boat and back runs on the agent's machine now, or not at all: it makes and deletes machines.
  "POST cloud-moves/:id/move": "now",
  "POST cloud-moves/:id/move-cancel": "now",
  "POST cloud-moves/:id/bring-back": "now",
  // A thread's Rename… (mark `thread-name`): the root's name, the last one written wins; the same name writes nothing.
  "POST threads/:id/name": "set",
  "POST messages/:id/actions/(a-[0-9a-f]{8}(?:-\\d{1,3})?)": "set",
  // A run starts, stops or opens a terminal now, and a secret's value is never written to the outbox: sent now from a
  // press in a window there, or not at all (inbox-run-routes.ts).
  "POST messages/:id/run": "now",
  "POST messages/:id/secret": "now",
  // "Don't ask again" (mark `rules`): the person's rules change on the thread's machine now, while they look at it, or
  // not at all; a second copy is refused there (one rule per card).
  "POST messages/:id/questions/:id/dont-ask": "now",
  "POST threads/:id/delete": "set",
  // A reply draft of the machine's thread (mark `reply-drafts`): draft text, so never in this outbox or the door's log.
  "POST threads/:id/draft": "draft",
  "POST threads/:id/draft/delete": "draft",
  "POST annotations": "set",
  "POST annotations/:id/remove": "set",
  "POST messages/:id/guide/reviewed": "set",
  "POST messages/:id/guide/annotations": "set",
  // A file ticked or unticked Viewed in a review on a linked machine's thread (mark `linked-reads`): `{ path, viewed }`,
  // laid over the list kept there (an older window's whole list is still taken). One file's state: a copy sets it again.
  "POST messages/:id/guide/viewed": "set",
  "POST messages/:id/annotations": "set",
  "POST threads/:id/message": "append",
  "POST messages": "append",
  "POST projects/:id/read": "set",
  "POST projects/:id/unread": "set",
  "POST projects/:id/resolve": "set",
  // A linked machine's project (mark `project-writes`): Rename… and Reset name, Combine and its Undo, its picture or
  // icon, on the machine whose project it is. Each says a state there; a second copy changes nothing. A picture past
  // the outbox's bound goes now, while that machine is online, or not at all. Delete goes now from a press, or not at
  // all: held, it would also delete the threads written there after the press.
  "POST projects/:id/name": "set",
  "POST projects/:id/combine": "set",
  "POST projects/:id/picture": "set",
  "POST projects/:id/delete": "now",
  "POST uploads/reuse": "local",
  "POST uploads": "file",
  "POST markups": "file",
  // Tidy and Combine (approval "inbox-multi-select"): a Tidy's notes and a Combine's wake are written under the
  // body's key, so a second copy answers the first; a Combine's Stop and Undo put a state.
  "POST tidy": "append",
  "POST combine": "now",
  "POST combine/(cmb_[^/]+)/cancel": "set",
  "POST combine/(cmb_[^/]+)/undo": "set",
  // A Combine on a linked computer marks this Inbox's picked threads busy while it waits, and lets go: a state per
  // Combine and thread (inbox-combine-across.ts), sent by that Inbox itself, never the person.
  "POST combine/hold": "set",
  // A launched agent's buttons from another machine (remote launch). Stop, Trust folder and Delete put a state; Try
  // again is refused while a start runs and does nothing for a launch that is not failed or stopped.
  "POST launch/:id/stop": "set",
  "POST launch/:id/retry": "set",
  "POST launch/:id/trust": "set",
  "POST launch/:id/delete": "set",
  // Opens Terminal there at the press; held for later it would open when nobody asked.
  "POST launch/:id/open": "now",
  // Full permissions from a linked computer's coordinator card: held for days it would change how agents start with nobody looking.
  "POST launch/settings": "now",
  // Stop on a subagent there (inbox-subagents.md): held for later, it would end work nobody meant to stop by then.
  "POST threads/:id/subagents/stop": "now",
  // Another agent's words by command (inbox-agent-command.ts): sent now or refused, never held for an agent to read hours later.
  "POST threads/:id/tell": "now",
  // Show in Rex for an agent on another machine (inbox-rex-far.ts): a press that moves Rex's app now; held for later it
  // would move it when nobody asked.
  "POST rex/show": "now",
  // A thread's side chat (inbox-machine-ask.ts): sent now from this window, never held; the route keeps its own turns.
  "POST threads/:id/ask": "now",
  "POST threads/:id/ask/seen": "now",
  "POST threads/:id/ask/stop": "now",
  "POST ask/ai/session": "now",
  "POST ask/ai/query": "now",
  "POST ask/ai/abort": "now",
  // Tag an agent on another computer (inbox-far-tags.ts), each sent by the Inbox itself, never the person and never
  // through the forward: a wake kept once per reply and session, an answer written under its idempotency key (its
  // files sent to `uploads` just before it, by the sender loop: inbox-outbox-files.ts), a delivery.
  "POST far-wake": "set",
  "POST agent-reply": "append",
  "POST far-delivered": "set",
  // A coordinator's `close` for an agent there (inbox-machines.ts `closeAgent`): now or not at all, never held, so a late
  // one can never end an agent that has new work since.
  "POST agent-close": "now",
  // A coordinator's start, act or read there (inbox-coordinator-linked.ts): now or not at all, as a late start would
  // begin work with nobody looking.
  "POST coordinator-linked": "now",
  // Swarm (inbox-swarm-route.ts): a linked computer's agent's swarm command, never forwarded (the forward's kind). That
  // computer holds its own `say` while this one is away, written here once under its key (inbox-swarm-far.ts).
  "POST swarm": "now",
  // The ghost pane's press on another computer's thread: the person's words to the agents, Turn off, or "looked at".
  "POST threads/:id/swarm": "now",
  // Swarm's Add an agent: the person's message to the agent, written once under its key, so it waits for a computer
  // that is away and goes when it is back, as a reply does.
  "POST threads/:id/swarm/add": "append",
  // Make this a swarm: the swarm and its one message to the agents, written once under its key, as Add an agent's.
  "POST threads/:id/swarm/start": "append",
  // Ship it and its Stop (inbox-ship-it.ts) on another computer's thread: a press, sent while that computer is there.
  "POST threads/:id/ship-it": "now",
  // Send later (inbox-later.ts) on another computer's thread or agent: scheduled, changed or cancelled there now, or
  // not at all. Held here while it is away, it would wait on this computer and could reach it after its time.
  "POST later": "now",
  "POST later/:id": "now",
  // A routine on a linked computer (mark `routines`), from a press in a window here. A create carries its
  // `idempotency_key`, which that computer keeps on the routine (one key, one routine); an edit, a turn, a delete
  // and a restore put a state; a Stop names the run it was pressed for (`run`), so a late one never ends a later run.
  // Run once now starts an agent at the press or not at all: held, it would start one hours later when nobody asked.
  // A preview is the editor's words for a schedule, wanted now or not at all.
  "POST scheduled": "append",
  "POST scheduled/preview": "now",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})": "set",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/on": "set",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/off": "set",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/run": "now",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/stop": "set",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/delete": "set",
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/restore": "set",
  // The person looked at a cloud agent's change there: a state (that change, seen), taken when that computer is back.
  "POST scheduled/(sch_[A-Za-z0-9_-]{1,80})/seen": "set",
  // A super thread on a linked computer (mark `super`, inbox-super-door.ts), from a press in a window here. An edit, a
  // turn and a delete put a state, held while that computer is away and laid on its rows (inbox-super-machines.ts).
  // A create, Try it, a dry run, Read them now, Ask now, Bring to Inbox and an app's Connect link are wanted at the
  // press or not at all: each reads that computer's sources or starts an agent, and the window shows its answer.
  "POST super": "now",
  "POST super/try": "now",
  "POST super/sources/composio/connect/:id": "now",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})": "set",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/on": "set",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/off": "set",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/delete": "set",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/restore": "set",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/test": "now",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/read-now": "now",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/poll": "now",
  "POST super/(sch_[A-Za-z0-9_-]{1,80})/quiet/:id/bring": "now",
  // A capability switch on a linked computer (mark `capabilities`): on or off, a state.
  "POST capabilities": "set",
  // A press on a linked computer's coordinator (mark `coordinators`, inbox-coordinators-far.ts): the window draws its
  // answer at once (the coordinator as it is after), and a Switch or Restart starts an agent there: now or not at all.
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/end": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/instructions": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/settings": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/files": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/tot": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/clear": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/hide": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/restart": "now",
  "POST coordinators/(coo_[0-9A-HJKMNP-TV-Z]{26})/switch": "now",
  // A local space on a linked computer (inbox-spaces.md): a create and an event are each written once under the body's
  // key (`created.jsonl`, the space's `keys.jsonl`), so a second copy answers the first.
  "POST spaces": "append",
  "POST spaces/:id/events": "append",
  "POST link-back": "set",
  "POST unlink": "set",
  // Link two computers through a third (inbox-link-through.ts), each sent by the Inbox itself, never through the
  // forward. An ask is held until the broker is back (one job per pair there, so a second copy changes nothing); a
  // link code and the introduction carrying it are wanted now or not at all (a code lives 10 minutes).
  "POST link-through-ask": "set",
  "POST link-through-offer": "now",
  "POST link-through-introduce": "now",
  // Add and Remove on a linked computer's Accounts row (inbox-claude-accounts.ts), sent by the Inbox itself, never
  // through the forward: a sign-in is live, and a sign-out held to run days later would surprise the person.
  "POST accounts-claude-add": "now",
  "POST accounts-claude-code": "now",
  "POST accounts-claude-remove": "now",
  "POST accounts-codex-add": "now",
  "POST accounts-codex-remove": "now",
  // The person's press on a banked limit reset there: never held to run when they are not looking.
  "POST accounts-codex-reset": "now",
  // On this table so rule 8 knows it. The forward refuses it before this is read: an Update is never held to run days later.
  "POST update": "set",
};

/** How the forward treats a door write beyond its kind, read by the forward for any route that has it. */
export interface DoorWritePolicy {
  /**
   * A write made while one of the same route waits and never left is folded into that one (`InboxOutbox.amend`), unless
   * a write of the same thread is queued behind it. Only a `set` route whose body says a state (a canvas save names
   * each element under its version, inbox-canvas-fold.ts): the folded write's own key is never stored, so a retried
   * copy of it is queued again, and only a state makes that copy change nothing.
   */
  fold?: true;
  /** A landed write changes nothing in that machine's list: the forward reads its list again after none of them. */
  refreshList?: false;
  /**
   * One past OUTBOX_MAX_BODY_BYTES goes now, while that machine is online and nothing of its thread is queued for it;
   * otherwise 503, and the window sends it later (a canvas save of one large element: a long stroke, a page of words).
   */
  oversizeDirect?: true;
}

/** DOOR_WRITES' routes the forward treats in more than their kind (inbox-outbox.test.ts: each is on that table). */
export const DOOR_WRITE_POLICY: Readonly<Record<string, DoorWritePolicy>> = {
  "POST threads/:id/canvas": { fold: true, refreshList: false, oversizeDirect: true },
  "POST threads/:id/canvas/undo": { refreshList: false },
  "POST spaces": { refreshList: false },
  "POST spaces/:id/events": { refreshList: false },
  "POST projects/:id/picture": { oversizeDirect: true },
};

const DOOR_WRITE_ROUTES = Object.entries(DOOR_WRITES).flatMap(([name, kind]) =>
  kind === "local" ? [] : [{ kind, policy: DOOR_WRITE_POLICY[name] ?? {}, route: new RegExp(`^${name.slice("POST ".length).replaceAll(":id", "[^/]+")}$`) }],
);

/** A forwarded door write's kind and policy by its route; null when no forwarded door write has that route. */
export function doorWrite(route: string): { kind: Exclude<DoorWriteKind, "local">; policy: DoorWritePolicy } | null {
  const found = DOOR_WRITE_ROUTES.find((entry) => entry.route.test(route));
  return found ? { kind: found.kind, policy: found.policy } : null;
}

/**
 * The forward's one decision, by route and never by Content-Type: a `file`,
 * a `forge` or a `now` write goes straight through while the machine is online; a `draft` goes to the reply-draft
 * module; every other write is held in the outbox. Null: no forwarded door write has that route, so it is
 * never forwarded (a write rule 8 has not classified, or calls `local`, cannot
 * reach another machine).
 */
export function doorWriteKind(route: string): Exclude<DoorWriteKind, "local"> | null {
  return doorWrite(route)?.kind ?? null;
}

/** The thread a write's route names (`threads/<id>/…`), or null. */
export function routeThread(route: string): string | null {
  return /^threads\/([^/]+)\//.exec(route)?.[1] ?? null;
}

/** A write of `thread` (by its route, or the thread the window named for it): nothing of that thread goes past it. */
export function writeOfThread(entry: Pick<OutboxEntry, "route" | "thread">, thread: string): boolean {
  return routeThread(entry.route) === thread || entry.thread === thread;
}

/**
 * A write the forward sends now, from a press in the window, or not at all: rule 8's `now` (a Combine), and a Tidy
 * with the person's words, which a later run would apply to threads nobody looked at since. A Tidy without words is
 * held like any append.
 */
export function forwardsNow(route: string, body: Record<string, unknown>): boolean {
  return doorWriteKind(route) === "now" || (route === "tidy" && inboxTidyWords(body.words) !== "");
}

/**
 * The send-now writes a command makes on a linked computer: `plannotator inbox projects delete` and `threads delete`;
 * `agents stop|resume|delete` and `subagents stop`; `files attach`; `routines stop|restore`; `cloud-agents move|move-cancel|bring-back`; `agents start|message` and `subagents message` (`messages`, `threads/:id/tell`).
 * Held while that computer is away, a delete would also take what was written there after the command said it was done,
 * and a stop or a start would act hours later with nobody looking.
 */
const COMMAND_NOW = /^(?:(?:projects|threads)\/[^/]+\/delete|launch\/[^/]+\/(?:stop|retry|delete)|open-in\/file\/attach|scheduled\/sch_[^/]+\/(?:stop|restore)|cloud-moves\/[^/]+\/(?:move|move-cancel|bring-back)|threads\/[^/]+\/subagents\/stop|messages|threads\/[^/]+\/tell)$/;

/**
 * A send-now write from a command on this computer, which goes as a press in the window does (online only): one of
 * `COMMAND_NOW`, with the agent mark every command sends (inbox-route-fetch.ts), no page's Origin, and the caller it
 * names (`by`, kept there with this computer's name). A paired cloud agent never reaches the forward: the agent door
 * carries none of its routes (inbox-agent-routes.ts).
 */
export function commandSendsNow(req: Request, route: string, body: Record<string, unknown>): boolean {
  const by = body.by;
  return COMMAND_NOW.test(route) && req.headers.get(INBOX_AGENT_READER_HEADER) === INBOX_AGENT_READER && !req.headers.get("origin") && !!by && typeof by === "object" && !Array.isArray(by);
}

/**
 * The receiving side of `forwardsNow`: a Combine or a Tidy with words that came through this Inbox's door from
 * another machine without the mark of a press in its window. `door` null: not through the door.
 */
export function doorRefusesBare(door: { window: boolean } | null | undefined, route: string, body: Record<string, unknown>): boolean {
  return !!door && !door.window && (route === "combine" || route === "tidy") && forwardsNow(route, body);
}

/** Statuses a proxy in front of the owner answers when the owner itself never got the request (`tailscale serve` with the Inbox down). */
export const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

const MACHINE_FILE = /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/;

function isEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return e.v === 1 && typeof e.key === "string" && typeof e.machine === "string" && typeof e.route === "string" && typeof e.n === "number" && typeof e.state === "string";
}

const pending = (entry: OutboxEntry) => entry.state === "queued" || entry.state === "sending";

export interface OutboxChange {
  machine: string;
  entry: OutboxEntry;
}

export class InboxOutbox {
  private readonly dir: string;
  private readonly entries = new Map<string, OutboxEntry>();
  private readonly files = new Map<string, JsonLines<OutboxEntry>>();
  /** The write that last took another one with it, by that one's key. */
  private readonly carriers = new Map<string, string>();
  private readonly draining = new Map<string, Promise<DrainResult>>();
  private readonly again = new Set<string>();
  private readonly listeners = new Set<(change: OutboxChange) => void>();
  private readonly waiters = new Map<string, Set<() => void>>();
  /** The keys whose request is on its way now. */
  private readonly inFlight = new Set<string>();
  /** The folder is made with the first held write: an Inbox that never links keeps none. */
  private dirMade = false;
  /** The store's folder, where a held answer's files wait (its pending uploads and blobs). */
  readonly storeDir: string;

  private constructor(
    dataDir: string,
    private readonly now: () => Date,
    private readonly stillNeeded: (key: string) => boolean,
  ) {
    this.storeDir = inboxDir(dataDir);
    this.dir = join(this.storeDir, INBOX_OUTBOX_DIR);
    for (const name of safeReaddir(this.dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const machine = name.slice(0, -".jsonl".length);
      if (!MACHINE_FILE.test(machine)) continue;
      for (const line of this.file(machine).read()) {
        if (isEntry(line) && line.machine === machine) this.keep(line);
      }
    }
    this.compact();
  }

  /** `stillNeeded`: a settled write past its keep that something here still asks about. */
  static open(dataDir: string, now: () => Date = () => new Date(), stillNeeded: (key: string) => boolean = () => false): InboxOutbox {
    return new InboxOutbox(dataDir, now, stillNeeded);
  }

  private file(machine: string): JsonLines<OutboxEntry> {
    let file = this.files.get(machine);
    if (!file) {
      file = new JsonLines<OutboxEntry>(join(this.dir, `${machine}.jsonl`));
      this.files.set(machine, file);
    }
    return file;
  }

  /** Write the entry's new snapshot, then tell the listeners. The line is on disk before anyone hears of it. */
  private save(entry: OutboxEntry): OutboxEntry {
    if (!this.dirMade) {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      this.dirMade = true;
    }
    this.file(entry.machine).append(entry);
    this.keep(entry);
    for (const listener of this.listeners) listener({ machine: entry.machine, entry });
    if (!pending(entry)) {
      for (const wake of this.waiters.get(entry.key) ?? []) wake();
      this.waiters.delete(entry.key);
    }
    return entry;
  }

  onChange(listener: (change: OutboxChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A write another one took with it (`earlier`) since its own last try reads as that one. */
  get(key: string): OutboxEntry | null {
    const own = this.entries.get(key) ?? null;
    const carrier = this.entries.get(this.carriers.get(key) ?? "");
    return carrier && carriedKeys(carrier).includes(key) && !(own && own.n > carrier.n) ? { ...carrier, key } : own;
  }

  private keep(entry: OutboxEntry): void {
    this.entries.set(entry.key, entry);
    for (const key of carriedKeys(entry)) this.carriers.set(key, entry.key);
  }

  /** A held answer's files so far sent there (inbox-outbox-files.ts), saved before the next request leaves. */
  noteSentFiles(key: string, sent: readonly string[], attempt = 0): void {
    const entry = this.entries.get(key);
    if (entry && pending(entry)) this.save({ ...entry, sent_files: [...sent], ...(attempt > 0 ? { files_try: attempt } : {}) });
  }

  /**
   * A held answer's file that stalled or met a server error there: counted as a 5xx is. Nothing of the answer reached
   * that machine, so after OUTBOX_MAX_SERVER_ERRORS it ends refused (its notice says why), never "may have been delivered".
   * True when this try ended it so.
   */
  filesFailed(key: string, answer: { status: number; body: unknown }): boolean {
    const entry = this.entries.get(key);
    if (!entry || !pending(entry)) return false;
    const errors = entry.errors + 1;
    if (errors < OUTBOX_MAX_SERVER_ERRORS) {
      this.save({ ...entry, errors });
      return false;
    }
    this.settle({ ...entry, errors }, answer, "refused");
    return true;
  }

  /** A held answer's file that machine refused (or that is no longer here): the answer is refused, a notice. */
  filesRefused(key: string, answer: { status: number; body: unknown }): void {
    const entry = this.entries.get(key);
    if (entry && pending(entry)) this.settle(entry, answer, "refused");
  }

  /**
   * That machine forgot a held answer's file ids (its upload sweep took them while it was away a day): its files go
   * again, once, under new keys. False when they went again already (the refusal then stands).
   */
  filesForgotten(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry || !pending(entry) || entry.files_again) return false;
    this.save({ ...entry, sent_files: [], files_try: (entry.files_try ?? 0) + 1, files_again: true });
    return true;
  }

  /** A machine's entries in queue order (all of them, or only those not settled). */
  list(machine: string, only: "pending" | "all" = "all"): OutboxEntry[] {
    return [...this.entries.values()].filter((e) => e.machine === machine && (only === "all" || pending(e))).sort((a, b) => a.n - b.n);
  }

  /** Every agent's answer held or ended here, a machine's no longer linked too. */
  answers(): OutboxEntry[] {
    return [...this.entries.values()].filter((e) => e.route === "agent-reply").sort((a, b) => a.n - b.n);
  }

  /** Every entry the person has not been told about yet, or not dismissed: refusals and losses (rules 3, 4). */
  notices(): OutboxEntry[] {
    return [...this.entries.values()].filter((e) => e.notice !== null && !e.dismissed && (!e.auto || e.notify)).sort((a, b) => (a.notice!.at < b.notice!.at ? -1 : 1));
  }

  dismiss(key: string, told = false): OutboxEntry | null {
    const entry = this.entries.get(key);
    if (!entry || entry.dismissed || entry.notice === null) return entry ?? null;
    return this.save({ ...entry, dismissed: true, ...(told ? { told: true as const } : {}) });
  }

  /**
   * Rule 1: queue the window's write under its own key. The same key again
   * (a retried Send, a page that lost the answer) answers the entry it made,
   * whatever state it is in, and queues nothing. The same key on another
   * route or machine is refused, as the door refuses it. A `draft` route is
   * refused before anything is written: draft text is never held here.
   * `again`: one given up (`outboxGivenUp`) is sent again, with this body and these files.
   */
  submit(
    machine: string,
    route: string,
    body: Record<string, unknown>,
    thread: string | null = null,
    window = false,
    sentFrom: InboxSentFromPlace | null = null,
    auto = false,
    own: { follows?: string; send_by?: string; notify?: boolean; files?: readonly OutboxFile[]; asked?: OutboxEntry["asked"]; again?: boolean; row_at?: Record<string, string> } = {},
  ): { entry: OutboxEntry; fresh: boolean } {
    if (doorWriteKind(route) === "draft") throw new InboxError("draft_not_held", "A draft is never held in the outbox.", { field: "route" });
    if (!MACHINE_FILE.test(machine)) throw new InboxError("validation_error", "machine: an ibx_ id.", { field: "machine" });
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a write to another machine.", { field: "idempotency_key" });
    if (JSON.stringify(body).length > OUTBOX_MAX_BODY_BYTES) {
      throw new InboxError("validation_error", `Too long to send to another computer: at most ${OUTBOX_MAX_BODY_BYTES / 1024} KB. Attach the text as a file instead.`, { field: "body" });
    }
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.machine !== machine || existing.route !== route) {
        throw new InboxError("idempotency_key_reused", "This idempotency_key was already used on another route.", { field: "idempotency_key" });
      }
      if (!own.again || !outboxGivenUp(existing)) return { entry: existing, fresh: false };
    }
    auto ||= passive({ route, body });
    const n = Math.max(0, ...this.list(machine).map((e) => e.n)) + 1;
    const again = existing ? (existing.again ?? 0) + 1 : 0;
    const after = auto ? [] : reliedOn(this.list(machine, "pending"), route, body);
    const entry = this.save({
      v: 1,
      key,
      machine,
      route,
      body: { ...body, idempotency_key: again > 0 ? `${key}:${again}` : key },
      n,
      queued_at: this.now().toISOString(),
      state: "queued",
      left: !!existing && existing.state !== "refused" && existing.left,
      errors: 0,
      status: null,
      answer: null,
      settled_at: null,
      notice: null,
      dismissed: false,
      thread,
      ...(window ? { window: true as const } : {}),
      ...(sentFrom ? { sent_from: sentFrom } : {}),
      ...(auto ? { auto: true as const } : {}),
      ...(auto && own.follows ? { follows: own.follows } : {}),
      ...(auto && own.send_by ? { send_by: own.send_by } : {}),
      ...(auto && own.notify ? { notify: true as const } : {}),
      ...(own.files && own.files.length > 0 ? { files: own.files.map((file) => ({ ...file })) } : {}),
      ...(after.length > 0 ? { after } : {}),
      ...(own.row_at ? { row_at: own.row_at } : {}),
      ...(own.asked ? { asked: own.asked } : {}),
      ...(again > 0 ? { again, files_try: (existing!.files_try ?? 0) + 1 } : {}),
    });
    return { entry, fresh: true };
  }

  /**
   * A write that waits and never left, given a new body (a canvas save folded into it, inbox-canvas-fold.ts), so the
   * two go as one under its key. Null when it left, settled or is gone, or the body is past the bound: the caller then
   * queues its own.
   *
   * Only a `set` write may be amended (it throws for any other). The later write's own key is stored nowhere, so a
   * retry of it (a page that lost the answer) is folded or queued again: safe only because a set says a state, and
   * the same state again changes nothing there. An `append` amended this way would run twice.
   */
  amend(key: string, body: Record<string, unknown>): OutboxEntry | null {
    const entry = this.entries.get(key);
    if (entry && doorWriteKind(entry.route) !== "set") throw new Error(`outbox: only a set write is amended, not ${entry.route}`);
    if (!entry || entry.state !== "queued" || entry.left || this.inFlight.has(key)) return null;
    if (JSON.stringify(body).length > OUTBOX_MAX_BODY_BYTES) return null;
    return this.save({ ...entry, body: { ...body, idempotency_key: key } });
  }

  /**
   * A reply draft's words held for a machine whose link went (inbox-machine-drafts.ts `forget`): one line of the
   * "Not sent" list, written already `dropped` with its notice, so it is shown and dismissed as any write that was
   * waiting for that machine. Never queued and never sent: `submit` refuses a draft route.
   */
  recordLostDraft(machine: string, thread: string, words: string, machineName: string | null): OutboxEntry {
    if (!MACHINE_FILE.test(machine)) throw new InboxError("validation_error", "machine: an ibx_ id.", { field: "machine" });
    const key = crypto.randomUUID();
    const at = this.now().toISOString();
    return this.save({
      v: 1,
      key,
      machine,
      route: `threads/${thread}/draft`,
      body: { idempotency_key: key, body: words },
      n: Math.max(0, ...this.list(machine).map((e) => e.n)) + 1,
      queued_at: at,
      state: "dropped",
      left: false,
      errors: 0,
      status: null,
      answer: null,
      settled_at: at,
      notice: { kind: "not_delivered", at },
      dismissed: false,
      thread,
      ...(machineName ? { machine_name: machineName } : {}),
    });
  }

  /**
   * The person cancels a write that waits and never left (rule 10: one that left may have landed, so it stays). The
   * sender loop sends nothing it finds cancelled. Answers the entry as it is now; null when there is no such key.
   */
  cancel(key: string): OutboxEntry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    // Past its `send_by`, one that left is taken back too, once no request of it is on its way: none leaves again.
    const expired = !!entry.send_by && pending(entry) && this.pastSendBy(entry) && !this.inFlight.has(key);
    if (!expired && (entry.state !== "queued" || entry.left)) return entry;
    return this.save({ ...entry, state: "cancelled", settled_at: this.now().toISOString() });
  }

  private pastSendBy(entry: OutboxEntry): boolean {
    return !!entry.send_by && this.now().getTime() >= Date.parse(entry.send_by);
  }

  /** Resolves when the entry settles, or after `ms`, whichever is first. */
  waitSettled(key: string, ms: number): Promise<OutboxEntry | null> {
    const entry = this.entries.get(key);
    if (!entry || !pending(entry) || ms <= 0) return Promise.resolve(entry ?? null);
    return new Promise((resolve) => {
      const set = this.waiters.get(key) ?? new Set();
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        resolve(this.entries.get(key) ?? null);
      };
      const timer = setTimeout(done, ms);
      set.add(done);
      this.waiters.set(key, set);
    });
  }

  private settle(entry: OutboxEntry, answer: { status: number; body: unknown }, state: "delivered" | "refused"): OutboxEntry {
    const at = this.now().toISOString();
    return this.save({
      ...entry,
      state,
      status: answer.status,
      answer: answer.body,
      settled_at: at,
      notice: state === "refused" ? { kind: "refused", at } : null,
    });
  }

  /**
   * Rule 4: the link to `machine` is gone (Unlink here or there, or the
   * owner removed this Inbox). Every entry still waiting ends with a notice:
   * "not delivered" when no request ever left, "may have been delivered"
   * when one did (rule 10).
   */
  dropMachine(machine: string, name: string | null = null): OutboxEntry[] {
    const at = this.now().toISOString();
    // Ended earlier without a name (a drain that met the other side's Unlink): its name too, now it is known.
    if (name) for (const entry of this.list(machine)) if (entry.state === "dropped" && !entry.machine_name) this.save({ ...entry, machine_name: name });
    return this.list(machine, "pending").map((entry) =>
      this.save({
        ...entry,
        state: "dropped",
        ...(entry.auto ? { unlinked: true as const } : {}),
        settled_at: at,
        notice: { kind: entry.left ? "may_have_been_delivered" : "not_delivered", at },
        // The machine is forgotten with its link: its name stays with what was not sent to it.
        ...(name ? { machine_name: name } : {}),
      }),
    );
  }

  /**
   * Rule 2: the one sender loop for a machine. Sends its waiting entries
   * oldest first, one at a time; each waits for the one before it to have a
   * definite result. Stops at the first try that cannot finish (the machine
   * unreachable, or a 5xx under the bound) so the order holds. A call while
   * the loop runs makes it look again before it returns, so a write queued
   * meanwhile is never left behind.
   */
  drain(machine: string, send: (entry: OutboxEntry) => Promise<OutboxAnswer>): Promise<DrainResult> {
    const running = this.draining.get(machine);
    if (running) {
      this.again.add(machine);
      return running;
    }
    const run = (async (): Promise<DrainResult> => {
      try {
        for (;;) {
          this.again.delete(machine);
          const result = await this.drainOnce(machine, send);
          if (result !== "empty" || !this.again.has(machine)) return result;
        }
      } finally {
        this.draining.delete(machine);
      }
    })();
    this.draining.set(machine, run);
    return run;
  }

  private async drainOnce(machine: string, send: (entry: OutboxEntry) => Promise<OutboxAnswer>): Promise<DrainResult> {
    // This Inbox's own writes (`auto`) yield: once one fails with a 5xx, they all wait (in their order) for the next
    // try, and the person's writes behind them go now.
    let ownFailed = false;
    for (;;) {
      // A write whose files are still going up (their own lane, inbox-outbox-file-lane.ts) is not this queue's yet, and
      // nor is a later answer of the same agent in the same thread, or a later write of the person's in that thread: it
      // stays behind the one before it.
      const waiting = new Set<string>();
      const head = this.list(machine, "pending").find((e) => {
        const lanes = [answerLane(e), personLane(e)].filter((lane): lane is string => lane !== null);
        if (outboxWaitsForFiles(e) || lanes.some((lane) => waiting.has(lane))) {
          for (const lane of lanes) waiting.add(lane);
          return false;
        }
        return !(ownFailed && e.auto);
      });
      if (!head) return ownFailed ? "server_error" : "empty";
      // This Inbox's own: one past its day is never sent again; one behind a write that surely did not land goes with it.
      const before = head.follows ? this.entries.get(head.follows) : undefined;
      if (this.pastSendBy(head) || (!head.left && before && !pending(before) && !outboxMayHaveApplied(before))) {
        this.save({ ...head, state: "cancelled", settled_at: this.now().toISOString() });
        continue;
      }
      // A reply whose held pick, mark or comment surely never applied there is refused with it, never sent (`after`).
      const lost = head.left ? undefined : head.after?.map((key) => this.entries.get(key)).find((e) => !!e && !pending(e) && !outboxMayHaveApplied(e));
      if (lost) {
        this.settle(head, { status: lost.status ?? 409, body: lost.answer }, "refused");
        continue;
      }
      // Rule 10: on disk as having left before a byte goes out.
      const leaving = head.left ? head : this.save({ ...head, state: "sending", left: true });
      let answer: OutboxAnswer;
      let notSent = false;
      this.inFlight.add(leaving.key);
      try {
        answer = await send(leaving);
      } catch (error) {
        answer = null;
        notSent = error instanceof OutboxNotSent;
      } finally {
        this.inFlight.delete(leaving.key);
      }
      const current = this.entries.get(leaving.key);
      // Dropped while in flight (Unlink): its notice already says it may have landed.
      if (!current || !pending(current)) continue;
      // That machine forgot its files' ids: it waits for them again (`filesForgotten`), never settled by that refusal.
      if (outboxWaitsForFiles(current)) continue;
      const verdict = classifyAnswer(answer);
      if (verdict === "delivered" || verdict === "refused") {
        this.settle(current, answer!, verdict);
        continue;
      }
      if (verdict === "revoked") {
        this.dropMachine(machine);
        return "revoked";
      }
      // No answer, or a proxy's answer for an owner that never got the request: not counted toward parking.
      if (notSent && !head.left) this.save({ ...current, state: "queued", left: false });
      if (answer === null || GATEWAY_STATUSES.has(answer.status)) return "unreachable";
      // A 5xx: counted, and parked once it keeps happening, so the queue moves on.
      const errors = current.errors + 1;
      if (errors >= OUTBOX_MAX_SERVER_ERRORS) {
        const at = this.now().toISOString();
        this.save({ ...current, errors, state: "parked", status: answer.status, answer: answer.body, settled_at: at, notice: { kind: "may_have_been_delivered", at } });
        continue;
      }
      this.save({ ...current, errors });
      if (current.auto) {
        ownFailed = true;
        continue;
      }
      return "server_error";
    }
  }

  /**
   * Rule 7: drop what is no longer needed (settled entries past their keep,
   * notices past theirs) by writing each machine's kept entries to a temp
   * file and renaming it over the old one. Runs at open only.
   */
  compact(): void {
    const now = this.now().getTime();
    const keep = (entry: OutboxEntry) => {
      if (pending(entry)) return true;
      const settled = entry.settled_at ? Date.parse(entry.settled_at) : now;
      // Not sent because the link went: its words are the only copy, so it stays until the person dismisses it.
      if (entry.state === "dropped" && !entry.dismissed) return true;
      if (entry.notice !== null && !entry.dismissed) return now - settled < OUTBOX_KEEP_NOTICE_MS;
      return now - settled < OUTBOX_KEEP_SETTLED_MS || this.stillNeeded(entry.key);
    };
    const machines = new Set([...this.entries.values()].map((e) => e.machine));
    for (const name of safeReaddir(this.dir)) {
      const machine = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : "";
      if (MACHINE_FILE.test(machine)) machines.add(machine);
    }
    for (const machine of machines) {
      const all = this.list(machine);
      const kept = all.filter(keep);
      const path = join(this.dir, `${machine}.jsonl`);
      const lines = this.file(machine).read().length;
      if (kept.length === all.length && lines === all.length) continue;
      for (const entry of all) if (!keep(entry)) this.entries.delete(entry.key);
      if (kept.length === 0) {
        rmSync(path, { force: true });
        this.files.delete(machine);
        continue;
      }
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { mode: 0o600 });
      renameSync(temp, path);
      this.files.delete(machine);
    }
  }
}

/** How a drain ended: nothing left, the machine unreachable, a 5xx to retry later, or the link revoked. */
export type DrainResult = "empty" | "unreachable" | "server_error" | "revoked";

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
