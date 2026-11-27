/**
 * The `[[` thread picker on a reply's field (issue #4102): the rules are threadPicker.ts', the list is
 * ThreadPickerMenu's, and a pick goes through the reply's thread mentions (replyMentions.tsx `replaceWithMention`), so
 * it is the same mention a drag or "Mention in reply" puts in. The skill list's keys: nothing is active until arrowed
 * onto, so Enter, Tab and Mod+Enter keep their meaning; with a row active Enter or Tab picks it; Escape closes it.
 *
 * The threads: every open thread the list holds (all projects, every linked machine's), and the newest archived ones
 * (every machine's), read once when the list first opens and kept a minute.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { useInboxQueryClient } from './data/client';
import { useListModel } from './data/queries/list';
import { selfMachineId } from './inboxUrl';
import { knownMentionRef, mentionRefOf, mentionTitleOf, noteMentionRefs } from './data/threadMentionRefs';
import { mentionsFor, type MentionRef } from './threadMentions';
import { findThreadTrigger, pickableThreads, type PickableThread, type ThreadPick } from './threadPicker';

/** How many archived threads the list can offer: the archived read's most (newest archived first). */
export const THREAD_PICKER_ARCHIVED = 200;

export interface ThreadPickerMenuState {
  picks: readonly ThreadPick[];
  /** Each pick's list row, for its mark and time. */
  rows: ReadonlyMap<string, InboxListRow>;
  activeIndex: number | null;
  /** The reply's project: a row names its project only when it is another. */
  replyProject: string | null;
  /** Index of the `[[` the list is open on. */
  start: number;
}

const pickable = (row: InboxListRow, archived: boolean): PickableThread => ({
  id: row.thread_id,
  title: mentionTitleOf(row),
  project: row.project?.name ?? null,
  // Only a linked machine's: this machine's own rows name no machine.
  ...(row.machine && row.machine !== selfMachineId() ? { machine: row.machine } : {}),
  archived,
  at: row.last_at,
});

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
  const list = useListModel(client);
  const [caret, setCaret] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const trigger = useMemo(() => (replyThread !== undefined && caret !== null ? findThreadTrigger(text, caret) : null), [replyThread, text, caret]);

  // Read once the list first opens (not for every reply box on screen), then kept a minute for every box.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (trigger) setWanted(true);
  }, [trigger]);
  const archived = useQuery({
    queryKey: ['inbox', 'thread-picker', 'archived'],
    queryFn: () => inboxApi.archived({ limit: THREAD_PICKER_ARCHIVED, machines: true }),
    enabled: wanted,
    staleTime: 60_000,
    gcTime: 60_000,
  }, client);

  const rows = useMemo(() => {
    const byId = new Map<string, InboxListRow>();
    const threads: PickableThread[] = [];
    const add = (row: InboxListRow, isArchived: boolean) => {
      if (byId.has(row.thread_id)) return;
      byId.set(row.thread_id, row);
      threads.push(pickable(row, isArchived));
    };
    for (const section of list?.sections ?? []) for (const row of section.threads) add(row, false);
    for (const row of list?.snoozed ?? []) add(row, false);
    for (const row of archived.data?.threads ?? []) add(row, true);
    return { byId, threads };
  }, [list, archived.data]);

  const replyProject = useMemo(() => (trigger && replyThread !== undefined ? (knownMentionRef(client, replyThread)?.project ?? null) : null), [client, list, replyThread, trigger !== null]);
  const picks = useMemo(() => {
    if (!trigger || replyThread === undefined) return [];
    const mentioned = new Set(mentionsFor(replyThread, text).map((m) => m.thread_id));
    return pickableThreads(rows.threads, { query: trigger.query, replyThread, replyProject, mentioned });
  }, [replyProject, replyThread, rows.threads, text, trigger]);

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
  useEffect(() => setActiveIndex(null), [triggerStart, triggerQuery]);
  const active = activeIndex !== null && activeIndex < picks.length ? activeIndex : null;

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
      setActiveIndex(null);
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
          if (e.key === 'ArrowDown') setActiveIndex(active === null ? 0 : (active + 1) % picks.length);
          else setActiveIndex(active === null ? picks.length - 1 : (active - 1 + picks.length) % picks.length);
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
          setActiveIndex(null);
          setDismissedStart(trigger.start);
          return true;
        default:
          return false;
      }
    },
    [active, open, picks.length, select, trigger],
  );

  const menu: ThreadPickerMenuState | null = open ? { picks, rows: rows.byId, activeIndex: active, replyProject, start: trigger.start } : null;
  return { menu, onKeyDown, onSelect: readCaret, select };
}
