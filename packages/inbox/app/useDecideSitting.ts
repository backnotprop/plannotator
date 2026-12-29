/**
 * Decision mode's sitting (approval "inbox-decision-mode"; Settings → Capabilities, on unless turned off): read when it
 * turns on and cleared when it turns off; a thread's "Decide these N", the sitting's queue, and opening and ending
 * one (focus back on what opened it). App holds the state.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { InboxDecision, InboxListRow } from '@plannotator/core/inbox-types';
import type { SettingsModel } from '../api';
import type { Route } from './route';
import { decideEntryShown } from '../decisions/entry';
import { batchTouches, decideKeyOf, DECISIONS_RETRY_MOST_MS, DECISIONS_RETRY_MS, threadDecisions, type DecisionWatch } from '../decisions/model';
import { machineOf } from '../inboxUrl';
import { readWithRetries } from '../decisions/readRetry';
import { viewerGone } from './decideViewer';
import { because } from '../readCauses';

/** A sitting waiting on its thread's decisions: tries, and the wait before the next (longer each time), as the sitting's thread read. */
export const SITTING_DECISIONS_TRIES = 3;
const SITTING_DECISIONS_RETRY_MS = 1_500;

/** The sitting: its thread, open or tucked into its pill; `startNonce`: a new start while it is open moves it to that card. */
export interface DecideSitting {
  globalQueue?: boolean;
  thread: string;
  title: string | null;
  tucked: boolean;
  /** Tucked to show a file beside the thread (a card's attached file, or a file its message names): back once it closes. */
  file?: boolean;
  /** Tucked under a picture's full screen viewer (decideViewer.ts): back once it closes, wherever that leaves. */
  viewer?: boolean;
  /** A coordinator disclosure requests just this worker question, even if more arrive while it is open. */
  question?: string;
  start: string | null;
  startNonce: number;
}

export function useDecideSitting({
  settings,
  decisions,
  setDecisions,
  decide,
  setDecide,
  decideOpener,
  decisionWatch,
  refreshDecisions,
  refreshList,
  route,
  rows,
  back,
}: {
  /** The latest list's rows: a thread's decisions are read again only when its row's key moves. */
  rows: ReadonlyMap<string, InboxListRow>;
  /** Moves as a linked computer comes back: what it answered while away was its last. */
  back: number;
  route: Pick<Route, 'page' | 'thread' | 'file' | 'ref'>;
  settings: SettingsModel | null;
  decisions: InboxDecision[] | null;
  setDecisions: Dispatch<SetStateAction<InboxDecision[] | null>>;
  decide: DecideSitting | null;
  setDecide: Dispatch<SetStateAction<DecideSitting | null>>;
  decideOpener: { current: HTMLElement | null };
  /** App's refreshDecisions keeps only the watched threads' decisions (decisions/model.ts `keepWatched`). */
  decisionWatch: { current: DecisionWatch };
  /** True once a read landed (decisions/keptRead.ts). */
  refreshDecisions: (fresh?: boolean) => Promise<boolean>;
  refreshList: (adopt: boolean) => Promise<unknown>;
}) {
  // Decision mode is on unless Settings → Capabilities turned it off; with it off, nothing of it renders and nothing is read.
  const decisionModeOn = settings?.decision_mode?.on === true;
  decisionWatch.current.on = decisionModeOn;
  decisionWatch.current.keyOf = (id) => { const row = rows.get(id); return row ? `${decideKeyOf(row)}/${row.snoozed?.until ?? ''}` : null; };
  const watched = decisionWatch.current.threads;
  /** One that fails or is behind goes again by itself: no later record of the thread need come to ask for it. */
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; wait: number }>({ wait: DECISIONS_RETRY_MS });
  decisionWatch.current.ended = (whole) => {
    clearTimeout(retry.current.timer);
    if (whole) retry.current.wait = DECISIONS_RETRY_MS;
    else if (decisionWatch.current.on) {
      retry.current.timer = setTimeout(() => void refreshDecisions(true), retry.current.wait);
      retry.current.wait = Math.min(retry.current.wait * 2, DECISIONS_RETRY_MOST_MS);
    }
  };
  useEffect(() => () => clearTimeout(retry.current.timer), []);
  useEffect(() => {
    if (decisionModeOn) {
      void refreshDecisions();
      if ([...decisionWatch.current.workers.keys()].some((id) => machineOf(id) !== null)) void refreshDecisions(true);
    } else {
      // Watched anew once it is back on, a linked one with a fresh read.
      watched.clear();
      decisionWatch.current.readAt = new Map();
      decisionWatch.current.freshOwed = false;
      setDecisions(null);
      setDecide(null);
    }
  }, [decisionModeOn, refreshDecisions]);
  // A file a card opened beside the thread: once it closes (the thread on screen, no file), the dialog is back on the
  // same card. Opened elsewhere since (another thread), the pill's Resume is the way back.
  const fileSeen = useRef(false);
  const fileOpen = route.page === 'inbox' && route.thread === decide?.thread && (!!route.file || !!route.ref);
  useEffect(() => {
    if (!decide?.tucked || !decide.file) {
      fileSeen.current = false;
      return;
    }
    if (fileOpen) fileSeen.current = true;
    else if (fileSeen.current) {
      fileSeen.current = false;
      if (decide.viewer) viewerGone();
      if (decide.viewer || (route.page === 'inbox' && route.thread === decide.thread)) setDecide((current) => (current ? { ...current, tucked: false, file: false, viewer: false } : current));
    }
  }, [decide?.tucked, decide?.file, decide?.viewer, decide?.thread, fileOpen, route.page, route.thread]);
  /**
   * The threads whose decisions this window draws (a pane asked for its "Decide these N", or the sitting's). They are
   * read again only as the key on one's row moves (`decideKeyOf`); one with no row here (archived), as a record touches
   * it (`decisionsTouched`). A linked computer's are asked fresh: it answers with what it last gave otherwise. A thread
   * asked for the first time reads them once, so its count is never one the window did not keep up with. Only
   * these threads' decisions are held; every other thread has its count only.
   */
  const watch = (threadId: string) => {
    if (watched.has(threadId)) return;
    // Bounded: past 64 the set starts over, and the threads still on screen join again (one read each).
    if (watched.size >= 64) watched.clear();
    watched.add(threadId);
    queueMicrotask(() => void refreshDecisions(machineOf(threadId) !== null));
  };
  const decisionsTouched = useCallback((records: { any: boolean; threads: ReadonlySet<string>; applied: ReadonlySet<string>; own: ReadonlySet<string> }) => {
    const { on, threads, workers, keyOf } = decisionWatch.current;
    const unlisted = new Set([...threads, ...workers.keys()].filter((id) => keyOf?.(id) == null));
    return on && unlisted.size > 0 && batchTouches(records, unlisted);
  }, [decisionWatch]);
  const wasBack = useRef(back);
  useEffect(() => {
    const { on, threads, workers, readAt, keyOf } = decisionWatch.current;
    const returned = wasBack.current !== back;
    wasBack.current = back;
    if (!on) return;
    const moved = [...threads, ...workers.keys()].filter((id) => {
      const key = keyOf?.(id) ?? null;
      return (returned && machineOf(id) !== null) || (readAt.has(id) && readAt.get(id) !== key);
    });
    // This computer's own never wait for a linked one's.
    if (moved.some((id) => machineOf(id) === null)) void refreshDecisions();
    if (moved.some((id) => machineOf(id) !== null)) void refreshDecisions(true);
  }, [rows, back, decisionWatch, refreshDecisions]);
  // The sitting's thread is always one of them.
  if (decisionModeOn && decide && !decide.globalQueue && !decide.question) watch(decide.thread);
  /** A thread's "Decide these N": decision mode on, no sitting going, and one or more of its decisions waiting. */
  const decideInThread = (threadId: string) => {
    if (decisionModeOn) watch(threadId);
    if (!decisionModeOn || !decisions || decide) return null;
    // From the last read's counts: a thread just watched has its count at once, before its decisions are held.
    const count = decisionWatch.current.counts.get(threadId) ?? 0;
    return decideEntryShown(count) ? { count, onDecide: () => openDecide(threadId) } : null;
  };
  /** The sitting's queue: its thread's decisions only; null (loading) until a read has kept that thread's. */
  const sittingHeld = useMemo(() => {
    if (!decisions || !decide || decide.globalQueue) return null;
    const all = threadDecisions(decisions, decide.thread);
    return decide.question ? all.filter((d) => d.id === decide.question) : all;
  }, [decisions, decide?.thread, decide?.question, decide?.globalQueue]);
  const waiting = !!decide && !decide.globalQueue && !decisionWatch.current.readFor.has(decide.thread);
  const sittingDecisions = waiting ? null : sittingHeld;
  /**
   * A sitting opened before its thread's read (its "Decide these N" came from the counts): the read goes again, a
   * little later each time, until one lands, and each landing draws again, since a read that kept the same list (the
   * thread has nothing left) draws nothing by itself. Every try failed: the dialog says so, with Try again.
   */
  const [, setLanded] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  const [readRound, setReadRound] = useState(0);
  useEffect(() => {
    if (!waiting) return;
    setReadFailed(false);
    const read = async () => {
      if (!(await refreshDecisions())) throw new Error('decisions not read');
    };
    return readWithRetries(read, { onRead: () => setLanded((n) => n + 1), onFailed: () => setReadFailed(true) }, { tries: SITTING_DECISIONS_TRIES, waitMs: SITTING_DECISIONS_RETRY_MS });
  }, [waiting, decide?.thread, readRound, refreshDecisions]);
  const sittingRead = { failed: waiting && readFailed, retry: () => setReadRound((n) => n + 1) };
  // A sitting opened before its thread's read has no name yet: it takes its first decision's once the read lands.
  const named = sittingDecisions?.[0];
  useEffect(() => {
    const title = named ? (named.thread.thread_name ?? named.thread.subject) : null;
    if (named && title) setDecide((current) => (current && current.thread === named.thread.id && current.title === null ? { ...current, title } : current));
  }, [named]);
  const workerDock = useRef<HTMLElement | null>(null);
  const openDecide = (threadId: string, question?: string, opener?: HTMLElement) => {
    // Opened from the open-questions list, whose row goes with the list: focus comes back to its button.
    workerDock.current = opener?.closest<HTMLElement>('.ib-co-dock') ?? null;
    decideOpener.current = opener ?? document.querySelector<HTMLElement>('section.ib-pane [data-open-questions]');
    const first = decisions ? threadDecisions(decisions, threadId)[0] : undefined;
    setDecide((current) => ({ thread: threadId, title: first ? (first.thread.thread_name ?? first.thread.subject) : null, tucked: false, question, start: question ?? null, startNonce: (current?.startNonce ?? 0) + 1 }));
    // Not read yet for this thread: the sitting's own reads above go.
    if (decisionWatch.current.readFor.has(threadId)) void refreshDecisions();
  };
  const openQueue = useCallback((thread: string, opener?: HTMLElement) => {
    workerDock.current = null;
    decideOpener.current = opener ?? null;
    setDecide(current => current?.globalQueue ? { ...current, tucked: false } : {
      globalQueue: true, thread, title: null, tucked: false, start: null, startNonce: (current?.startNonce ?? 0) + 1,
    });
  }, [decideOpener, setDecide]);
  /** The sitting ended: focus back on what opened it, else on the thread's open-questions button. */
  const closeDecide = () => {
    setDecide(null);
    because('own-act'); void refreshList(true);
    const opener = decideOpener.current;
    // Sending can move the worker into a closed group and unmount its button.
    const dock = workerDock.current;
    workerDock.current = null;
    decideOpener.current = null;
    requestAnimationFrame(() => {
      const fallback = dock?.querySelector<HTMLElement>('.ib-co-tabs [role="tab"]');
      const target = (opener?.isConnected ? opener : null) ?? fallback ?? document.querySelector<HTMLElement>('section.ib-pane [data-open-questions]');
      target?.focus({ preventScroll: true });
    });
  };
  // A disclosure can coexist with a second pane and a tucked sitting, even for the same worker.
  const watchWorker = useCallback((threadId: string) => {
    const current = decisionWatch.current;
    const count = current.workers.get(threadId) ?? 0;
    current.workers.set(threadId, count + 1);
    if (!count) void refreshDecisions(machineOf(threadId) !== null);
    return () => {
      const left = (current.workers.get(threadId) ?? 1) - 1;
      if (left) current.workers.set(threadId, left);
      else {
        current.workers.delete(threadId);
        void refreshDecisions();
      }
    };
  }, [decisionWatch, refreshDecisions]);
  const worker = decide?.question ? decide.thread : null;
  useEffect(() => worker ? watchWorker(worker) : undefined, [watchWorker, worker]);
  const decideQuestion = decisionModeOn && !decide?.tucked ? {
    watch: watchWorker,
    available: (thread: string, id: string) => !!decisions?.some((d) => d.thread.id === thread && d.id === id),
    open: openDecide,
  } : undefined;
  return { openQueue, decisionModeOn, decideInThread, decideQuestion, sittingDecisions, sittingRead, closeDecide, decisionsTouched };
}
