/**
 * Key, Archived and Trash in the window (core inbox-artifact-marks.ts). A thread's marks come with its files
 * (`artifact_marks` on `/threads/:id/attachments`); a press goes to the thread's own machine (a linked one through the
 * forward and its outbox) and says so with the Undo toast. Every place that draws an artifact reads the same marks.
 */

import { useSyncExternalStore } from 'react';
import { inboxFileAwayWords, type InboxArtifactRowMark } from '@plannotator/core/inbox-artifact-marks';
import { InboxHeldError, post } from '../api';
import { inboxUrl, linkedMachineFacts, machineOf, selfMachineId } from '../inboxUrl';
import { threadFilesStale } from './queries/files';

/** One artifact of a thread as its files' read says: every send of it (`ids`, the newest last), its twin, its marks. */
export type ThreadArtifactMark = InboxArtifactRowMark & { key: string; ids: string[]; also: string[] };

const byThread = new Map<string, ThreadArtifactMark[]>();
const heard = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** A thread's files were read: their marks with them (an older Inbox sends none). */
export function noteThreadMarks(threadId: string, model: unknown): void {
  const marks = (model as { artifact_marks?: unknown } | null)?.artifact_marks;
  if (!Array.isArray(marks)) return;
  // Only a real change re-draws: every read of a thread's files lands here, and the Wall reads its page again on a change.
  const text = JSON.stringify(marks);
  if (heard.get(threadId) === text) return;
  heard.set(threadId, text);
  byThread.set(threadId, marks as ThreadArtifactMark[]);
  changed();
}

/** Re-draws on any change of marks here; the thread's marks. */
export function useThreadMarks(threadId: string | null): ThreadArtifactMark[] {
  useSyncExternalStore(subscribe, () => version);
  return (threadId && byThread.get(threadId)) || [];
}

/** Re-draws on any change of marks (the Wall reads its page again). */
export function useMarksVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** The sends a trash ended in a thread (`cut`): a later send of the same file is its own artifact, as the server keys it. */
export function artifactEnds(threadId: string | undefined): ReadonlySet<string> {
  const marks = threadId ? byThread.get(threadId) : undefined;
  return new Set((marks ?? []).flatMap((m) => (m.cut ? m.ids.slice(-1) : [])));
}

/** A file in the trash or removed, in any thread this window read: nothing of it is drawn, even what is in memory, only its line. */
export function useFileAway(fileId: string): { mark: ThreadArtifactMark; threadId: string } | null {
  useSyncExternalStore(subscribe, () => version);
  return fileAwayOf(fileId);
}

/** `useFileAway` for a list, read under `useMarksVersion`. */
export function fileAwayOf(fileId: string): { mark: ThreadArtifactMark; threadId: string } | null {
  for (const [threadId, marks] of byThread) {
    const mark = markOfFile(marks, fileId);
    if (mark?.removed_at || mark?.trashed_at) return { mark, threadId };
  }
  return null;
}

/** The artifact a file of a message belongs to. */
export function markOfFile(marks: readonly ThreadArtifactMark[], fileId: string): ThreadArtifactMark | null {
  return marks.find((m) => m.ids.includes(fileId) || m.also.includes(fileId)) ?? null;
}

/** What a message's file says of its artifact: "In trash", "Removed Dec 18", "Version 1 · newer below"; null for none. */
export function fileMarkLine(mark: ThreadArtifactMark | null, fileId: string): string | null {
  if (!mark) return null;
  const away = inboxFileAwayWords(mark);
  if (away) return away;
  const at = mark.ids.indexOf(fileId);
  return at >= 0 && at < mark.ids.length - 1 ? `Version ${at + 1} · newer below` : null;
}

/**
 * Whether a file of this thread can go to the trash here: a thread of this machine, or of a linked one whose Inbox
 * keeps marks (mark `artifact-marks`). An older one is offered no Trash, so its files stay.
 */
export function trashable(threadId: string): boolean {
  const machine = machineOf(threadId);
  if (machine === null || machine === selfMachineId()) return true;
  return linkedMachineFacts(machine)?.marks.includes('artifact-marks') ?? false;
}

type Say = (toast: { icon: 'check'; lead: string; detail?: string; onUndo?: () => void }) => void;
let sayToast: Say | null = null;
type Refused = (cause: unknown, words?: { fallback: string; gone: string }) => void;
let sayError: Refused | null = null;
/** App's toasts: the Undo toast, and the error and held toasts (returns the forget). */
export function sayArtifactMarks(toast: Say, error: Refused): () => void {
  sayToast = toast;
  sayError = error;
  return () => {
    if (sayToast === toast) sayToast = null;
  };
}

async function send(threadId: string, body: Record<string, unknown>, path = '/artifact-marks', words?: Parameters<Refused>[1]): Promise<boolean> {
  try {
    await post(inboxUrl(path, undefined, machineOf(threadId)), body);
    return true;
  } catch (cause) {
    sayError?.(cause, words);
    return cause instanceof InboxHeldError;
  } finally {
    threadFilesStale.emit();
    changed();
  }
}

/**
 * Trash pressed in this window, by artifact key: the Wall leaves the tile out at once. A press stays until a read that
 * began after its write was answered is drawn (`wallReadAt`), and goes at once when the write is refused.
 */
const pressed = new Map<string, { trashed: boolean; answered: number }>();
let wallReads = 0;
/** The Wall's rows less the tiles trashed here that its read may not know of yet. */
export function withoutPressedTrash<T extends { key: string }>(rows: readonly T[]): T[] {
  return rows.filter((row) => pressed.get(row.key)?.trashed !== true);
}
/** The Wall starts a read: call the answer when its rows are drawn. */
export function wallReadAt(): () => void {
  const at = ++wallReads;
  return () => {
    for (const [key, press] of pressed) if (press.answered < at) pressed.delete(key);
  };
}

const TRASH_REFUSED = { fallback: 'The file was not moved to Trash.', gone: 'This file is no longer in its thread.' };

/** Move to trash or Restore: one press, the Undo toast after a trash. */
export async function setTrashed(threadId: string, key: string, name: string, trashed: boolean): Promise<boolean> {
  const marks = byThread.get(threadId);
  if (marks) byThread.set(threadId, marks.map((m) => (m.key === key ? { ...m, trashed_at: trashed ? new Date().toISOString() : undefined } : m)));
  heard.delete(threadId);
  const press = { trashed, answered: Infinity };
  pressed.set(key, press);
  changed();
  const ok = await send(threadId, { thread_id: threadId, key, trashed }, undefined, trashed ? TRASH_REFUSED : undefined);
  if (pressed.get(key) === press) {
    if (ok) press.answered = wallReads;
    else {
      pressed.delete(key);
      changed();
    }
  }
  if (ok && trashed) sayToast?.({ icon: 'check', lead: 'Moved to trash', detail: name, onUndo: () => void setTrashed(threadId, key, name, false) });
  return ok;
}

/** Empty trash: each machine's own, naming what this window showed there (so a held one empties nothing newer). */
export async function emptyTrash(rows: readonly { key: string; thread_id: string }[]): Promise<void> {
  const machines = new Map<string, { thread: string; keys: string[] }>();
  for (const row of rows) {
    const machine = machineOf(row.thread_id) ?? '';
    const entry = machines.get(machine) ?? { thread: row.thread_id, keys: [] };
    entry.keys.push(row.key);
    machines.set(machine, entry);
  }
  await Promise.all([...machines.values()].map(({ thread, keys }) => send(thread, { keys }, '/trash/empty')));
}
