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
 * aside, never written over. A write that fails keeps the comments in memory.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";

export const INBOX_LOCAL_REVIEWS_FILE = "local-reviews.json";
export const LOCAL_REVIEW_WORKS_MAX = 100;
export const LOCAL_REVIEW_COMMENTS_MAX = 200;
export const LOCAL_REVIEW_ENTRY_MAX_BYTES = 512 * 1024;

/** Which local work the comments are on: New review's own kinds. */
export type LocalReviewChanges = "uncommitted" | "last" | "branch";

/** The key of one piece of work: its project, its kind and, for a branch's whole diff, the branch. */
export function localReviewKey(project: string, changes: LocalReviewChanges, branch: string | null): string {
  return `${project}:${changes}:${changes === "branch" ? (branch ?? "") : ""}`;
}

/** What a request names: a project id, a kind, and a branch only with `branch`. Null when it is not that. */
export function localReviewWorkOf(project: unknown, changes: unknown, branch: unknown): { project: string; changes: LocalReviewChanges; branch: string | null } | null {
  if (typeof project !== "string" || !project || project.length > 200) return null;
  if (changes !== "uncommitted" && changes !== "last" && changes !== "branch") return null;
  if (changes === "branch" ? typeof branch !== "string" || !branch || branch.length > 255 : branch !== null && branch !== undefined && branch !== "") return null;
  return { project, changes, branch: changes === "branch" ? (branch as string) : null };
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

type Entry = { comments: Record<string, unknown>[]; at: string };

export function createInboxLocalReviews(dataDir: string, now: () => number = Date.now) {
  const dir = inboxDir(dataDir);
  const file = join(dir, INBOX_LOCAL_REVIEWS_FILE);
  let works: Map<string, Entry> | null = null;

  const load = (): Map<string, Entry> => {
    if (works) return works;
    works = new Map();
    if (!existsSync(file)) return works;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; works?: Record<string, unknown> };
      if (parsed?.v !== 1 || !parsed.works || typeof parsed.works !== "object") throw new Error("not a v1 file");
      for (const [key, value] of Object.entries(parsed.works)) {
        const entry = value as Partial<Entry> | null;
        if (entry && Array.isArray(entry.comments) && typeof entry.at === "string") works.set(key, { comments: entry.comments, at: entry.at });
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
      writeFileSync(temp, `${JSON.stringify({ v: 1, works: Object.fromEntries(map) })}\n`, { mode: 0o600 });
      renameSync(temp, file);
    } catch {
      // A folder that can't be written: kept in memory for this run.
    }
  };

  return {
    /** The comments kept for one piece of work, oldest first as they were written; none: an empty list. */
    read(key: string): Record<string, unknown>[] {
      return load().get(key)?.comments ?? [];
    },
    /** Keeps these comments for the work (none: its entry goes). The newest `LOCAL_REVIEW_WORKS_MAX` works stay. */
    write(key: string, comments: Record<string, unknown>[]): void {
      const map = load();
      map.delete(key);
      if (comments.length > 0) map.set(key, { comments, at: new Date(now()).toISOString() });
      while (map.size > LOCAL_REVIEW_WORKS_MAX) map.delete(map.keys().next().value!);
      save(map);
    },
  };
}

export type InboxLocalReviews = ReturnType<typeof createInboxLocalReviews>;
