/**
 * Multiple Inboxes (draft, the owner's "let me create multiple Inboxes"): the rules that need no disk.
 *
 * One store holds every Inbox's threads. A thread's Inbox is its root message's additive `inbox` field (written by
 * appending the root line again, as Archive does); absent, unknown or deleted means the first Inbox. The first Inbox
 * always exists (today's Inbox, id `INBOX_FIRST_ID`); `inboxes.json` may give it another name or colour. `inboxOf`
 * is the only place that decides which Inbox a thread is in.
 */
import type { InboxListRow, InboxListSection } from "./inbox-types";
import { INBOX_TAG_SWATCHES } from "./inbox-tag-colours";

/** The first Inbox's id: the ulid of time zero, so it reads as a `box_` id like any other. */
export const INBOX_FIRST_ID = "box_00000000000000000000000000";
const INBOX_ID_RE = /^box_[0-9A-HJKMNP-TV-Z]{26}$/;

/** An Inbox's colours, in the New Inbox swatches' order (the tag swatches of these hues). */
export const INBOX_COLOURS = ["violet", "green", "blue", "amber", "red", "teal", "grey"] as const;
export type InboxColour = (typeof INBOX_COLOURS)[number];

/** A colour's `#rrggbb` (the tag swatch of its hue). */
export function inboxColourHex(colour: string): string {
  const name = colour.charAt(0).toUpperCase() + colour.slice(1);
  return INBOX_TAG_SWATCHES.find((swatch) => swatch.name === name)?.hex ?? INBOX_TAG_SWATCHES.find((swatch) => swatch.name === "Grey")!.hex;
}

export interface InboxDef {
  id: string;
  name: string;
  colour: InboxColour;
  order: number;
  created_at: string;
}

/** What waits in one Inbox (the card's rows), from that Inbox's sections. */
export interface InboxWaits {
  /** Threads in Stopped on you, Holding up work and Waiting on you. */
  waiting: number;
  /** Threads in New since you looked with news not looked at. */
  new: number;
  /** The title of the top thread waiting on the person, or null. */
  top: string | null;
  /** The browser tab's count for this Inbox (tabCount.ts's rule). */
  tab: number;
}

export type InboxWithWaits = InboxDef & InboxWaits;

/** The list model's additive `inboxes`: every Inbox in order, what waits in each, and the one this list is of. */
export interface InboxesWire {
  current: string;
  list: InboxWithWaits[];
}

export const INBOX_NAME_MAX = 60;

export function isInboxBoxId(value: unknown): value is string {
  return typeof value === "string" && INBOX_ID_RE.test(value);
}

/** A name as typed: trimmed, one line, at most INBOX_NAME_MAX characters; null when nothing is left. */
export function cleanInboxName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim().slice(0, INBOX_NAME_MAX).trim();
  return name === "" ? null : name;
}

export function isInboxColour(value: unknown): value is InboxColour {
  return typeof value === "string" && (INBOX_COLOURS as readonly string[]).includes(value);
}

/** The first Inbox as it shows when inboxes.json says nothing of it. */
export function defaultFirstInbox(): InboxDef {
  return { id: INBOX_FIRST_ID, name: "Inbox", colour: "violet", order: 0, created_at: "1970-01-01T00:00:00.000Z" };
}

/** Every Inbox in order, the first always among them (its saved name and colour when it has them). */
export function inboxesInOrder(saved: readonly InboxDef[]): InboxDef[] {
  const first = saved.find((def) => def.id === INBOX_FIRST_ID) ?? defaultFirstInbox();
  const rest = saved.filter((def) => def.id !== INBOX_FIRST_ID);
  return [first, ...rest].sort((a, b) => a.order - b.order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

/**
 * The Inbox a thread is in: its root's `inbox` when that Inbox exists, else the first. The ONE rule: the list, the
 * counts, the card, Move to Inbox… and the tab count all ask it.
 */
export function inboxOf(rootInbox: string | null | undefined, known: ReadonlySet<string>): string {
  return rootInbox && known.has(rootInbox) ? rootInbox : INBOX_FIRST_ID;
}

/** The Inbox a window asked for: a known one, else the first. */
export function inboxAsked(value: string | null | undefined, known: ReadonlySet<string>): string {
  return inboxOf(value, known);
}

const WAITING_SECTIONS = new Set(["stopped", "holding", "waiting", "tagged"]);

function rowTitle(row: InboxListRow): string | null {
  return row.thread_name?.trim() || row.subject?.trim() || null;
}

/** tabCount.ts's rule, shared: a row with news not looked at that is open or came back. */
export function inboxRowCountsOnTab(row: Pick<InboxListRow, "unseen" | "resolved_at" | "back_from_archive">): boolean {
  if (row.unseen <= 0) return false;
  return row.resolved_at === null || row.back_from_archive === true;
}

/** What waits in one Inbox, from its sections as the window draws them. */
export function inboxWaitsOf(sections: readonly InboxListSection[]): InboxWaits {
  let waiting = 0;
  let fresh = 0;
  let top: string | null = null;
  const tab = new Set<string>();
  for (const section of sections) {
    for (const row of section.threads) {
      if (inboxRowCountsOnTab(row)) tab.add(row.thread_id);
      if (WAITING_SECTIONS.has(section.id)) {
        waiting += 1;
        top ??= rowTitle(row);
      } else if (section.id === "new" && row.unseen > 0) fresh += 1;
    }
  }
  return { waiting, new: fresh, top, tab: tab.size };
}
