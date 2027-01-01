/**
 * Plannotator Inbox: one live link to another machine's Inbox
 * (docs/agent-guides/inbox-machines.md). It dials that Inbox's door through
 * its transport, keeps that machine's list in memory (never on disk: PLAN
 * rule 2 and finding F6), follows its event stream from a cursor, and sends
 * the outbox when the machine is there.
 *
 * States: `connecting` (first dial), `online`, `offline` (asleep, off, or
 * unreachable: since when and why), `needs_update` (its Inbox is too old to
 * link), `revoked` (that machine removed this one: the link stops, rule 17).
 *
 * - Every other failure redials: 250 ms doubling to 30 s, and at once when a
 *   timer fires late (the Mac slept) or the person acts on that machine.
 * - 20 s with no byte on the event stream (the door sends a heartbeat every
 *   15 s) is a dead line, even when TCP says nothing (rule 16).
 * - Its list only moves forward: one fetch in flight at a time, and a list
 *   older (by cursor) than the one held is dropped (rule 5, finding F5). Each
 *   read names the list held and gets what changed since (inbox-list-delta.ts);
 *   an older Inbox, a restarted one or a change that does not fit: the whole list.
 *   A read that fails while the line is up is tried again (250 ms doubling to
 *   30 s): its event came once, and a quiet machine sends no other.
 * - Records replayed after a reconnect are a resync, not news: they carry
 *   `live: false`, so no notification is raised for them (rule 21).
 * - The outbox is sent when the stream says hello and after any request that
 *   reached the machine (rule 15).
 */

import { INBOX_SENT_FROM_HEADER, inboxMovedBoth, inboxMovedOf, type InboxMoved } from "@plannotator/core/inbox-types";
import { INBOX_SECTIONS, inboxTagColoursRead, isInboxId, isInboxInitiativeRecord, isInboxTagLook, type InboxAgentsGroup, type InboxCardWire, type InboxInitiative, type InboxListRow, type InboxRankedThread, type InboxReplyDraftRow, type InboxTagColours } from "@plannotator/core/inbox-types";
import { inboxRowAfterDraft, newestFirst } from "@plannotator/core/inbox-list";
import { applyInboxListDelta, type InboxListDeltaModel, type InboxListDelta } from "@plannotator/core/inbox-list-delta";
import { inboxPeerAgentsGroup } from "./inbox-agents-list";
import { inboxPeerSessionNames } from "./inbox-session-names";
import type { InboxLinkRecord } from "./inbox-links";
import { heldClosed, isMarkRoute, newestAtOf, withHeldArchived, withHeldMarks, type FarArchived } from "@plannotator/core/inbox-held-marks";
import { neverConnected } from "./inbox-cloud-post";
import { MACHINE_WINDOW_HEADER, OutboxNotSent, type InboxOutbox, type OutboxAnswer, type OutboxEntry } from "./inbox-outbox";
import { sendWithFiles } from "./inbox-outbox-files";
import { OUTBOX_FILE_IDLE_MS, OutboxFileLane, type OutboxFileUpload } from "./inbox-outbox-file-lane";
import type { InboxPeerTransport } from "./inbox-transport";
import { farArchivedPage } from "./inbox-archived-merged";
import { inboxRankingWithoutMarks, inboxRowWithoutMark } from "@plannotator/core/inbox-priority";
import { readRankedThread } from "@plannotator/shared/inbox/priority";
import { readShowArchived, type InboxShowArchived } from "./inbox-show-archived";
import { isInboxPlaceRoute, type InboxesLinked } from "./inbox-several-linked";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { readSharedRules, type SharedRules } from "./inbox-rules-shared";
import { readSharedReactions, type SharedReactions } from "./inbox-reactions-shared";
import { readLinkThroughWire, type LinkThroughWire } from "@plannotator/core/inbox-link-through";
import { readCapabilitySet, type CapabilitySet } from "./inbox-capability-set";
import { readFarArtifactPins } from "./inbox-artifacts-merged";
import { FAR_READ_MAX_BYTES, readCapped } from "./inbox-far-read-cap";
export { FAR_READ_MAX_BYTES, readCapped };
import type { InboxArtifactPin } from "@plannotator/core/inbox-artifact-pins";

/** How long the Archived group waits for a linked machine's page before it shows the one that machine last gave. */
export const FAR_ARCHIVED_WAIT_MS = 2_000;
/** The asks whose last page is kept per machine (the group's project and how many rows it shows). */
const FAR_ARCHIVED_KEPT = 8;
/** The most rows a door gives in one archived page (its `INBOX_ARCHIVED_PAGE_MAX`). */
const FAR_ARCHIVED_LIMIT_MAX = 200;

/** The oldest link protocol this Inbox links to: health's `machine_links`. */
export const MACHINE_LINKS_PROTOCOL = 1;

export type PeerLinkState = "connecting" | "online" | "offline" | "needs_update" | "revoked";

export interface PeerLinkTimings {
  /** Silence on the event stream that counts as a dead line. */
  silenceMs: number;
  backoffMinMs: number;
  backoffMaxMs: number;
  /** A GET forwarded for the window. */
  requestMs: number;
  /** One outbox try. */
  sendMs: number;
  /** A held answer's file with no byte moving (inbox-outbox-files.ts). */
  fileIdleMs: number;
  /** A held answer's file whose try failed: its first pause before the next (doubled each time, up to `backoffMaxMs`). */
  fileRetryMinMs: number;
  /** How long `deliveries` frames gather before one read of the list: each read builds the whole list there. */
  deliveriesMs: number;
}

const NOTHING_MOVED: InboxMoved = { runs: [], steps: {} };

export const PEER_LINK_TIMINGS: PeerLinkTimings = { silenceMs: 20_000, backoffMinMs: 250, backoffMaxMs: 30_000, requestMs: 15_000, sendMs: 15_000, fileIdleMs: OUTBOX_FILE_IDLE_MS, fileRetryMinMs: 1_000, deliveriesMs: 5_000 };

/** A record from the other machine's event stream, as the window's stream passes it on. */
export interface PeerRecord {
  machine: string;
  seq: number;
  /** False for a record replayed after a reconnect (a resync): never a notification. */
  live: boolean;
  record: unknown;
}

/**
 * That machine's events for a change that writes no record there (a snooze, a star, an agent's face or name, a
 * thread's tag): this Inbox asks for each (`<event>=1` on its stream), reads that machine's list again when one comes,
 * and tells its own windows the same event (approval "inbox-linked-marks"). A new mark adds its event here.
 */
export const PEER_REREAD_EVENTS = ["snoozes", "pins", "priority", "agent-faces", "tags", "show-archived", "grid-seen", "artifact-pins", "reactions", "links", "capability-set", "coordinators", "rules"] as const;
/** A write drawn on that computer's list here before it says so itself: a mark of the person's, a move between Inboxes. */
export const isDrawnWrite = (entry: Pick<OutboxEntry, "route" | "auto">): boolean => isInboxPlaceRoute(entry.route) || (!entry.auto && isMarkRoute(entry.route));
export type PeerRereadEvent = (typeof PEER_REREAD_EVENTS)[number];
const SECTION_ORDER = INBOX_SECTIONS.map((section) => section.id);
const isRereadEvent = (event: string): event is PeerRereadEvent => (PEER_REREAD_EVENTS as readonly string[]).includes(event);

export interface PeerList {
  cursor: number;
  rows: (InboxListRow & { machine: string })[];
  projects: Record<string, unknown>[];
  /** Its Inbox keeps snoozes (its list says `snoozes: true`; an older one says nothing): only then is Snooze offered on its rows. */
  snoozes: boolean;
  /** The marks it takes from a linked machine (its list's `marks`; none from an older Inbox). */
  marks: string[];
  /** Its starred threads, in its own order (its list's `pins`). */
  pins: string[];
  /** Its Priority ranking (its list's `ranking`); none from an Inbox before it. */
  ranking: InboxRankedThread[];
  /** Its live tags (its list's `tags`; none from an Inbox before thread tags), each with its colour from one that keeps them. */
  tags: InboxInitiative[];
  /** Its "Show tag colors" and own colours (its list's `tag_colours`); null from an Inbox before tag colours. */
  tag_colours: InboxTagColours | null;
  /** Its agents (its list's `agents`, capped, with `machine`; inbox-agents-list.ts); null from an older Inbox. */
  agents: InboxAgentsGroup | null;
  session_labels: Record<string, string>;
  session_titles: Record<string, string>;
  /** Its "Show archived" switch (inbox-show-archived.ts); null from an Inbox before it. */
  show_archived: InboxShowArchived | null;
  /** The person's rules for agents there (inbox-rules-shared.ts); null from an Inbox before it. */
  rules: SharedRules | null;
  /** The person's Inboxes as it holds them (inbox-several-linked.ts); null from an Inbox that keeps one. */
  inbox_set: Json | null;
  inboxes_intro: string | null;
  /** Its saved reaction emoji and their revision (inbox-reactions-shared.ts); null from an Inbox before it. */
  reactions: SharedReactions | null;
  /** Its Capabilities switches with the person's last flip of each (inbox-capability-set.ts); null from an Inbox before it. */
  capability_set: CapabilitySet | null;
  /** The artifacts pinned there (its list's `artifact_pins`, mark `artifact-pins`), in its own order; none from an older Inbox. */
  artifact_pins: InboxArtifactPin[];
  /** The computers it is linked to and the links it is making between them (its list's `link_through`, mark `link-through`); null from an older Inbox. */
  link_through: LinkThroughWire | null;
  /**
   * How far its clock runs ahead of this one's (ms, whole minutes; 0 within two minutes), from its list's `now` as it
   * arrived: Grid measures that machine's quiet time against its own clock. 0 from an Inbox before `now`.
   */
  clock_ms: number;
}

/** A linked machine's clock against this one's, from its list's `now` when that list arrived: whole minutes, 0 within two. */
export function peerClockMs(listNow: unknown, arrived: number): number {
  const at = typeof listNow === "string" ? Date.parse(listNow) : NaN;
  if (!Number.isFinite(at)) return 0;
  const ahead = at - arrived;
  return Math.abs(ahead) < 2 * 60_000 ? 0 : Math.round(ahead / 60_000) * 60_000;
}

/**
 * That machine's Board (its `GET cards`, mark `cards`), kept in memory like its list: its cards, the list rows of
 * their threads, its tags (deleted ones too: a card's history names them), its look and its cursor.
 */
export interface PeerCards {
  cursor: number;
  cards: InboxCardWire[];
  threads: Record<string, (InboxListRow & { machine: string }) | null>;
  initiatives: InboxInitiative[];
  seen_seq: number | null;
  /** The same for each of its other Inboxes' Boards. */
  seen_in: Record<string, number>;
}

/** A linked machine's update, picked by name: a version that reads as one, and nothing it could point at (no URL, no command). */
export interface FarUpdate {
  state: "available" | "updating" | "ready" | "failed";
  version: string;
  action: "script" | "copy";
}

const FAR_VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

export const farVersion = (value: unknown): string | null => (typeof value === "string" && FAR_VERSION.test(value) ? value : null);

export function parseFarUpdate(value: unknown): FarUpdate | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Json;
  if (v.state !== "available" && v.state !== "updating" && v.state !== "ready" && v.state !== "failed") return null;
  const version = farVersion(v.version);
  if (!version) return null;
  return { state: v.state, version, action: v.action === "script" ? "script" : "copy" };
}

export interface PeerLinkOptions {
  link: InboxLinkRecord;
  transport: InboxPeerTransport;
  outbox: InboxOutbox;
  onRecord: (record: PeerRecord) => void;
  /** State, list or anything else the window draws changed. */
  onChange: () => void;
  /** A no-record change there (`PEER_REREAD_EVENTS`) and its list was read again: the windows hear the same event. */
  onReread?: (event: PeerRereadEvent) => void;
  /** A canvas of one of its threads changed (`canvas`), or it asks a window to draw for its agent (`canvas-job`). */
  onCanvas?: (event: "canvas" | "canvas-job", data: Record<string, unknown>) => void;
  /** A launched agent's steps there, for a launch this Inbox asked it to watch (inbox-machine-run-steps.ts). */
  onRunSteps?: (data: Record<string, unknown>) => void;
  /** A side chat of one of its threads changed (`ask`): the windows here read it again. */
  onAsk?: (threadId: string) => void;
  onPush?: (summary: Json) => void; // one of its messages notifies (`push`): a phone paired here hears it
  /** The subagents of one of its threads moved (`subagents`): a window here showing that thread reads them again. */
  onSubagents?: (threadId: string) => void;
  /** Its list as this Inbox reads it: the Inbox each thing is in, with the held moves (inbox-several-linked.ts). */
  placed?: InboxesLinked["list"];
  /** What a write that names an Inbox needs of that computer, asked as it leaves. */
  several?: Pick<InboxesLinked, "names" | "outgoing">;
  /** Its Board was read again (`cards`): the windows read the merged Board. */
  onCards?: () => void;
  /**
   * A thread's reply draft changed there. Older machines send just the id, so read their list for the Draft mark.
   * `refreshed` false: that read failed, so the list held may predate the change.
   */
  onDrafts?: (threadId: string, refreshed: boolean, row?: InboxReplyDraftRow) => void;
  /**
   * That machine's live sessions moved its rows (a delivery, "Session ended") and its list was read again: the windows
   * read theirs. `sessions`: a session ended or came back there; `agents`: its Agents section moved; `labels`: a
   * session's name changed there; `moved`: which threads' runs and steps moved there, null when it cannot be told (an
   * older Inbox there, or the line was away): a window reads what it shows.
   */
  onDeliveries?: (change: { sessions: boolean; agents: boolean; labels: boolean; moved: InboxMoved | null }) => void;
  /** The threads whose runs or swarm moved there, as they move: a window showing one need not wait for the list. */
  onMoved?: (threadIds: readonly string[], cursor: number) => void;
  /** That machine removed this one (401 device_revoked): the owner of the link cleans up. */
  onRevoked: () => void;
  /** A person's write whose file kept failing to go there ended, and its words and files were put in this Inbox's Drafts. */
  onDraftsKept?: () => void;
  /** Grid is on here (experimental): only then does this Inbox ask that machine for Grid's fields and looks. */
  gridOn?: () => boolean;
  /** The `coordinator` switch is on here: its Threads panel draws that machine's rows with Grid's fields (the step counts), so the list asks for them, Grid on or off. */
  coordinatorOn?: () => boolean;
  /** The canvas is on here (Settings → Capabilities): only then does this Inbox ask that machine for its canvas frames and drawing jobs. */
  canvasOn?: () => boolean;
  /** Where a link problem nobody sees in the window is written (the Inbox's stderr, as its other link lines). */
  log?: (line: string) => void;
  timings?: Partial<PeerLinkTimings>;
}

type Json = Record<string, any>;

/** No refusal is longer: a far side that answers 401 with more is not read past this. */
const REFUSAL_MAX_BYTES = 64 * 1024;
/** A list refused for its size is logged at most once in this long per machine: the same list comes on every event. */
const LIST_TOO_LARGE_LOG_MS = 60_000;

/** The `code` of a door's refusal, if it reads as one. */
async function refusalCode(response: Response): Promise<unknown> {
  try {
    return (JSON.parse((await readCapped(response, REFUSAL_MAX_BYTES)) ?? "null") as Json | null)?.code;
  } catch {
    return undefined;
  }
}

export class PeerLink {
  readonly id: string;
  state: PeerLinkState = "connecting";
  since = Date.now();
  reason: string | null = null;
  version: string | null = null;
  /** Its health's `launch_from_machines` (remote launch): agents can start there (true), launch is off (false), or its Inbox is too old to say (null). */
  launch: boolean | null = null;
  /** Its health's `message_deletions`: its store takes a Delete on a message's words. False until it answered, and for an older Inbox. */
  messageDeletions = false;
  /** Its list as shown here: what it said (`said`), with the person's held marks on it (`draw`). */
  list: PeerList | null = null;
  private said: PeerList | null = null;
  /** Its threads' messages the stream named before a list read that shows them: a window may have them on screen already. */
  readonly heardNewest = new Map<string, string>();
  /** Marks that landed there, each with the list read that was the newest asked then: drawn until a later one is held. */
  private readonly landed = new Map<string, { entry: OutboxEntry; asked: number }>();
  /**
   * Reads of its list started so far (`listAsked`), and which of them made the list held now (`listGen`; it only moves
   * forward). A list whose read started after something was heard there says what is there now (inbox-machine-drafts.ts).
   */
  listAsked = 0;
  listGen = 0;
  /** Its Board, once a window asked for the merged Board (`wantCards`), and only from a machine whose list takes `cards`. */
  cards: PeerCards | null = null;
  /** That machine's own update answer (its health and its status frames), and whether its door takes `update`. */
  farUpdate: FarUpdate | null = null;
  canUpdate = false;
  selfUpdate = true;
  /** The version an Update there was for, when it ended with no error and no new binary. */
  noChange: string | null = null;
  /** This Inbox pressed Update there and is waiting for it to come back on a new version. In memory: that machine's own state is the truth. */
  asked: { from: string | null; at: number } | null = null;
  /** That machine asked GitHub on a press and answered up to date: the newest version this Inbox knew of then. In memory, like `asked`. */
  saidUpToDate: string | null = null;
  updated: { from: string; to: string; at: number } | null = null;
  /**
   * The person asked an agent on that machine to update it (an older door takes no `update`): the thread it went to
   * (null while the outbox holds it) and the agent's name. In memory, like `asked`; a new version clears it into `updated`.
   */
  agentAsked: { from: string | null; at: number; thread: string | null; agent: string } | null = null;
  private cursor: number | null = null;
  /** The run of its Inbox that said the last hello; an answer asked for under another one is dropped. */
  private session: unknown = null;
  private running = false;
  private stopped = false;
  private stream: AbortController | null = null;
  private wake: (() => void) | null = null;
  // Keep the accepted wire model for deltas. PeerList has already flattened sections
  // and applied local machine ids, so it cannot serve as the base.
  private listBase: (InboxListDeltaModel & Json) | null = null;
  private listing: Promise<boolean> | null = null;
  private listAgain = false;
  private readonly rowIndex = new Map<string, number>();
  /** A list already on its way can predate a draft even at the same cursor. Replay only changes during that read. */
  private draftsDuringRead: Map<string, InboxReplyDraftRow> | null = null;
  /** Its whole list passed the size limit with its version on it: asked for without one until the next hello. */
  private listPlain = false;
  private lastStepRead = -Infinity;
  private stepTimer: ReturnType<typeof setTimeout> | null = null;
  /** A list read failed with the line up: the next try, and how long after it the one after that waits. */
  private listRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private listRetryDelay = 0;
  /** Notifications waiting for an accepted list, including after a failed read. */
  private readonly owed = new Map<string, () => void>();
  /** The stream is ended on purpose to ask again for what this Inbox wants (Grid turned on or off): dial at once, still online. */
  private redial = false;
  private cardsWanted = false;
  private cardsReading: Promise<void> | null = null;
  private cardsAgain = false;
  /** When a list refused for its size was last logged (`LIST_TOO_LARGE_LOG_MS`). */
  private listTooLargeLoggedAt: number | null = null;
  private readonly archived = new Map<string, FarArchived["page"]>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private deliveriesTimer: ReturnType<typeof setTimeout> | null = null;
  private deliveriesSessions = false;
  private deliveriesAgents = false;
  private deliveriesLabels = false;
  private deliveriesWhat: InboxMoved | null = NOTHING_MOVED;
  /** Moves when what its `sessions` read answers can have: a session or a project there changed, or its line did. */
  sessionsRev = Date.now();
  private flushDelay = 0;
  private readonly t: PeerLinkTimings;
  /** Held answers' files, in their own lane (inbox-outbox-file-lane.ts): nothing in the write queue waits on one. */
  private readonly files: OutboxFileLane;
  private filesTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the event stream now open said hello (null: none open), and when it last carried a byte; `listedSince`: the `upSince` its list was last read over. */
  private upSince: number | null = null;
  private listedSince: number | null = null;
  clockAheadMs = 0; // `clock_ms` to the millisecond: a write's deadline goes there on that computer's clock.
  private heardAt = 0;

  constructor(private readonly options: PeerLinkOptions) {
    this.id = options.link.id;
    this.t = { ...PEER_LINK_TIMINGS, ...options.timings };
    this.files = new OutboxFileLane({
      outbox: options.outbox,
      machine: options.link.id,
      machineName: () => this.options.link.name,
      upload: (file) => this.uploadFile(file),
      idleMs: this.t.fileIdleMs,
      onChange: () => this.flush(),
      retryMinMs: this.t.fileRetryMinMs,
      retryMaxMs: this.t.backoffMaxMs,
      // One stream open from before the failure and heard from after it: the line was up all along.
      stayedUp: (at) => this.state === "online" && this.upSince !== null && this.upSince <= at && this.heardAt > at,
      onKept: () => this.options.onDraftsKept?.(),
    });
  }

  private get token() {
    return this.options.link.token;
  }

  /** The machine's name as its link says it. */
  get name(): string {
    return this.options.link.name;
  }

  private auth(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  }

  private setState(state: PeerLinkState, reason: string | null = null) {
    if (this.state === state && this.reason === reason) return;
    this.sessionsMoved();
    if (this.state !== state) this.since = Date.now();
    const left = this.state === "online" && state !== "online";
    this.state = state;
    this.reason = reason;
    this.options.onChange();
    if (left) this.leftOnline();
  }

  /** Requests to end when this link leaves `online` (a side chat's answer: inbox-machine-ask.ts); each is told once. */
  private awayWatch = new Set<() => void>();

  /** `listener` when this link next leaves `online` (or stops); the returned call forgets it. */
  whenAway(listener: () => void): () => void {
    this.awayWatch.add(listener);
    return () => void this.awayWatch.delete(listener);
  }

  private leftOnline(): void {
    const told = [...this.awayWatch];
    this.awayWatch.clear();
    for (const listener of told) listener();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    this.stopped = true;
    this.leftOnline();
    if (this.stepTimer) clearTimeout(this.stepTimer);
    this.stepTimer = null;
    this.stream?.abort();
    this.wake?.();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.filesTimer) clearTimeout(this.filesTimer);
    this.filesTimer = null;
    if (this.deliveriesTimer) clearTimeout(this.deliveriesTimer);
    this.deliveriesTimer = null;
    if (this.listRetryTimer) clearTimeout(this.listRetryTimer);
    this.listRetryTimer = null;
    this.owed.clear();
  }

  private sessionsMoved(): void {
    // A clock's time, so a count from before this Inbox restarted never comes again.
    this.sessionsRev = Math.max(this.sessionsRev + 1, Date.now());
  }

  /** That machine's live sessions moved: one read of its list for all that moved in `deliveriesMs`, at its end. */
  private deliveriesMoved(sessions: boolean, agents: boolean, labels: boolean, what: InboxMoved | null): void {
    this.deliveriesSessions ||= sessions;
    this.deliveriesAgents ||= agents;
    this.deliveriesLabels ||= labels;
    this.deliveriesWhat = what && this.deliveriesWhat && inboxMovedBoth(this.deliveriesWhat, what);
    if (this.deliveriesTimer) return;
    this.deliveriesTimer = setTimeout(() => {
      this.deliveriesTimer = null;
      const moved = { sessions: this.deliveriesSessions, agents: this.deliveriesAgents, labels: this.deliveriesLabels, moved: this.deliveriesWhat };
      this.deliveriesSessions = false;
      this.deliveriesAgents = false;
      this.deliveriesLabels = false;
      this.deliveriesWhat = NOTHING_MOVED;
      this.listThen("deliveries", () => this.options.onDeliveries?.(moved));
    }, this.t.deliveriesMs);
    (this.deliveriesTimer as { unref?: () => void }).unref?.();
  }

  /** The person acted on this machine: redial now instead of waiting out the backoff. */
  poke(): void {
    this.wake?.();
  }

  /**
   * Grid (or the coordinator) was turned on or off here: its list is read again with or without Grid's fields, and its
   * stream asks again with or without `grid-seen` (a quiet redial: the line stays online).
   */
  gridChanged(): void {
    void this.refreshList();
    if (!this.stream) return;
    this.redial = true;
    this.stream.abort();
  }

  /** The canvas was turned on or off here: the stream asks again with or without `canvas` (a quiet redial). */
  canvasChanged(): void {
    if (!this.stream) return;
    this.redial = true;
    this.stream.abort();
  }

  // ── The line: health, then the event stream from the cursor; redial with backoff. ──

  private async loop() {
    let backoff = this.t.backoffMinMs;
    while (this.running) {
      const ended = await this.connect().catch((error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!this.running) break;
      if (ended === "revoked") {
        this.running = false;
        this.setState("revoked", "This machine was removed on the other Inbox.");
        this.options.onRevoked();
        break;
      }
      if (ended === "redial") {
        backoff = this.t.backoffMinMs;
        continue;
      }
      if (ended === "online-ended") backoff = this.t.backoffMinMs;
      else if (ended !== "needs_update") this.setState("offline", ended);
      const wait = ended === "needs_update" ? this.t.backoffMaxMs : backoff;
      const late = await this.sleep(wait);
      // A timer that fired far past its time: the computer slept. Dial again at the first pace.
      backoff = late ? this.t.backoffMinMs : Math.min(backoff * 2, this.t.backoffMaxMs);
    }
  }

  /** Waits `ms`, or less when poked. True when it woke much later than asked (the computer slept). */
  private sleep(ms: number): Promise<boolean> {
    const start = Date.now();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve(Date.now() - start > ms * 2 + 1000);
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  /** One connection. Answers why it ended. */
  private async connect(): Promise<string> {
    const health = await this.options.transport.request("health", "", { method: "GET", headers: this.auth(), signal: AbortSignal.timeout(this.t.requestMs) });
    const body = (await health.json().catch(() => ({}))) as Json;
    if (this.stopped) return "stopped";
    if (health.status === 401 && (body.code === "device_revoked" || body.code === "device_token_invalid")) return "revoked";
    if (!health.ok) return `health answered ${health.status}`;
    const nextVersion = typeof body.version === "string" ? body.version : null;
    this.version = nextVersion;
    this.farUpdate = parseFarUpdate(body.update);
    this.canUpdate = body.machine_update === 1;
    this.selfUpdate = body.self_update !== false;
    this.noChange = farVersion(body.update_no_change);
    if (this.asked && nextVersion) {
      if (this.asked.from && nextVersion !== this.asked.from) {
        this.updated = { from: this.asked.from, to: nextVersion, at: Date.now() };
        this.asked = null;
      } else if (this.farUpdate?.state !== "updating" && this.farUpdate?.state !== "ready") {
        // It came back on the same version with nothing running: this press is over, and its own state says the rest.
        this.asked = null;
      }
    }
    if (this.agentAsked && nextVersion && this.agentAsked.from && nextVersion !== this.agentAsked.from) {
      this.updated = { from: this.agentAsked.from, to: nextVersion, at: Date.now() };
      this.agentAsked = null;
    }
    this.launch = typeof body.launch_from_machines === "number" ? body.launch_from_machines >= 1 : null;
    this.messageDeletions = typeof body.message_deletions === "number" && body.message_deletions >= 1;
    if (body.inbox_id !== this.id) return "a different Inbox answers at this address";
    if (typeof body.machine_links !== "number" || body.machine_links < MACHINE_LINKS_PROTOCOL) {
      this.setState("needs_update", `Update Plannotator on ${this.options.link.name} (it runs ${this.version ?? "an older version"}).`);
      return "needs_update";
    }
    const abort = new AbortController();
    this.stream = abort;
    this.upSince = null;
    const headers = this.auth(this.cursor === null ? {} : { "Last-Event-ID": String(this.cursor) });
    // A machine that sleeps between its health answer and this one must not hang the line until TCP gives up:
    // the stream's headers get the same deadline as its silence.
    let headersLate = false;
    const headersTimer = setTimeout(() => {
      headersLate = true;
      abort.abort();
    }, this.t.silenceMs);
    let response: Response;
    try {
      // The reread events, `deliveries=1` and `drafts=1`: none writes a record, so the stream tells this machine when to read the list again.
      // `grid-seen` only while Grid is on here: off, nothing of Grid is asked for.
      const gridOn = this.options.gridOn?.() === true;
      // `canvas`: its threads' canvases changing, and its drawing jobs, for the windows here (mark `canvas`; an older Inbox ignores the ask). Only while the canvas is
      // on here: off, no window here could draw for its agents, and that machine would wait out each job for an answer that never comes.
      const canvasOn = this.options.canvasOn?.() === true;
      // `moved`: with `deliveries`, which threads' runs and steps moved (an older Inbox ignores the ask). `run-steps`: its launched agents' steps, only those this
      // Inbox names (`launch/steps-watch`; none until it does). An older Inbox ignores the ask.
      const asks = [...PEER_REREAD_EVENTS.filter((event) => event !== "grid-seen" || gridOn), "deliveries", "moved", "drafts", "run-steps", "ask", "subagents", "cards", "push", ...(canvasOn ? ["canvas"] : [])].map((event) => `${event}=1`).join("&");
      response = await this.options.transport.events(headers, this.cursor === null ? `?${asks}` : `?cursor=${this.cursor}&${asks}`, abort.signal);
    } catch (error) {
      if (this.stream === abort) this.stream = null;
      if (headersLate) return `the event stream did not answer for ${Math.round(this.t.silenceMs / 1000)} s`;
      throw error;
    } finally {
      clearTimeout(headersTimer);
    }
    if (response.status === 401) {
      const refused = (await response.json().catch(() => ({}))) as Json;
      if (refused.code === "device_revoked" || refused.code === "device_token_invalid") return "revoked";
    }
    if (!response.ok || !response.body) return `events answered ${response.status}`;
    let lastByte = Date.now();
    let silent = false;
    const watchdog = setInterval(() => {
      if (Date.now() - lastByte > this.t.silenceMs) {
        silent = true;
        abort.abort();
      }
    }, Math.min(1000, this.t.silenceMs / 4));
    let helloCursor: number | null = null;
    let wasOnline = false;
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        lastByte = Date.now();
        this.heardAt = lastByte;
        buffer += decoder.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const parsed = parseFrame(frame);
          if (!parsed) continue;
          if (parsed.event === "hello") {
            const hello = JSON.parse(parsed.data) as Json;
            helloCursor = typeof hello.cursor === "number" ? hello.cursor : 0;
            if (this.cursor === null) this.cursor = helloCursor;
            if (hello.serverSession !== this.session) {
              // Another run of its Inbox. Only this lowers what is held: its data folder may be an older copy put back.
              this.session = hello.serverSession;
              this.cursor = Math.min(this.cursor, helloCursor);
              if (this.said) this.said.cursor = Math.min(this.said.cursor, helloCursor);
              this.draw();
              if (this.cards) this.cards.cursor = Math.min(this.cards.cursor, helloCursor);
            }
            wasOnline = true;
            this.upSince = Date.now();
            this.listPlain = false;
            this.sessionsMoved();
            this.setState("online");
            // The online event can reach a window before this read. A deletion while away moves
            // no cursor, so use the same list invalidation as a live deletion once the read lands.
            const held = this.list?.cursor;
            if (held !== undefined) this.owed.set("hello", () => {
              if (this.list?.cursor === held) this.options.onReread?.("pins");
            });
            // What moved there while the line was away was told to nobody here.
            if (held !== undefined) this.deliveriesMoved(false, false, false, null);
            void this.refreshList().then(() => this.refreshCards());
            // A file that failed while the line was down goes now, not after its pause.
            this.files.lineBack();
            this.flush();
          } else if (parsed.event === "record" && parsed.id !== null) {
            const seq = Number(parsed.id);
            if (!Number.isSafeInteger(seq)) continue;
            this.cursor = Math.max(this.cursor ?? 0, seq);
            const record = JSON.parse(parsed.data) as Json;
            this.options.onRecord({ machine: this.id, seq, live: helloCursor !== null && seq > helloCursor, record });
            if (record?.kind === "project") this.sessionsMoved();
            const message = record?.kind === "message" ? record.record : null;
            if (typeof message?.thread_id === "string" && typeof message.created_at === "string" && message.created_at > (this.heardNewest.get(message.thread_id) ?? "")) this.heardNewest.set(message.thread_id, message.created_at);
            if (record?.kind === "steps") this.stepsChanged();
            else void this.refreshList();
            if (record?.kind === "card" || record?.kind === "initiative") void this.refreshCards();
          } else if (parsed.event === "status") {
            // Its update's state, as its own windows hear it. An ending that needs no restart ends this press here.
            const status = JSON.parse(parsed.data) as Json;
            if ("update" in status) {
              this.farUpdate = parseFarUpdate(status.update);
              this.noChange = farVersion(status.update_no_change);
              if (this.asked && (this.farUpdate?.state === "failed" || this.noChange)) this.asked = null;
              this.options.onChange();
            }
          } else if (isRereadEvent(parsed.event)) {
            // The list's cursor does not move, so the windows are told apart from a list that changes it.
            const event = parsed.event;
            this.listThen(event, () => this.options.onReread?.(event));
          } else if (parsed.event === "drafts") {
            // A thread's reply draft there: its row's Draft mark is in the list. A compose draft there is its own.
            const change = JSON.parse(parsed.data) as Json;
            const threadId = typeof change.thread_id === "string" ? change.thread_id : null;
            const row = change.row as InboxReplyDraftRow | undefined;
            if (threadId && row?.thread_id === threadId && "reply_preview" in row && "unsent" in row) {
              this.draftsDuringRead?.set(threadId, row);
              this.applyDraft(row);
              this.draw();
              const shown = this.row(threadId);
              const marked = shown && shown !== this.said?.rows[this.rowIndex.get(threadId)!];
              this.options.onDrafts?.(threadId, true, marked ? { ...shown, reply_preview: row.reply_preview } : row);
            } else if (threadId) this.listThen(`drafts ${threadId}`, (refreshed) => this.options.onDrafts?.(threadId, refreshed));
          } else if (parsed.event === "cards") {
            void this.refreshCards();
          } else if (parsed.event === "deliveries") {
            const change = JSON.parse(parsed.data) as Json;
            this.sessionsMoved();
            const what = inboxMovedOf(change);
            if (what && what.runs.length > 0) this.options.onMoved?.(what.runs, this.cursor ?? 0);
            this.deliveriesMoved(change.sessions === true, change.agents === true, change.labels === true, what);
          } else if (parsed.event === "canvas" || parsed.event === "canvas-job") {
            // A canvas there changed, or it asks a window to draw for its agent: the windows here hear it, said to be its.
            const data = JSON.parse(parsed.data) as Json;
            if (data && typeof data === "object" && !Array.isArray(data)) this.options.onCanvas?.(parsed.event, data);
          } else if (parsed.event === "run-steps") {
            const data = JSON.parse(parsed.data) as Json;
            if (data && typeof data === "object" && !Array.isArray(data)) this.options.onRunSteps?.(data);
          } else if (parsed.event === "ask") {
            // A side chat of one of its threads changed (mark `side-chat`, inbox-machine-ask.ts).
            const data = JSON.parse(parsed.data) as Json;
            if (data && typeof data === "object" && !Array.isArray(data) && typeof data.thread_id === "string") this.options.onAsk?.(data.thread_id);
          } else if (parsed.event === "push") {
            this.options.onPush?.(JSON.parse(parsed.data) as Json);
          } else if (parsed.event === "subagents") {
            // The subagents of one of its threads moved (mark `subagents`, inbox-subagents.md).
            const data = JSON.parse(parsed.data) as Json;
            if (data && typeof data === "object" && !Array.isArray(data) && typeof data.thread_id === "string") this.options.onSubagents?.(data.thread_id);
          }
        }
      }
    } catch {
      // Aborted (silence, stop) or the line dropped: the reason is below.
    } finally {
      clearInterval(watchdog);
      if (this.stream === abort) this.stream = null;
      // No stream open now (a newer one keeps its own hello): the line is not known to be up.
      if (this.stream === null) this.upSince = null;
    }
    if (silent) return "no heartbeat for 20 s";
    if (this.redial) {
      this.redial = false;
      if (wasOnline && this.running) return "redial";
    }
    return wasOnline ? (this.running ? (this.setState("offline", "the connection closed"), "online-ended") : "stopped") : "the event stream ended";
  }

  // ── The list: one fetch at a time, never backwards (rule 5). ──

  row(threadId: string) {
    const index = this.rowIndex.get(threadId);
    return index === undefined ? undefined : this.list?.rows[index];
  }

  /** Keep this machine's decorations (including optional Grid fields). Draft words stay out of list responses. */
  private applyDraft(heard: InboxReplyDraftRow) {
    const index = this.rowIndex.get(heard.thread_id);
    if (!this.said || index === undefined) return;
    const { rows } = this.said;
    const moved = rows[index]!.section !== heard.section;
    rows[index] = inboxRowAfterDraft(rows[index]!, heard);
    if (!moved) return;
    rows.sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) || newestFirst(a, b));
    this.indexRows();
  }

  /** `list` made again from what that computer said and what waits for it. */
  draw(): void {
    if (!this.said) return;
    for (const [key, { asked }] of this.landed) if (this.listGen > asked) this.landed.delete(key);
    const held = [...[...this.landed.values()].map(({ entry }) => entry), ...this.options.outbox.list(this.id, "pending")].filter(isDrawnWrite).sort((a, b) => a.n - b.n);
    const list = withHeldMarks(this.said, held.filter((entry) => isMarkRoute(entry.route)));
    this.list = this.options.placed?.(list, held, () => this.options.outbox.list(this.id).filter((entry) => entry.state === "delivered" && isInboxPlaceRoute(entry.route))) ?? list;
  }

  /** A held mark was made, or ended: one that landed stays drawn until a list read after it is here. */
  markMoved(entry: OutboxEntry): void {
    if (entry.state === "sending") return;
    if (entry.state === "delivered") this.landed.set(entry.key, { entry, asked: this.listAsked });
    this.draw();
  }

  /** The threads a held Archive or Mark read closes, for the decisions that computer last said. */
  heldClosed(): ReadonlySet<string> {
    return this.said && this.list ? heldClosed(this.said.rows, this.list.rows) : new Set();
  }

  private indexRows(): void {
    this.rowIndex.clear();
    this.said?.rows.forEach((row, index) => this.rowIndex.set(row.thread_id, index));
  }

  // Every record reaches the open checklist immediately. For the sidebar and Grid, read the first step immediately too, then collect a burst for one window record
  // pause. A continuous stream must still make progress.
  private stepsChanged(): void {
    if (this.stepTimer) return;
    const read = () => {
      this.stepTimer = null;
      this.lastStepRead = performance.now();
      void this.refreshList();
    };
    const remaining = 80 - (performance.now() - this.lastStepRead);
    if (remaining <= 0) read();
    else this.stepTimer = setTimeout(read, remaining);
  }

  /** Reads its list, then tells the windows; when that read failed and is tried again, they are told again once one is taken. */
  private listThen(event: string, tell: (refreshed: boolean) => void): void {
    void this.refreshList().then((refreshed) => {
      if (this.stopped) return;
      if (!refreshed && this.listRetryTimer) this.owed.set(event, () => tell(true));
      tell(refreshed);
    });
  }

  /** The last list read failed. Offline, nothing: the next hello reads it. */
  private retryList(): void {
    if (!this.running || this.state !== "online") return;
    this.listRetryDelay = Math.min(this.listRetryDelay ? this.listRetryDelay * 2 : this.t.backoffMinMs, this.t.backoffMaxMs);
    this.listRetryTimer = setTimeout(() => {
      this.listRetryTimer = null;
      if (this.state === "online") void this.refreshList();
    }, this.listRetryDelay);
    (this.listRetryTimer as { unref?: () => void }).unref?.();
  }

  /** True when the last read of this run was taken (a failed read, or one older than the list held, is not). */
  refreshList(): Promise<boolean> {
    // A message, a mark or a reconnect already pays for the pending step.
    if (this.stepTimer) clearTimeout(this.stepTimer);
    this.stepTimer = null;
    if (this.listing) {
      this.listAgain = true;
      return this.listing;
    }
    const run = (async () => {
      let accepted = false;
      let failed = false;
      if (this.listRetryTimer) clearTimeout(this.listRetryTimer);
      this.listRetryTimer = null;
      do {
        this.listAgain = false;
        accepted = false;
        failed = true;
        const asked = ++this.listAsked;
        this.draftsDuringRead = new Map();
        try {
          // `grid=1` only while Grid or the coordinator is on here: that machine adds Grid's fields to its rows only then.
          const gridFields = this.options.gridOn?.() === true || this.options.coordinatorOn?.() === true;
          const base = this.listBase;
          // Not `apart=1`, as a window asks: agents past the first 40 would come back in another order after a change,
          // and what they are sorted by is not sent. Its agents come whole when one of them moved, else not at all.
          const query = `?${gridFields ? "grid=1&" : ""}same=1&since=${encodeURIComponent(base?.list_version ?? "")}`;
          const plain = this.listPlain;
          const session = this.session;
          const response = await this.options.transport.request("threads", plain ? (gridFields ? "?grid=1" : "") : query, { method: "GET", headers: this.auth(), signal: AbortSignal.timeout(this.t.requestMs) });
          if (!response.ok) {
            void response.body?.cancel().catch(() => {});
            continue;
          }
          const text = await readCapped(response, FAR_READ_MAX_BYTES);
          if (session === this.session) this.listedSince = this.upSince;
          // A read that lands after stop is dropped: its rules and settings would be written for a link that is gone.
          if (this.stopped) return false;
          if (text === null) {
            // The same list would come again: the next event asks for it, not a retry.
            failed = false;
            // The version itself can be what takes it past the limit: once more without one, as an older Inbox asks.
            if (!plain) {
              this.listPlain = true;
              this.listBase = null;
              this.listAgain = true;
            } else this.listTooLarge();
            continue;
          }
          const wire = JSON.parse(text) as Json;
          let model = wire;
          if (wire.delta) {
            const delta: InboxListDelta = wire.delta;
            const full = base && delta.since === base.list_version ? applyInboxListDelta(base, { ...wire, delta }) : null;
            if (!full) {
              // Try once without a version. Never replace the visible list with a partial one.
              this.listBase = null;
              if (base) this.listAgain = true;
              continue;
            }
            model = full;
          }
          accepted = session === this.session && this.acceptList(model, asked);
          failed = !accepted;
          if (accepted) this.listBase = typeof model.list_version === "string" ? model as InboxListDeltaModel & Json : null;
        } catch {
          // The stream's own failure handling marks the line.
        } finally {
          this.draftsDuringRead = null;
        }
      } while (this.listAgain && this.running);
      if (failed) this.retryList();
      else this.listRetryDelay = 0;
      if (accepted && this.owed.size > 0) {
        const owed = [...this.owed.values()];
        this.owed.clear();
        for (const tell of owed) tell();
      }
      return accepted;
    })();
    const listing = run.finally(() => {
      this.listing = null;
    });
    this.listing = listing;
    return listing;
  }

  /** Its list was past FAR_READ_MAX_BYTES decoded and not taken: said once a minute at most, since it comes again on every event. */
  private listTooLarge(): void {
    const now = Date.now();
    if (this.listTooLargeLoggedAt !== null && now - this.listTooLargeLoggedAt < LIST_TOO_LARGE_LOG_MS) return;
    this.listTooLargeLoggedAt = now;
    const log = this.options.log ?? ((line: string) => console.error(line));
    log(`Plannotator Inbox: the thread list from ${this.options.link.name} is larger than ${FAR_READ_MAX_BYTES / (1024 * 1024)} MB once unpacked, so it was not read; its last list read stays.`);
  }

  /** Rule 5: a list older than the one held is dropped. `asked`: which read of the list it is (`listAsked`). */
  acceptList(list: Json, asked = ++this.listAsked): boolean {
    const cursor = typeof list.cursor === "number" ? list.cursor : -1;
    if (this.said && cursor < this.said.cursor) return false;
    this.listGen = Math.max(this.listGen, asked);
    const rows = (Array.isArray(list.sections) ? list.sections : []).flatMap((section: Json) => (Array.isArray(section.threads) ? section.threads : []));
    const projects = Array.isArray(list.projects) ? list.projects : [];
    const ranking = Array.isArray(list.ranking) ? inboxRankingWithoutMarks(list.ranking.flatMap((row: unknown) => readRankedThread(row) ?? [])) : null;
    const ranked = ranking && new Set(ranking.map((entry) => entry.thread_id));
    this.said = {
      cursor,
      rows: rows.map((row: InboxListRow) => ({ ...inboxRowWithoutMark(row, ranked), machine: this.id })),
      projects: projects.map((project: Json) => ({ ...project, machine: this.id })),
      snoozes: list.snoozes === true,
      marks: Array.isArray(list.marks) ? list.marks.filter((mark: unknown): mark is string => typeof mark === "string") : [],
      pins: Array.isArray(list.pins) ? list.pins.flatMap((row: Json) => (typeof row?.thread_id === "string" ? [row.thread_id] : [])) : [],
      ranking: ranking ?? [],
      tags: Array.isArray(list.tags)
        ? list.tags
            .filter((tag: unknown): tag is InboxInitiative & { look?: unknown } => isInboxInitiativeRecord(tag) && tag.deleted_at === null)
            // A colour this Inbox cannot read is no colour.
            .map(({ look, ...tag }: InboxInitiative & { look?: unknown }) => (isInboxTagLook(look) ? { ...tag, look } : tag))
        : [],
      tag_colours: inboxTagColoursRead(list.tag_colours),
      agents: inboxPeerAgentsGroup(list.agents, this.id),
      session_labels: inboxPeerSessionNames(list.session_labels),
      session_titles: inboxPeerSessionNames(list.session_titles),
      show_archived: list.show_archived === undefined ? null : readShowArchived(list.show_archived),
      rules: readSharedRules(list.rules),
      inbox_set: list.inbox_set && typeof list.inbox_set === "object" ? list.inbox_set : null,
      inboxes_intro: typeof list.inboxes_intro === "string" && !Number.isNaN(Date.parse(list.inboxes_intro)) ? list.inboxes_intro : null,
      reactions: readSharedReactions(list.reactions),
      capability_set: readCapabilitySet(list.capability_set),
      artifact_pins: readFarArtifactPins(list.artifact_pins),
      link_through: readLinkThroughWire(list.link_through),
      clock_ms: peerClockMs(list.now, Date.now()),
    };
    this.clockAheadMs = (Date.parse(String(list.now)) || Date.now()) - Date.now();
    this.indexRows();
    this.draftsDuringRead?.forEach((row) => this.applyDraft(row));
    for (const [id, at] of this.heardNewest) {
      const row = this.said.rows[this.rowIndex.get(id) ?? -1];
      if (!row || row.last_at >= at || row.last_author === "person") this.heardNewest.delete(id);
    }
    this.draw();
    this.options.onChange();
    return true;
  }

  // ── The Board: read once a window asked for it, then on hello and on each card or tag record; one read at a time. ──

  /** A window asked for the merged Board: this machine's is read now (when its list takes `cards`) and kept current. */
  wantCards(): Promise<void> {
    this.cardsWanted = true;
    return this.cardsReading ?? (this.cards ? Promise.resolve() : this.refreshCards());
  }

  refreshCards(): Promise<void> {
    if (this.stopped || !this.cardsWanted || !this.list?.marks.includes("cards")) return Promise.resolve();
    if (this.cardsReading) {
      this.cardsAgain = true;
      return this.cardsReading;
    }
    const run = (async () => {
      do {
        this.cardsAgain = false;
        const session = this.session;
        try {
          const response = await this.options.transport.request("cards", "", { method: "GET", headers: this.auth(), signal: AbortSignal.timeout(this.t.requestMs) });
          // Past the cap decoded, read as a failed read: the Board held stays.
          const text = response.ok ? await readCapped(response, FAR_READ_MAX_BYTES) : null;
          if (this.stopped) return;
          if (text !== null && session === this.session && this.acceptCards(JSON.parse(text) as Json)) this.options.onCards?.();
        } catch {
          // The stream's own failure handling marks the line.
        }
      } while (this.cardsAgain && this.running);
    })();
    this.cardsReading = run.finally(() => {
      this.cardsReading = null;
    });
    return this.cardsReading;
  }

  /** Its Board, picked by name. One older (by cursor) than the one held is dropped, as its list is (rule 5). */
  acceptCards(model: Json): boolean {
    const cursor = typeof model.cursor === "number" ? model.cursor : -1;
    if (this.cards && cursor < this.cards.cursor) return false;
    const threads: PeerCards["threads"] = {};
    if (model.threads && typeof model.threads === "object") {
      for (const [id, row] of Object.entries(model.threads as Json)) {
        if (isInboxId("msg", id)) threads[id] = row && typeof row === "object" ? { ...(row as InboxListRow), machine: this.id } : null;
      }
    }
    this.cards = {
      cursor,
      cards: (Array.isArray(model.cards) ? model.cards : []).filter((card: Json) => isInboxId("crd", card?.id) && isInboxId("prj", card?.project_id)),
      threads,
      initiatives: Array.isArray(model.initiatives) ? model.initiatives.filter((tag: unknown): tag is InboxInitiative => isInboxInitiativeRecord(tag)) : [],
      seen_seq: typeof model.seen_seq === "number" ? model.seen_seq : null,
      seen_in: model.seen_in && typeof model.seen_in === "object" ? Object.fromEntries(Object.entries(model.seen_in as Json).filter(([, seq]) => typeof seq === "number")) : {},
    };
    return true;
  }

  // ── Its archived threads: read only when a window's Archived group asks, never on a timer. ──

  /**
   * Its archived page for one ask (`?limit=…&project=…`, any limit). Online, read now; asleep, slow or failing, the page
   * it last gave for the same ask, else its longest for that project, marked `away`. A door that predates the route
   * (404) shows nothing.
   */
  async archivedPage(search: string): Promise<FarArchived> {
    const far = await this.readArchivedPage(search);
    return this.said && this.list ? withHeldArchived(far, this.said.rows, this.list.rows, new URLSearchParams(search).get("project")) : far;
  }

  private async readArchivedPage(search: string): Promise<FarArchived> {
    const ask = new URLSearchParams(search);
    const project = ask.get("project");
    const longest = () =>
      [...this.archived].filter(([key]) => ["project", "inbox"].every((name) => new URLSearchParams(key).get(name) === ask.get(name))).reduce<FarArchived["page"]>((best, [, page]) => ((page?.threads.length ?? -1) > (best?.threads.length ?? -1) ? page : best), null);
    const held = this.archived.get(search) ?? longest();
    if (this.state !== "online") return { machine: this.id, page: held, away: true };
    try {
      const count = Number(ask.get("limit"));
      let page: FarArchived["page"] = null;
      for (let offset = 0; offset < count; offset += FAR_ARCHIVED_LIMIT_MAX) {
        const limit = Math.min(count - offset, FAR_ARCHIVED_LIMIT_MAX);
        const part = `?${new URLSearchParams({ limit: String(limit), ...(offset ? { offset: String(offset) } : {}), ...(project ? { project } : {}), ...(ask.get("inbox") ? { inbox: ask.get("inbox")! } : {}) })}`;
        const response = await this.request("threads/archived", part, { method: "GET", headers: {}, timeoutMs: FAR_ARCHIVED_WAIT_MS });
        if (response.status === 404) return { machine: this.id, page: null, away: false };
        if (!response.ok) return { machine: this.id, page: held, away: true };
        const text = await readCapped(response, FAR_READ_MAX_BYTES);
        // Past the cap decoded, read as a failed read.
        if (text === null) return { machine: this.id, page: held, away: true };
        const next = farArchivedPage(this.id, JSON.parse(text));
        const had: Set<string> = new Set(page?.threads.map((row) => row.thread_id));
        page = next && page ? { ...next, threads: [...page.threads, ...next.threads.filter((row) => !had.has(row.thread_id))] } : next;
        if (!next || next.threads.length < limit) break;
      }
      this.archived.delete(search);
      this.archived.set(search, page);
      for (const old of this.archived.keys()) if (this.archived.size > FAR_ARCHIVED_KEPT) this.archived.delete(old);
      return { machine: this.id, page, away: false };
    } catch {
      return { machine: this.id, page: held, away: true };
    }
  }

  // ── Requests for the window, and the outbox. ──

  /**
   * One request to the door, for the window (a GET, or a file sent while the
   * machine is online). Throws when the machine cannot be reached; an answer
   * means it is there, so the outbox goes too (rule 15).
   */
  async request(
    route: string,
    search: string,
    init: { method: "GET" | "POST"; headers: Record<string, string>; body?: BodyInit | null; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Response> {
    // The time limit runs until the answer's headers arrive, never over its body: a long download or video keeps streaming.
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), init.timeoutMs ?? this.t.requestMs);
    const signal = init.signal ? AbortSignal.any([init.signal, limit.signal]) : limit.signal;
    let response: Response;
    try {
      response = await this.options.transport.request(route, search, { method: init.method, headers: this.auth(init.headers), body: init.body, signal });
    } catch (error) {
      this.poke();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 401) {
      const code = await refusalCode(response.clone());
      if (code === "device_revoked" || code === "device_token_invalid") this.stream?.abort();
    } else if (this.state !== "online") {
      this.poke();
    } else {
      this.flush();
    }
    return response;
  }

  /** One outbox try: the entry's route and body under its own key (rule 1), a held answer's with its files' ids there. */
  private send = (entry: OutboxEntry): Promise<OutboxAnswer> =>
    sendWithFiles(entry, { post: (body) => (this.options.several?.names(entry) ? this.postNaming(entry, structuredClone(body), this.options.several) : this.post(entry, body)), forgot: () => this.options.outbox.filesForgotten(entry.key) });

  /** A write that names an Inbox leaves once its list was read over this line: refused here if that computer turns out to have one. */
  private async postNaming(entry: OutboxEntry, body: Record<string, unknown>, several: Pick<InboxesLinked, "outgoing">): Promise<OutboxAnswer> {
    if (this.listedSince === null || this.listedSince !== this.upSince) await this.refreshList();
    if (this.listedSince === null || this.listedSince !== this.upSince) throw new OutboxNotSent();
    try {
      several.outgoing(this.list ?? { marks: [] }, this.options.link.name, entry.route, body);
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      return { status: 409, body: { error: error.message, code: error.code } };
    }
    return this.post(entry, body);
  }

  /** A held answer's file to that machine's `uploads` route, its key in the query as that door takes a file (and as a window's upload there sends one). */
  // Streamed: `fetch` pulls the body as the socket takes it (inbox-outbox-file-wire.test.ts), so the lane's idle limit
  // measures the line. Its Content-Length declared, so that door refuses one too large before a byte is read.
  private uploadFile: OutboxFileUpload = (file) =>
    this.options.transport.request("uploads", `?${new URLSearchParams({ name: file.name, idempotency_key: file.key })}`, {
      method: "POST",
      headers: this.auth({ "Content-Type": "application/octet-stream", "Content-Length": String(file.size) }),
      body: file.body,
      signal: file.signal,
    });


  private post = async (entry: OutboxEntry, sendBody: Record<string, unknown>): Promise<OutboxAnswer> => {
    try {
      const response = await this.options.transport.request(entry.route, "", {
        method: "POST",
        // A press in the person's window here: the other machine's door hands that on (inbox-devices.ts).
        headers: this.auth({ "Content-Type": "application/json", ...(entry.window ? { [MACHINE_WINDOW_HEADER]: "1" } : {}), ...(entry.sent_from ? { [INBOX_SENT_FROM_HEADER]: entry.sent_from } : {}) }),
        body: JSON.stringify({ ...sendBody, ...newestAtOf(entry) }),
        signal: AbortSignal.timeout(this.t.sendMs),
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: response.status, body };
    } catch (error) {
      if (neverConnected(error)) throw new OutboxNotSent();
      return null;
    }
  };

  /** Send what waits for this machine (rule 15). A 5xx is tried again after a pause; anything else waits for the next hello. */
  flush(): void {
    if (!this.running || this.state !== "online") return;
    // Files go in their own lane; a file whose try failed waits out its own pause there (a run before it ends passes
    // it by), and the lane runs again when the soonest pause ends.
    void this.files.run().then((result) => {
      if (result === "revoked") return this.stream?.abort();
      const wait = this.files.nextTryIn();
      if (wait === null) return;
      if (this.filesTimer) clearTimeout(this.filesTimer);
      this.filesTimer = setTimeout(() => {
        this.filesTimer = null;
        this.flush();
      }, wait);
    });
    void this.options.outbox.drain(this.id, this.send).then((result) => {
      if (result === "server_error") {
        this.flushDelay = Math.min(Math.max(this.flushDelay * 2, 1000), this.t.backoffMaxMs);
        if (!this.flushTimer) {
          this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            this.flush();
          }, this.flushDelay);
        }
      } else {
        this.flushDelay = 0;
        if (result === "unreachable") this.stream?.abort();
        if (result === "revoked") this.stream?.abort();
      }
    });
  }
}

function parseFrame(frame: string): { event: string; id: string | null; data: string } | null {
  let event = "message";
  let id: string | null = null;
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (data.length === 0) return null;
  return { event, id, data: data.join("\n") };
}
