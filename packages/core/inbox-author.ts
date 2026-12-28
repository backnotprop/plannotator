import type { InboxAuthor } from "./inbox-types";
import { inboxAgentName } from "./inbox-types";

/** The author kinds this build writes and reads. */
export type InboxAuthorKind = InboxAuthor["kind"];

/**
 * What this build makes of an author: a kind it knows, else "unknown" (a newer build on another linked computer, or a
 * kind added later). The record keeps the kind it arrived with; only this reading of it is "unknown". Unknown is never
 * the person and never an agent.
 */
export function authorKind(author: { kind?: string | null } | null | undefined): InboxAuthorKind | "unknown" {
  const kind = author?.kind as InboxAuthorKind;
  switch (kind) {
    case "person":
    case "agent":
      return kind;
    default: {
      const unknownKind: never = kind;
      void unknownKind;
      return "unknown";
    }
  }
}

export function isPersonAuthor<A extends { kind?: string | null }>(author: A | null | undefined): author is A & { kind: "person" } {
  return authorKind(author) === "person";
}

export function isAgentAuthor<A extends { kind?: string | null }>(author: A | null | undefined): author is A & { kind: "agent" } {
  return authorKind(author) === "agent";
}

/** What an agent is told of an author it does not know; never the person. */
export const INBOX_UNKNOWN_AUTHOR_FOR_AGENT = "someone this Inbox version does not recognise (not your person)";

type NamedAuthor = { kind: string; host?: string | null; name?: string | null };

/** Who wrote something, in the words an agent reads: "the person", the agent's name, or the unknown author line. */
export function describeAuthorForAgent(author: NamedAuthor): string {
  const kind = authorKind(author);
  switch (kind) {
    case "person":
      return "the person";
    case "agent":
      return inboxAgentName(author);
    case "unknown":
      return INBOX_UNKNOWN_AUTHOR_FOR_AGENT;
    default:
      return kind satisfies never;
  }
}

/**
 * The window's name for an author: "You" for the person, the agent's name, and for an unknown kind the display `name`
 * its record carries (kept as received) else "Unknown".
 */
export function inboxAuthorShownName(author: NamedAuthor): string {
  const kind = authorKind(author);
  switch (kind) {
    case "person":
      return "You";
    case "agent":
      return inboxAgentName(author);
    case "unknown":
      return author.name?.trim() || "Unknown";
    default:
      return kind satisfies never;
  }
}

/** The agent whose words the store keeps under the person (`coordinator_note`), as an author to show; null: the author is as it says. */
export function inboxNoteAuthor(message: { author?: { kind?: string | null } | null; coordinator_note?: { name?: string | null; host?: string | null } | null }): { kind: "agent"; host: string | null; session: null; name: string } | null {
  const note = message.coordinator_note;
  return note && isPersonAuthor(message.author) ? { kind: "agent", host: note.host ?? null, session: null, name: note.name?.trim() || "An agent" } : null;
}
