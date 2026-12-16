/**
 * What the coordinator gives a goal by hand: the links that belong to it (`ask --link`), where it stands (`--now`) and
 * the words of the person's it answers (`--quote`). A thread's pull requests and files are the thread's, and most
 * goals share their thread with another goal, so only a thread that works on one goal alone gives its pull requests
 * to it by itself (`goalOwnThreads`). Pure: the window, the server and the command share it.
 */
import { isInboxAttachmentId } from "@plannotator/core/inbox-attachments";
import { parseInboxThreadPullRef } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorAskLink, InboxCoordinatorAskPicture, InboxCoordinatorAskSource } from "./coordinator-types";
import { cleanLine } from "./coordinator-fields";

export const GOAL_LINKS_MAX = 40;
export const GOAL_LINK_NAME_MAX = 120;
export const GOAL_NOW_MAX = 320;
export const GOAL_QUOTE_MAX = 600;
export const GOAL_PICTURES_MAX = 6;
export const GOAL_PICTURE_NAME_MAX = 40;
const ID = /^[A-Za-z0-9_]{1,80}$/;

/** Two links with one key are the same link: the later one's name stands. */
export function goalLinkKey(link: InboxCoordinatorAskLink): string {
  if (link.kind === "pull") return `pull:${link.pull}`;
  if (link.kind === "file") return `file:${link.attachment_id}`;
  return link.kind === "message" ? `message:${link.message_id}` : `url:${link.url}`;
}

const webUrl = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 2000 || !URL.canParse(value)) return null;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
};

/** A record's links, a linked computer's too: an entry of a kind this version does not know is left out. */
export function goalLinksOf(value: unknown): InboxCoordinatorAskLink[] {
  if (!Array.isArray(value)) return [];
  const links = new Map<string, InboxCoordinatorAskLink>();
  for (const entry of value.slice(0, GOAL_LINKS_MAX)) {
    if (!entry || typeof entry !== "object") continue;
    const name = cleanLine(entry.name, GOAL_LINK_NAME_MAX);
    const url = webUrl(entry.url);
    const at = [entry.thread_id, entry.message_id].every((id) => typeof id === "string" && ID.test(id)) ? { thread_id: entry.thread_id as string, message_id: entry.message_id as string } : null;
    const link: InboxCoordinatorAskLink | null =
      entry.kind === "pull" && url && typeof entry.pull === "string" && entry.pull.length <= 600 ? { kind: "pull", pull: entry.pull, url, ...(name ? { name } : {}) }
      : entry.kind === "file" && at && name && isInboxAttachmentId(entry.attachment_id) ? { kind: "file", ...at, attachment_id: entry.attachment_id, name, ...(entry.page === true ? { page: true as const } : {}) }
      : entry.kind === "message" && at && name ? { kind: "message", ...at, name }
      : entry.kind === "url" && url && name ? { kind: "url", url, name }
      : null;
    if (link) links.set(goalLinkKey(link), link);
  }
  return [...links.values()];
}

/** A record's pictures, read as its links are. */
export function goalPicturesOf(value: unknown): InboxCoordinatorAskPicture[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, GOAL_PICTURES_MAX).flatMap((entry) => {
    const name = cleanLine(entry?.name, GOAL_PICTURE_NAME_MAX);
    if (!name || !isInboxAttachmentId(entry.id) || (entry.kind !== "image" && entry.kind !== "video") || typeof entry.thread_id !== "string" || !ID.test(entry.thread_id)) return [];
    return [{ id: entry.id, name, kind: entry.kind, thread_id: entry.thread_id }];
  });
}

/** `--show "msg_ABC/1 Before, msg_ABC/2 Now"`: each picture and its name. Null when one is not `<message>/<n>`. */
export function goalShowRefs(value: string): { message_id: string; nth: number; name: string | null }[] | null {
  const refs = value.split(/,(?=\s*msg_)/).map((part) => /^\s*(msg_[A-Za-z0-9_]{1,76})\/([1-9]\d{0,3})(?:\s+([\s\S]*))?$/.exec(part));
  return refs.every((ref) => ref !== null) ? refs.map((ref) => ({ message_id: ref[1]!, nth: Number(ref[2]), name: cleanLine(ref[3], GOAL_PICTURE_NAME_MAX) })) : null;
}

/** `--link "<what> <name>"`, split: the first word says what, the rest is its name. */
export type GoalLinkRef =
  | { kind: "pull"; pull: string; url: string; name: string | null }
  /** `#123` alone: the pull request of that number on one of the coordinator's threads. */
  | { kind: "number"; number: number; name: string | null }
  | { kind: "file"; message_id: string; nth: number; name: string | null }
  | { kind: "message"; message_id: string; name: string | null }
  | { kind: "url"; url: string; name: string | null };

export function goalLinkRef(value: string): GoalLinkRef | null {
  const [, what = "", rest = ""] = /^\s*(\S+)(?:\s+([\s\S]*))?$/.exec(value) ?? [];
  const name = cleanLine(rest, GOAL_LINK_NAME_MAX);
  const message = /^(msg_[A-Za-z0-9_]{1,76})(?:\/([1-9]\d{0,3}))?$/.exec(what);
  if (message) return message[2] ? { kind: "file", message_id: message[1]!, nth: Number(message[2]), name } : { kind: "message", message_id: message[1]!, name };
  const number = /^#([1-9]\d{0,8})$/.exec(what);
  if (number) return { kind: "number", number: Number(number[1]), name };
  const pull = parseInboxThreadPullRef(what);
  if (!("error" in pull)) return { kind: "pull", pull: pull.key, url: pull.url, name };
  const url = webUrl(what);
  return url ? { kind: "url", url, name } : null;
}

/** The key of a pull request ends in its number, with `:pull` on GitLab and Bitbucket. */
export const isPullNumber = (pull: string, number: number): boolean => pull.endsWith(`#${number}`) || pull.endsWith(`#${number}:pull`);

/** The goal's threads that work on no other goal: their pull requests are this goal's. */
export function goalOwnThreads(goal: Pick<InboxCoordinatorAsk, "key" | "threads">, goals: readonly Pick<InboxCoordinatorAsk, "key" | "threads">[]): string[] {
  const shared = new Set(goals.flatMap((one) => (one.key === goal.key ? [] : one.threads ?? [])));
  return (goal.threads ?? []).filter((id) => !shared.has(id));
}

/** Every thread a coordinator holds or one of its goals names: the window's list has a row for each that still exists. */
export function coordinatorThreadIds(c: Pick<InboxCoordinator, "managed" | "asks">): string[] {
  const named = (c.asks ?? []).flatMap((goal) => [...(goal.threads ?? []), ...(goal.links ?? []).flatMap((link) => ("thread_id" in link ? [link.thread_id] : []))]);
  return [...new Set([...c.managed.filter((m) => !m.released_at).map((m) => m.thread_id), ...named])];
}

export const GOAL_SOURCES_MAX = 60;
export const GOAL_WHO_MAX = 60;
const SOURCES = /[ \t]*\[(msg_[A-Za-z0-9_]{1,76}(?:[\s,]+msg_[A-Za-z0-9_]{1,76})*)\]/g;
const idsIn = (text: string) => [...new Set([...text.matchAll(SOURCES)].flatMap((match) => match[1]!.split(/[\s,]+/)))];

/** A note as a person reads it whole: its words, without the ids of the messages they come from. */
export const goalNoteWords = (text: string): string => text.replace(SOURCES, "").trim();

/** Every message a note names, each once, in order. */
export const goalNoteSources = idsIn;

/** A note's statements, one to a line, each with the messages it comes from. A line of ids alone belongs to the one above it. */
export function goalNote(text: string): { words: string; from: string[] }[] {
  const said: { words: string; from: string[] }[] = [];
  for (const line of text.split("\n")) {
    const words = goalNoteWords(line).replace(/^[-*•]\s+/, "");
    const from = idsIn(line);
    if (words) said.push({ words, from });
    else if (said.length) said.at(-1)!.from = [...new Set([...said.at(-1)!.from, ...from])];
  }
  return said;
}

/** A kept note's messages, a linked computer's too. */
export function goalSourcesOf(value: unknown): InboxCoordinatorAskSource[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, GOAL_SOURCES_MAX).flatMap((entry) => {
    if (!entry || ![entry.message_id, entry.thread_id].every((id) => typeof id === "string" && ID.test(id)) || typeof entry.at !== "string" || !Number.isFinite(Date.parse(entry.at))) return [];
    const who = cleanLine(entry.who, GOAL_WHO_MAX);
    return [{ message_id: entry.message_id, thread_id: entry.thread_id, at: entry.at, ...(who ? { who } : {}) }];
  });
}

const plain = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/**
 * Whether the message says this, word for word and in this order. Line breaks, spaces and curly quotes may differ, and
 * "…" may stand for words left out.
 */
export function isQuoteOf(quote: string, message: string): boolean {
  const said = plain(message);
  if (said.includes(plain(quote))) return true;
  const parts = plain(quote).split("…").map((part) => part.trim()).filter(Boolean);
  let from = 0;
  for (const part of parts) {
    const at = said.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return parts.length > 0;
}
