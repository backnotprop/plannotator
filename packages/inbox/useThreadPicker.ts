/**
 * The `[[` thread picker on a reply's field (issue #4102): the rules are threadPicker.ts', the list is
 * ThreadPickerMenu's, and a pick goes through the reply's thread mentions (replyMentions.tsx `replaceWithMention`), so
 * it is the same mention a drag or "Mention in reply" puts in. The skill list's keys: nothing is active until arrowed
 * onto, so Enter, Tab and Mod+Enter keep their meaning; with a row active Enter or Tab picks it; Escape closes it.
 *
 * The threads: every open thread the list holds (all projects, every linked machine's), and the newest archived ones
 * (every machine's), read once when the list first opens, kept a minute, and read again by a fresh `[[` after that. The list is read only while a `[[` is typed, so an idle field does no work for it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { useInboxQueryClient } from './data/client';
import { heldList } from './data/queries/list';
import { selfMachineId } from './inboxUrl';
import { mentionRefOf, noteMentionRefs } from './data/threadMentionRefs';
import { heldThread } from './data/queries/thread';
import { INBOX_REPLY_MENTIONS_MAX } from '@plannotator/core/inbox-thread-mention';
import { mentionsFor, type MentionRef } from './threadMentions';
import { findThreadTrigger, pickableThreads, type PickableThread, type ThreadPick } from './threadPicker';

/** How many archived threads the list can offer: the archived read's most (newest archived first). */
export const THREAD_PICKER_ARCHIVED = 200;
/** The picker's own archived read, apart from the Archived group's (which reads only while that group is open). */
const THREAD_PICKER_ARCHIVED_KEY = ['inbox', 'thread-picker', 'archived'] as const;
const NO_ROWS: { byId: ReadonlyMap<string, InboxListRow>; threads: readonly PickableThread[] } = { byId: new Map(), threads: [] };

export interface ThreadPickerMenuState {
  picks: readonly ThreadPick[];
  /** Each pick's list row, for its mark and time. */
  rows: ReadonlyMap<string, InboxListRow>;
  activeIndex: number | null;
  /** The reply's project id: a row names its project only when it is another. */
  replyProjectId: string | null;
  /** Index of the `[[` the list is open on. */
  start: number;
}

/** A list or archived row as the picker's thread: its machine by the mention's own rule (`mentionRefOf`), named only when linked. */
function toPickableThread(row: InboxListRow, archived: boolean): PickableThread {
  const ref = mentionRefOf(row);
  return {
    id: ref.id,
    title: ref.title,
    project: ref.project ?? null,
    projectId: row.project?.id ?? null,
    ...(ref.machine && ref.machine !== selfMachineId() ? { machine: ref.machine } : {}),
    archived,
    at: row.last_at,
  };
}

export function useThreadPicker(options: {
  text: string;
  fieldRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The thread the reply answers; absent: the field takes no thread mentions and nothing here runs. */
  replyThread: string | undefined;
  /** Put the mention in place of `[from, to)` (the typed `[[query`). */
  replace: (ref: MentionRef, from: number, to: number) => void;
}) {
  const { text, fieldRef, replyThread, replace } = options;
  const client = useInboxQueryClient();
  const [caret, setCaret] = useState<number | null>(null);
  // The row arrowed onto, by thread: a list that changes under it (a read landing) never moves the pick to another.
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const trigger = useMemo(() => {
    if (replyThread === undefined || caret === null) return null;
    const found = findThreadTrigger(text, caret);
    if (!found) return null;
    const standing = mentionsFor(replyThread, text);
    // A reply keeps at most INBOX_REPLY_MENTIONS_MAX mentions (core): past that a pick could not stand, so no list.
    if (standing.length >= INBOX_REPLY_MENTIONS_MAX) return null;
    // A `[[` inside a mention's label (a title can hold one) is that mention's words, never a query.
    const end = found.start + 2 + found.query.length;
    if (standing.some((m) => found.start < m.at + m.label.length && end > m.at)) return null;
    return found;
  }, [replyThread, text, caret]);
  const triggered = trigger !== null;
  // The list as the window holds it, read only while a `[[` is typed: an idle field holds no list subscription and
  // does no per-row work. Every keystroke renders the field, so the list read here is the window's latest.
  const list = triggered ? heldList(client) : null;

  // Read once the list first opens (not for every reply box on screen), then kept a minute for every box; a fresh
  // `[[` after that minute reads it again, so a thread archived meanwhile is offered.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (trigger) setWanted(true);
  }, [trigger]);
  const archived = useQuery({
    queryKey: THREAD_PICKER_ARCHIVED_KEY,
    queryFn: () => inboxApi.archived({ limit: THREAD_PICKER_ARCHIVED, machines: true }),
    enabled: wanted,
    staleTime: 60_000,
    gcTime: 60_000,
  }, client);
  const triggerStartAt = trigger?.start ?? null;
  useEffect(() => {
    if (triggerStartAt !== null && archived.isStale && !archived.isFetching) void client.invalidateQueries({ queryKey: THREAD_PICKER_ARCHIVED_KEY, exact: true });
    // Only a new `[[` asks: typing on in one query never reads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggerStartAt]);

  const rows = useMemo(() => {
    // Nothing for an idle field, though the archived read is in the cache it shares with every other field.
    if (!triggered) return NO_ROWS;
    const byId = new Map<string, InboxListRow>();
    const threads: PickableThread[] = [];
    const add = (row: InboxListRow, isArchived: boolean) => {
      if (byId.has(row.thread_id)) return;
      byId.set(row.thread_id, row);
      threads.push(toPickableThread(row, isArchived));
    };
    for (const section of list?.sections ?? []) for (const row of section.threads) add(row, false);
    for (const row of list?.snoozed ?? []) add(row, false);
    for (const row of archived.data?.threads ?? []) add(row, true);
    return { byId, threads };
  }, [triggered, list, archived.data]);

  // The reply's own project, by id (two projects can share a name): its row in the list, else the open thread's own
  // read. A new list read can bring it, hence `rows`.
  const replyProjectId = useMemo(() => {
    if (!triggered || replyThread === undefined) return null;
    const held = heldThread(client, replyThread);
    return rows.byId.get(replyThread)?.project?.id ?? held?.row?.project?.id ?? held?.thread.project?.id ?? null;
  }, [client, rows, replyThread, triggered]);
  const picks = useMemo(() => {
    if (!trigger || replyThread === undefined) return [];
    const mentioned = new Set(mentionsFor(replyThread, text).map((m) => m.thread_id));
    return pickableThreads(rows.threads, { query: trigger.query, replyThread, replyProjectId, mentioned });
  }, [replyProjectId, replyThread, rows.threads, text, trigger]);

  const open = trigger !== null && picks.length > 0 && trigger.start !== dismissedStart;
  const lastStart = useRef<number | null>(null);
  useEffect(() => {
    const start = trigger?.start ?? null;
    if (start !== lastStart.current) {
      lastStart.current = start;
      setDismissedStart(null);
    }
  }, [trigger]);
  const triggerStart = trigger?.start ?? null;
  const triggerQuery = trigger?.query ?? null;
  useEffect(() => setActiveId(null), [triggerStart, triggerQuery]);
  // The arrowed thread's place now; gone from the list (archived, or another read): nothing is active.
  const activeAt = activeId === null ? -1 : picks.findIndex((p) => p.thread.id === activeId);
  const active = activeAt >= 0 ? activeAt : null;

  const readCaret = useCallback(() => {
    const el = fieldRef.current;
    setCaret(el && el.ownerDocument.activeElement === el ? el.selectionStart : null);
  }, [fieldRef]);

  const select = useCallback(
    (index: number) => {
      const picked = picks[index];
      const row = picked ? rows.byId.get(picked.thread.id) : undefined;
      if (!trigger || !picked || !row) return;
      const ref = mentionRefOf(row);
      // An archived row is in no list read: noted, so the draft's mention keeps its title and state.
      if (picked.thread.archived) noteMentionRefs([ref]);
      setActiveId(null);
      setDismissedStart(trigger.start);
      replace(ref, trigger.start, trigger.start + 2 + trigger.query.length);
      readCaret();
    },
    [picks, readCaret, replace, rows.byId, trigger],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open || !trigger) return false;
      if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowUp':
          e.preventDefault();
          {
            const next = e.key === 'ArrowDown' ? (active === null ? 0 : (active + 1) % picks.length) : active === null ? picks.length - 1 : (active - 1 + picks.length) % picks.length;
            setActiveId(picks[next]?.thread.id ?? null);
          }
          return true;
        case 'Enter':
        case 'Tab':
          if (active === null) return false;
          e.preventDefault();
          select(active);
          return true;
        case 'Escape':
          // Never a bare `[[`: the list opens on a letter, so Escape always has a list to close.
          e.preventDefault();
          e.stopPropagation();
          setActiveId(null);
          setDismissedStart(trigger.start);
          return true;
        default:
          return false;
      }
    },
    [active, open, picks, select, trigger],
  );

  const menu: ThreadPickerMenuState | null = open ? { picks, rows: rows.byId, activeIndex: active, replyProjectId, start: trigger.start } : null;
  return { menu, onKeyDown, onSelect: readCaret, select };
}
