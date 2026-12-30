/**
 * Plannotator Inbox: the Board's cards (approval "inbox-board", 2026-10-20).
 *
 * A card is one piece of work the person asked for (or an agent took on)
 * that outlasts the reply it was asked in. It is its own record, separate
 * from threads: threads and PRs link to it by explicit id, and nothing about
 * a card ever changes a thread's routing or its place in the person's list.
 *
 * Columns (approval "inbox-board-columns-v2", 2026-11-02): where the work
 * stands, never whose move it is. Backlog (nobody asked for it yet: an idea,
 * a proposal; the Icebox folded in, so an agent never moves out a card the
 * person put here) · Todo (asked or sent, not started) · In progress · In
 * review (handed over on purpose by an agent: "You: …" says what the person
 * owes) · Done (merged, live or finished: not all work is code; `shipped`
 * before the owner's rename, 2026-11-02), and Dropped (the Board calls it
 * Cancelled). A card whose
 * linked thread waits on the person shows that from the thread; it never
 * moves the card.
 *
 * Cards written before v2 (no `cols: 2`) are read through a fixed map, never
 * rewritten (`inboxCardLegacyColumn`), and every old column id is still
 * accepted from a caller (`inboxCardColumnOf`), so an agent whose tool list
 * or help predates v2 keeps working.
 *
 * A card shows how long ago anyone last wrote to it (`heard_at`, "2d ago");
 * no rule decides that a card is stalled (the owner dropped amber,
 * 2026-10-20). An agent's drop reaches the person: it stays unseen
 * (`dropped.seen_at` null) until they look at Dropped. Nothing moves a card
 * by guessing. One rule moves a card by itself (Q3 of the v2 approval): a
 * card in Todo, In progress or In review ships once every PR it links has
 * merged and none is open (`inboxCardAutoShip`); an unknown state does
 * nothing, and a card the person moved out of Done is not moved there again
 * for the same PRs.
 *
 * Browser-safe and dependency-free; re-exported by `inbox-types`.
 */

import type { InboxAuthor } from "./inbox-types";
import { inboxLaunchTokenOk, type InboxLaunchChoice } from "./inbox-launch-choice";

/**
 * Whether the Inbox serves the agents' `card` action (the MCP tool, so the
 * `plannotator_inbox` action and `plannotator card`). THE one line to change
 * to hold the action back until the Board page ships: the server stops
 * registering the tool, the agent guide drops its section, and the stated
 * tool cost (INBOX_TOOL_COST) goes back to the size without it. After
 * flipping it, run `bun run scripts/sync-mod-inbox-tools.ts` (the Claude Code
 * mod's bundled tool list is generated from a real Inbox). The store, the
 * window's card routes and the event stream are unaffected. Off since the
 * owner's answer (2026-10-20): it is switched on with the Board page (step 2).
 */
export const INBOX_CARD_ACTION_ON: boolean = true;

export const INBOX_CARD_PRIORITIES = ["urgent", "high", "medium", "low"] as const;

export type InboxCardPriority = (typeof INBOX_CARD_PRIORITIES)[number];

export const INBOX_CARD_PRIORITY_LABELS: Readonly<Record<InboxCardPriority, string>> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
};

export function isInboxCardPriority(value: unknown): value is InboxCardPriority {
  return typeof value === "string" && (INBOX_CARD_PRIORITIES as readonly string[]).includes(value);
}

export function inboxCardPriorityOf(card: { priority?: unknown }): InboxCardPriority | null {
  return isInboxCardPriority(card.priority) ? card.priority : null;
}

/** Every column a card can be in, in the Board's order. */
export const INBOX_CARD_COLUMNS = ["backlog", "todo", "in_progress", "in_review", "done", "dropped"] as const;

export type InboxCardColumn = (typeof INBOX_CARD_COLUMNS)[number];

/** The columns of work not finished: Backlog, Todo, In progress, In review. Done and Dropped are resolved. */
export const INBOX_CARD_LIVE_COLUMNS: readonly InboxCardColumn[] = ["backlog", "todo", "in_progress", "in_review"];

/** The column where a card waits on the person: it shows "You: …" (`you`). */
export const INBOX_CARD_PERSON_COLUMNS: readonly InboxCardColumn[] = ["in_review"];

/** The columns a card moves to Done from by itself when every PR it links has merged (inboxCardAutoShip). */
export const INBOX_CARD_AUTO_SHIP_COLUMNS: readonly InboxCardColumn[] = ["todo", "in_progress", "in_review"];

/** How the Board names each column. Dropped is "Cancelled" to the person; its id stays, so an older Inbox still reads it. */
export const INBOX_CARD_COLUMN_LABELS: Readonly<Record<InboxCardColumn, string>> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  dropped: "Cancelled",
};

/**
 * The column ids before v2, `shipped` (Done's id until the owner's rename,
 * 2026-11-02; stored v2 lines may hold it) and `cancelled` (the Board's word
 * for Dropped), accepted from a caller and read from disk: an agent whose tool list or help predates v2 (a
 * session keeps its tool list; the Claude Code mod caches it) keeps working.
 * `backlog` is not here: it is a column in both, and from a caller it means
 * the new Backlog.
 */
export const INBOX_CARD_COLUMN_ALIASES: Readonly<Record<string, InboxCardColumn>> = {
  asked: "todo",
  designing: "in_progress",
  building: "in_progress",
  your_look: "in_review",
  your_review: "in_review",
  icebox: "backlog",
  shipped: "done",
  cancelled: "dropped",
};

/** Cards written since v2 carry it; a card without it is read through inboxCardLegacyColumn. */
export const INBOX_CARD_COLS_VERSION = 2;

/** The longest title, in characters. */
export const INBOX_CARD_TITLE_MAX = 120;
/**
 * Over this many characters a title gets a hint in the card call's answer
 * (approval "inbox-board-amendments-2026-10-27": "2–5 words naming the work,
 * never a sentence"; a gentle hint, never refused). 40 holds five long words.
 */
export const INBOX_CARD_TITLE_HINT_AT = 40;

/** The hint for a title that reads like a sentence, or null for one short enough. */
export function inboxCardTitleHint(title: string): string | null {
  if ([...title.trim()].length <= INBOX_CARD_TITLE_HINT_AT) return null;
  return `The title is ${[...title.trim()].length} characters. A title is 2–5 words naming the work ("Pi update fix"), never a sentence; where it stands goes in \`say\`. Shorten it with op say and \`title\`.`;
}

/** The markers around the Board request an agent receives (approval "inbox-compose-board-chip"), each on its own line. */
export const INBOX_BOARD_REQUEST_OPEN = "<plannotator-board-request>";
export const INBOX_BOARD_REQUEST_CLOSE = "</plannotator-board-request>";

/**
 * When an agent puts a card in an initiative (the owner, q-a9c87ac3,
 * 2026-11-04: "only if it's a true initiative that's going to span a lot of
 * work… Not everything requires an initiative… use smart judgment, don't
 * overthink it"). Fixed text: the card tool's `initiative` field, `plannotator
 * card --help`, `plannotator inbox --help`, the Board request, the Board's
 * prompt and the plannotator skill carry it whole, so they cannot drift.
 * Words approved by the owner (q-f1ff983a, msg_01M6MCACRRYAJJ3PNS25BH4AZ7,
 * with "Not all cards need an initiative:" for the draft's opening). Change
 * them here only (the skill, being markdown, pastes the rule;
 * plannotator-skill-reference.test.ts checks it still does).
 */
export const INBOX_CARD_INITIATIVE_RULE =
  "Not all cards need an initiative: put a card in one only when it is part of an extensive effort that spans several cards or PRs, and reuse an initiative that fits (list shows them) instead of making a near-duplicate. Use good judgement; don't overthink it.";

/**
 * Clearing initiatives out. The owner, 2026-11-04: "Only on like a board --help
 * or a hook nudge when agents create initiatives ... Try not to bloat main
 * instruction or main tool description." So it is in `plannotator card --help`
 * and, per call, in the answer to a call that just made an initiative
 * (inboxCardInitiativeMadeNudge), and nowhere the rule goes.
 */
export const INBOX_CARD_INITIATIVE_CLEAR_OUT = "When an initiative's work is done, delete it (`initiative_delete`); its cards stay.";

/** The line an agent's call gets when it just made an initiative; joining one gets none. */
export function inboxCardInitiativeMadeNudge(name: string): string {
  return `Made initiative ${JSON.stringify(name)}. When its work is done, delete it (initiative_delete); its cards stay.`;
}

/** The line an agent's call gets when the person's tag on the thread is what put the card in this initiative. */
export function inboxCardInitiativeTaggedNote(name: string): string {
  return `In ${JSON.stringify(name)}: the person tagged this thread.`;
}

/** What the `initiative` field takes, before the rule. */
export const INBOX_CARD_INITIATIVE_FIELD =
  'The card\'s initiative, by name: an existing one (case and spaces ignored) or a new one; "" takes the card out.';

/**
 * What an agent receives after the words of a message the person sent with
 * compose's Board chip on: the agent makes the card or cards itself, for
 * what was asked (owner, 2026-10-27: "create board card(s) depending on the
 * user ask"), linked to the thread, and keeps them current. Any session may
 * read it again (read_thread after compaction, a session the thread moved
 * to), so it makes cards only while none links the thread (review of #2249).
 * "Your Inbox card tool" fits every host: plannotator_inbox's card action, or
 * Codex's `card`; the CLI covers a session without either.
 */
export function inboxBoardRequestBlock(threadId: string): string {
  return [
    INBOX_BOARD_REQUEST_OPEN,
    `The person turned on Board tracking for this thread (thread_id ${threadId}). If no Board card links it yet (card op list, asked_by anyone, shows them), create card(s) for the work they asked for and link each to it; if one does, keep that one current instead of making another. ${INBOX_CARD_INITIATIVE_RULE} How: your Inbox card tool, or \`plannotator card --help\`.`,
    INBOX_BOARD_REQUEST_CLOSE,
  ].join("\n");
}

/** The longest one-line `say` or `you`, in characters. */
export const INBOX_CARD_LINE_MAX = 280;
/** The longest drop reason, in characters: any length (500 through core 0.25.27, for no stated reason). */
export const INBOX_CARD_REASON_MAX = Number.POSITIVE_INFINITY;
/** The most threads, and the most PRs, one card links. */
export const INBOX_CARD_LINKS_MAX = 50;
/** The longest create `idempotency_key`, in characters (trimmed). */
export const INBOX_CARD_KEY_MAX = 128;

export function isInboxCardColumn(value: unknown): value is InboxCardColumn {
  return typeof value === "string" && (INBOX_CARD_COLUMNS as readonly string[]).includes(value);
}

/**
 * The column a value from a caller names, or null: a v2 id, or an old id
 * (INBOX_CARD_COLUMN_ALIASES). Case and spaces are forgiven ("In progress").
 */
export function inboxCardColumnOf(value: unknown): InboxCardColumn | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (isInboxCardColumn(id)) return id;
  if (id === "to_do") return "todo";
  return INBOX_CARD_COLUMN_ALIASES[id] ?? null;
}

/**
 * Where a card written before v2 stands now (the migration table of the v2
 * approval). Only Backlog needs the card: before v2 it held both work an
 * agent was asked to do and the person's own ideas, so a card with an agent
 * or a send reads as Todo, and one nobody was asked about stays in Backlog.
 */
export function inboxCardLegacyColumn(value: string, card: { agent?: unknown; sent?: unknown }): InboxCardColumn | null {
  if (value === "backlog") return card.agent || card.sent ? "todo" : "backlog";
  return inboxCardColumnOf(value);
}

/**
 * A stored card's columns as v2 reads them. A line with `cols: 2` is v2 (an
 * unknown id in it, as an older Inbox might write, still goes through the
 * aliases); any other line goes through inboxCardLegacyColumn. A pre-v2 card
 * in the Icebox, or a person's idea in Backlog, was put there by the person,
 * so its `moved_by` (absent before v2) is the person: the Backlog guard keeps
 * agents off it. Otherwise `moved_by` falls back to whoever wrote last.
 */
export function readInboxCardColumns<T extends { column: string; aside_from: string | null; cols?: number; moved_by?: InboxAuthor | null; agent?: unknown; sent?: unknown; created_by?: InboxAuthor; heard_by?: InboxAuthor }>(card: T): T {
  const v2 = card.cols === INBOX_CARD_COLS_VERSION;
  const read = (value: string) => (v2 ? (inboxCardColumnOf(value) ?? value) : (inboxCardLegacyColumn(value, card) ?? value));
  const column = read(card.column);
  const asideFrom = card.aside_from === null || card.aside_from === undefined ? null : read(card.aside_from);
  let movedBy = card.moved_by ?? null;
  if (!movedBy) {
    const parked = !v2 && (card.column === "icebox" || column === "backlog");
    movedBy = parked ? { kind: "person" } : (card.heard_by ?? card.created_by ?? null);
  }
  // `cols` lives on disk only (appendCard writes it on every line): a card in memory or on the wire never carries it.
  const { cols: _cols, ...rest } = card;
  return { ...rest, column, aside_from: asideFrom, moved_by: movedBy } as T;
}

export function isInboxCardLiveColumn(column: InboxCardColumn): boolean {
  return INBOX_CARD_LIVE_COLUMNS.includes(column);
}

export function isInboxCardPersonColumn(column: InboxCardColumn): boolean {
  return INBOX_CARD_PERSON_COLUMNS.includes(column);
}

/** A PR (or merge request) a card links: `ref` as people write it, `url` to open it. */
export interface InboxCardPr {
  /** `owner/repo#123` (GitHub, Bitbucket), `group/project!12` (GitLab). */
  ref: string;
  url: string;
}

/** Why a card was dropped, and who dropped it. */
export interface InboxCardDrop {
  at: string;
  by: InboxAuthor;
  /** Required from an agent, optional from the person. */
  reason: string | null;
  /**
   * When the person saw this drop: null while an agent's drop waits for them
   * (the Board says "N dropped by an agent", with the reasons, until they
   * look at Dropped: `POST /api/inbox/cards/dropped/seen`). A drop the person
   * made is seen when made.
   */
  seen_at: string | null;
}

/**
 * One card, as the store keeps it (`cards.jsonl`, one full snapshot per
 * line; the last line per id is current). Fields are only ever added.
 */
export interface InboxCard {
  /** `crd_` + ULID. */
  id: string;
  project_id: string;
  title: string;
  column: InboxCardColumn;
  /**
   * What the person owes, shown as "You: …" while the card is in Your look or
   * Your review. Cleared when the card leaves those columns, so a stale ask
   * never follows it back.
   */
  you: string | null;
  /** The agent's last word, shown in the agents' columns. */
  said: string | null;
  /** Thread root ids, in the order they were linked. */
  threads: string[];
  prs: InboxCardPr[];
  /**
   * The agent session the card belongs to (the one that made it): where "Ask
   * where this is" goes. Null for a card the person made. Named `agent`, not
   * `owner`: the Board's owner is the person.
   */
  agent: InboxAuthor | null;
  created_at: string;
  created_by: InboxAuthor;
  /** When the card last changed column. */
  moved_at: string;
  /**
   * Who last changed its column (v2; read as the person for a pre-v2 card in
   * the Icebox or a person's Backlog idea). An agent moves a card out of
   * Backlog only when an agent put it there: the person's parked cards stay.
   */
  moved_by: InboxAuthor | null;
  /** The last write by anyone (create, move, say, link, ship, drop): the card shows its age ("2d ago"). */
  heard_at: string;
  heard_by: InboxAuthor;
  /** Set while the card is in Dropped. */
  dropped: InboxCardDrop | null;
  /** The column a card left for Dropped: where restoring puts it back. */
  aside_from: InboxCardColumn | null;
  /** An agent's create is idempotent on it, per project. */
  idempotency_key: string | null;
  /**
   * The person's notes (step 2): free text, line breaks kept, any length.
   * When the card is sent to an agent the
   * notes are the message. Null on a card written before notes existed.
   */
  notes: string | null;
  /**
   * The person sent the card to an agent (step 2): the session it went to,
   * as a new thread the card links. The card is that agent's from then on
   * (`agent`). The Board shows "Sent to <agent>" while the card has not moved
   * since. Null otherwise, and on a card written before step 2.
   */
  sent: InboxCardSent | null;
  /**
   * Everything the card links outside the Inbox: PRs, issues (step 2). Kept
   * beside `prs` (still written, the PRs only, for an older Inbox); read
   * through inboxCardRefsOf.
   */
  refs: InboxCardRef[];
  /**
   * The column scheme the line was written in: INBOX_CARD_COLS_VERSION on
   * every line since v2. On disk only: absent on older lines, which
   * readInboxCard maps, and dropped from the card it answers.
   */
  cols?: number;
  /**
   * The last time the Inbox moved the card to Done by itself (every PR it
   * links through `pr` merged, none open): when, and those PR URLs. For the
   * history line only; `done_prs` is what stops a second automatic move.
   * Null (or absent) when it never happened.
   */
  auto_shipped?: InboxCardAutoShip | null;
  /**
   * The PRs (`inboxCardDonePrs`: every PR link, its own or context) the card
   * linked when it moved into Done, with those of earlier moves, by anyone: by hand, by an agent's ship, by the Inbox. Kept when it
   * is moved back, so those PRs never move it to Done again; only a PR merged
   * since that is not among them does. Absent on a card that never was in
   * Done (a line from before this field reads it from the card's own earlier
   * lines, InboxStore's load).
   */
  done_prs?: string[] | null;
  /**
   * The Board initiative the card is in (approval "board-initiatives"): an
   * `ini_` id, or null for none. Absent on a line written before initiatives
   * (readInboxCard reads it as null). The person sets it by id; an agent by
   * name or id (the card tool's `initiative`). The last one to set it wins. A
   * deleted initiative reads as none on the wire.
   */
  initiative?: string | null;
  priority?: InboxCardPriority | null;
  priority_at?: string | null;
  /** The card is on its way to an agent (InboxCardRoute), until the send that gives it clears it. Only the person's window reads or sets it. */
  route?: InboxCardRoute | null;
  /** It was given to an agent that never got it, so it is back. Stands until the next give or move, a write of the agent that has it, or not at all when that agent asked the person something since that give. */
  unsent?: InboxCardUnsent | null;
  /** The message that gave it, still in its thread and still owed to that agent though the card went back: the card is that agent's again once it takes it. */
  owed?: { thread_id: string; message_id: string } | null;
  /** The card came from another linked computer when it was sent to an agent there (InboxCardMovedFrom). */
  moved_from?: InboxCardMovedFrom | null;
  /** The card went to another linked computer: it is on no Board here, and a write to it is refused with where it is now. */
  moved_to?: InboxCardMovedTo | null;
}

/** A new session made for the card: the agent, where it starts, and its model as New message's menu picked it. */
export interface InboxCardRouteLaunch extends InboxLaunchChoice {
  agent: string;
  name: string;
  project: { id: string; name: string; root: string };
}

/** Who a card is given to: a running session, or a new one. */
export type InboxCardRouteTo = { session: string; host: string; name: string | null } | { launch: InboxCardRouteLaunch };

/** The last agent that really had a card, not one whose give was taken back or never got there. */
export interface InboxCardEarlier {
  name: string;
  session: string | null;
  /** Its own thread for the card. Absent when it has none. */
  thread?: string;
  /** The `ibx_` id of the computer that holds that thread. Absent: the card's own. */
  machine?: string;
}

export function readInboxCardEarlier(value: unknown): InboxCardEarlier | null {
  const had = value as Record<string, unknown> | null | undefined;
  if (!had || !routeText(had.name, 512)) return null;
  const thread = routeText(had.thread, 64) && MESSAGE_ID.test(had.thread) ? had.thread : null;
  return {
    name: had.name,
    session: routeText(had.session, 512) ? had.session : null,
    ...(thread ? { thread } : {}),
    ...(MACHINE_ID.test(String(had.machine)) ? { machine: had.machine as string } : {}),
  };
}

/**
 * Who the person is giving the card to, written before anything is sent. `key` makes the send's idempotency key, so a
 * second press, another window or a retry after a lost answer sends one message; `card` is the id the card gets when the
 * agent is on another computer, so a retry finds the same card there.
 */
export interface InboxCardRoute {
  key: string;
  at: string;
  /** The `ibx_` id of the agent's computer. Absent: the card's own. */
  machine?: string;
  machine_name?: string;
  card?: string;
  to: InboxCardRouteTo;
  /** Who had the card before this give; the agent it goes to when that is the same one. */
  earlier?: InboxCardEarlier;
}

/** On the message that gives a card: which card, by which route (InboxCardRoute.key), and its session's own name. */
export interface InboxCardGive {
  id: string;
  key: string;
  session_name?: string;
}

export function readInboxCardGive(value: unknown): InboxCardGive | null {
  const give = value as Record<string, unknown> | null | undefined;
  if (!give || !CARD_ID.test(String(give.id)) || !routeText(give.key, 64)) return null;
  return { id: give.id as string, key: give.key, ...(routeText(give.session_name, 200) ? { session_name: give.session_name } : {}) };
}

/** `why`: the start's own error; null when the agent's session ended before it took the card. */
export interface InboxCardUnsent {
  at: string;
  to: InboxCardRouteTo;
  thread_id: string;
  why: string | null;
}

export interface InboxCardMovedFrom {
  machine: string;
  machine_name: string;
  card: string;
  /** Its ids before that one, oldest first, when it moved more than once. */
  before: string[];
  at: string;
  /** The threads it linked, each on the computer that holds it. */
  threads: { id: string; machine: string }[];
  earlier?: InboxCardEarlier;
  /** What happened to it before, newest first: on the card's first line on disk only, never in memory or on the wire. */
  history?: InboxCardHistoryEntry[];
}

export interface InboxCardMovedTo {
  machine: string;
  machine_name: string;
  card: string;
  at: string;
}

const ROUTE_TEXT_MAX = 4096;
const routeText = (value: unknown, max = ROUTE_TEXT_MAX): value is string => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

/** A route's `to` as given by a window, or null when it is not one. */
export function readInboxCardRouteTo(value: unknown): InboxCardRouteTo | null {
  if (!value || typeof value !== "object") return null;
  const to = value as Record<string, unknown>;
  if (to.launch === undefined) {
    return routeText(to.session, 512) && routeText(to.host, 128) ? { session: to.session, host: to.host, name: routeText(to.name, 512) ? to.name : null } : null;
  }
  const launch = to.launch as Record<string, unknown> | null;
  const project = launch?.project as Record<string, unknown> | undefined;
  if (!launch || !project || !routeText(launch.agent, 64) || !routeText(launch.name, 128) || !routeText(project.id) || !routeText(project.name, 512) || !routeText(project.root)) return null;
  for (const field of ["model", "effort", "primary_agent"] as const) if (launch[field] !== undefined && !inboxLaunchTokenOk(launch[field])) return null;
  return {
    launch: {
      agent: launch.agent,
      name: launch.name,
      project: { id: project.id, name: project.name, root: project.root },
      ...(launch.model ? { model: launch.model as string } : {}),
      ...(launch.effort ? { effort: launch.effort as string } : {}),
      ...(launch.primary_agent ? { primary_agent: launch.primary_agent as string } : {}),
    },
  };
}

/** Whether the person can give the card to an agent: any work not finished. */
export function isInboxCardGivable(card: Pick<InboxCard, "column">): boolean {
  return isInboxCardLiveColumn(card.column);
}

/** A card's author as another computer's Inbox names it, or null. */
export function readInboxCardAuthor(value: unknown): InboxAuthor | null {
  const by = value as Record<string, unknown> | null | undefined;
  if (by?.kind === "person") return { kind: "person" };
  if (by?.kind !== "agent") return null;
  const text = (field: unknown) => (routeText(field, 512) ? field : null);
  return { kind: "agent", host: text(by.host), session: text(by.session), name: text(by.name) };
}

const CARD_ID = /^crd_[0-9A-HJKMNP-TV-Z]{26}$/;
const MACHINE_ID = /^ibx_[0-9A-HJKMNP-TV-Z]{26}$/;
const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;

export function readInboxCardMovedFrom(value: unknown): Omit<InboxCardMovedFrom, "at"> | null {
  const from = value as Record<string, unknown> | null | undefined;
  if (!from || !CARD_ID.test(String(from.card)) || !MACHINE_ID.test(String(from.machine)) || !routeText(from.machine_name, 200)) return null;
  const list = (field: unknown) => (Array.isArray(field) ? field : []);
  const threads = (list(from.threads) as { id?: unknown; machine?: unknown }[]).filter((t) => routeText(t?.id, 64) && MACHINE_ID.test(String(t.machine)));
  const history = (list(from.history) as InboxCardHistoryEntry[]).filter((entry) => typeof entry?.at === "string" && typeof entry.kind === "string" && readInboxCardAuthor(entry.by) !== null);
  const earlier = readInboxCardEarlier(from.earlier);
  return {
    machine: from.machine as string,
    machine_name: from.machine_name,
    card: from.card as string,
    before: list(from.before).filter((id): id is string => CARD_ID.test(String(id))),
    threads: threads.map(({ id, machine }) => ({ id: id as string, machine: machine as string })),
    ...(earlier ? { earlier } : {}),
    ...(history.length > 0 ? { history } : {}),
  };
}

/**
 * What a card carries to another computer, as one string: read before the card is made there and compared when it leaves
 * here, so a title or note changed in between (another window) is never lost. The same on both computers for one card.
 */
export function inboxCardCarried(card: InboxCard): string {
  const refs = inboxCardRefsOf(card).map((ref) => ref.url);
  return JSON.stringify([card.title, card.notes ?? null, refs, card.column, card.priority ?? null, card.initiative ?? null, card.threads]);
}

/** Whether two routes send the card to the same place: the same agent on the same computer, or the same new session. */
export function sameInboxCardRoute(a: Pick<InboxCardRoute, "machine" | "to">, b: Pick<InboxCardRoute, "machine" | "to">): boolean {
  if ((a.machine ?? null) !== (b.machine ?? null)) return false;
  if ("session" in a.to && "session" in b.to) return a.to.session === b.to.session && a.to.host === b.to.host;
  return JSON.stringify(a.to) === JSON.stringify(b.to);
}

/** Every id a card had on another computer, so an old link or window finds it, and a Board never shows both. */
export function inboxCardOldIds(card: Pick<InboxCard, "moved_from">): string[] {
  return card.moved_from ? [card.moved_from.card, ...card.moved_from.before] : [];
}

/**
 * The cards a Board leaves out while one goes to another computer: it is on both until the first lets it go. The copy
 * shows, unless the first is not on its way to it any more: then that one has its own agent, or can get one, and the
 * copy goes. Never one an agent was given.
 */
export function inboxCardsTwice(cards: readonly InboxCard[], cardOf: (id: string) => InboxCard | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const copy of cards) {
    const first = copy.moved_from ? cardOf(copy.moved_from.card) : null;
    if (first && !first.moved_to && first.route?.card !== copy.id) {
      if (!copy.sent) out.add(copy.id);
      else if (!first.sent) out.add(first.id);
    } else for (const id of inboxCardOldIds(copy)) out.add(id);
  }
  return out;
}

/** An automatic ship: when, and the URLs of the PRs that had all merged. */
export interface InboxCardAutoShip {
  at: string;
  prs: string[];
}

/**
 * Whether a card moves to Done by itself now, given the states of its links
 * (by URL): the URLs of its own PRs (inboxCardShipPrs) when it is in Todo,
 * In progress or In review, links at least one, every one of them is merged
 * (none open, draft, closed or unknown), and one of them is new since the
 * card was last in Done (`done_prs`: moved back by the person, or reported
 * broken again, it stays). Null otherwise: anything unknown does nothing.
 */
export function inboxCardAutoShip(
  card: Pick<InboxCard, "column" | "prs"> & { refs?: readonly InboxCardRef[] | null; done_prs?: readonly string[] | null },
  stateOf: (url: string) => InboxCardMarkState | undefined,
): string[] | null {
  if (!INBOX_CARD_AUTO_SHIP_COLUMNS.includes(card.column)) return null;
  const prs = inboxCardShipPrs(card);
  if (prs.length === 0) return null;
  if (!prs.every((url) => stateOf(url) === "merged")) return null;
  const before = new Set(card.done_prs ?? []);
  if (prs.every((url) => before.has(url))) return null;
  return prs;
}

/**
 * Something outside the Inbox a card links (owner's answer, 2026-10-26: a
 * general reference model, not PR-only): a pull or merge request, an issue,
 * and later anything a new source adapter reads (a Linear issue, a Vercel
 * deployment). `kind` and `source` are open strings so an older window shows
 * a source it does not know as a plain link. `ref` is how people write it
 * (`owner/repo#123`, `group/project!12`); `url` opens it. The source adapters
 * live in `@plannotator/shared/inbox/card-refs` (parse) and the server's
 * `inbox-card-refs.ts` (resolve, read only).
 */
export interface InboxCardRef {
  kind: "pr" | "issue" | (string & {});
  source: "github" | "gitlab" | "bitbucket" | (string & {});
  ref: string;
  url: string;
  /**
   * How it was linked: `pr` (the card action's `pr`: the card's own PR) or
   * `ref` (context: an issue, or a PR to look at). Only a `pr` link moves a
   * card to Done by itself (inboxCardShipPrs). Absent on a link written
   * before it: context, never counted (a step-1 card's `prs` read as `pr`).
   */
  via?: "pr" | "ref";
  /**
   * `person` when the person linked it (from the window), even after an
   * agent did. Absent: an agent linked it, or it was written before this
   * field and is treated as an agent's. Only a person's web link has its
   * favicon fetched (the server's `/api/inbox/cards/:id/favicon`).
   */
  by?: "person";
}

/**
 * A card's references: `refs` when the card has them (written since step 2),
 * else its PRs as references (a card from step 1 has only `prs`, each linked
 * as its own PR).
 */
export function inboxCardRefsOf(card: { refs?: readonly InboxCardRef[] | null; prs: readonly InboxCardPr[] }): InboxCardRef[] {
  if (card.refs && card.refs.length > 0) return [...card.refs];
  return card.prs.map((pr) => ({ kind: "pr", source: prSourceOf(pr.url), ref: pr.ref, url: pr.url, via: "pr" }));
}

/**
 * The card's own PRs, the ones that move it to Done by itself (coordinator's
 * call on review of #2522): linked through `pr`, never a PR linked through
 * `ref` as context. Their URLs, sorted, each once.
 */
export function inboxCardShipPrs(card: { refs?: readonly InboxCardRef[] | null; prs: readonly InboxCardPr[] }): string[] {
  return [...new Set(inboxCardRefsOf(card).filter((ref) => ref.kind === "pr" && ref.via === "pr").map((ref) => ref.url))].sort();
}

/**
 * What a move into Done records as `done_prs` (review of #2522, D1): every PR
 * the card links, through `pr` or `ref`, marked or not (a link a released
 * Inbox wrote has no `via`), with the PRs it held before. A larger set only
 * ever stops an automatic move, so a PR re-given later as the card's own
 * never undoes the person's move out of Done. Sorted, each once.
 */
export function inboxCardDonePrs(card: { refs?: readonly InboxCardRef[] | null; prs: readonly InboxCardPr[] }, before?: readonly string[] | null): string[] {
  const urls = inboxCardRefsOf(card).filter((ref) => ref.kind === "pr").map((ref) => ref.url);
  return [...new Set([...(before ?? []), ...urls])].sort();
}

function prSourceOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host === "bitbucket.org") return "bitbucket";
    return /\/-\/merge_requests\//.test(url) ? "gitlab" : "github";
  } catch {
    return "github";
  }
}

/**
 * Sources a card only links, with no state to read and nothing fetched (user
 * feedback #9: a Jira issue; #10: a YouTrack issue and any other web link,
 * `web`). The opened card draws them with their source's mark or a plain link
 * icon, and a lane card never marks them, so they never hide a forge link's
 * state. Two of them are the same link only by URL.
 */
export const INBOX_CARD_LINK_ONLY_SOURCES: readonly string[] = ["jira", "youtrack", "web"];

/** Whether `ref` is a link only (INBOX_CARD_LINK_ONLY_SOURCES). */
export function inboxCardRefIsLinkOnly(ref: Pick<InboxCardRef, "source">): boolean {
  return INBOX_CARD_LINK_ONLY_SOURCES.includes(ref.source);
}

/** How long a web link's label may run before it is cut in the middle. */
export const INBOX_CARD_LINK_LABEL_MAX = 44;

/**
 * A web link's short, readable label (user feedback #10): its host without
 * `www.`, then its path without the trailing slash, percent-escapes decoded
 * when that yields printable text; no query, no fragment (the full URL is the
 * tooltip). An IDN host stays in its `xn--` form, as the browser's own
 * lookalike rule would show a mixed-script name. Longer than `max`, it is cut
 * in the middle (`notion.so/acme/Road…3c4d`), never inside a character.
 */
export function inboxCardLinkLabel(url: string, max: number = INBOX_CARD_LINK_LABEL_MAX): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return cutMiddle(url, max);
  }
  let path = parsed.pathname.replace(/\/+$/, "");
  try {
    const decoded = decodeURIComponent(path);
    // A decoded control, bidi or zero-width character could disguise the label: keep the escapes then.
    if (!/\p{C}/u.test(decoded)) path = decoded;
  } catch {
    // A stray `%` that is no escape: the path as written.
  }
  return cutMiddle(parsed.host.replace(/^www\./i, "") + path, max);
}

function cutMiddle(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const tail = Math.floor((max - 1) / 2);
  const head = max - 1 - tail;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/**
 * The one link a lane card marks (approval "inbox-board", card variant C, and
 * the owner's 2026-10-26 "a symbol ... to indicate merged vs unmerged"): the
 * card's latest pull request, else its latest issue; null when it links
 * neither. A link-only source (Jira) is never marked. The server resolves
 * only this link per card, so the Board asks for one state a card, never all
 * of its links.
 */
export function inboxCardMarkRef(card: { refs?: readonly InboxCardRef[] | null; prs: readonly InboxCardPr[] }): InboxCardRef | null {
  const refs = inboxCardRefsOf(card).filter((ref) => !inboxCardRefIsLinkOnly(ref));
  for (let i = refs.length - 1; i >= 0; i--) if (refs[i]!.kind === "pr") return refs[i]!;
  for (let i = refs.length - 1; i >= 0; i--) if (refs[i]!.kind === "issue") return refs[i]!;
  return null;
}

/**
 * What a lane card's mark says: the link's state in the forge's own words
 * (`completed` and `not_planned` are a closed issue's two kinds), or
 * `unknown` (not read yet, a source with no reader, a host this computer is
 * not signed in to, or a failure): a quiet neutral mark. Display only: a
 * link's state never moves a card.
 */
export type InboxCardMarkState = "open" | "draft" | "merged" | "closed" | "completed" | "not_planned" | "unknown";

export interface InboxCardMark {
  kind: "pr" | "issue";
  /** As people write it (`acme/widgets#12`). */
  ref: string;
  url: string;
  state: InboxCardMarkState;
  /** The forge's title, when read. */
  title: string | null;
}

/** The most cards one marks request names (the Board asks for the cards on screen). */
export const INBOX_CARD_MARKS_MAX = 200;

/** A card the person sent to an agent: when, to whom, and the thread it started. */
export interface InboxCardSent {
  /** The session's own name when it was sent (absent: a new session, or an older Inbox wrote it). */
  session_name?: string;
  at: string;
  to: InboxAuthor;
  thread_id: string;
  /** The message that gave it, whatever session that message goes to since (absent: an older Inbox wrote it). */
  message_id?: string;
  /** The agent the card was last given to has written on it since then (absent: an older Inbox wrote it). */
  spoken?: boolean;
  /** The route it was sent by. */
  key?: string;
  /** The new session it started, for Try again when that did not start. */
  launch?: InboxCardRouteLaunch;
  /** The card before it was given: what a take-back puts back. */
  before?: Pick<InboxCard, "column" | "moved_at" | "moved_by" | "agent" | "said" | "you"> & { /** The give before this one, when its agent had it. */ sent?: Omit<InboxCardSent, "before"> };
}

/** The longest card notes, in characters: any length (4,000 through core 0.25.27, for no stated reason). Kept so an importer still builds. */
export const INBOX_CARD_NOTES_MAX = Number.POSITIVE_INFINITY;

/**
 * A stored card with the fields added since step 1 filled in (`notes`, `sent`,
 * `refs`, `initiative`: a missing one is null) and its columns read as v2
 * (readInboxCardColumns).
 */
export function readInboxCard(card: InboxCard): InboxCard {
  const read = readInboxCardColumns(card);
  if (read.notes !== undefined && read.sent !== undefined && read.refs !== undefined && read.initiative !== undefined) return read;
  return { ...read, notes: read.notes ?? null, sent: read.sent ?? null, refs: inboxCardRefsOf(read), initiative: read.initiative ?? null };
}

/**
 * Notes as the store keeps them: line breaks kept (CRLF made LF), trimmed,
 * empty is none. Refused when not a string, holding a control or bidi
 * character other than a line break or tab.
 */
export function normalizeInboxCardNotes(value: unknown): { notes: string | null } | { error: string } {
  if (value === null || value === undefined) return { notes: null };
  if (typeof value !== "string") return { error: "notes: a string." };
  const text = value.replace(/\r\n?/g, "\n");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/.test(text)) return { error: "notes: no control or bidi characters." };
  const trimmed = text.trim();
  if (!trimmed) return { notes: null };
  return { notes: trimmed };
}

/** Whose card it is while it is worked on: given to it, or an agent's own once that agent moved or spoke for it. */
export function inboxCardHolder(card: InboxCard): Extract<InboxAuthor, { kind: "agent" }> | null {
  if ((!card.sent && card.column !== "in_progress" && card.column !== "in_review" && card.column !== "done") || card.agent?.kind !== "agent") return null;
  return card.sent || card.said || card.you || card.moved_by?.kind === "agent" ? card.agent : null;
}

/** Whether a card stands where giving it put it: In progress (Todo in an older Inbox), and not moved since. */
export function isInboxCardSentWaiting(card: Pick<InboxCard, "sent" | "column" | "moved_at">): boolean {
  return card.sent !== null && card.sent !== undefined && (card.column === "in_progress" || card.column === "todo") && card.moved_at <= card.sent.at;
}

/** One line of a card's history, newest first on the wire. */
export type InboxCardHistoryEntry =
  | { at: string; by: InboxAuthor; kind: "created"; column: InboxCardColumn; thread_id: string | null }
  | { at: string; by: InboxAuthor; kind: "moved"; column: InboxCardColumn; you: string | null }
  | { at: string; by: InboxAuthor; kind: "dropped"; reason: string | null }
  | { at: string; by: InboxAuthor; kind: "restored"; column: InboxCardColumn }
  | { at: string; by: InboxAuthor; kind: "auto_shipped"; prs: string[] }
  | { at: string; by: InboxAuthor; kind: "said"; text: string }
  | { at: string; by: InboxAuthor; kind: "you"; text: string }
  | { at: string; by: InboxAuthor; kind: "linked_thread"; thread_id: string }
  | { at: string; by: InboxAuthor; kind: "linked_ref"; ref: string; ref_kind: string }
  /** A link the person removed from the card. */
  | { at: string; by: InboxAuthor; kind: "unlinked_ref"; ref: string; ref_kind: string }
  | { at: string; by: InboxAuthor; kind: "renamed"; title: string }
  | { at: string; by: InboxAuthor; kind: "notes" }
  /** It came here from another linked computer (its name then). */
  | { at: string; by: InboxAuthor; kind: "moved_here"; machine_name: string }
  /** Put in an initiative (its `ini_` id; the window names it), or taken out of one (null). */
  | { at: string; by: InboxAuthor; kind: "initiative"; initiative: string | null }
  | { at: string; by: InboxAuthor; kind: "priority"; priority: InboxCardPriority | null }
  | { at: string; by: InboxAuthor; kind: "taken_back"; from: InboxAuthor }
  | { at: string; by: InboxAuthor; kind: "unsent"; to: InboxAuthor; why: string | null }
  | { at: string; by: InboxAuthor; kind: "sent"; to: InboxAuthor; thread_id: string; /** Sent into a thread the card already linked, not a new one. */ existing_thread: boolean; /** The session's own name then. */ session_name?: string };

/**
 * A card's history from its snapshots, oldest first in (one per store line),
 * newest first out: what each write changed. A line that changed nothing the
 * person reads (the person seeing an agent's drop) adds nothing.
 */
export function inboxCardHistory(snapshots: readonly InboxCard[]): InboxCardHistoryEntry[] {
  const out: InboxCardHistoryEntry[] = [];
  let before: InboxCard | null = null;
  for (const raw of snapshots) {
    const card = readInboxCard(raw);
    const at = card.heard_at;
    const by = card.heard_by;
    if (before === null) {
      if (card.moved_from) {
        out.push(...[...(card.moved_from.history ?? [])].reverse(), { at: card.moved_from.at, by, kind: "moved_here", machine_name: card.moved_from.machine_name });
        before = card;
        continue;
      }
      out.push({ at: card.created_at, by: card.created_by, kind: "created", column: card.column, thread_id: card.threads[0] ?? null });
      if (card.sent) out.push({ at: card.sent.at, by, kind: "sent", to: card.sent.to, thread_id: card.sent.thread_id, existing_thread: false, ...(card.sent.session_name ? { session_name: card.sent.session_name } : {}) });
      before = card;
      continue;
    }
    // Taken back, or never got there: the card stands as it did before, which is no move and no new word.
    if (before.sent && (!card.sent || card.sent.at < before.sent.at)) {
      out.push(card.unsent ? { at, by, kind: "unsent", to: before.sent.to, why: card.unsent.why } : { at, by, kind: "taken_back", from: before.sent.to });
      before = card;
      continue;
    }
    // A line that changed nothing shown (the person seeing a drop) adds nothing: every entry
    // below is a difference. Two writes in one millisecond are still two entries.
    const given = !!card.sent && (!before.sent || before.sent.at !== card.sent.at);
    if (card.sent && given) {
      out.push({ at, by, kind: "sent", to: card.sent.to, thread_id: card.sent.thread_id, existing_thread: before.threads.includes(card.sent.thread_id), ...(card.sent.session_name ? { session_name: card.sent.session_name } : {}) });
    } else {
      for (const thread of card.threads) if (!before.threads.includes(thread)) out.push({ at, by, kind: "linked_thread", thread_id: thread });
    }
    const known = inboxCardRefsOf(before);
    const now = inboxCardRefsOf(card);
    for (const ref of now) if (!known.some((k) => k.url === ref.url)) out.push({ at, by, kind: "linked_ref", ref: ref.ref, ref_kind: ref.kind });
    for (const ref of known) if (!now.some((k) => k.url === ref.url)) out.push({ at, by, kind: "unlinked_ref", ref: ref.ref, ref_kind: ref.kind });
    if (card.title !== before.title) out.push({ at, by, kind: "renamed", title: card.title });
    if ((card.notes ?? null) !== (before.notes ?? null)) out.push({ at, by, kind: "notes" });
    if ((card.initiative ?? null) !== (before.initiative ?? null)) out.push({ at, by, kind: "initiative", initiative: card.initiative ?? null });
    if ((card.priority ?? null) !== (before.priority ?? null)) out.push({ at: card.priority_at ?? at, by: card.priority_at ? { kind: "person" } : by, kind: "priority", priority: card.priority ?? null });
    if (card.column !== before.column && !given) {
      if (card.column === "dropped") out.push({ at, by, kind: "dropped", reason: card.dropped?.reason ?? null });
      else if (card.column === "done" && card.auto_shipped && card.auto_shipped.at !== before.auto_shipped?.at) {
        out.push({ at, by, kind: "auto_shipped", prs: [...card.auto_shipped.prs] });
      } else if (before.column === "dropped") {
        if (card.column === (before.aside_from ?? "backlog") && by.kind === "person") out.push({ at, by, kind: "restored", column: card.column });
        else out.push({ at, by, kind: "moved", column: card.column, you: card.you });
      } else out.push({ at, by, kind: "moved", column: card.column, you: card.you });
    } else if (card.you !== before.you && card.you) out.push({ at, by, kind: "you", text: card.you });
    if (card.said !== before.said && card.said) out.push({ at, by, kind: "said", text: card.said });
    before = card;
  }
  return out.reverse();
}

/**
 * A card as every reader gets it: the record, its `threads` only those that
 * still exist, and `heard_seq` (additive): the store seq of the line that
 * last wrote to it (a line that only marks a drop seen is not a write), so
 * the Board tells news by seq, never by clock. `machine` (the merged Board
 * only): a linked machine's card, the `ibx_` id of that machine; absent on this Inbox's own.
 */
export type InboxCardWire = InboxCard & {
  /** The Inbox it is in (`box_…`) and its last move between Inboxes, once there are several. Additive. */
  inbox?: string;
  moved?: string;
  heard_seq?: number;
  machine?: string;
  /** On a card given to an agent: whether that agent has it, or may (the store's `cardPickedUp`, Take back's rule too). Absent from an older Inbox. */
  picked_up?: boolean;
};

/**
 * Whether `next` differs from `prev` only in what the person saw (a drop's
 * `seen_at`): not a write to the card, so its `heard_seq` stays.
 */
export function isInboxCardSeenOnlyChange(prev: InboxCard, next: InboxCard): boolean {
  if (!prev.dropped || !next.dropped || prev.dropped.seen_at === next.dropped.seen_at) return false;
  return JSON.stringify({ ...next, dropped: { ...next.dropped, seen_at: prev.dropped.seen_at } }) === JSON.stringify(prev);
}

export function isInboxCardPriorityOnlyChange(prev: InboxCard, next: InboxCard): boolean {
  if ((prev.priority ?? null) === (next.priority ?? null)) return false;
  return JSON.stringify({ ...next, priority: prev.priority, priority_at: prev.priority_at }) === JSON.stringify(prev);
}

/** Whether `next` only changed who the card is on its way to: not a write to the card, so its `heard_seq` stays. */
export function isInboxCardRouteOnlyChange(prev: InboxCard, next: InboxCard): boolean {
  if (JSON.stringify(prev.route ?? null) === JSON.stringify(next.route ?? null)) return false;
  return JSON.stringify({ ...next, route: null }) === JSON.stringify({ ...prev, route: null });
}

/** An agent's drop the person has not seen yet. */
export function isInboxCardDropUnseen(card: Pick<InboxCard, "column" | "dropped">): boolean {
  return card.column === "dropped" && card.dropped !== null && card.dropped.by.kind === "agent" && card.dropped.seen_at === null;
}

/** The line a card shows under its title: "You: …" in the person's columns, the agent's last word otherwise. */
export function inboxCardLine(card: Pick<InboxCard, "column" | "you" | "said">): string | null {
  if (isInboxCardPersonColumn(card.column) && card.you) return `You: ${card.you}`;
  return card.said;
}

/**
 * Whether a card is unread on the Board (approval "inbox-board-signal":
 * "bold when unread, like mail"): an agent wrote to it last, in a line after
 * the person's last look at the Board (`seenSeq`, the store's cursor when the
 * Board was last opened; null before the first look). By seq, never by
 * clock: two writes in one millisecond are told apart. The person's own
 * writes (a move, a drop) never make a card unread, and a mark that only
 * records the person saw a drop keeps `heard_seq`. A card without
 * `heard_seq` (an older Inbox) reads as unread until the first look.
 */
export function isInboxCardUnread(card: Pick<InboxCardWire, "heard_by" | "heard_seq">, seenSeq: number | null): boolean {
  if (card.heard_by.kind !== "agent") return false;
  return seenSeq === null || (card.heard_seq ?? 0) > seenSeq;
}

/** A sort key: the Board's column order. */
export function inboxCardColumnIndex(column: InboxCardColumn): number {
  return INBOX_CARD_COLUMNS.indexOf(column);
}

// Control characters other than whitespace, and the bidi controls (a line must read as written).
const REFUSED_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const REFUSED_CHARS_ALL = new RegExp(REFUSED_CHARS.source, "g");

/**
 * Text the agent did not write (a thread's subject, taken as a default
 * title) made acceptable instead of refused: the characters
 * normalizeInboxCardText refuses are removed.
 */
export function stripInboxCardRefusedChars(text: string): string {
  return text.replace(REFUSED_CHARS_ALL, "");
}

/**
 * A card's one line of text, made one line: every run of whitespace (line
 * breaks included) becomes one space, the ends trimmed. Refused (a message,
 * not the text) when it holds a control or bidi character, is empty, or is
 * longer than `max` characters.
 */
export function normalizeInboxCardText(value: unknown, field: string, max: number): { text: string } | { error: string } {
  if (typeof value !== "string") return { error: `${field}: a string.` };
  if (REFUSED_CHARS.test(value)) return { error: `${field}: no control or bidi characters.` };
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return { error: `${field}: empty.` };
  if ([...text].length > max) return { error: `${field}: at most ${max} characters (one line).` };
  return { text };
}

/** "Where is this?": the message "Ask for an update" sends to the card's agent. */
export function inboxCardAskBody(card: { id: string; title: string }): string {
  return `Where is “${card.title}”? (Board card ${card.id}) Move the card, or say where it stands with the card action.`;
}

/**
 * What an agent gets when the person gives it a card, from the card and from New card alike: the title, the notes and the links.
 * `earlier`: another agent had it before; `thread` only when this one can read it.
 */
export function inboxCardStartBody(card: { id: string; title: string; notes: string | null; refs?: readonly InboxCardRef[] | null; prs?: readonly InboxCardPr[] }, earlier: { name: string; thread: string | null } | null = null): string {
  const had = earlier ? `\n\n${earlier.name} had this card before you.${earlier.thread ? ` Read its thread first (${earlier.thread}) and go on from what it did.` : ""}` : "";
  const notes = card.notes?.trim() ? `\n\n${card.notes.trim()}` : "";
  const urls = inboxCardRefsOf({ refs: card.refs ?? null, prs: card.prs ?? [] }).map((ref) => ref.url);
  const links = urls.length > 0 ? `\n\n${urls.join("\n")}` : "";
  return `Please start on “${card.title}” (Board card ${card.id}).${had}${notes}${links}\n\nMove the card as the work goes.`;
}

// A card's title is one line (normalizeInboxCardText), so each shape's title ends where its line does.
// CARD_SENT: what Send to an agent and New card said once; old threads hold it.
const CARD_SENT = /^([\s\S]*)\n\n\(This is “([^\n]*)” on my Board(?:, card [A-Za-z0-9_-]+)?\. It is yours now: move it there as the work goes\.\)$/;
const CARD_ASK = /^Where is “[^\n]*”\? \(Board card [A-Za-z0-9_-]+\) Move the card, or say where it stands with the card action\.$/;
// Its links may be an agent's, so they are never the person's words; a paragraph of URLs ending the notes is read as links too.
const CARD_START = /^Please start on “([^\n]*)” \(Board card [A-Za-z0-9_-]+\)\.(?:\n\n[^\n]+ had this card before you\.(?: Read its thread first \(msg_[A-Z0-9]+\) and go on from what it did\.)?)?(?:\n\n([\s\S]*?))??(?:\n\nhttps?:\/\/\S+(?:\nhttps?:\/\/\S+)*)?\n\nMove the card as the work goes\.$/;

/**
 * Of a person's message the Board wrote from a card (the three above), the card's notes in it: the person's own words
 * (only the person writes a card's notes), '' when it carries none. The title, which an agent may have set, is never
 * among them. Null for any other message.
 */
export function inboxCardMessageNotes(body: string): string | null {
  const text = body.trim();
  const sent = CARD_SENT.exec(text);
  if (sent) return sent[1] === sent[2] ? "" : sent[1]!;
  if (CARD_ASK.test(text)) return "";
  const start = CARD_START.exec(text);
  return start ? (start[2] ?? "") : null;
}

/** The title of the card a message gave to its agent (`inboxCardStartBody`); null for any other message. */
export function inboxCardStartTitle(body: string): string | null {
  return CARD_START.exec(body.trim())?.[1]?.trim() || null;
}
