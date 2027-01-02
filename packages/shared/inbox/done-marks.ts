/**
 * Plannotator Inbox: the person's Done and Not done (core inbox-done.ts `InboxDoneMark`), one per thread.
 *
 *   inbox/done-marks.json   { v: 1, marks: [{ thread_id, done, at, press, read_seq, undo }] }, 0600, written whole
 *
 * A file outside the store's JSONL, like Priority: only the list reads it, nothing that routes or answers an agent
 * does. `undo` is what the press changed, so its Undo needs no answer kept in a window (a press held for another
 * computer never gets one). A deleted thread's mark is dropped at the next load.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInboxId, type InboxDoneMark, type InboxPriorityBefore } from "@plannotator/core/inbox-types";
import type { InboxStore } from "./store";
import { InboxError } from "./schema";

export const INBOX_DONE_MARKS_FILE = "done-marks.json";

export interface InboxDoneRecord extends InboxDoneMark {
  /** The press that made it: its retry changes nothing, and its Undo takes back this one only. */
  press: string;
  /** The Mark read this Done made: Not done opens the questions it closed again. */
  read_seq: number | null;
  undo: InboxDoneUndo;
}

interface InboxDoneUndo {
  /** The mark before the press, with its own `undo`: a window offers the Undo of several presses at once. */
  mark: (Omit<InboxDoneRecord, "undo"> & { undo?: InboxDoneUndo }) | null;
  /** What Done did to the read mark: made one, only looked, or nothing. Not done: `reopened` when it opened questions. */
  read: "read" | "looked" | "reopened" | null;
  priority: InboxPriorityBefore | null;
  snooze: { until: string; at: string } | null;
}

const NOTHING: InboxDoneUndo = { mark: null, read: null, priority: null, snooze: null };
/** How many presses back a mark can be undone. */
const UNDO_DEPTH = 10;

const isRecord = (value: unknown): value is InboxDoneRecord & { thread_id: string } => {
  const mark = value as Partial<InboxDoneRecord> & { thread_id?: unknown };
  return !!mark && typeof mark === "object" && isInboxId("msg", mark.thread_id) && typeof mark.done === "boolean" && typeof mark.at === "string" && !Number.isNaN(Date.parse(mark.at)) && typeof mark.press === "string" && !!mark.undo && typeof mark.undo === "object";
};

/** The marks on disk, by thread. A file that does not parse, or a newer version's, reads as none. */
export function readInboxDoneMarks(dir: string): Map<string, InboxDoneRecord> {
  try {
    const file = JSON.parse(readFileSync(join(dir, INBOX_DONE_MARKS_FILE), "utf8")) as { v?: unknown; marks?: unknown };
    if (file?.v !== 1 || !Array.isArray(file.marks)) return new Map();
    return new Map(file.marks.filter(isRecord).map(({ thread_id, ...mark }) => [thread_id, mark]));
  } catch {
    return new Map();
  }
}

export function writeInboxDoneMarks(dir: string, marks: ReadonlyMap<string, InboxDoneRecord>): void {
  const path = join(dir, INBOX_DONE_MARKS_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, marks: [...marks].map(([thread_id, mark]) => ({ thread_id, ...mark })) })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

function rootOf(store: InboxStore, threadId: string) {
  const root = store.message(threadId);
  if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  return root;
}

/**
 * The person moves a thread to Done. It is read, its waiting questions set aside as Mark read does (the agent told
 * once), its snooze over, and it leaves Priority.
 */
export function pressDone(store: InboxStore, threadId: string, press: string): void {
  const kept = store.doneMark(threadId);
  if (kept?.press === press) return;
  const before = rootOf(store, threadId);
  const snooze = store.snoozes().find((entry) => entry.thread_id === threadId);
  store.markRead(threadId, true);
  const after = rootOf(store, threadId);
  const read = after.person_read_seq !== before.person_read_seq ? "read" : after.person_seen_seq !== before.person_seen_seq ? "looked" : null;
  const priority = store.setPriority(threadId, false);
  store.setDoneMark(threadId, {
    done: true,
    press,
    read_seq: after.person_read_seq ?? null,
    undo: { mark: undoable(kept), read, priority, snooze: snooze ? { until: snooze.until, at: snooze.at } : null },
  });
}

/** The person takes a thread out of Done. The questions their Done closed are open again, as Unarchive opens the archive's. */
export function pressNotDone(store: InboxStore, threadId: string, press: string): void {
  const kept = store.doneMark(threadId);
  if (kept?.press === press) return;
  const root = rootOf(store, threadId);
  const reopens = kept?.done === true && kept.read_seq !== null && root.person_read_seq === kept.read_seq && store.readClosedQuestions(threadId);
  // Held like Mark unread's, so an Undo in time tells the agent nothing.
  if (reopens) store.markRead(threadId, false, true);
  store.setDoneMark(threadId, { done: false, press, read_seq: null, undo: { mark: undoable(kept), read: reopens ? "reopened" : null, priority: null, snooze: null } });
}

/** Undo of one press: everything it changed as it was. False when another press came since, or it never landed. */
export function undoDonePress(store: InboxStore, threadId: string, press: string): boolean {
  const kept = store.doneMark(threadId);
  if (kept?.press !== press) return false;
  const { mark, read, priority, snooze } = kept.undo;
  if (read === "read") store.markRead(threadId, false);
  else if (read === "looked") store.takeLookBack(threadId);
  else if (read === "reopened") store.markRead(threadId, true);
  if (priority) store.restorePriority(threadId, priority);
  if (snooze) store.setHeldSnooze(threadId, snooze.until, snooze.at);
  const readSeq = read === "reopened" ? (rootOf(store, threadId).person_read_seq ?? null) : (mark?.read_seq ?? null);
  store.setDoneMark(threadId, mark && { ...mark, read_seq: readSeq, undo: mark.undo ?? NOTHING }, mark?.at);
  return true;
}

function undoable(mark: InboxDoneUndo["mark"], depth = UNDO_DEPTH): InboxDoneUndo["mark"] {
  if (!mark) return null;
  const { undo = NOTHING, ...rest } = mark;
  return depth > 1 ? { ...rest, undo: { ...undo, mark: undoable(undo.mark, depth - 1) } } : rest;
}
