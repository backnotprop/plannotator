/**
 * Inbox search's routes (the approved "inbox-search" brief, section 11):
 *
 * - `GET /api/inbox/search`: read-only. `q` (trimmed, 200 characters at
 *   most, 8 terms), `project=prj_…`, `status=waiting|new|sent|quiet|archived`,
 *   `from=agent|me`, `tag=ini_…` (repeatable, at most 50: threads in any of
 *   those tags; an id this Inbox has no tag for matches nothing), `group=` with `offset=` for "Show all", `limit` (per
 *   group, at most 50), `current=prj_…` (the project open in the list: a tie
 *   boost, never a filter), `sort=best|newest` (best match, the default;
 *   newest: each group by its latest message first). The index (packages/shared/inbox/search.ts) is
 *   built on the first call, in slices that yield, so every other route keeps
 *   answering; a call that finds it still building waits a moment, then
 *   answers `indexing: true` with no groups, and the window asks again. An
 *   empty `q` with no filters answers `recent` (the threads the person looked
 *   at last) and `recent_searches`.
 * - `POST /api/inbox/search/recent`: the window's recent searches, written
 *   only when the person opens a result (`{ q }`) or clears them
 *   (`{ clear: true }`): the last 6 in `inbox/recent-searches.json`.
 *
 * Both answer the loopback window and the owner over the tailnet listener,
 * like every read route and the window's own writes. The phone's device door
 * carries the search (`GET search`, contract 7.42), not the recent searches.
 */

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_SEARCH_QUERY_MAX, inboxSearchQuoted } from "@plannotator/core/inbox-search";
import { isInboxId } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest } from "./inbox-cross-site";
import { INBOX_SEARCH_MACHINE_WAIT_MS, searchAcrossMachines, type InboxSearchMachines } from "./inbox-search-machines";
import { searchShownToPerson } from "./inbox-search-shown";
import {
  INBOX_SEARCH_GROUPS,
  INBOX_SEARCH_LIMIT_MAX,
  INBOX_SEARCH_SORTS,
  INBOX_SEARCH_STATUSES,
  InboxSearchIndex,
  type InboxSearchAnswer,
  type InboxSearchFrom,
  type InboxSearchGroupId,
  type InboxSearchIndexOptions,
  type InboxSearchSort,
  type InboxSearchStatus,
} from "@plannotator/shared/inbox/search";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";
import { createInboxSearchStores, type InboxSearchReader } from "./inbox-search-stores";

export const INBOX_SEARCH_PATH = "/api/inbox/search";
/** More tags than a person keeps; the window sends one id per picked tag. */
const INBOX_SEARCH_TAGS_MAX = 200;
export const INBOX_SEARCH_RECENT_PATH = "/api/inbox/search/recent";
/** Recent searches kept. */
export const INBOX_RECENT_SEARCHES_MAX = 6;
export const INBOX_RECENT_SEARCHES_FILE = "recent-searches.json";
/** How long a search waits for a build in progress before answering `indexing: true`. */
export const INBOX_SEARCH_BUILD_WAIT_MS = 250;

/**
 * The Inbox a window's search is of (Multiple Inboxes, `?inbox=` as the list's read): its stores, and whether a linked
 * computer's threads are in it (they read as the first Inbox's). Null: every Inbox's, as an agent's search.
 */
export interface InboxSearchView {
  stores: readonly InboxStore[];
  far: boolean;
}

export interface InboxSearchRoutes {
  /** The first Inbox's index. */
  index: InboxSearchIndex;
  /** What a search reads: every Inbox's index (inbox-search-stores.ts); one Inbox: `index` itself. */
  reader: InboxSearchReader;
  /** The route's answer, or null for a path that is not search's. `viewOf`: the Inbox the window's search names. */
  handle(req: Request, url: URL, machines?: InboxSearchMachines | null, viewOf?: (url: URL) => InboxSearchView | null): Promise<Response | null>;
  dispose(): void;
}

type SearchBody = InboxSearchAnswer & { serverSession: string; recent_searches?: string[] };

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

const CROSS_SITE_BODY = INBOX_CROSS_SITE_BODY;
/** A request another site, or another localhost port, made (inbox-cross-site.ts). */
const crossSite = isCrossSiteRequest;

/** The recent searches on disk, newest first; anything unreadable reads as none. */
export function readRecentSearches(storeDir: string): string[] {
  try {
    const value = JSON.parse(readFileSync(join(storeDir, INBOX_RECENT_SEARCHES_FILE), "utf8")) as { searches?: unknown };
    if (!Array.isArray(value.searches)) return [];
    return value.searches.filter((s): s is string => typeof s === "string" && s.trim() !== "").slice(0, INBOX_RECENT_SEARCHES_MAX);
  } catch {
    return [];
  }
}

/**
 * Whether a recent search holds a quote mark (the Search tip is not for someone who already searched for an exact
 * phrase: packages/shared/inbox/search-tip.ts), asked on every settings read while the tip is not stamped. That is
 * forever for such a person (they are never shown it) and for an Inbox whose data folder cannot be written, so the
 * file is read again only when it changed (its inode, change time or size: every write is a new file renamed in).
 * `read` is for a test.
 */
export function recentSearchesQuotedReader(storeDir: string, read: (dir: string) => string[] = readRecentSearches): () => boolean {
  let seen: { stamp: string; quoted: boolean } | null = null;
  return () => {
    let stamp: string;
    try {
      const stat = statSync(join(storeDir, INBOX_RECENT_SEARCHES_FILE));
      stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      // No file (or none readable): no recent search.
      seen = null;
      return false;
    }
    if (seen?.stamp !== stamp) seen = { stamp, quoted: read(storeDir).some(inboxSearchQuoted) };
    return seen.quoted;
  };
}

function writeRecentSearches(storeDir: string, searches: string[]): void {
  mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  const path = join(storeDir, INBOX_RECENT_SEARCHES_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, searches })}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

function oneOf<T extends string>(url: URL, name: string, values: readonly T[]): T | null {
  const value = url.searchParams.get(name);
  if (value === null || value === "") return null;
  if (!(values as readonly string[]).includes(value)) throw new InboxError("validation_error", `${name}: one of ${values.join(", ")}.`, { field: name });
  return value as T;
}

function count(url: URL, name: string, min: number, max: number): number | null {
  const value = url.searchParams.get(name);
  if (value === null || value === "") return null;
  const n = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new InboxError("validation_error", `${name}: a whole number from ${min} to ${max}.`, { field: name });
  return n;
}

export function createInboxSearchRoutes(input: { store: InboxStore; serverSession: string; index?: InboxSearchIndexOptions; machineWaitMs?: number; stores?: InboxRouter }): InboxSearchRoutes {
  const { store, serverSession, stores } = input;
  const first = new InboxSearchIndex(store, input.index);
  // Multiple Inboxes: every Inbox's index, merged; one Inbox: every call is `first`'s own.
  const every = stores ? createInboxSearchStores(stores, first, input.index) : null;
  const index: InboxSearchReader = every ?? first;
  /** A project in any Inbox (one folder is one project id on this computer). */
  const hasProject = (id: string): boolean => (stores ? stores.everywhere("search-all").some((one) => one.project(id) !== null) : store.project(id) !== null);
  /** A message read in the Inbox holding it. */
  const messages: Pick<InboxStore, "message"> = stores ? { message: (id) => stores.forMessage(id).message(id) } : store;

  const answerOf = async (url: URL, view: InboxSearchView | null = null): Promise<SearchBody> => {
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, INBOX_SEARCH_QUERY_MAX);
    const projectParam = url.searchParams.get("project");
    let project: string | null = null;
    if (projectParam) {
      if (!isInboxId("prj", projectParam)) throw new InboxError("validation_error", "project: a prj_ id.", { field: "project" });
      if (!hasProject(projectParam)) throw new InboxError("project_not_found", `No project ${projectParam}.`);
      project = projectParam;
    }
    const currentParam = url.searchParams.get("current");
    const current = currentParam && isInboxId("prj", currentParam) ? currentParam : null;
    const status = oneOf<InboxSearchStatus>(url, "status", INBOX_SEARCH_STATUSES);
    const from = oneOf<InboxSearchFrom>(url, "from", ["agent", "me"]);
    const group = oneOf<InboxSearchGroupId>(url, "group", INBOX_SEARCH_GROUPS);
    const offset = count(url, "offset", 0, 1_000_000) ?? 0;
    const limit = count(url, "limit", 1, INBOX_SEARCH_LIMIT_MAX);
    const sort = oneOf<InboxSearchSort>(url, "sort", INBOX_SEARCH_SORTS);
    const tags = [...new Set(url.searchParams.getAll("tag").filter(Boolean))];
    if (tags.length > INBOX_SEARCH_TAGS_MAX || tags.some((tag) => !isInboxId("ini", tag))) throw new InboxError("validation_error", `tag: ini_ ids, at most ${INBOX_SEARCH_TAGS_MAX}.`, { field: "tag" });
    const recentSearches = (answer: InboxSearchAnswer) => (answer.recent ? { recent_searches: readRecentSearches(store.dir) } : {});
    if (!index.ready()) {
      // The build runs in slices; give a short query a chance to land on a finished index.
      const building = index.ensureBuilt();
      await Promise.race([building, new Promise((resolve) => setTimeout(resolve, INBOX_SEARCH_BUILD_WAIT_MS))]);
      if (!index.ready()) {
        return { serverSession, q, terms: [], took_ms: 0, indexing: true, threads: index.threadCount(), totals: null, groups: null, recent: null };
      }
    }
    // A skill emoji's reply reads as its words "🦃 /bro", as the thread draws it (inbox-search-shown.ts).
    const asked = { q, project, status, from, tags, group, offset, limit, current, sort };
    const answer = searchShownToPerson(view ? index.search(asked, "person", view.stores) : index.search(asked), messages);
    return { serverSession, ...answer, ...recentSearches(answer) };
  };

  const saveRecent = async (req: Request): Promise<Response> => {
    let body: Record<string, unknown>;
    try {
      const value = await req.json();
      body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
      throw new InboxError("validation_error", "body: expected a JSON object.");
    }
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (body.clear === true) {
      writeRecentSearches(store.dir, []);
      return json({ recent_searches: [] });
    }
    if (typeof body.q !== "string" || body.q.trim() === "") throw new InboxError("validation_error", "q: the search to remember, or clear: true.", { field: "q" });
    const q = body.q.trim().replace(/\s+/g, " ").slice(0, INBOX_SEARCH_QUERY_MAX);
    const key = q.toLowerCase();
    const searches = [q, ...readRecentSearches(store.dir).filter((s) => s.toLowerCase() !== key)].slice(0, INBOX_RECENT_SEARCHES_MAX);
    writeRecentSearches(store.dir, searches);
    return json({ recent_searches: searches });
  };

  return {
    index: first,
    reader: index,
    dispose: () => {
      every?.dispose();
      first.dispose();
    },
    async handle(req, url, machines, viewOf) {
      if (url.pathname !== INBOX_SEARCH_PATH && url.pathname !== INBOX_SEARCH_RECENT_PATH) return null;
      // Another site (or another localhost port: same-site) never reaches search. It could not read
      // the answer, but it picks the query, and how long a search takes says whether it found anything.
      if (crossSite(req)) return json(CROSS_SITE_BODY, 403);
      if (url.pathname === INBOX_SEARCH_PATH) {
        if (req.method !== "GET") return json({ error: "Use GET." }, 405);
        const view = viewOf?.(url) ?? null;
        const answerIn = (asked: URL) => answerOf(asked, view);
        if (machines && url.searchParams.get("machines") === "1" && (view === null || view.far)) {
          return json(await searchAcrossMachines({ req, url, machines, serverSession, waitMs: input.machineWaitMs ?? INBOX_SEARCH_MACHINE_WAIT_MS, hasProject, answerOf: answerIn }));
        }
        return json(await answerIn(url));
      }
      if (url.pathname === INBOX_SEARCH_RECENT_PATH) {
        if (req.method !== "POST") return json({ error: "Use POST." }, 405);
        return saveRecent(req);
      }
      return null;
    },
  };
}
