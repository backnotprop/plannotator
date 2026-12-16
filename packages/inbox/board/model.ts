/**
 * The Board page's rules, pure (approval "inbox-board", step 2; the look in
 * "inbox-board-look", the unread signal in "inbox-board-signal").
 *
 * - Lanes (approval "inbox-board-columns-v2"): Backlog, Todo, In progress,
 *   In review, and Done with the cards done in the last seven days.
 *   "All done" and Cancelled (the Dropped column) are links to their own
 *   lists; the Icebox folded into Backlog.
 * - A card (variant C "Lean") is two lines: the title, then "You: …" in the
 *   person's columns or the agent's last word otherwise, and its last-heard
 *   age on the right ("2d ago"). No counts on a card, no amber.
 * - Unread ("type: bold when unread, like mail"): an agent wrote to the card
 *   after the person's last look at the Board (isInboxCardUnread). The look
 *   moves when the Board is opened; the page keeps the marks it opened with
 *   for the visit, and a card the person opens or moves stops being bold.
 * - The person's moves: any live column, Done, Drop (reason), Restore.
 *   The store decides what is allowed; these say what the menu offers.
 */

import { projectMachineLabels } from '../projectLabels';
import { monthDay } from '@plannotator/core/inbox-format';
import {
  INBOX_CARD_COLUMN_LABELS,
  INBOX_CARD_LIVE_COLUMNS,
  inboxAgentName,
  inboxCardLine,
  inboxCardPriorityOf,
  inboxGroupWaitsOnPerson,
  isInboxCardDropUnseen,
  isInboxCardPersonColumn,
  isInboxCardSentWaiting,
  isInboxCardUnread,
  isInboxInitiativeId,
  INBOX_NO_INITIATIVE,
  INBOX_NO_PROJECT,
  type InboxInitiative,
  type InboxCardHistoryEntry,
  type InboxAuthor,
  type InboxCardColumn,
  type InboxCardPriority,
  type InboxCardWire,
} from '@plannotator/core/inbox-types';

import type { ForgeRefCardData } from '@plannotator/core/forge-ref-card';
import { projectNames } from '../search/model';
import { cardInTag, projectTagMap } from '../projectTags';
import type { ProjectFolder } from '../api';
import type { TagsAcross } from '../tagsAcross';
import { byPriority, priorityLabel, priorityLabelPart } from './cardPriority';
import { DEFAULT_BOARD_LAYOUT, type BoardColumnsLayout } from './boardColumnsModel';
import type { InboxBoardColumnColour } from '@plannotator/core/inbox-types';
/** The projects as the list gives them, for their tags (projectTags.ts). */
type TaggedProjects = readonly Pick<ProjectFolder, 'id' | 'tags'>[];

export type BoardView = 'lanes' | 'done' | 'cancelled';

/**
 * The Board's list a hash names (`#board=done`, `#board=cancelled`); an older
 * address still opens its list (`#board=shipped` is Done, `#board=icebox`
 * from before v2 is Cancelled); anything else is the lanes.
 */
export function boardViewOf(value: string | null): BoardView {
  if (value === 'done' || value === 'cancelled') return value;
  if (value === 'shipped') return 'done';
  return value === 'icebox' ? 'cancelled' : 'lanes';
}

/**
 * The Board's project filter (`#board&project=prj_…`, the key the list uses
 * for a project): only that project's cards, on the lanes, the counts, the
 * Done and Cancelled lists and the agents' drops. Null: every card, as
 * before the filter existed.
 */
export function cardsInProject<T extends Pick<InboxCardWire, 'project_id'>>(cards: readonly T[], project: string | null): readonly T[] {
  if (project === INBOX_NO_PROJECT) return cards.filter((card) => card.project_id === null);
  return project ? cards.filter((card) => card.project_id === project) : cards;
}

/**
 * The Board's initiative filter (approval "board-initiatives"): an `ini_` id
 * (`#board&initiative=ini_…`), `none` for the cards in no initiative
 * (`&initiative=none`), or null for every card. It narrows what the project
 * filter left, so the two combine. Given the live initiatives, `none` also
 * holds a card whose initiative is gone, as the counts do (`initiativeCounts`).
 * A tag also holds the cards of the projects that carry it (`projects`' tags, projectTags.ts); `none` stays the
 * cards with no tag of their own.
 */
export function cardsInInitiative<T extends Pick<InboxCardWire, 'initiative' | 'project_id'>>(
  cards: readonly T[],
  initiative: string | null,
  live?: readonly Pick<InboxInitiative, 'id'>[],
  projects?: TaggedProjects,
): readonly T[] {
  if (initiative === null) return cards;
  if (initiative === INBOX_NO_INITIATIVE) {
    const ids = live ? new Set(live.map((i) => i.id)) : null;
    return cards.filter((card) => !card.initiative || (ids !== null && !ids.has(card.initiative)));
  }
  const projectTags = projectTagMap(projects);
  return cards.filter((card) => cardInTag(card, initiative, projectTags));
}

/** The initiatives the person can pick, in the order they were made (a deleted one is gone from the filter and the menus). */
export function liveInitiatives(initiatives: readonly InboxInitiative[] | undefined): InboxInitiative[] {
  return (initiatives ?? []).filter((initiative) => initiative.deleted_at === null);
}

/**
 * How many cards each initiative holds, and how many are in none (`none`),
 * among `cards` (the Board passes the cards on its lanes in the picked
 * project). A card whose initiative was deleted counts as in none (the
 * server already reads it so). A card of a tagged project counts in each of its project's tags too, once.
 */
export function initiativeCounts(cards: readonly Pick<InboxCardWire, 'initiative' | 'project_id'>[], live: readonly Pick<InboxInitiative, 'id'>[], projects?: TaggedProjects): Map<string, number> {
  const projectTags = projectTagMap(projects);
  const counts = new Map<string, number>([[INBOX_NO_INITIATIVE, 0], ...live.map((i) => [i.id, 0] as [string, number])]);
  for (const card of cards) {
    const key = card.initiative && counts.has(card.initiative) ? card.initiative : INBOX_NO_INITIATIVE;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const tag of (card.project_id && projectTags.get(card.project_id)) || []) if (tag !== key && counts.has(tag)) counts.set(tag, counts.get(tag)! + 1);
  }
  return counts;
}

/**
 * The initiative filter an address names (`&initiative=`): `none`, or an
 * `ini_` id; anything else is no filter. Once the initiatives have loaded
 * (`live` not null) an id they do not hold (a deleted one, a stale link) is
 * no filter either; before that the id filters as it stands, so a filtered
 * link never flashes every card.
 */
export function boardInitiativeOf(value: string | null | undefined, live: readonly Pick<InboxInitiative, 'id'>[] | null): string | null {
  if (!value) return null;
  if (value === INBOX_NO_INITIATIVE) return value;
  if (!isInboxInitiativeId(value)) return null;
  return live === null || live.some((i) => i.id === value) ? value : null;
}

/** The Board's filter in an address, after `#board` (`&project=…&initiative=…`), in that order; empty for none. */
export function boardFilterHash(filter: { project?: string | null; initiative?: string | null }): string {
  return (
    (filter.project ? `&project=${encodeURIComponent(filter.project)}` : '') + (filter.initiative ? `&initiative=${encodeURIComponent(filter.initiative)}` : '')
  );
}

/** Where a New card starts on a Board filtered to an initiative: that one (never "No tag", which is no initiative). */
export function newCardInitiative(filter: string | null): string | null {
  return filter && filter !== INBOX_NO_INITIATIVE ? filter : null;
}

/** An initiative's name by id, deleted ones too (an opened card's history names them); null when unknown. */
export function initiativeName(initiatives: readonly InboxInitiative[] | undefined, id: string | null): string | null {
  if (!id) return null;
  return initiatives?.find((i) => i.id === id)?.name ?? null;
}

/**
 * The projects the Board's Project menu offers: those with a card on the
 * Board in any column (a project of Done or Cancelled cards only included),
 * in the sidebar's order, and the chosen project even with no card left, so
 * the menu always shows what is picked.
 */
export function boardProjects<P extends { id: string }>(cards: readonly Pick<InboxCardWire, 'project_id'>[], projects: readonly P[], chosen: string | null): P[] {
  const withCards = new Set(cards.map((card) => card.project_id));
  return projects.filter((project) => withCards.has(project.id) || project.id === chosen);
}

/** The Board's lanes: the live columns, then Done (its last week; "All done" lists the rest). */
export const BOARD_LANE_COLUMNS: readonly InboxCardColumn[] = [...INBOX_CARD_LIVE_COLUMNS, 'done'];

/** How long a done card stays in the Done lane, from when it moved there. */
export const DONE_LANE_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether a done card is still in the Done lane at `now` (moved to Done in the last seven days). */
export function inDoneLane(card: Pick<InboxCardWire, 'column' | 'moved_at'>, now: number): boolean {
  if (card.column !== 'done') return false;
  const at = Date.parse(card.moved_at);
  return !Number.isNaN(at) && now - at < DONE_LANE_MS;
}

/** One lane: one of the person's columns and its cards, latest move first (the server's order). */
export interface BoardLane {
  /** The person's column (a state's own id for a default one). */
  id: string;
  /** The state it counts as. */
  column: InboxCardColumn;
  label: string;
  color: InboxBoardColumnColour;
  /** In review: the person owes the next move. */
  onYou: boolean;
  cards: InboxCardWire[];
}

export function boardLanes(cards: readonly InboxCardWire[], now: number = Date.now(), layout: BoardColumnsLayout = DEFAULT_BOARD_LAYOUT): BoardLane[] {
  return layout.columns.map(({ id, name, color, counts_as: column }) => ({
    id,
    column,
    label: name,
    color,
    onYou: isInboxCardPersonColumn(column),
    // A card the person sent to an agent sits at the top of Todo until it moves (step 2 amendment).
    cards: cards
      .filter((card) => (column !== 'done' || inDoneLane(card, now)) && layout.laneOf(card)?.id === id)
      .map((card, index) => ({ card, index }))
      .sort((a, b) => Number(isInboxCardSentWaiting(b.card)) - Number(isInboxCardSentWaiting(a.card)) || byPriority(column, a.card, b.card) || a.index - b.index)
      .map(({ card }) => card),
  }));
}

/**
 * "Waiting on you" (display only): a card on the lanes before In review with a
 * linked thread the Inbox already lists as waiting on the person (an agent's
 * question, unanswered). It never moves the card: In review stays the agent's
 * deliberate hand-over, and a card already there shows its "You: …". The
 * thread to open, or null.
 */
export function waitingThread(card: Pick<InboxCardWire, 'column' | 'threads'>, rowOf: (threadId: string) => { section?: string } | null | undefined): string | null {
  if (!INBOX_CARD_LIVE_COLUMNS.includes(card.column) || isInboxCardPersonColumn(card.column)) return null;
  // The sections that say a thread waits on the person (core's `inboxGroupWaitsOnPerson`: Stopped on you, Holding up work, Waiting on you, Tagged you).
  return card.threads.find((threadId) => inboxGroupWaitsOnPerson(rowOf(threadId)?.section)) ?? null;
}

/**
 * Where a New card goes unless the person picks another: the project the
 * Board is filtered to, else the project of the card heard from last, else
 * the first project.
 */
export function newCardProject(
  filter: string | null,
  projects: readonly { id: string }[],
  cards: readonly Pick<InboxCardWire, 'project_id' | 'heard_at'>[],
): string | null {
  if (filter === INBOX_NO_PROJECT) return null;
  const known = (id: string | null | undefined) => (id && projects.some((p) => p.id === id) ? id : null);
  const recent = [...cards].sort((a, b) => b.heard_at.localeCompare(a.heard_at)).find((card) => known(card.project_id));
  return known(filter) ?? recent?.project_id ?? projects[0]?.id ?? null;
}

/** Under this page width the Board's Project chip sits on a row of its own under the header (BoardPage). */
export const BOARD_FILTER_ROW_BELOW = 880;
export const BOARD_HEAD_COMPACT_BELOW = 720;

/** A lane's least width, and the gap between lanes (inbox.css `.ib-lane`, `.ib-blanes`). */
export const BOARD_LANE_MIN = 188;
export const BOARD_LANE_GAP = 10;

/** How many whole lanes fit a width (at least one, at most the lanes there are). */
export function lanesThatFit(width: number, lanes: number = BOARD_LANE_COLUMNS.length): number {
  return Math.max(1, Math.min(lanes, Math.floor((width + BOARD_LANE_GAP) / (BOARD_LANE_MIN + BOARD_LANE_GAP))));
}

/** The first lane of the window of `fit` lanes that shows lane `index`: centred on it, held at the ends. */
export function laneWindowStart(index: number, fit: number, total: number): number {
  return Math.max(0, Math.min(total - fit, index - Math.floor(fit / 2)));
}

/** The header links' counts: Done, and Cancelled (the Dropped column). The header counts nothing else (owner, 2026-11-02). */
export function boardCounts(cards: readonly InboxCardWire[]) {
  let done = 0;
  let dropped = 0;
  for (const card of cards) {
    if (card.column === 'done') done += 1;
    if (card.column === 'dropped') dropped += 1;
  }
  return { done, dropped };
}

/** An agent's drops the person has not seen, newest first: the Board's "N dropped by an agent". */
export function unseenDrops(cards: readonly InboxCardWire[]): InboxCardWire[] {
  return cards.filter(isInboxCardDropUnseen).sort((a, b) => (b.dropped?.at ?? '').localeCompare(a.dropped?.at ?? ''));
}

/** The card's second line: "You: …" in the person's columns, the agent's last word otherwise (or nothing). */
export function cardLine(card: InboxCardWire): { you: boolean; text: string } | null {
  const line = inboxCardLine(card);
  if (!line) {
    // A card the person wrote with no word from an agent yet: its notes' first line.
    const notes = card.notes?.split('\n').find((part) => part.trim())?.trim();
    return notes ? { you: false, text: notes } : null;
  }
  if (isInboxCardPersonColumn(card.column) && card.you) return { you: true, text: card.you };
  return { you: false, text: line };
}

/**
 * How long ago anyone last wrote to the card, short: "now", "5m ago", "3h
 * ago", "2d ago", "5w ago". The words for a screen reader: "just now", "5
 * minutes ago", … (`long`).
 */
export function cardAge(iso: string, now: number = Date.now()): { short: string; long: string } {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return { short: '', long: '' };
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) return { short: 'now', long: 'just now' };
  const unit = (n: number, s: string, word: string) => ({ short: `${n}${s} ago`, long: `${n} ${word}${n === 1 ? '' : 's'} ago` });
  if (minutes < 60) return unit(minutes, 'm', 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return unit(hours, 'h', 'hour');
  const days = Math.floor(hours / 24);
  if (days < 14) return unit(days, 'd', 'day');
  return unit(Math.floor(days / 7), 'w', 'week');
}

/** Whether a card shows bold: unread at the visit's look, and not opened or moved by the person this visit. */
export function cardShowsUnread(card: InboxCardWire, visitLook: number | null, handled: ReadonlySet<string>): boolean {
  return !handled.has(card.id) && isInboxCardUnread(card, visitLook);
}

/** The look a card's bold is read by: a linked machine's card by that machine's look (its seqs are its own), else this Inbox's. */
export function boardLookOf(card: Pick<InboxCardWire, 'machine'>, visitLook: number | null, machineLooks: Readonly<Record<string, number | null>>): number | null {
  return card.machine && Object.hasOwn(machineLooks, card.machine) ? machineLooks[card.machine]! : visitLook;
}

/**
 * The Board's one name per project (`projectNames`), told apart within each machine: a linked machine's project
 * carries that machine's name the way a list row does ("web · Mac-mini"); with `short` (Settings → Rows "Computer
 * names on projects" off) only while another project reads the same name (`projectMachineLabels`).
 * `machineNames`: the linked machines only.
 */
export function boardProjectNames(
  projects: readonly (Parameters<typeof projectNames>[0][number] & { machine?: string })[],
  machineNames: ReadonlyMap<string, string>,
  short = false,
): Map<string, string> {
  if (machineNames.size === 0) return projectNames(projects);
  const groups = new Map<string, (typeof projects)[number][]>();
  for (const project of projects) {
    const owner = project.machine && machineNames.has(project.machine) ? project.machine : '';
    groups.set(owner, [...(groups.get(owner) ?? []), project]);
  }
  return projectMachineLabels([...groups].map(([owner, group]) => ({
    names: projectNames(group),
    machine: machineNames.get(owner),
  })), short);
}

/** A move the person makes on a card (the window's route `POST /api/inbox/cards/:id`). */
export type BoardMove = { op: 'move'; column: InboxCardColumn } | { op: 'drop'; reason?: string | null } | { op: 'restore' } | { op: 'priority'; priority: InboxCardPriority | null } | { op: 'project'; project: string };

/** One item of a card's right-click menu. */
export type CardMenuItem =
  | { kind: 'thread'; threadId: string; label: string }
  | { kind: 'column'; column: InboxCardColumn; lane: string; label: string; color: InboxBoardColumnColour; current: boolean }
  | { kind: 'restore'; label: string }
  | { kind: 'drop'; label: string };

/**
 * A Board card's right-click menu (approval "inbox-board-card-menu", layout
 * A "one flat menu"), as groups drawn with a line between them: Open thread
 * when the card links one (`thread`, from `youThread`); then the opened
 * card's Move menu item for item and word for word (`columnChoices`: the
 * lanes, the card's own checked, then Done); then Cancel…. A cancelled
 * card has no menu (its row has Restore): no groups.
 */
export function cardMenuItems(card: InboxCardWire, thread: string | null, layout: BoardColumnsLayout = DEFAULT_BOARD_LAYOUT): CardMenuItem[][] {
  if (card.column === 'dropped') return [];
  const groups: CardMenuItem[][] = [];
  if (thread) groups.push([{ kind: 'thread', threadId: thread, label: 'Open thread' }]);
  for (const run of columnChoiceGroups(columnChoices(card, layout))) groups.push(run.map((choice) => ({ kind: 'column' as const, ...choice })));
  groups.push([{ kind: 'drop', label: 'Cancel…' }]);
  return groups;
}

/**
 * The toast after a card leaves the lanes from its right-click menu (owner's
 * yes, 2026-10-31): Done, or a Cancel started from the menu, each with
 * Undo through the same route. Null for any other move (lane to lane, a
 * restore): the card is seen moving, and the live region says it. Undo: a
 * restore for a cancelled card (back where it was); the lane it came from
 * for a card in Done.
 */
export function cardMenuToast(card: InboxCardWire, moved: InboxCardWire): { lead: string; detail: string; undo: BoardMove } | null {
  if (moved.column === card.column) return null;
  const detail = `“${card.title}”`;
  if (moved.column === 'dropped') return { lead: 'Cancelled', detail, undo: { op: 'restore' } };
  if (moved.column === 'done' && INBOX_CARD_LIVE_COLUMNS.includes(card.column)) return { lead: 'Done', detail, undo: { op: 'move', column: card.column } };
  return null;
}

/** The toast after one click on an initiative's Delete: every one deleted while it is up, undone together. */
export function initiativeDeletedToast(deleted: readonly Pick<InboxInitiative, 'name'>[]): { lead: string; detail: string } {
  return { lead: 'Deleted', detail: deleted.length === 1 ? `“${deleted[0]!.name}”` : `${deleted.length} tags` };
}

/**
 * Whether a menu move's Undo may still run: the card is still where that
 * move put it (its column, and no move since: `moved_at`). An agent or the
 * person moved it on while the toast was up, or it is gone: Undo sends
 * nothing, so it never pulls a card out of where it went since.
 */
export function cardUndoStillApplies(moved: Pick<InboxCardWire, 'column' | 'moved_at'>, now: Pick<InboxCardWire, 'column' | 'moved_at'> | null): boolean {
  return now !== null && now.column === moved.column && now.moved_at === moved.moved_at;
}

/** What the live region says after a move. */
export function moveSaid(card: InboxCardWire, moved: InboxCardWire, name: string = INBOX_CARD_COLUMN_LABELS[moved.column]): string {
  if (moved.column === 'dropped') return `Cancelled “${card.title}”. It is kept under Cancelled.`;
  if (card.column === 'dropped') return `Restored “${card.title}” to ${name}.`;
  return `Moved “${card.title}” to ${name}.`;
}

/** The agent's name a card belongs to, or "You" for a card the person made. */
export function cardOwnerName(card: InboxCardWire): string {
  return card.agent?.kind === 'agent' ? inboxAgentName(card.agent) : 'You';
}

/** What the person owes on a card ("You: …"), only in In review; null otherwise. */
export function cardYou(card: InboxCardWire): string | null {
  return isInboxCardPersonColumn(card.column) && card.you ? card.you : null;
}

/**
 * The thread where the person makes the call a card's "You: …" asks for (owner,
 * 2026-10-27: "it should take me to the thread where I need to make the call"):
 * the thread the card was sent in, else the linked thread with the latest
 * message (the later-linked one when the list does not hold it or on a tie).
 * Null when the card links no thread: the card opens instead.
 */
export function youThread(card: Pick<InboxCardWire, 'threads' | 'sent'>, rowOf: (threadId: string) => { last_at?: string } | null): string | null {
  const sent = card.sent?.thread_id;
  // A send links its thread (store.sendCard), and the wire drops a thread that is gone: so linked is enough.
  if (sent && card.threads.includes(sent)) return sent;
  let best: string | null = null;
  let bestAt = -Infinity;
  for (const threadId of card.threads) {
    const at = Date.parse(rowOf(threadId)?.last_at ?? '');
    const time = Number.isNaN(at) ? -Infinity : at;
    if (best === null || time >= bestAt) {
      best = threadId;
      bestAt = time;
    }
  }
  return best;
}

/** The "You: …" link's accessible name: its visible words first (WCAG 2.5.3), then where it goes: "You: Merge #14, open the thread". */
export function youLinkLabel(you: string): string {
  return `You: ${you}, open the thread`;
}

/** The "Waiting on you" link's name, its words first (WCAG 2.5.3): "Waiting on you: Page numbers, open the thread". */
export function waitingLinkLabel(subject: string | null): string {
  return `Waiting on you: ${subject ?? 'a question'}, open the thread`;
}

/** The agent a sent card went to, while it waits in Todo: "Sent to Codex". */
export function sentTo(card: InboxCardWire): string | null {
  return isInboxCardSentWaiting(card) && card.sent ? inboxAgentName(card.sent.to) : null;
}

/**
 * The opened card's foot: Send to an agent for a card nobody was asked about
 * (no agent, never sent), Start for a Backlog or Todo card that has an agent
 * and is not waiting on a send, Restore for a cancelled card, else Mark done;
 * Cancel… beside it where it applies.
 */
export function cardFoot(card: InboxCardWire): { primary: 'send' | 'start' | 'ship' | 'restore' | null; drop: boolean } {
  if (card.column === 'dropped') return { primary: 'restore', drop: false };
  const waiting = card.column === 'backlog' || card.column === 'todo';
  if (waiting && card.agent === null && card.sent === null) return { primary: 'send', drop: true };
  // Not started, with an agent (not just sent to it): Start tells that agent to begin (owner's note).
  if (waiting && card.agent !== null && !isInboxCardSentWaiting(card)) return { primary: 'start', drop: true };
  return { primary: card.column === 'done' ? null : 'ship', drop: true };
}

export interface ColumnChoice {
  /** The state the column counts as. */
  column: InboxCardColumn;
  /** The person's column. */
  lane: string;
  label: string;
  color: InboxBoardColumnColour;
  current: boolean;
}

/** The column menu on the opened card: the person's columns in their order (the card's own checked). */
export function columnChoices(card: Pick<InboxCardWire, 'id' | 'column' | 'moved_at'>, layout: BoardColumnsLayout = DEFAULT_BOARD_LAYOUT): ColumnChoice[] {
  const own = layout.laneOf(card)?.id ?? null;
  return layout.columns.map((c) => ({ column: c.counts_as, lane: c.id, label: c.name, color: c.color, current: own === c.id }));
}

/** The choices drawn as groups, a line between: a line wherever Done columns start or end (the defaults: four, then Done). */
export function columnChoiceGroups<T extends { column: InboxCardColumn }>(choices: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const choice of choices) {
    const last = groups.at(-1);
    if (last && (last[0]!.column === 'done') === (choice.column === 'done')) last.push(choice);
    else groups.push([choice]);
  }
  return groups;
}

/**
 * The messages the Board sends from a card (core, where the server knows them again: a card's words are not the
 * person's typing, so their pictures are not read from this computer): what a card sent to an agent says, "Ask for
 * an update", and Start.
 */
export { inboxCardMessageBody as cardMessageBody, inboxCardAskBody as askWhereBody, inboxCardStartBody as startBody } from '@plannotator/core/inbox-types';

/** An idempotency key for one message a dialog sends: its key, the session and the words, so a retry with the same words replays and a changed one is a new message. */
export function messageKey(key: string, session: string, body: string): string {
  let hash = 5381;
  for (let i = 0; i < body.length; i += 1) hash = ((hash << 5) + hash + body.charCodeAt(i)) >>> 0;
  return `${key}:${session}:${hash.toString(36)}`;
}

/** `owner/repo#12` or `group/project!7` from a PR or MR URL (the history keeps URLs); the URL itself when it is neither. */
function prRefOfUrl(url: string): string {
  const gh = /\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  if (gh) return `${gh[1]}/${gh[2]}#${gh[3]}`;
  const gl = /\/-\/merge_requests\/(\d+)/.exec(url);
  if (gl) return `!${gl[1]}`;
  const bb = /\/pull-requests\/(\d+)/.exec(url);
  return bb ? `#${bb[1]}` : url;
}

/** A ref as the opened card writes it: its number (`#2018`, GitLab's `!7`), the repository left to the link. */
export function shortRef(ref: string): string {
  const match = /([#!]\d+)$/.exec(ref);
  return match ? match[1]! : ref;
}

function authorName(by: InboxAuthor): string {
  return by.kind === 'person' ? 'you' : inboxAgentName(by);
}

/** One history line, in words: a lead, the bold part, the rest, and a quote under it. */
export function historyWords(
  entry: InboxCardHistoryEntry,
  /** An initiative's name by id (deleted ones too): the initiative line names it. */
  initiativeNameOf: (id: string) => string | null = () => null,
  projectNameOf: (id: string) => string | null = () => null,
): { before: string; bold: string | null; after: string; quote: string | null } {
  const by = authorName(entry.by);
  switch (entry.kind) {
    case 'project': {
      const name = projectNameOf(entry.project_id);
      return name ? { before: 'Project: ', bold: name, after: ` by ${by}`, quote: null } : { before: `Changed by ${by}`, bold: null, after: '', quote: null };
    }
    case 'initiative':
      // Approval "board-initiatives": "Tag: Code review by you", or "Tag cleared by you" (approval "inbox-thread-tags").
      return entry.initiative
        ? { before: 'Tag: ', bold: initiativeNameOf(entry.initiative) ?? 'a deleted tag', after: ` by ${by}`, quote: null }
        : { before: `Tag cleared by ${by}`, bold: null, after: '', quote: null };
    case 'priority': {
      const priority = inboxCardPriorityOf(entry);
      if (entry.priority === null) return { before: `Priority cleared by ${by}`, bold: null, after: '', quote: null };
      if (priority) return { before: 'Priority: ', bold: priorityLabel(priority), after: ` by ${by}`, quote: null };
      return { before: `Changed by ${by}`, bold: null, after: '', quote: null };
    }
    case 'created':
      return { before: `Created by ${by}`, bold: null, after: '', quote: null };
    case 'sent':
      return { before: 'Sent to ', bold: inboxAgentName(entry.to), after: entry.existing_thread ? ' in the card\u2019s thread' : ' in a new thread', quote: null };
    case 'moved':
      return { before: 'Moved to ', bold: INBOX_CARD_COLUMN_LABELS[entry.column], after: ` by ${by}`, quote: entry.you ? `You: “${entry.you}”` : null };
    case 'restored':
      return { before: 'Restored to ', bold: INBOX_CARD_COLUMN_LABELS[entry.column], after: ` by ${by}`, quote: null };
    case 'dropped':
      return { before: `Cancelled by ${by}`, bold: null, after: '', quote: entry.reason ? `“${entry.reason}”` : null };
    case 'auto_shipped':
      // The Inbox moved it to Done (approval "inbox-board-columns-v2", Q3): every PR it links had merged.
      return { before: 'Done automatically: ', bold: entry.prs.map((url) => shortRef(prRefOfUrl(url))).join(', '), after: entry.prs.length === 1 ? ' merged' : ' all merged', quote: null };
    case 'said':
      return { before: by === 'you' ? 'You' : by, bold: null, after: '', quote: `“${entry.text}”` };
    case 'you':
      return { before: `${by === 'you' ? 'You' : by} asked you`, bold: null, after: '', quote: `“${entry.text}”` };
    case 'linked_thread':
      return { before: 'Linked a thread', bold: null, after: by === 'you' ? '' : ` (${by})`, quote: null };
    case 'linked_ref':
      return { before: 'Linked ', bold: shortRef(entry.ref), after: '', quote: null };
    case 'unlinked_ref':
      return { before: 'Removed ', bold: shortRef(entry.ref), after: '', quote: null };
    case 'renamed':
      return { before: 'Renamed by ', bold: null, after: by, quote: `“${entry.title}”` };
    case 'notes':
      return { before: `Notes edited by ${by}`, bold: null, after: '', quote: null };
    default:
      // A kind this window does not know (a newer linked machine's card): a plain line, never a broken panel.
      return { before: `Changed by ${by}`, bold: null, after: '', quote: null };
  }
}

/**
 * A link's live state as the opened card shows it, the hover card's words
 * with the date it closed or merged: "Open", "Draft", "Merged Oct 20",
 * "Closed Oct 18", "Not planned". Display only: it never moves the card.
 */
export function refState(data: Pick<ForgeRefCardData, 'state' | 'kind' | 'closedAt'>): { label: string; tone: 'open' | 'merged' | 'closed' | 'neutral' } {
  const day = data.closedAt ? ` ${dayOfMonth(data.closedAt)}` : '';
  switch (data.state) {
    case 'open':
      return { label: 'Open', tone: 'open' };
    case 'draft':
      return { label: 'Draft', tone: 'neutral' };
    case 'merged':
      return { label: `Merged${day}`, tone: 'merged' };
    case 'completed':
      return { label: `Closed${day}`, tone: 'merged' };
    case 'not_planned':
      return { label: `Not planned${day}`, tone: 'neutral' };
    default:
      return { label: `Closed${day}`, tone: data.kind === 'pull' ? 'closed' : 'neutral' };
  }
}

function dayOfMonth(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : monthDay(date);
}

/**
 * The working state of a card's agent, from the live sessions: working, idle, or ended (not live). Null when unknown,
 * a live host that reports no turns (`busy` null) included: never "idle" for it.
 */
export function agentState(session: string | null, live: readonly { session: string; busy: boolean | null }[] | null): 'working' | 'idle' | 'ended' | null {
  if (!session || live === null) return null;
  const found = live.find((s) => s.session === session);
  return found ? (found.busy === true ? 'working' : found.busy === false ? 'idle' : null) : 'ended';
}

/**
 * A card's whole accessible name: the title, its project while the card shows
 * it, its line, the lane, the age, whether it is new, and where a click goes.
 * The title stays first: it is the button's visible words.
 */
export function cardLabel(card: InboxCardWire, unread: boolean, now: number = Date.now(), project: string | null = null, column: string = INBOX_CARD_COLUMN_LABELS[card.column]): string {
  const parts = [card.title];
  if (project) parts.push(project);
  const line = cardLine(card);
  if (line) parts.push(line.you ? `You: ${line.text}` : line.text);
  parts.push(column);
  const priority = priorityLabelPart(card);
  if (priority) parts.push(priority);
  const age = cardAge(card.heard_at, now).long;
  if (age) parts.push(`last heard ${age}`);
  if (unread) parts.push(`new from ${cardOwnerName(card)}`);
  return parts.join('. ');
}

/**
 * The tags the Board offers: one per name across the linked machines, and an initiative of this Inbox's the list has
 * not read yet. A card's tag is this Inbox's copy, whose id the merged tag carries when this Inbox holds one.
 */
export function boardTags(across: TagsAcross | null, own: InboxInitiative[]): InboxInitiative[] {
  if (!across) return own;
  const known = new Set(across.tags.flatMap((tag) => [tag.id, ...Object.values(tag.machines ?? {})]));
  return [...across.tags, ...own.filter((i) => !known.has(i.id))];
}

/** The opened card's: every initiative of this Inbox's, deleted ones too (its history names them), and the linked machines' tags. */
export function cardInitiatives(own: readonly InboxInitiative[], offered: readonly InboxInitiative[]): InboxInitiative[] {
  const ids = new Set(own.map((i) => i.id));
  return [...own, ...offered.filter((i) => !ids.has(i.id))];
}

export function filterWords(project: string | null, initiative: string | null, initiativeName: string | null, projectName: string | null): { named: boolean; scope: string } {
  const named = (project !== null || initiative !== null) && project !== INBOX_NO_PROJECT;
  const scope = initiativeName && projectName ? `${initiativeName} in ${projectName}` : (initiativeName ?? projectName ?? 'this project');
  return { named, scope };
}
