/**
 * The person's own comments on this computer's local work (Reviews' "On this computer", opened in the review page:
 * packages/inbox/pulls/LocalReview.tsx), kept with no thread and no agent. One entry per project and kind of work
 * (the uncommitted changes, the last commit, a branch's whole diff), so the comments survive closing the page and an
 * Inbox restart until the person sends them to an agent through New review (which clears them) or deletes them.
 *
 *   inbox/local-reviews.json   { v: 1, works: { [work key]: { comments: [...], at } } }
 *
 * A comment is the window's (a code annotation with the code it was written on: `anchorSnapshot`, `anchorText`); the
 * server checks its size and shape only, and never reads the code. Which comments are still on their lines is the
 * window's to say, against the diff it has just read (packages/inbox/pulls/localReviewComments.ts).
 *
 * The newest `LOCAL_REVIEW_WORKS_MAX` works are kept, each at most `LOCAL_REVIEW_COMMENTS_MAX` comments and
 * `LOCAL_REVIEW_ENTRY_MAX_BYTES`. Written whole to a temp file, then renamed, 0600; a file that cannot be read is moved
 * aside, never written over. A write that does not reach the disk is refused (`write_failed`) and changes nothing, so
 * the window never takes it for kept.
 *
 * Each work's list has a revision (`rev`, 0: none kept). A write names the revision it was made on; another window's
 * write since (an edit, or a Send that cleared them) refuses it (`local_review_stale`), so a window never writes back
 * comments that already went or changed: it reads the list again and makes its change on that.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_LOCAL_REVIEWS_FILE = "local-reviews.json";
export const LOCAL_REVIEW_WORKS_MAX = 100;
export const LOCAL_REVIEW_COMMENTS_MAX = 200;
export const LOCAL_REVIEW_ENTRY_MAX_BYTES = 512 * 1024;

/** Which local work the comments are on: New review's own kinds. */
export type LocalReviewChanges = "uncommitted" | "last" | "branch";

/**
 * The key of one piece of work: its project, its kind, the branch (a branch's whole diff, or a branch's last commit
 * read by ref) and, for a worktree's own changes (New review's Branch row), its folder. The project's own checkout
 * names no folder, so its keys are as they always were. `base`: a whole branch's base New review's "since" picked, only
 * when it is not the default branch (the window names none then), so work on the default base keys as it always did.
 * A branch and a base never hold `@` or `:` (`inboxPullSafeBranch`), so no two works share a key.
 */
export function localReviewKey(project: string, changes: LocalReviewChanges, branch: string | null, folder: string | null = null, base: string | null = null): string {
  const key = `${project}:${changes}:${changes !== "uncommitted" ? (branch ?? "") : ""}${changes === "branch" && base ? `@${base}` : ""}`;
  return folder ? `${key}:${folder}` : key;
}

type LocalReviewWorkAsked = { project: string; changes: LocalReviewChanges; branch: string | null; folder: string | null; base: string | null };

/**
 * What a request names: a project id, a kind, a branch (with `branch` and `last` only) or a worktree folder (a full
 * path, no `.` or `..`), and with a whole branch a base other than the default. A whole branch names a branch or a
 * folder. Null when it is not that. `defaultBase`: the project's default branch; a base naming it is dropped, so a
 * hand-made `&base=main` keys as the work on the default base does.
 */
export function localReviewWorkOf(project: unknown, changes: unknown, branch: unknown, folder: unknown = null, base: unknown = null, defaultBase: string | null = null): LocalReviewWorkAsked | null {
  const since = typeof base === "string" && base ? base : null;
  if ((base !== null && base !== undefined && base !== "" && !since) || (since && (since.length > 255 || changes !== "branch"))) return null;
  const work = localReviewWorkOn(project, changes, branch, folder);
  return work ? { ...work, base: since === defaultBase ? null : since } : null;
}

function localReviewWorkOn(project: unknown, changes: unknown, branch: unknown, folder: unknown): Omit<LocalReviewWorkAsked, "base"> | null {
  if (typeof project !== "string" || !project || project.length > 200) return null;
  if (changes !== "uncommitted" && changes !== "last" && changes !== "branch") return null;
  const named = typeof branch === "string" && branch ? branch : null;
  const where = typeof folder === "string" && folder ? folder : null;
  if ((branch !== null && branch !== undefined && branch !== "" && !named) || (folder !== null && folder !== undefined && folder !== "" && !where)) return null;
  if (named && (named.length > 255 || changes === "uncommitted" || where)) return null;
  if (where && (where.length > 4096 || !isAbsolute(where) || where.includes("\0") || where.split(/[\\/]/).some((part) => part === "." || part === ".."))) return null;
  if (changes === "branch" && !named && !where) return null;
  return { project, changes, branch: named, folder: where };
}

/** A write's comments, checked: an array of objects, each with an id and words, within the caps. */
export function localReviewCommentsOf(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > LOCAL_REVIEW_COMMENTS_MAX) {
    throw new InboxError("validation_error", `comments: at most ${LOCAL_REVIEW_COMMENTS_MAX} comments.`, { field: "comments" });
  }
  for (const comment of value) {
    const c = comment as { id?: unknown; text?: unknown } | null;
    if (!c || typeof c !== "object" || Array.isArray(c) || typeof c.id !== "string" || !c.id || c.id.length > 200 || (c.text !== undefined && typeof c.text !== "string")) {
      throw new InboxError("validation_error", "comments: each a comment with an id.", { field: "comments" });
    }
  }
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > LOCAL_REVIEW_ENTRY_MAX_BYTES) {
    throw new InboxError("validation_error", "These comments are too long to keep.", { field: "comments" });
  }
  return value as Record<string, unknown>[];
}

type Entry = { comments: Record<string, unknown>[]; at: string; rev: number };

/** The person's words when a write did not reach the disk (the window's own, for a comment not kept). */
const NOT_SAVED = "The comment was not saved.";

export function createInboxLocalReviews(dataDir: string, now: () => number = Date.now, writeFile: typeof writeFileSync = writeFileSync) {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_LOCAL_REVIEWS_FILE);
  let works: Map<string, Entry> | null = null;
  // The last revision given: a new one is always above it and above the clock, so one never comes back after a restart.
  let issued = 0;

  const load = (): Map<string, Entry> => {
    if (works) return works;
    works = new Map();
    if (!existsSync(file)) return works;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; works?: Record<string, unknown> };
      if (parsed?.v !== 1 || !parsed.works || typeof parsed.works !== "object") throw new Error("not a v1 file");
      for (const [key, value] of Object.entries(parsed.works)) {
        const entry = value as Partial<Entry> | null;
        if (!entry || !Array.isArray(entry.comments) || typeof entry.at !== "string") continue;
        const rev = typeof entry.rev === "number" && Number.isFinite(entry.rev) && entry.rev > 0 ? entry.rev : 1;
        works.set(key, { comments: entry.comments, at: entry.at, rev });
        issued = Math.max(issued, rev);
      }
    } catch {
      // Unreadable: moved aside, never written over.
      try {
        renameSync(file, `${file}.unreadable-${now()}`);
      } catch {
        // Left where it is.
      }
    }
    return works;
  };

  const save = (map: Map<string, Entry>) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFile(temp, `${JSON.stringify({ v: 1, works: Object.fromEntries(map) })}\n`, { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // A folder that can't be written: nothing changes, and the window is told.
      throw new InboxError("write_failed", NOT_SAVED);
    }
  };

  return {
    /** The comments kept for one piece of work, oldest first as they were written, and their revision; none: [] at 0. */
    read(key: string): { comments: Record<string, unknown>[]; rev: number } {
      const entry = load().get(key);
      return { comments: entry?.comments ?? [], rev: entry?.rev ?? 0 };
    },
    /**
     * Keeps these comments for the work (none: its entry goes), made on revision `rev`; answers the new revision.
     * Another revision now: `local_review_stale`, nothing written. The newest `LOCAL_REVIEW_WORKS_MAX` works stay.
     */
    write(key: string, comments: Record<string, unknown>[], rev: number): number {
      const was = load();
      if ((was.get(key)?.rev ?? 0) !== rev) throw new InboxError("local_review_stale", "Changed in another window.");
      const next = new Map(was);
      next.delete(key);
      const made = Math.max(now(), issued + 1);
      if (comments.length > 0) next.set(key, { comments, at: new Date(now()).toISOString(), rev: made });
      while (next.size > LOCAL_REVIEW_WORKS_MAX) next.delete(next.keys().next().value!);
      save(next);
      works = next;
      issued = made;
      return comments.length > 0 ? made : 0;
    },
  };
}

export type InboxLocalReviews = ReturnType<typeof createInboxLocalReviews>;

/**
 * `GET/POST /api/inbox/reviews/local/comments` past the window-only guards (inbox.ts): which work, then its comments
 * and revision, or a write made on a revision. `known(project)`: the project is the Inbox's; `safeBranch`: git takes it;
 * `defaultBase`: the project's default branch, read when a base is named (a base naming it is dropped).
 */
export function localReviewCommentsRoute(
  store: InboxLocalReviews,
  asked: Record<string, unknown>,
  write: boolean,
  known: (project: string) => boolean,
  safeBranch: (branch: string) => boolean,
  defaultBase: string | null = null,
): { status: number; body: Record<string, unknown> } {
  const work = localReviewWorkOf(asked.project, asked.changes, asked.branch ?? null, asked.folder ?? null, asked.base ?? null, defaultBase);
  if (!work || !known(work.project) || (work.branch !== null && !safeBranch(work.branch)) || (work.base !== null && !safeBranch(work.base))) return { status: 400, body: { error: "A project, which changes, and a branch only for a branch.", code: "validation_error" } };
  const key = localReviewKey(work.project, work.changes, work.branch, work.folder, work.base);
  if (!write) return { status: 200, body: store.read(key) };
  if (typeof asked.rev !== "number") return { status: 400, body: { error: "rev: the revision the comments were read at.", code: "validation_error", field: "rev" } };
  try {
    return { status: 200, body: { ok: true, rev: store.write(key, localReviewCommentsOf(asked.comments), asked.rev) } };
  } catch (cause) {
    if (!(cause instanceof InboxError)) throw cause;
    return { status: cause.code === "local_review_stale" ? 409 : cause.code === "write_failed" ? 500 : 400, body: { error: cause.message, code: cause.code } };
  }
}
