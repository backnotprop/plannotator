/**
 * Plannotator Inbox: the Priority ranking's file.
 *
 *   inbox/priority.json   { v: 1, threads: [{ thread_id, at, by?, by_person? }], off: [{ thread_id, at }], items?: [InboxPriorityItem], added?: [{ thread_id, at }] }, 0600, written whole (temp, then rename)
 *
 * `threads` are marks from before 0.29.54: kept as they are, never written, and read only for the thread's old line
 * "X added this thread to Priority". `by`: an agent made it
 * by command; `by_person`: the person did; neither: not known.
 *
 * A file outside the store's JSONL, like pins and snoozes: it belongs to the
 * person and the window, and must never enter the event log, which agents'
 * cursors, the phone relay and search read. `off` are the
 * threads whose ranking the person cleared, each with when. A deleted thread
 * leaves the file. `items` are the agents' (the Priority ranking), and `added` the threads the person put in it: never
 * `threads`, whose marks must not come back.
 */

import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_PRIORITY_URGENCIES, isInboxId, type InboxLineBy, type InboxPriorityBefore, type InboxPriorityEntry, type InboxPriorityItem, type InboxPriorityItemInput, type InboxPriorityUrgency, type InboxRankedThread } from "@plannotator/core/inbox-types";
import { InboxError } from "./schema";

export const INBOX_PRIORITY_FILE = "priority.json";

export interface InboxPriorityState {
  threads: InboxPriorityEntry[];
  off: InboxPriorityEntry[];
  items: InboxPriorityItem[];
  added: InboxPriorityEntry[];
}

const EMPTY: InboxPriorityState = { threads: [], off: [], items: [], added: [] };

/** send_message's `priority`. */
export const INBOX_PRIORITY_ITEM_DESCRIPTION =
  "Priority is one ranked list of what waits on the person, across every thread, and the agents keep it together. When what waits in this thread holds up other work, another agent's above all, read the list first (read_thread with `priority_list`): it shows every agent's reasons. Judge where yours sits beside the others from those reasons and what you know about the person, then write it: `why` it matters, how urgent you judge it, what it `blocks` (name each agent it holds up; threads and decisions too, by id or name) and what it is `blocked_by`. When another agent's item now sits wrong, re-rank it too: keep their reasons and add yours. Most messages need none. It leaves by itself once the person answers; send `false` if it stops holding anything up before that.";

/** read_thread's `priority_list`. */
export const INBOX_PRIORITY_LIST_DESCRIPTION =
  "`true` reads the Priority list instead, every project and linked computer, in order, each with its agent's reasons, what it blocks and what blocks it: by urgency, how much it blocks, and how long it has waited. One the person added themselves says so: rank it when you know why it matters.";

/** The guide's line on ranking a thread without a new message. */
export const INBOX_PRIORITY_COMMAND_LINE =
  "`plannotator inbox threads priority <thread> on --why \"…\" --urgency high --blocks \"a; b\"` ranks a thread without a new message, another agent's too (what you leave out stays as they wrote it), and `off` takes it back; `plannotator inbox call read_thread '{\"priority_list\":true}'` reads the list.";

/** On a send that holds up work in a thread nobody ranked. */
export const inboxNotRankedText = (threadId: string): string =>
  `This holds up work and isn't ranked in Priority. Read the list (read_thread with \`priority_list\`: true); if this belongs in it, rank this thread, no new message needed: \`plannotator inbox threads priority ${threadId} on --why "<why it matters>" --urgency "<${INBOX_PRIORITY_URGENCIES.join("|")}>"\`.`;

/** Why an agent's `off` leaves another session's item where it is. */
export const INBOX_PRIORITY_NOT_YOURS = "The item there is another agent's, not yours, so it stays. You can re-rank it instead.";

const isUrgency = (value: unknown): value is InboxPriorityUrgency => (INBOX_PRIORITY_URGENCIES as readonly unknown[]).includes(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Entries as one line each, blanks and repeats (case aside) dropped. */
export function priorityNames(values: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const name of values.map(oneLine)) if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  return [...seen.values()];
}

/** An agent's words for an item, checked. */
export function checkPriorityItem(value: unknown): InboxPriorityItemInput {
  const refuse = (why: string) => new InboxError("validation_error", `priority: ${why}`, { field: "priority" });
  if (!value || typeof value !== "object" || Array.isArray(value)) throw refuse("{ why, urgency, blocks, blocked_by }.");
  const { why, urgency, blocks, blocked_by } = value as Record<string, unknown>;
  if (why !== undefined && !isText(why)) throw refuse("why is a sentence.");
  if (urgency !== undefined && !isUrgency(urgency)) throw refuse(`urgency is one of ${INBOX_PRIORITY_URGENCIES.join(", ")}.`);
  if (blocks !== undefined && !isTexts(blocks)) throw refuse("blocks is a list of names or ids.");
  if (blocked_by !== undefined && !isTexts(blocked_by)) throw refuse("blocked_by is a list of names or ids.");
  return {
    ...(why && oneLine(why) ? { why: oneLine(why) } : {}),
    ...(urgency ? { urgency } : {}),
    ...(blocks ? { blocks: priorityNames(blocks) } : {}),
    ...(blocked_by ? { blocked_by: priorityNames(blocked_by) } : {}),
  };
}

/** A computer before the `ranking` mark drops what a re-rank leaves out, so it is sent every field: `was` is its item as it stands. */
export const priorityLeavesOut = (given: InboxPriorityItemInput): boolean => given.why === undefined || given.urgency === undefined || given.blocks === undefined || given.blocked_by === undefined;
export const wholePriorityItem = (given: InboxPriorityItemInput, was: Pick<InboxRankedThread, "why" | "urgency" | "blocks" | "blocked_by"> | null): InboxPriorityItemInput =>
  was && was.why !== null && was.urgency !== null ? { why: was.why, urgency: was.urgency, blocks: was.blocks, blocked_by: was.blocked_by, ...given } : given;

function items(value: unknown): InboxPriorityItem[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, InboxPriorityItem>();
  for (const raw of value as (Partial<InboxPriorityItem> | null)[]) {
    if (!raw || !isInboxId("msg", raw.thread_id) || !isText(raw.at) || !isText(raw.why) || !isUrgency(raw.urgency)) continue;
    if (!isTexts(raw.blocks) || !isTexts(raw.blocked_by) || !isTexts(raw.waits)) continue;
    const { thread_id, at, why, urgency, blocks, blocked_by, waits, by, owner } = raw;
    out.set(thread_id, { thread_id, at, why, urgency, blocks, blocked_by, waits, ...(by && typeof by === "object" ? { by } : {}), ...(isText(owner) ? { owner } : {}) });
  }
  return [...out.values()];
}

/** A linked computer's ranked row, checked; null when it does not read as one. */
export function readRankedThread(value: unknown): InboxRankedThread | null {
  const r = value as Partial<InboxRankedThread> | null;
  if (!r || typeof r !== "object" || !isInboxId("msg", r.thread_id) || !isText(r.name) || !isText(r.project) || !isText(r.since)) return null;
  if (!isTexts(r.blocks) || !isTexts(r.blocked_by)) return null;
  const { thread_id, name, project, since, blocks, blocked_by, by, added } = r;
  return { thread_id, name, project, since, why: isText(r.why) ? r.why : null, urgency: isUrgency(r.urgency) ? r.urgency : null, blocks, blocked_by, ...(by && typeof by === "object" ? { by } : {}), ...(isText(added) ? { added } : {}) };
}

function fileOf(inboxDirPath: string): string {
  return join(inboxDirPath, INBOX_PRIORITY_FILE);
}

function entries(value: unknown): InboxPriorityEntry[] {
  if (!Array.isArray(value)) return [];
  const out: InboxPriorityEntry[] = [];
  const seen = new Set<string>();
  for (const item of value as unknown[]) {
    const entry = item as { thread_id?: unknown; at?: unknown; by?: unknown; by_person?: unknown } | null;
    if (!entry || typeof entry !== "object" || !isInboxId("msg", entry.thread_id) || typeof entry.at !== "string") continue;
    if (seen.has(entry.thread_id)) continue;
    seen.add(entry.thread_id);
    const by = entry.by && typeof entry.by === "object" && !Array.isArray(entry.by) ? (entry.by as InboxLineBy) : null;
    out.push({ thread_id: entry.thread_id, at: entry.at, ...(by ? { by } : entry.by_person === true ? { by_person: true as const } : {}) });
  }
  return out;
}

/** The state on disk. A file that does not parse reads as empty; a bad or repeated entry is skipped. */
export function readInboxPriority(inboxDirPath: string): InboxPriorityState {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(fileOf(inboxDirPath), "utf8"));
  } catch {
    return EMPTY;
  }
  const file = value as { v?: unknown; threads?: unknown; off?: unknown; items?: unknown; added?: unknown } | null;
  if (!file || typeof file !== "object" || file.v !== 1) return EMPTY;
  return { threads: entries(file.threads), off: entries(file.off), items: items(file.items), added: entries(file.added) };
}

/**
 * What priority.json holds before a write: nothing, a v1 file, a file this
 * Plannotator cannot read, or a newer version's file. readInboxPriority reads
 * the last two as empty, so a write must never simply replace them.
 */
function fileState(inboxDirPath: string): "missing" | "ok" | "bad" | "newer" {
  let raw: string;
  try {
    raw = readFileSync(fileOf(inboxDirPath), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "bad";
  }
  try {
    const file = JSON.parse(raw) as { v?: unknown } | null;
    if (!file || typeof file !== "object" || Array.isArray(file)) return "bad";
    if (typeof file.v === "number" && file.v > 1) return "newer";
    return file.v === 1 ? "ok" : "bad";
  } catch {
    return "bad";
  }
}

/**
 * Write the state whole (temp, then rename), 0600. A newer version's file is
 * refused (`priority_newer`), never replaced; a file that cannot be read is
 * moved aside first, so nothing of the person's is lost. Every list empty
 * removes the file.
 */
export function writeInboxPriority(inboxDirPath: string, state: InboxPriorityState): void {
  const path = fileOf(inboxDirPath);
  const was = fileState(inboxDirPath);
  if (was === "newer") throw new InboxError("priority_newer", "A newer Plannotator keeps your Priority here: update this one to change it.");
  if (was === "bad") {
    try {
      renameSync(path, `${path}.unreadable-${Date.now()}`);
    } catch {
      // Gone already, or not movable: the write below says which.
    }
  }
  if (state.threads.length === 0 && state.off.length === 0 && state.items.length === 0 && state.added.length === 0) {
    try {
      unlinkSync(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    return;
  }
  const wire = (list: readonly InboxPriorityEntry[]) => list.map(({ thread_id, at, by, by_person }) => ({ thread_id, at, ...(by ? { by } : by_person ? { by_person } : {}) }));
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, threads: wire(state.threads), off: wire(state.off), ...(state.items.length > 0 ? { items: state.items } : {}), ...(state.added.length > 0 ? { added: wire(state.added) } : {}) })}\n`, { mode: 0o600 });
  // `mode` applies only when the file is created: a temp file a crash left keeps its old mode.
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

/** The checks on an Undo's `restore`: `{ at, off_at }`, each an ISO time or null. */
export function checkInboxPriorityRestore(value: unknown): InboxPriorityBefore {
  const restore = value as { at?: unknown; off_at?: unknown } | null;
  const time = (v: unknown) => v === null || (typeof v === "string" && v.length <= 64 && !Number.isNaN(Date.parse(v)));
  if (!restore || typeof restore !== "object" || Array.isArray(restore) || !time(restore.at) || !time(restore.off_at)) {
    throw new InboxError("validation_error", "restore: { at, off_at }, each an ISO time or null.", { field: "restore" });
  }
  return { at: restore.at as string | null, off_at: restore.off_at as string | null };
}
