/**
 * Multiple Inboxes: search over every Inbox store. Each store keeps its own index (shared/inbox/search.ts, built and
 * kept up to date from that store's lines); a search asks every index and merges the answers in the index's own
 * ranking: each group's rows by their rank (`scores`, higher first; the rank is what one index sorts by, the newest
 * sort included), totals summed, a thread caught in two stores mid-move said once (by its holder), a project once.
 * The window's search names the Inbox it shows (`?inbox=`, as the list's read): `view`, that Inbox's stores, keeps its
 * threads only. The agents' `search`, the far find, the phone and a read naming none read every Inbox: agents know
 * nothing of Inboxes, and a move never hides a thread from its agent.
 *
 * With one Inbox and no view every call is the first store's index's own call with the same arguments (the index the
 * server always made), and returns its answer itself (inbox-search-stores.test.ts). An Inbox made later gets its index
 * on the first search after.
 */
import { INBOX_SEARCH_BROWSE_LIMIT, INBOX_SEARCH_CAPS, INBOX_SEARCH_GROUPS, INBOX_SEARCH_LIMIT_MAX, INBOX_SEARCH_RECENT_THREADS, type InboxSearchAnswer, type InboxSearchGroupId, type InboxSearchQuery, type InboxSearchRow } from "@plannotator/core/inbox-search";
import { InboxSearchIndex, type InboxSearchIndexOptions } from "@plannotator/shared/inbox/search";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { tagsByName } from "./inbox-board-stores";

/** What a search reader answers: one Inbox's index, or every Inbox's merged. */
export interface InboxSearchReader {
  ready(): boolean;
  ensureBuilt(): Promise<void>;
  threadCount(): number;
  /** `view`: the stores of the Inbox the window shows (none: every Inbox's). */
  search(query: InboxSearchQuery, reader?: "person" | "agent", view?: readonly InboxStore[] | null): InboxSearchAnswer;
}

/** Nothing found, in `answer`'s shape: the search of an Inbox no store holds yet (nothing was ever written there). */
const nothingIn = (answer: InboxSearchAnswer): InboxSearchAnswer => {
  if (answer.indexing) return answer;
  const { scores: _scores, ...base } = answer;
  const totals = answer.totals ? (Object.fromEntries(Object.keys(answer.totals).map((id) => [id, 0])) as Record<InboxSearchGroupId, number>) : null;
  const groups = answer.groups ? Object.fromEntries(Object.keys(answer.groups).map((id) => [id, []])) : null;
  return { ...base, threads: 0, totals, groups, recent: answer.recent ? [] : null };
};

/** The thread a row belongs to (a project row: none). */
const threadOfRow = (row: InboxSearchRow): string | null => (row.type === "project" ? null : row.type === "thread" ? row.id : row.thread_id);

/** Rows of every answer in rank order, each with its rank (stable: the first Inbox's first on a tie). */
const byRank = (rows: { row: InboxSearchRow; rank: number }[]): { row: InboxSearchRow; rank: number }[] =>
  rows
    .map((entry, at) => ({ ...entry, at }))
    .sort((a, b) => b.rank - a.rank || a.at - b.at)
    .map(({ row, rank }) => ({ row, rank }));

/**
 * Every Inbox's search: `first` is the first store's index (the server's own, made as before); another Inbox's is made
 * on its first search. `dispose` ends every index made here (never `first`'s: its maker ends it).
 */
export function createInboxSearchStores(router: InboxRouter, first: InboxSearchIndex, options?: InboxSearchIndexOptions): InboxSearchReader & { dispose(): void } {
  const made = new Map<InboxStore, InboxSearchIndex>([[router.first, first]]);
  const indexes = (): { store: InboxStore; index: InboxSearchIndex }[] =>
    router.everywhere("search-all").map((store) => {
      let index = made.get(store);
      if (!index) made.set(store, (index = new InboxSearchIndex(store, options)));
      return { store, index };
    });
  const one = (): InboxSearchIndex | null => {
    const all = router.everywhere("search-all");
    return all.length === 1 ? first : null;
  };

  /** One index's rows of `group` (with their ranks) up to `want` of them, a page of at most the index's cap at a time. */
  const rowsUpTo = (index: InboxSearchIndex, query: InboxSearchQuery, group: InboxSearchGroupId, want: number, reader: "person" | "agent") => {
    const out: { row: InboxSearchRow; rank: number }[] = [];
    let total = 0;
    for (let offset = 0; offset < want; offset += INBOX_SEARCH_LIMIT_MAX) {
      const answer = index.search({ ...query, group, offset, limit: Math.min(INBOX_SEARCH_LIMIT_MAX, want - offset), scores: true }, reader);
      total = answer.totals?.[group] ?? total;
      const rows = answer.groups?.[group] ?? [];
      const ranks = answer.scores?.[group] ?? [];
      rows.forEach((row, i) => out.push({ row, rank: ranks[i] ?? 0 }));
      if (rows.length < INBOX_SEARCH_LIMIT_MAX) break;
    }
    return { out, total };
  };

  const merged = (query: InboxSearchQuery, reader: "person" | "agent", view: readonly InboxStore[] | null): InboxSearchAnswer => {
    const every = indexes();
    const all = view ? every.filter(({ store }) => view.includes(store)) : every;
    if (all.length === 0) return nothingIn(first.search(query, reader));
    // The tags picked are the ids the window shows (one per name across every Inbox, inbox-board-stores.ts
    // `tagsByName`): each Inbox's index is asked for its own tags of those names. The ids asked stay in, so an Inbox
    // with none of them still filters (to nothing), never drops the filter.
    const shownTags = query.tags?.length ? new Set(query.tags) : null;
    const idOf = shownTags ? tagsByName(every.map(({ store }) => store)).idOf : null;
    const queryOf = (store: InboxStore): InboxSearchQuery =>
      shownTags && idOf ? { ...query, tags: [...new Set([...shownTags, ...store.initiatives().flatMap((tag) => (shownTags.has(idOf(tag.id)) ? [tag.id] : []))])] } : query;
    const answers = all.map(({ store, index }) => ({ store, answer: index.search({ ...queryOf(store), scores: true }, reader) }));
    const head = answers[0]!.answer;
    const threads = answers.reduce((sum, { answer }) => sum + answer.threads, 0);
    const held = (store: InboxStore, row: InboxSearchRow) => {
      const thread = threadOfRow(row);
      return thread === null || router.holds(store, thread);
    };
    if (answers.some(({ answer }) => answer.indexing)) return { ...head, indexing: true, threads, totals: null, groups: null, recent: null };
    const { scores: _scores, ...base } = head;
    const tookMs = Math.max(...answers.map(({ answer }) => answer.took_ms));
    if (head.recent) {
      const recent = answers.flatMap(({ store, answer }) => (answer.recent ?? []).filter((row) => held(store, row)));
      const time = (at: string) => Date.parse(at) || 0;
      const newest = recent.map((row, at) => ({ row, at })).sort((a, b) => time(b.row.at) - time(a.row.at) || a.at - b.at).map(({ row }) => row);
      return { ...base, took_ms: tookMs, threads, recent: newest.slice(0, INBOX_SEARCH_RECENT_THREADS) };
    }
    if (!head.totals || !head.groups) return { ...base, took_ms: tookMs, threads };
    const totals = { ...head.totals };
    for (const id of INBOX_SEARCH_GROUPS) totals[id] = answers.reduce((sum, { answer }) => sum + (answer.totals?.[id] ?? 0), 0);
    const groups: Partial<Record<InboxSearchGroupId, InboxSearchRow[]>> = {};
    const scores: Partial<Record<InboxSearchGroupId, number[]>> = {};
    const projectsSeen = new Set<string>();
    const keep = (store: InboxStore, row: InboxSearchRow) => {
      if (row.type !== "project") return held(store, row);
      if (projectsSeen.has(row.id)) return false;
      projectsSeen.add(row.id);
      return true;
    };
    if (query.group) {
      const group = query.group;
      const offset = Math.max(0, query.offset ?? 0);
      const limit = Math.min(INBOX_SEARCH_LIMIT_MAX, query.limit ?? INBOX_SEARCH_LIMIT_MAX);
      let total = 0;
      const rows = all.flatMap(({ store, index }) => {
        const got = rowsUpTo(index, queryOf(store), group, offset + limit, reader);
        total += got.total;
        return got.out.filter(({ row }) => keep(store, row));
      });
      totals[group] = total;
      const page = byRank(rows).slice(offset, offset + limit);
      groups[group] = page.map(({ row }) => row);
      scores[group] = page.map(({ rank }) => rank);
    } else {
      for (const id of INBOX_SEARCH_GROUPS) {
        if (!head.groups[id]) continue;
        const cap = Math.min(INBOX_SEARCH_LIMIT_MAX, query.limit ?? (head.terms.length === 0 ? INBOX_SEARCH_BROWSE_LIMIT : INBOX_SEARCH_CAPS[id]));
        const rows = answers.flatMap(({ store, answer }) => (answer.groups?.[id] ?? []).map((row, i) => ({ row, rank: answer.scores?.[id]?.[i] ?? 0 })).filter(({ row }) => keep(store, row)));
        const top = byRank(rows).slice(0, cap);
        groups[id] = top.map(({ row }) => row);
        scores[id] = top.map(({ rank }) => rank);
      }
    }
    // Ranks only when asked for (the agents' search and the far find read them), in the merged rows' order.
    return { ...base, took_ms: tookMs, threads, totals, groups, ...(query.scores ? { scores } : {}) };
  };

  return {
    ready: () => (one() ? first.ready() : indexes().every(({ index }) => index.ready())),
    ensureBuilt: () => (one() ? first.ensureBuilt() : Promise.all(indexes().map(({ index }) => index.ensureBuilt())).then(() => undefined)),
    threadCount: () => (one() ? first.threadCount() : indexes().reduce((sum, { index }) => sum + index.threadCount(), 0)),
    search: (query, reader = "person", view = null) => (view ? merged(query, reader, view) : one() ? first.search(query, reader) : merged(query, reader, null)),
    dispose: () => {
      for (const [store, index] of made) if (store !== router.first) index.dispose();
    },
  };
}
