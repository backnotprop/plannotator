import { useCallback, useEffect, useRef, useState } from 'react';
import { INBOX_LOCAL_SECTIONS, type InboxListRow, type InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxConversationCounts, InboxConversationFilter } from '@plannotator/core/inbox-conversations';
import { readConversations } from '../data/conversationsApi';

/** Conversations a page holds, and the most one request asks for (the server's own bound). */
export const CONVERSATIONS_PAGE = 40;
const REQUEST_MAX = 100;
/** A burst of changes (several messages, a mark and a reply) reads the list once. */
const REFRESH_DELAY_MS = 150;

export interface ConversationsOptions {
  /** The unified list is on screen: nothing is read while it is not. */
  on: boolean;
  filter: InboxConversationFilter;
  project: string | null;
  agent: string | null;
  /** The merged view (linked machines' threads too). */
  machines?: boolean;
  /** Changes when the Inbox changed (its list cursor): the loaded pages are read again, in place. */
  tick: number | string | null;
  pageSize?: number;
}

export interface ConversationsState {
  rows: readonly InboxListRow[];
  /** The whole set's counters: every conversation, not the loaded page. Null until the first read. */
  counts: InboxConversationCounts | null;
  /** How many conversations match the filter (the loaded rows are a part of them). */
  total: number;
  hasMore: boolean;
  /** The first page of this filter is on its way (nothing to show yet). */
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMore: () => void;
  refresh: () => void;
}

interface Held {
  key: string;
  rows: InboxListRow[];
  counts: InboxConversationCounts | null;
  total: number;
  next: string | null;
  ready: boolean;
}

const EMPTY = (key: string): Held => ({ key, rows: [], counts: null, total: 0, next: null, ready: false });

/** Rows added behind the ones held, each thread once (a thread that moved up since is already held). */
function append(held: readonly InboxListRow[], more: readonly InboxListRow[]): InboxListRow[] {
  const seen = new Set(held.map((row) => row.thread_id));
  return [...held, ...more.filter((row) => !seen.has(row.thread_id))];
}

/**
 * The unified conversation list's rows: the first page for a filter, further pages on request, and the loaded part
 * read again in place when the Inbox changes, so a new message moves its thread to the top without a reload and
 * without losing the pages already scrolled. Stale answers (an older filter, an older refresh) are dropped.
 */
export function useConversations(options: ConversationsOptions): ConversationsState {
  const { on, filter, project, agent, machines = false, tick } = options;
  const size = options.pageSize ?? CONVERSATIONS_PAGE;
  const key = `${filter}|${project ?? ''}|${agent ?? ''}|${machines ? 1 : 0}`;
  const [held, setHeld] = useState<Held>(() => EMPTY(key));
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const current = useRef(held);
  current.current = held;
  const query = useRef({ filter, project, agent, machines });
  query.current = { filter, project, agent, machines };

  /** Read from the top until `count` rows are held (or the list ends): the first page, or every page already loaded. */
  const readHead = useCallback(
    async (count: number, resetKey: string | null) => {
      const id = ++generation.current;
      let rows: InboxListRow[] = [];
      let next: string | null = null;
      let counts: InboxConversationCounts | null = null;
      let total = 0;
      try {
        do {
          const page = await readConversations({ ...query.current, limit: Math.min(REQUEST_MAX, Math.max(1, count - rows.length)), cursor: next });
          if (id !== generation.current) return;
          rows = append(rows, page.conversations);
          next = page.next_cursor;
          counts = page.counts;
          total = page.total;
        } while (next !== null && rows.length < count);
      } catch (cause) {
        if (id === generation.current) {
          setError(cause instanceof Error ? cause.message : 'The list could not be read.');
          setLoadingMore(false);
          if (resetKey !== null) setHeld({ ...EMPTY(resetKey), ready: true });
        }
        return;
      }
      setError(null);
      setLoadingMore(false);
      setHeld({ key: resetKey ?? current.current.key, rows, counts, total, next, ready: true });
    },
    [],
  );

  // A new filter or project starts from the top: nothing of the old one is drawn while the first page comes.
  useEffect(() => {
    if (!on) return;
    setHeld(EMPTY(key));
    void readHead(size, key);
  }, [on, key, size, readHead]);

  // The Inbox changed: read the pages already loaded again, keeping them on screen until the answer lands.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!on || !current.current.ready) return;
    const timer = setTimeout(() => void readHead(Math.max(size, current.current.rows.length), null), REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [tick, on, size, readHead]);

  const loadMore = useCallback(() => {
    const now = current.current;
    if (!now.next || !now.ready) return;
    const id = generation.current;
    setLoadingMore(true);
    void readConversations({ ...query.current, limit: size, cursor: now.next })
      .then((page) => {
        if (id !== generation.current) return;
        setLoadingMore(false);
        setError(null);
        // Only on the rows it was asked behind: a refresh that landed first moved the list, and this page would skip a row.
        setHeld((state) => (state.key === now.key && state.next === now.next ? { ...state, rows: append(state.rows, page.conversations), next: page.next_cursor, counts: page.counts, total: page.total } : state));
      })
      .catch((cause) => {
        if (id !== generation.current) return;
        setLoadingMore(false);
        setError(cause instanceof Error ? cause.message : 'More conversations could not be read.');
      });
  }, [size]);

  const refresh = useCallback(() => void readHead(Math.max(size, current.current.rows.length), null), [size, readHead]);

  // `held` belongs to the filter it was read for; a render between the pick and the first page shows nothing, not the old rows.
  const fresh = held.key === key ? held : EMPTY(key);
  return { rows: fresh.rows, counts: fresh.counts, total: fresh.total, hasMore: fresh.next !== null, loading: on && !fresh.ready, loadingMore, error, loadMore, refresh };
}

/**
 * The rows as the list component takes them: in the sections the server placed them in (the list draws one run, newest
 * first, and each row's actions read the section it is in), every section present, none given a header.
 */
export function conversationSections(rows: readonly InboxListRow[]): InboxListSection[] {
  return INBOX_LOCAL_SECTIONS.map(({ id, label }) => ({ id, label, threads: rows.filter((row) => row.section === id) }));
}
