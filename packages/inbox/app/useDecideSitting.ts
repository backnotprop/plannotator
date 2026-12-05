/**
 * Decision mode's sitting (approval "inbox-decision-mode"; Settings → Capabilities, on unless turned off): read when it
 * turns on and cleared when it turns off; a thread's "Decide these N", the sitting's queue, and opening and ending
 * one (focus back on what opened it). App holds the state.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { InboxDecision, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { SettingsModel } from '../api';
import type { OpenQuestionsDecide } from '../components/OpenQuestions';
import type { Route } from './route';
import { decideEntryShown } from '../decisions/entry';
import { batchTouches, threadDecisions, type DecisionWatch } from '../decisions/model';
import { readWithRetries } from '../decisions/readRetry';
import { useWarmQueue } from '../warmTurn';

/** A sitting waiting on its thread's decisions: tries, and the wait before the next (longer each time), as the sitting's thread read. */
export const SITTING_DECISIONS_TRIES = 3;
const SITTING_DECISIONS_RETRY_MS = 1_500;

/** A person's Re-ask note is in the thread: the decisions read leaves out what it lists (the store's `openDecisions`). */
const reaskNoteWaits = (messages: readonly InboxMessageWire[]) => messages.some((m) => m.author.kind === 'person' && (m.reask?.length ?? 0) > 0);

/** The sitting: its thread, open or tucked into its pill; `startNonce`: a new start while it is open moves it to that card. */
export interface DecideSitting {
  thread: string;
  title: string | null;
  tucked: boolean;
  /** Tucked to show a file beside the thread (a card's attached file, or a file its message names): back once it closes. */
  file?: boolean;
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
}: {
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
  refreshDecisions: () => Promise<boolean>;
  refreshList: (adopt: boolean) => Promise<unknown>;
}) {
  // Decision mode is on unless Settings → Capabilities turned it off; with it off, nothing of it renders and nothing is read.
  const decisionModeOn = settings?.decision_mode?.on === true;
  decisionWatch.current.on = decisionModeOn;
  // The read at load is the first of the window's warm-ups (warmQueue.ts): after the first list, alone. Decision mode
  // turned on later reads at once. A thread or a sitting that needs it sooner reads it itself (`personRead`).
  const queue = useWarmQueue();
  const loadRead = useRef<Promise<unknown> | null>(null);
  const wasOn = useRef(false);
  useEffect(() => {
    if (!decisionModeOn) {
      setDecisions(null);
      setDecide(null);
      return;
    }
    const again = wasOn.current;
    wasOn.current = true;
    // No queue (outside InboxApp): at once. Turned on again later: at once. On for the first time with the read
    // already taken by a thread: that read does it.
    if (!queue) return void refreshDecisions();
    if (queue.done('decisions')) return void (again && refreshDecisions());
    return queue.offer('decisions', () => (loadRead.current = refreshDecisions().finally(() => (loadRead.current = null))));
  }, [decisionModeOn, refreshDecisions, queue]);
  /**
   * A read the person waits on (a thread's "Decide these N", a sitting): at once, ahead of the warm-ups, which start
   * nothing new until it is in. The read at load on its way keeps every thread watched by the time it lands, so this
   * one goes after it, never beside it on the same link.
   */
  const personRead = (): Promise<boolean> => {
    if (!queue) return refreshDecisions();
    queue.claim('decisions');
    const ahead = loadRead.current;
    return queue.hold(ahead ? ahead.then(refreshDecisions, refreshDecisions) : refreshDecisions());
  };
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
      if (route.page === 'inbox' && route.thread === decide.thread) setDecide((current) => (current ? { ...current, tucked: false, file: false } : current));
    }
  }, [decide?.tucked, decide?.file, decide?.thread, fileOpen, route.page, route.thread]);
  /**
   * The threads whose decisions this window draws (a pane asked for its "Decide these N", or the sitting's). A batch of
   * records reads the decisions (a scan of every open one) only when it touched one of them (`decisionsTouched`); a
   * thread asked for the first time reads them once, so its count is never one the window did not keep up with. Only
   * these threads' decisions are held; every other thread has its count only.
   */
  const watched = decisionWatch.current.threads;
  const watch = (threadId: string) => {
    if (watched.has(threadId)) return;
    // Bounded: past 64 the set starts over, and the threads still on screen join again (one read each).
    if (watched.size >= 64) watched.clear();
    watched.add(threadId);
    queueMicrotask(() => void personRead());
  };
  const decisionsTouched = useCallback((records: { any: boolean; threads: ReadonlySet<string>; applied: ReadonlySet<string>; own: ReadonlySet<string> }) => {
    return decisionWatch.current.on && batchTouches(records, decisionWatch.current.threads);
  }, [decisionWatch]);
  // The sitting's thread is always one of them.
  if (decisionModeOn && decide) watch(decide.thread);
  /** A thread's "Decide these N": decision mode on, no sitting going, and two or more of its decisions waiting. */
  const decideInThread = (threadId: string, messages?: readonly InboxMessageWire[]): OpenQuestionsDecide | null => {
    if (decisionModeOn) watch(threadId);
    if (!decisionModeOn || decide) return null;
    // No read landed yet (`watch` just asked for it): the thread's own open questions and action items stand in for
    // its count (OpenQuestions.tsx `decideCountOf`), so the entry is in the menu from its first frame, never popping in.
    // Not while a Re-ask note waits in the thread: the read leaves out what the note lists, so only the read knows.
    if (!decisions) return messages && !reaskNoteWaits(messages) ? { count: null, onDecide: () => openDecide(threadId) } : null;
    // From the last read's counts: a thread just watched has its count at once, before its decisions are held.
    const count = decisionWatch.current.counts.get(threadId) ?? 0;
    return decideEntryShown(count) ? { count, onDecide: () => openDecide(threadId) } : null;
  };
  /** The sitting's queue: its thread's decisions only; null (loading) until a read has kept that thread's. */
  const sittingHeld = useMemo(() => (decisions && decide ? threadDecisions(decisions, decide.thread) : null), [decisions, decide?.thread]);
  const waiting = !!decide && !decisionWatch.current.readFor.has(decide.thread);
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
      if (!(await personRead())) throw new Error('decisions not read');
    };
    return readWithRetries(read, { onRead: () => setLanded((n) => n + 1), onFailed: () => setReadFailed(true) }, { tries: SITTING_DECISIONS_TRIES, waitMs: SITTING_DECISIONS_RETRY_MS });
  }, [waiting, decide?.thread, readRound, refreshDecisions]);
  const sittingRead = { failed: waiting && readFailed, retry: () => setReadRound((n) => n + 1) };
  // A sitting opened before its thread's read has no name yet: it takes its first decision's once the read lands.
  const named = sittingDecisions?.[0];
  useEffect(() => {
    const title = named ? (named.thread.subject ?? named.thread.thread_name) : null;
    if (named && title) setDecide((current) => (current && current.thread === named.thread.id && current.title === null ? { ...current, title } : current));
  }, [named]);
  const openDecide = (threadId: string) => {
    // Opened from the open-questions list, whose row goes with the list: focus comes back to its button.
    decideOpener.current = document.querySelector<HTMLElement>('section.ib-pane [data-open-questions]');
    const first = decisions ? threadDecisions(decisions, threadId)[0] : undefined;
    setDecide((current) => ({ thread: threadId, title: first ? (first.thread.subject ?? first.thread.thread_name) : null, tucked: false, start: null, startNonce: (current?.startNonce ?? 0) + 1 }));
    // Not read yet for this thread: the sitting's own reads above go.
    if (decisionWatch.current.readFor.has(threadId)) void personRead();
  };
  /** The sitting ended: focus back on what opened it, else on the thread's open-questions button. */
  const closeDecide = () => {
    setDecide(null);
    void refreshList(true);
    const opener = decideOpener.current;
    decideOpener.current = null;
    requestAnimationFrame(() => {
      const target = (opener?.isConnected ? opener : null) ?? document.querySelector<HTMLElement>('section.ib-pane [data-open-questions]');
      target?.focus({ preventScroll: true });
    });
  };
  return { decisionModeOn, decideInThread, sittingDecisions, sittingRead, closeDecide, decisionsTouched };
}
