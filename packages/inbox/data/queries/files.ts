import { replaceEqualDeep } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxAnnotationRecord, InboxThread } from '@plannotator/core/inbox-types';
import { inboxApi, type AttachmentsModel, type InboxEvent } from '../../api';
import { machineOf } from '../../inboxUrl';
import { createSignal, type Signal } from '../../signal';
import { noteThreadMarks } from '../artifactMarks';

/**
 * The open threads' files are stale: each pane showing a thread reads its files again (a verdict on a file refused
 * because the file changed since it was drawn, AttachmentApproval.tsx). Only the files: no window event.
 */
export const threadFilesStale: Signal = createSignal();

/**
 * Every place in this window that shows a thread's files and comments: its pane, and a passed-up question's card in a
 * coordinator's chat. They are one draft, so a comment made, changed or removed in one shows in the others at once.
 */
interface ShownFiles {
  threadId: string;
  model: () => AttachmentsModel | null;
  change: (update: (records: InboxAnnotationRecord[]) => InboxAnnotationRecord[]) => void;
  load: () => Promise<void>;
}
const shown = new Set<ShownFiles>();
const placesOf = (threadId: string) => [...shown].filter((place) => place.threadId === threadId);
/** The thread's files and comments as this window has them, or null when nothing here shows them. */
export const shownThreadFiles = (threadId: string): AttachmentsModel | null => placesOf(threadId).map((place) => place.model()).find((model) => model !== null) ?? null;
/** A place here has new files or comments of its thread (`shownThreadFiles`). */
export const shownFilesChanged: Signal = createSignal();
/** Something a read could find moved: a file or image (it may have changed on disk), a comment waiting for a Send. Not read yet: yes. */
const canMove = (model: AttachmentsModel | null): boolean =>
  model === null || model.attachments.length > 0 || (model.inline_images?.length ?? 0) > 0 || model.annotations.length > 0;
/** Whether a message that brings no file can have moved the files and comments shown for its thread. */
export const threadFilesCanMove = (threadId: string): boolean => {
  const places = placesOf(threadId);
  return places.length === 0 || places.some((place) => canMove(place.model()));
};
/** Asks that come together (a send's record, its answer, a thread read) make one read. */
const FILES_GATHER_MS = 60;

/** Read them again wherever they show: a Send took its comments. */
export const rereadThreadFiles = async (threadId: string): Promise<void> => void (await Promise.all(placesOf(threadId).map((place) => place.load())));

/** The record is a new message that sends a file these files hold too (the same path): it may have changed on disk. */
export const sendsFileOf = (files: AttachmentsModel | null, event: InboxEvent | null): boolean =>
  event?.kind === 'message' && event.first === true && !!event.message.attachments?.some((sent) => files?.attachments.some((file) => file.path === sent.path));

/** Another thread on the same computer sent a file shown here: read it again, so an "Approved" never stands for newer bytes. */
export function rereadFilesSentElsewhere(event: InboxEvent | null, machine: string | null): void {
  if (event?.kind !== 'message') return;
  for (const place of shown) {
    if (place.threadId !== event.message.thread_id && (machineOf(place.threadId) ?? null) === machine && sendsFileOf(place.model(), event)) void place.load();
  }
}

/**
 * The held copy of a coordinator chat's files: the chat waited for them before it drew (coordinator/chatReady.ts), and
 * opens with them the next time. Only those threads: any other thread reads its files fresh each time it opens, so a
 * comment removed or sent meanwhile never shows again. Kept as new as the last read or change here.
 */
const held = new Map<string, AttachmentsModel>();
export const heldThreadFiles = (threadId: string): AttachmentsModel | undefined => held.get(threadId);
/** One read of a thread's files into the held copy. */
export const readThreadFiles = (threadId: string): Promise<AttachmentsModel> => inboxApi.attachments(threadId).then((next) => (held.set(threadId, next), noteThreadMarks(threadId, next), next));

export function useThreadAttachments(threadId: string, revision: unknown, again: number, signal: Signal | null = null) {
  const [model, setModel] = useState<AttachmentsModel | null>(() => held.get(threadId) ?? null);
  /** The last read failed (the model stays as it was): a file still waiting on the read stops waiting (Thread.tsx). */
  const [failed, setFailed] = useState(false);
  const latest = useRef(model);
  latest.current = model;
  // Only the latest read draws. An older one answering late is stale: for the thread the pane showed before (a quick A, B, A
  // drew B's files on A until the next read), or an earlier read of this thread replacing a newer one.
  const asked = useRef(0);
  /** A comment changed here while a read was on its way: that read may not have it, so it is read again. */
  const changes = useRef(0);
  const load = useCallback(async (): Promise<void> => {
    const n = ++asked.current;
    const before = changes.current;
    try {
      const next = await inboxApi.attachments(threadId);
      noteThreadMarks(threadId, next);
      if (held.has(threadId)) held.set(threadId, next);
      if (n !== asked.current) return;
      if (before !== changes.current) return load();
      setModel((current) => (current === null ? next : current.serverSession === next.serverSession ? replaceEqualDeep(current, next) : current));
      setFailed(false);
    } catch {
      if (n !== asked.current) return;
      setFailed(true);
    }
  }, [threadId]);
  useEffect(() => {
    setModel(held.get(threadId) ?? null);
    setFailed(false);
  }, [threadId]);
  useEffect(() => {
    void load();
  }, [load, revision, again]);
  useEffect(() => {
    const onFocus = () => { if (canMove(latest.current)) void load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let before = 0;
    const stop = signal?.subscribe(() => {
      before = asked.current;
      timer ??= setTimeout(() => {
        timer = null;
        // A read that went out since has it already.
        if (asked.current === before) void load();
      }, FILES_GATHER_MS);
    });
    return () => {
      stop?.();
      if (timer) clearTimeout(timer);
    };
  }, [signal, load]);
  useEffect(() => threadFilesStale.subscribe(() => void load()), [load]);
  useEffect(() => shownFilesChanged.emit(), [model]);
  useEffect(() => {
    const place: ShownFiles = {
      threadId,
      model: () => latest.current,
      change: (update) => {
        const now = latest.current?.annotations;
        const next = now && update(now);
        if (now && next && next.length === now.length && next.every((record, i) => record === now[i])) return;
        changes.current += 1;
        const kept = held.get(threadId);
        if (kept) held.set(threadId, { ...kept, annotations: update(kept.annotations) });
        setModel((current) => (current ? { ...current, annotations: update(current.annotations) } : current));
      },
      load,
    };
    shown.add(place);
    return () => void shown.delete(place);
  }, [threadId, load]);
  const patch = useCallback((update: (records: InboxAnnotationRecord[]) => InboxAnnotationRecord[]) => placesOf(threadId).forEach((place) => place.change(update)), [threadId]);
  const saveRecord = useCallback(
    (record: InboxAnnotationRecord) => patch((list) => [...list.filter((r) => r.id !== record.id), record]),
    [patch],
  );
  const dropRecord = useCallback((id: string) => patch((list) => list.filter((r) => r.id !== id)), [patch]);
  const removeComment = useCallback(async (id: string) => {
    await inboxApi.removeAnnotation(id);
    dropRecord(id);
    return true;
  }, [dropRecord]);
  /** After the person's Send: only the comments it took move. */
  const loadSent = useCallback(async (): Promise<void> => {
    if (!latest.current || latest.current.annotations.length > 0) await load();
  }, [load]);
  return { model, failed, load, loadSent, patch, saveRecord, dropRecord, removeComment };
}

/** A comment saved (or gone) where no pane made the write: every place showing its thread shows it. */
export const saveShownRecord = (record: InboxAnnotationRecord): void => placesOf(record.thread_id).forEach((place) => place.change((list) => [...list.filter((r) => r.id !== record.id), record]));
export const dropShownRecord = (threadId: string, id: string): void => placesOf(threadId).forEach((place) => place.change((list) => list.filter((r) => r.id !== id)));

type FileCarrier = InboxThread['messages'][number];
// A verdict on a file the agent asked to approve changes where that file stands (its tile, its header): read again.
const carriesFiles = (m: FileCarrier) => (m.attachments?.length ?? 0) > 0 || (m.inline_images?.length ?? 0) > 0 || !!m.attachment_verdict;
const filesOf = (m: FileCarrier) => JSON.stringify([m.attachments ?? null, m.inline_images ?? null, m.attachment_verdict ?? null, m.approval_waits ?? null]);

export function sameThreadFiles(before: InboxThread, after: InboxThread): boolean {
  if (before === after) return true;
  if (before.thread_id !== after.thread_id) return false;
  const was = new Map(before.messages.filter(carriesFiles).map((m) => [m.id, m] as const));
  const now = after.messages.filter(carriesFiles);
  if (now.length !== was.size) return false;
  // The archive ends the wait of a file a Mark read already set aside.
  if ((before.resolved_at === null) !== (after.resolved_at === null) && now.some((m) => m.attachments?.some((a) => a.needs_approval))) return false;
  return now.every((m) => {
    const b = was.get(m.id);
    return b !== undefined && (b === m || filesOf(b) === filesOf(m));
  });
}
