/**
 * The person's comments on local work, kept with no thread (inbox-local-review.ts). What regresses:
 *  - comments written for one piece of work lost on a restart (a new store on the same folder), or read back for
 *    another work (another kind, another branch, another project);
 *  - an empty write leaving the work's entry behind, or the file written readable by others;
 *  - a file that cannot be read written over (the person's words lost) instead of moved aside;
 *  - more than the caps kept (comments per work, works in all), or a comment with no id taken.
 * Sandboxed: a temp data folder, never the real ~/.plannotator.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { createInboxLocalReviews, INBOX_LOCAL_REVIEWS_FILE, LOCAL_REVIEW_COMMENTS_MAX, LOCAL_REVIEW_WORKS_MAX, localReviewCommentsOf, localReviewKey, localReviewWorkOf } from "./inbox-local-review";

const dataDir = () => mkdtempSync(join(tmpdir(), "local-review-"));
const comment = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, type: "comment", scope: "line", filePath: "src/berths.ts", lineStart: 9, lineEnd: 9, side: "new", text, createdAt: 1, ...extra });

describe("local review comments", () => {
  test("kept per project and kind of work, and still there after a restart", () => {
    const dir = dataDir();
    const store = createInboxLocalReviews(dir);
    const uncommitted = localReviewKey("prj_harbor", "uncommitted", null);
    const branch = localReviewKey("prj_harbor", "branch", "charlie/berths");
    store.write(uncommitted, [comment("c1", "Half a metre of clearance is a guess.", { anchorSnapshot: "12:abc", anchorText: "const low" }), comment("c2", "Name this tide.")]);
    store.write(branch, [comment("c3", "On the branch only.")]);

    const again = createInboxLocalReviews(dir);
    expect(again.read(uncommitted).map((c) => c.text)).toEqual(["Half a metre of clearance is a guess.", "Name this tide."]);
    // What the window wrote rides back as it was: the code a comment was written on decides later whether its lines are gone.
    expect(again.read(uncommitted)[0]).toMatchObject({ anchorSnapshot: "12:abc", anchorText: "const low" });
    expect(again.read(branch).map((c) => c.id)).toEqual(["c3"]);
    expect(again.read(localReviewKey("prj_harbor", "last", null))).toEqual([]);
    expect(again.read(localReviewKey("prj_fern-api", "uncommitted", null))).toEqual([]);
    expect(again.read(localReviewKey("prj_harbor", "branch", "bob/other"))).toEqual([]);
    const file = join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE);
    expect(statSync(file).mode & 0o077).toBe(0);
  });

  test("an empty write forgets the work (sent to an agent, or every comment deleted)", () => {
    const dir = dataDir();
    const store = createInboxLocalReviews(dir);
    const key = localReviewKey("prj_harbor", "uncommitted", null);
    store.write(key, [comment("c1", "One.")]);
    store.write(key, []);
    expect(createInboxLocalReviews(dir).read(key)).toEqual([]);
    const kept = JSON.parse(readFileSync(join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE), "utf8")) as { works: Record<string, unknown> };
    expect(Object.keys(kept.works)).toEqual([]);
  });

  test("a file that cannot be read is moved aside, never written over", () => {
    const dir = dataDir();
    mkdirSync(inboxDir(dir), { recursive: true });
    writeFileSync(join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE), "{ not json");
    const store = createInboxLocalReviews(dir, () => 42);
    expect(store.read(localReviewKey("prj_harbor", "uncommitted", null))).toEqual([]);
    expect(readdirSync(inboxDir(dir))).toContain(`${INBOX_LOCAL_REVIEWS_FILE}.unreadable-42`);
    expect(readFileSync(join(inboxDir(dir), `${INBOX_LOCAL_REVIEWS_FILE}.unreadable-42`), "utf8")).toBe("{ not json");
  });

  test("the newest works are kept, the oldest go first", () => {
    const dir = dataDir();
    const store = createInboxLocalReviews(dir);
    for (let i = 0; i <= LOCAL_REVIEW_WORKS_MAX; i++) store.write(localReviewKey(`prj_${i}`, "uncommitted", null), [comment("c", `work ${i}`)]);
    const again = createInboxLocalReviews(dir);
    expect(again.read(localReviewKey("prj_0", "uncommitted", null))).toEqual([]);
    expect(again.read(localReviewKey(`prj_${LOCAL_REVIEW_WORKS_MAX}`, "uncommitted", null))).toHaveLength(1);
    expect(existsSync(join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE))).toBe(true);
  });

  test("what a request may name and write", () => {
    expect(localReviewWorkOf("prj_harbor", "uncommitted", null)).toEqual({ project: "prj_harbor", changes: "uncommitted", branch: null });
    expect(localReviewWorkOf("prj_harbor", "branch", "charlie/berths")).toEqual({ project: "prj_harbor", changes: "branch", branch: "charlie/berths" });
    expect(localReviewWorkOf("prj_harbor", "branch", null)).toBeNull();
    expect(localReviewWorkOf("prj_harbor", "last", "main")).toBeNull();
    expect(localReviewWorkOf("prj_harbor", "staged", null)).toBeNull();
    expect(localReviewWorkOf("", "uncommitted", null)).toBeNull();
    expect(() => localReviewCommentsOf([{ text: "no id" }])).toThrow();
    expect(() => localReviewCommentsOf("not a list")).toThrow();
    expect(() => localReviewCommentsOf(Array.from({ length: LOCAL_REVIEW_COMMENTS_MAX + 1 }, (_, i) => comment(`c${i}`, "x")))).toThrow();
    expect(() => localReviewCommentsOf([comment("c1", "x".repeat(600 * 1024))])).toThrow();
    expect(localReviewCommentsOf([comment("c1", "fine")])).toHaveLength(1);
  });
});
