/**
 * The Reviewed mark (the owner's ask, 2026-12-02: "add a reviewed switched for all PRs, reviewed on/off"): the person
 * marks any PR in Reviews as reviewed, or not, from the row's menu or the PR's page. Approving a PR from the Inbox marks
 * it too. Nothing is done on the forge. Each mark keeps the head commit it was made at, so a window shows "New commits"
 * once the PR moved on; the mark is kept until the person marks it again or takes it off. Not the review row's
 * `reviewed` flag (a review thread exists), nor `looked` (the diff opened at a head) or `posted` (a review posted from
 * the Inbox): on the wire and in code it is `marked_reviewed`.
 *
 *   inbox/pull-reviewed.json   { v: 1, reviewed: { [pull key]: { at, sha? } } }
 *
 * Kept on the machine whose window marked it, as Hide is (inbox-pull-hidden.ts): a window's lists carry its own
 * machine's marks, a linked machine's PRs included; a linked machine's read gets none. A read that sees a marked PR
 * merged or closed forgets its mark; a PR missing from a read never counts. The newest `PULL_REVIEWED_KEPT` are kept.
 * Written whole to a temp file, then renamed, 0600; a file that cannot be read is moved aside, never written over. A
 * write that fails (a read-only folder) keeps the marks in memory.
 *
 *   POST /api/inbox/pulls/reviewed   { keys: [pull key], on: boolean, heads?: { [pull key]: sha } }
 *     → { serverSession, marked_reviewed: { [pull key]: { at, sha } } }
 *
 * Each key is stamped with the commit the window was showing (`heads`), never a newer one the server's list picked up
 * since: the person read that one, so a later push shows "New commits". A window head the server does not hold (its
 * list has moved on) is still the window's: a wrong one can only make the row say "New commits" early, while the
 * server's head would mark a commit the person never saw. The server's own head (its list, or the diff read) only when
 * the window sent none. Same guards as Hide: same origin, the page's `serverSession`, Code review on.
 * Inbox-only (Bun).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxPull, InboxPullReviewedMark } from "@plannotator/core/inbox-types";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest } from "./inbox-cross-site";

export const INBOX_PULL_REVIEWED_FILE = "pull-reviewed.json";
export const INBOX_PULL_REVIEWED_PATH = "/api/inbox/pulls/reviewed";
/** The newest this many marks are kept. */
export const PULL_REVIEWED_KEPT = 500;
/** One write names at most this many PRs (as Hide's). */
export const PULL_REVIEWED_MAX = 200;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const shaOf = (value: unknown): string | null => (typeof value === "string" && SHA.test(value.toLowerCase()) ? value.toLowerCase() : null);

/** A kept mark: a time, and the head it was made at when known (a file from before, or a PR whose head was unknown, has none). */
function markOf(value: unknown): InboxPullReviewedMark | null {
  const mark = value as { at?: unknown; sha?: unknown } | null;
  if (!mark || typeof mark !== "object" || typeof mark.at !== "string" || !Number.isFinite(Date.parse(mark.at))) return null;
  return { at: mark.at, sha: shaOf(mark.sha) };
}

/** A write's body: `keys`, the PRs (1 to `PULL_REVIEWED_MAX`); `on`, mark or take the mark off; `heads`, the window's heads. */
export function pullReviewedBodyOf(body: Record<string, unknown>): { keys: string[]; on: boolean; heads: Map<string, string> } {
  const { keys, on, heads } = body;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > PULL_REVIEWED_MAX || !keys.every((key) => typeof key === "string" && key.length > 0 && key.length <= 600)) {
    throw new InboxError("validation_error", `keys: the PRs' keys (1 to ${PULL_REVIEWED_MAX}).`, { field: "keys" });
  }
  if (typeof on !== "boolean") throw new InboxError("validation_error", "on: true to mark reviewed, false to take the mark off.", { field: "on" });
  const given = new Map<string, string>();
  if (heads !== undefined) {
    if (!heads || typeof heads !== "object" || Array.isArray(heads)) throw new InboxError("validation_error", "heads: { [key]: a whole commit id }.", { field: "heads" });
    for (const [key, sha] of Object.entries(heads)) {
      const head = shaOf(sha);
      if (head && keys.includes(key)) given.set(key, head);
    }
  }
  return { keys: [...new Set(keys as string[])], on, heads: given };
}

export interface InboxPullReviewedStore {
  /** Every mark, by key. */
  all(): Record<string, InboxPullReviewedMark>;
  /** Marks these PRs at these heads (a mark made again takes the new head and time), or takes their marks off. */
  change(input: { keys: readonly string[]; on: boolean; headOf: (key: string) => string | null }, now: Date): Record<string, InboxPullReviewedMark>;
  /** A read of the forges: a marked PR seen merged or closed is forgotten. A PR the read does not list is kept. */
  settle(pulls: readonly Pick<InboxPull, "key" | "state">[]): boolean;
}

export function createInboxPullReviewed(dataDir: string): InboxPullReviewedStore {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_PULL_REVIEWED_FILE);
  let marks: Map<string, InboxPullReviewedMark> | null = null;

  const load = (): Map<string, InboxPullReviewedMark> => {
    if (marks) return marks;
    marks = new Map();
    if (!existsSync(file)) return marks;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; reviewed?: unknown };
      if (parsed.v !== 1) throw new Error("not a pull reviewed file");
      const saved = parsed.reviewed && typeof parsed.reviewed === "object" ? (parsed.reviewed as Record<string, unknown>) : {};
      for (const [key, value] of Object.entries(saved)) {
        const mark = markOf(value);
        if (mark) marks.set(key, mark);
      }
    } catch {
      try {
        renameSync(file, `${file}.unreadable-${Date.now()}`);
      } catch {
        // Left where it is: the next write replaces nothing it could not move.
      }
      marks = new Map();
    }
    return marks;
  };

  const save = (map: Map<string, InboxPullReviewedMark>) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ v: 1, reviewed: Object.fromEntries(map) })}\n`, { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // A read-only folder: the marks stay in memory.
    }
  };

  const all = () => Object.fromEntries(load());

  return {
    all,
    change({ keys, on, headOf }, now) {
      const map = load();
      let changed = false;
      for (const key of keys) {
        if (!on) {
          changed = map.delete(key) || changed;
          continue;
        }
        // Newest last, so the oldest go first when the file is full.
        map.delete(key);
        map.set(key, { at: now.toISOString(), sha: shaOf(headOf(key)) });
        changed = true;
      }
      if (map.size > PULL_REVIEWED_KEPT) {
        const oldest = [...map.entries()].sort((a, b) => (a[1].at < b[1].at ? -1 : a[1].at > b[1].at ? 1 : 0)).slice(0, map.size - PULL_REVIEWED_KEPT);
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
        if ((pull.state === "merged" || pull.state === "closed") && map.delete(pull.key)) changed = true;
      }
      if (changed) save(map);
      return changed;
    },
  };
}

/**
 * The route. `headOf`: the head this machine holds for a PR (its list, or the diff read), or null; used only for a key
 * the window sent no head for. `codeReviewOn`:
 * refused while Code review is off, as every Reviews route is.
 */
export function createInboxPullReviewedRoute(options: {
  reviewed: InboxPullReviewedStore;
  serverSession: string;
  codeReviewOn: () => boolean;
  headOf: (key: string) => string | null;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
}) {
  const { reviewed, serverSession, json } = options;
  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== INBOX_PULL_REVIEWED_PATH) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
    if (!options.codeReviewOn()) return json({ error: "Code review is off.", code: "code_review_off" }, 409);
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const input = pullReviewedBodyOf(body);
    const marked = reviewed.change({ keys: input.keys, on: input.on, headOf: (key) => input.heads.get(key) ?? options.headOf(key) ?? null }, new Date());
    return json({ serverSession, marked_reviewed: marked });
  };
  return { route };
}
