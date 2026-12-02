/**
 * The docket (the owner's ask, 2026-12-02: "A filter in the code review list: Docket. Select a group of PRs to add to
 * current docket. Focus on reviewing those."): one list of PRs the person picked to focus on, put in and taken out from
 * a Reviews row's menu or the PR's page. Reviews' Filter menu has a Docket view that shows only those, and the PR board
 * beside it follows. Nothing is done on the forge.
 *
 *   inbox/pull-docket.json   { v: 1, docket: { [pull key]: { at } } }
 *
 * Kept on the machine whose window changed it, as Hide and the Reviewed mark are (inbox-pull-hidden.ts,
 * inbox-pull-reviewed.ts): a window's lists carry its own machine's docket, a linked machine's PRs included; a linked
 * machine's read gets none. A read that sees a PR in the docket merged or closed takes it out; a PR missing from a read
 * (a host that failed, a list cut short) never counts. The newest `PULL_DOCKET_KEPT` are kept. Written whole to a temp
 * file, then renamed, 0600; a file that cannot be read is moved aside, never written over. A write that fails (a
 * read-only folder) keeps the docket in memory.
 *
 *   POST /api/inbox/pulls/docket   { keys: [pull key], on: boolean }
 *     → { serverSession, docket: { [pull key]: { at } } }
 *
 * Same guards as Hide: same origin, the page's `serverSession`, Code review on. Inbox-only (Bun).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxPull, InboxPullDocketEntry } from "@plannotator/core/inbox-types";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest } from "./inbox-cross-site";

export const INBOX_PULL_DOCKET_FILE = "pull-docket.json";
export const INBOX_PULL_DOCKET_PATH = "/api/inbox/pulls/docket";
/** The newest this many are kept. */
export const PULL_DOCKET_KEPT = 500;
/** One write names at most this many PRs (as Hide's). */
export const PULL_DOCKET_MAX = 200;

const entryOf = (value: unknown): InboxPullDocketEntry | null => {
  const entry = value as { at?: unknown } | null;
  return entry && typeof entry === "object" && typeof entry.at === "string" && Number.isFinite(Date.parse(entry.at)) ? { at: entry.at } : null;
};

/** A write's body: `keys`, the PRs (1 to `PULL_DOCKET_MAX`); `on`, put them in or take them out. */
export function pullDocketBodyOf(body: Record<string, unknown>): { keys: string[]; on: boolean } {
  const { keys, on } = body;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > PULL_DOCKET_MAX || !keys.every((key) => typeof key === "string" && key.length > 0 && key.length <= 600)) {
    throw new InboxError("validation_error", `keys: the PRs' keys (1 to ${PULL_DOCKET_MAX}).`, { field: "keys" });
  }
  if (typeof on !== "boolean") throw new InboxError("validation_error", "on: true to put them in the docket, false to take them out.", { field: "on" });
  return { keys: [...new Set(keys as string[])], on };
}

export interface InboxPullDocketStore {
  /** The docket, by key. */
  all(): Record<string, InboxPullDocketEntry>;
  /** Puts these PRs in (one already in keeps its time) or takes them out. */
  change(input: { keys: readonly string[]; on: boolean }, now: Date): Record<string, InboxPullDocketEntry>;
  /**
   * A read of the forges: a PR in the docket seen merged or closed leaves it. A PR the read does not list stays.
   * `seen_at` (a thread's stored PR record's read time, which can be old): it settles only when read after the PR went
   * in, so a PR reopened since its record was written is never taken out again. Absent: a read just now.
   */
  settle(pulls: readonly (Pick<InboxPull, "key" | "state"> & { seen_at?: string | null })[]): boolean;
}

export function createInboxPullDocket(dataDir: string): InboxPullDocketStore {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_PULL_DOCKET_FILE);
  let entries: Map<string, InboxPullDocketEntry> | null = null;

  const load = (): Map<string, InboxPullDocketEntry> => {
    if (entries) return entries;
    entries = new Map();
    if (!existsSync(file)) return entries;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; docket?: unknown };
      if (parsed.v !== 1) throw new Error("not a pull docket file");
      const saved = parsed.docket && typeof parsed.docket === "object" ? (parsed.docket as Record<string, unknown>) : {};
      for (const [key, value] of Object.entries(saved)) {
        const entry = entryOf(value);
        if (entry) entries.set(key, entry);
      }
    } catch {
      try {
        renameSync(file, `${file}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is: the next write replaces nothing it could not move.
      }
      entries = new Map();
    }
    return entries;
  };

  const save = (map: Map<string, InboxPullDocketEntry>) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, docket: Object.fromEntries(map) })}\n`, { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // A read-only folder: the docket stays in memory.
    }
  };

  const all = () => Object.fromEntries(load());

  return {
    all,
    change({ keys, on }, now) {
      const map = load();
      let changed = false;
      for (const key of keys) {
        if (!on) changed = map.delete(key) || changed;
        else if (!map.has(key)) {
          map.set(key, { at: now.toISOString() });
          changed = true;
        }
      }
      if (map.size > PULL_DOCKET_KEPT) {
        const oldest = [...map.entries()].sort((a, b) => (a[1].at < b[1].at ? -1 : a[1].at > b[1].at ? 1 : 0)).slice(0, map.size - PULL_DOCKET_KEPT);
        for (const [key] of oldest) map.delete(key);
      }
      if (changed) save(map);
      return all();
    },
    settle(pulls) {
      const map = load();
      if (map.size === 0) return false;
      let changed = false;
      for (const pull of pulls) {
        if (pull.state !== "merged" && pull.state !== "closed") continue;
        const entry = map.get(pull.key);
        if (!entry) continue;
        if (pull.seen_at !== undefined && !(pull.seen_at !== null && Date.parse(pull.seen_at) > Date.parse(entry.at))) continue;
        map.delete(pull.key);
        changed = true;
      }
      if (changed) save(map);
      return changed;
    },
  };
}

/** The route. `codeReviewOn`: refused while Code review is off, as every Reviews route is. */
export function createInboxPullDocketRoute(options: {
  docket: InboxPullDocketStore;
  serverSession: string;
  codeReviewOn: () => boolean;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
}) {
  const { docket, serverSession, json } = options;
  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== INBOX_PULL_DOCKET_PATH) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
    if (!options.codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const input = pullDocketBodyOf(body);
    return json({ serverSession, docket: docket.change(input, new Date()) });
  };
  return { route };
}
