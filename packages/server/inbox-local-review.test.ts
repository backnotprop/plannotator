/**
 * The person's comments on local work, kept with no thread (inbox-local-review.ts). What regresses:
 *  - comments written for one piece of work lost on a restart (a new store on the same folder), or read back for
 *    another work (another kind, another branch, another project);
 *  - an empty write leaving the work's entry behind, or the file written readable by others;
 *  - a file that cannot be read written over (the person's words lost) instead of moved aside;
 *  - more than the caps kept (comments per work, works in all), or a comment with no id taken;
 *  - a write made on an older list taken (a second window writing back comments another one sent or changed);
 *  - a write that did not reach the disk answered as kept, or kept in memory as if it had;
 *  - the route taking a write with no revision, `changes=last` with a branch, or an unknown project;
 *  - the device door (a phone, a linked computer) reaching the route at all.
 * Sandboxed: a temp data folder, never the real ~/.plannotator.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { doorRouteOf } from "./inbox-devices";
import { createInboxLocalReviews, INBOX_LOCAL_REVIEWS_FILE, LOCAL_REVIEW_COMMENTS_MAX, LOCAL_REVIEW_WORKS_MAX, localReviewCommentsOf, localReviewCommentsRoute, localReviewKey, localReviewWorkOf } from "./inbox-local-review";

const dataDir = () => mkdtempSync(join(tmpdir(), "local-review-"));
const comment = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, type: "comment", scope: "line", filePath: "src/berths.ts", lineStart: 9, lineEnd: 9, side: "new", text, createdAt: 1, ...extra });
const texts = (list: { comments: Record<string, unknown>[] }) => list.comments.map((c) => c.text);

describe("local review comments", () => {
  test("kept per project and kind of work, and still there after a restart", () => {
    const dir = dataDir();
    const store = createInboxLocalReviews(dir);
    const uncommitted = localReviewKey("prj_harbor", "uncommitted", null);
    const branch = localReviewKey("prj_harbor", "branch", "charlie/berths");
    const rev = store.write(uncommitted, [comment("c1", "Half a metre of clearance is a guess.", { anchorSnapshot: "12:abc", anchorText: "const low" }), comment("c2", "Name this tide.")], 0);
    store.write(branch, [comment("c3", "On the branch only.")], 0);

    const again = createInboxLocalReviews(dir);
    expect(texts(again.read(uncommitted))).toEqual(["Half a metre of clearance is a guess.", "Name this tide."]);
    // The revision survives too: a window open across the restart still writes on what it read.
    expect(again.read(uncommitted).rev).toBe(rev);
    // What the window wrote rides back as it was: the code a comment was written on decides later whether its lines are gone.
    expect(again.read(uncommitted).comments[0]).toMatchObject({ anchorSnapshot: "12:abc", anchorText: "const low" });
    expect(again.read(branch).comments.map((c) => c.id)).toEqual(["c3"]);
    expect(again.read(localReviewKey("prj_harbor", "last", null))).toEqual({ comments: [], rev: 0 });
    expect(again.read(localReviewKey("prj_fern-api", "uncommitted", null)).comments).toEqual([]);
    expect(again.read(localReviewKey("prj_harbor", "branch", "bob/other")).comments).toEqual([]);
    const file = join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE);
    expect(statSync(file).mode & 0o077).toBe(0);
  });

  test("an empty write forgets the work (sent to an agent, or every comment deleted)", () => {
    const dir = dataDir();
    const store = createInboxLocalReviews(dir);
    const key = localReviewKey("prj_harbor", "uncommitted", null);
    const rev = store.write(key, [comment("c1", "One.")], 0);
    expect(store.write(key, [], rev)).toBe(0);
    expect(createInboxLocalReviews(dir).read(key)).toEqual({ comments: [], rev: 0 });
    const kept = JSON.parse(readFileSync(join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE), "utf8")) as { works: Record<string, unknown> };
    expect(Object.keys(kept.works)).toEqual([]);
  });

  test("two windows: a write made on a list another window changed since is refused, and changes nothing", () => {
    const dir = dataDir();
    let clock = 1000;
    const store = createInboxLocalReviews(dir, () => clock);
    const key = localReviewKey("prj_harbor", "uncommitted", null);
    // Both windows read the list with one comment.
    const read = store.write(key, [comment("c1", "One.")], 0);
    // Window A sends it (the list is cleared); window B, still on the old list, adds a comment to it.
    expect(store.write(key, [], read)).toBe(0);
    expect(() => store.write(key, [comment("c1", "One."), comment("c2", "Two.")], read)).toThrow(expect.objectContaining({ code: "local_review_stale" }));
    expect(store.read(key)).toEqual({ comments: [], rev: 0 });
    // B reads again and makes its change on that: only its own comment, never the one that went.
    expect(store.write(key, [comment("c2", "Two.")], store.read(key).rev)).toBeGreaterThan(0);
    expect(texts(store.read(key))).toEqual(["Two."]);
    // Two quick edits: the second, made on the first's revision, lands; one made on the older one does not.
    const first = store.read(key).rev;
    clock = 900; // a clock that went back still gives a newer revision
    const second = store.write(key, [comment("c2", "Two, edited.")], first);
    expect(second).toBeGreaterThan(first);
    expect(() => store.write(key, [comment("c2", "Two, stale.")], first)).toThrow(expect.objectContaining({ code: "local_review_stale" }));
    expect(texts(store.read(key))).toEqual(["Two, edited."]);
  });

  test("a write that does not reach the disk is refused, and the kept list stays as it was", () => {
    const dir = dataDir();
    let broken = false;
    const store = createInboxLocalReviews(dir, Date.now, ((...args: Parameters<typeof writeFileSync>) => {
      if (broken) throw new Error("EACCES");
      return writeFileSync(...args);
    }) as typeof writeFileSync);
    const key = localReviewKey("prj_harbor", "uncommitted", null);
    const rev = store.write(key, [comment("c1", "One.")], 0);
    broken = true;
    const answer = localReviewCommentsRoute(store, { project: "prj_harbor", changes: "uncommitted", rev, comments: [comment("c1", "One."), comment("c2", "Two.")] }, true, () => true, () => true);
    expect([answer.status, answer.body.code]).toEqual([500, "write_failed"]);
    expect(answer.body.ok).toBeUndefined();
    expect(store.read(key)).toEqual({ comments: [comment("c1", "One.")], rev });
    expect(texts(createInboxLocalReviews(dir).read(key))).toEqual(["One."]);
  });

  test("the route: a write names its revision; which work is checked; a stale write is a 409", () => {
    const store = createInboxLocalReviews(dataDir());
    const known = (id: string) => id === "prj_harbor";
    const safe = (branch: string) => !branch.startsWith("-");
    const route = (asked: Record<string, unknown>, write = false) => localReviewCommentsRoute(store, asked, write, known, safe);
    const wrote = route({ project: "prj_harbor", changes: "uncommitted", rev: 0, comments: [comment("c1", "One.")] }, true);
    expect(wrote.status).toBe(200);
    const read = route({ project: "prj_harbor", changes: "uncommitted" });
    expect(read).toEqual({ status: 200, body: { comments: [comment("c1", "One.")], rev: wrote.body.rev } });
    expect(route({ project: "prj_harbor", changes: "uncommitted", comments: [] }, true).status).toBe(400);
    expect(route({ project: "prj_harbor", changes: "uncommitted", rev: 0, comments: [] }, true)).toMatchObject({ status: 409, body: { code: "local_review_stale" } });
    expect(route({ project: "prj_harbor", changes: "uncommitted", branch: "main" }).status).toBe(400);
    expect(route({ project: "prj_harbor", changes: "uncommitted", branch: "main", rev: 0, comments: [] }, true).status).toBe(400);
    expect(route({ project: "prj_other", changes: "uncommitted" }).status).toBe(400);
    expect(route({ project: "prj_harbor", changes: "branch", branch: "--output=/tmp/x" }).status).toBe(400);
    expect(route({ project: "prj_harbor", changes: "uncommitted", rev: wrote.body.rev, comments: [{ text: "no id" }] }, true).status).toBe(400);
    expect(texts(store.read(localReviewKey("prj_harbor", "uncommitted", null)))).toEqual(["One."]);
  });

  test("a base naming the project's default branch keys as the work on the default base: a hand-made `&base=main` reads the same comments", () => {
    const store = createInboxLocalReviews(dataDir());
    const route = (asked: Record<string, unknown>, write = false) => localReviewCommentsRoute(store, asked, write, () => true, () => true, "main") as { status: number; body: { comments: Record<string, unknown>[] } };
    const wrote = route({ project: "prj_harbor", changes: "branch", branch: "charlie/berths", rev: 0, comments: [comment("c1", "On the default base.")] }, true);
    expect(wrote.status).toBe(200);
    expect(texts(route({ project: "prj_harbor", changes: "branch", branch: "charlie/berths", base: "main" }).body)).toEqual(["On the default base."]);
    // Another base is still its own work.
    expect(texts(route({ project: "prj_harbor", changes: "branch", branch: "charlie/berths", base: "release/0.9" }).body)).toEqual([]);
    expect(localReviewWorkOf("prj_harbor", "branch", "charlie/berths", null, "main", "main")?.base).toBeNull();
    expect(localReviewWorkOf("prj_harbor", "branch", "charlie/berths", null, "release/0.9", "main")?.base).toBe("release/0.9");
  });

  test("the device door never reaches the route, for a phone or a linked computer", () => {
    for (const method of ["GET", "POST"]) {
      for (const machine of [false, true]) {
        for (const route of ["reviews/local/comments", "reviews/local", "reviews/local/diff"]) {
          expect([method, machine, route, doorRouteOf(method, route, machine)?.windowPath ?? null]).toEqual([method, machine, route, null]);
        }
      }
    }
  });

  test("a file that cannot be read is moved aside, never written over", () => {
    const dir = dataDir();
    mkdirSync(inboxDir(dir), { recursive: true });
    writeFileSync(join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE), "{ not json");
    const store = createInboxLocalReviews(dir, () => 42);
    expect(store.read(localReviewKey("prj_harbor", "uncommitted", null)).comments).toEqual([]);
    expect(readdirSync(inboxDir(dir))).toContain(`${INBOX_LOCAL_REVIEWS_FILE}.unreadable-42`);
    expect(readFileSync(join(inboxDir(dir), `${INBOX_LOCAL_REVIEWS_FILE}.unreadable-42`), "utf8")).toBe("{ not json");
  });

  test("the newest works are kept, the oldest go first", () => {
    const dir = dataDir();
    const store = createInboxLocalReviews(dir);
    for (let i = 0; i <= LOCAL_REVIEW_WORKS_MAX; i++) store.write(localReviewKey(`prj_${i}`, "uncommitted", null), [comment("c", `work ${i}`)], 0);
    const again = createInboxLocalReviews(dir);
    expect(again.read(localReviewKey("prj_0", "uncommitted", null)).comments).toEqual([]);
    expect(again.read(localReviewKey(`prj_${LOCAL_REVIEW_WORKS_MAX}`, "uncommitted", null)).comments).toHaveLength(1);
    expect(existsSync(join(inboxDir(dir), INBOX_LOCAL_REVIEWS_FILE))).toBe(true);
  });

  test("what a request may name and write", () => {
    expect(localReviewWorkOf("prj_harbor", "uncommitted", null)).toEqual({ project: "prj_harbor", changes: "uncommitted", branch: null, folder: null, base: null });
    expect(localReviewWorkOf("prj_harbor", "branch", "charlie/berths")).toEqual({ project: "prj_harbor", changes: "branch", branch: "charlie/berths", folder: null, base: null });
    expect(localReviewWorkOf("prj_harbor", "branch", null)).toBeNull();
    // New review's Branch row: a branch's last commit by ref; a worktree's own changes by its folder; a base picked.
    expect(localReviewWorkOf("prj_harbor", "last", "feat/tide-alerts")).toEqual({ project: "prj_harbor", changes: "last", branch: "feat/tide-alerts", folder: null, base: null });
    expect(localReviewWorkOf("prj_harbor", "uncommitted", null, "/work/harbor-release-notes")).toEqual({ project: "prj_harbor", changes: "uncommitted", branch: null, folder: "/work/harbor-release-notes", base: null });
    expect(localReviewWorkOf("prj_harbor", "branch", "charlie/berths", null, "release/0.9")?.base).toBe("release/0.9");
    expect(localReviewWorkOf("prj_harbor", "last", "charlie/berths", null, "release/0.9")).toBeNull();
    expect(localReviewWorkOf("prj_harbor", "branch", "charlie/berths", null, 42)).toBeNull();
    expect(localReviewWorkOf("prj_harbor", "branch", null, "/work/harbor-detached")?.folder).toBe("/work/harbor-detached");
    for (const [changes, branch, folder] of [
      ["uncommitted", "main", null],
      ["branch", "main", "/work/harbor-release-notes"],
      ["uncommitted", null, "relative/harbor"],
      ["uncommitted", null, "/work/../etc"],
      ["uncommitted", null, "/work/./harbor"],
      ["uncommitted", null, "/work/har\0bor"],
      ["uncommitted", null, 42],
    ] as const) {
      expect([changes, branch, folder, localReviewWorkOf("prj_harbor", changes, branch, folder)]).toEqual([changes, branch, folder, null]);
    }
    expect(localReviewWorkOf("prj_harbor", "staged", null)).toBeNull();
    expect(localReviewWorkOf("", "uncommitted", null)).toBeNull();
    expect(() => localReviewCommentsOf([{ text: "no id" }])).toThrow();
    expect(() => localReviewCommentsOf("not a list")).toThrow();
    expect(() => localReviewCommentsOf(Array.from({ length: LOCAL_REVIEW_COMMENTS_MAX + 1 }, (_, i) => comment(`c${i}`, "x")))).toThrow();
    expect(() => localReviewCommentsOf([comment("c1", "x".repeat(600 * 1024))])).toThrow();
    expect(localReviewCommentsOf([comment("c1", "fine")])).toHaveLength(1);
  });

  test("a worktree's comments are its own: never on the project's own checkout, whose kept comments stay where they were", () => {
    const store = createInboxLocalReviews(dataDir());
    // Kept before the Branch row: the project's own checkout, keyed as it always was.
    expect(localReviewKey("prj_harbor", "uncommitted", null)).toBe("prj_harbor:uncommitted:");
    expect(localReviewKey("prj_harbor", "last", null)).toBe("prj_harbor:last:");
    expect(localReviewKey("prj_harbor", "branch", "charlie/berths")).toBe("prj_harbor:branch:charlie/berths");
    const route = (asked: Record<string, unknown>, write = false) => localReviewCommentsRoute(store, asked, write, () => true, () => true);
    expect(route({ project: "prj_harbor", changes: "uncommitted", rev: 0, comments: [comment("own", "On the main checkout.")] }, true).status).toBe(200);
    expect(route({ project: "prj_harbor", changes: "uncommitted", folder: "/work/harbor-release-notes", rev: 0, comments: [comment("wt", "On the worktree.")] }, true).status).toBe(200);
    expect(texts(route({ project: "prj_harbor", changes: "uncommitted" }).body as { comments: Record<string, unknown>[] })).toEqual(["On the main checkout."]);
    expect(texts(route({ project: "prj_harbor", changes: "uncommitted", folder: "/work/harbor-release-notes" }).body as { comments: Record<string, unknown>[] })).toEqual(["On the worktree."]);
    expect(texts(route({ project: "prj_harbor", changes: "uncommitted", folder: "/work/harbor-uploader-fix" }).body as { comments: Record<string, unknown>[] })).toEqual([]);
    // A branch's last commit by ref is not the checked-out one's.
    expect(texts(route({ project: "prj_harbor", changes: "last", branch: "feat/tide-alerts" }).body as { comments: Record<string, unknown>[] })).toEqual([]);
  });

  test("a whole branch since a base picked is its own work; on the default base (no base named) its key is as before", () => {
    const store = createInboxLocalReviews(dataDir());
    expect(localReviewKey("prj_harbor", "branch", "feat/tide-alerts", null, null)).toBe("prj_harbor:branch:feat/tide-alerts");
    expect(localReviewKey("prj_harbor", "branch", "feat/tide-alerts", null, "release/0.9")).toBe("prj_harbor:branch:feat/tide-alerts@release/0.9");
    expect(localReviewKey("prj_harbor", "branch", null, "/work/harbor-bisect", "release/0.9")).toBe("prj_harbor:branch:@release/0.9:/work/harbor-bisect");
    const route = (asked: Record<string, unknown>, write = false) => localReviewCommentsRoute(store, asked, write, () => true, (name) => !name.startsWith("-"));
    const list = (asked: Record<string, unknown>) => texts(route(asked).body as { comments: Record<string, unknown>[] });
    expect(route({ project: "prj_harbor", changes: "branch", branch: "feat/tide-alerts", rev: 0, comments: [comment("m", "Since main.")] }, true).status).toBe(200);
    expect(route({ project: "prj_harbor", changes: "branch", branch: "feat/tide-alerts", base: "release/0.9", rev: 0, comments: [comment("r", "Since release.")] }, true).status).toBe(200);
    expect([list({ project: "prj_harbor", changes: "branch", branch: "feat/tide-alerts" }), list({ project: "prj_harbor", changes: "branch", branch: "feat/tide-alerts", base: "release/0.9" })]).toEqual([["Since main."], ["Since release."]]);
    expect(route({ project: "prj_harbor", changes: "branch", branch: "feat/tide-alerts", base: "--output=/tmp/x" }).status).toBe(400);
  });
});
