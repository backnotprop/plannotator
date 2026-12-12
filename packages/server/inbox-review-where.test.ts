/**
 * New review's Branch row, the server (inbox-review-where.ts, `where` and `diffIn` in inbox-local-refs.ts, the summary in
 * inbox-review-changes.ts), on a scratch repository: harbor (main) with worktrees harbor-release-notes (release/0.9),
 * harbor-uploader-fix (fix/uploader) and one on no branch, and branches chore/bump-deps and feat/tide-alerts that
 * nobody has checked out. What regresses:
 *  - a `folder` taken that git does not list as a worktree of the project (a folder beside it, another repository, a
 *    symlink out of it, a relative, `~/`, `..` or option-looking path), or one that is (through a symlink) refused;
 *  - a `branch` or `base` taken that is not a local branch: an option, a path, a range, a remote branch, a tag, a commit,
 *    one that is not there; a folder and a branch together;
 *  - the summary's numbers not the page's: the summary's Whole branch read two dots (`main..HEAD`, which counts what
 *    main gained since) where the page reads three (from the merge base), or a worktree's, a branch's last commit or a
 *    base picked read anywhere but where the page reads them;
 *  - the refs answer without the project's own checkout and its branch, without whether the default branch is a local
 *    one, or naming a worktree as startable that the launch would refuse;
 *  - a branch's first commit (no parent) failing as its Last commit;
 *  - a worktree path holding a newline read as two entries (`git worktree list` without `-z`).
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxReviewPatchSize, type InboxProject, type InboxReviewChanges } from "@plannotator/core/inbox-types";
import { createInboxLocalRefs } from "./inbox-local-refs";
import { createInboxLocalWork } from "./inbox-local-work";
import { readInboxReviewChanges } from "./inbox-review-changes";
import { REVIEW_WHERE_BASE_REFUSED, REVIEW_WHERE_BRANCH_REFUSED, REVIEW_WHERE_FOLDER_REFUSED } from "./inbox-review-where";
import { runtime } from "./git";

function git(repo: string, args: string[]): string {
  const result = spawnSync("git", ["-C", repo, "-c", "user.name=Charlie Dunn", "-c", "user.email=charlie@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf-8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function commit(repo: string, file: string, text: string) {
  writeFileSync(join(repo, file), text);
  git(repo, ["add", file]);
  git(repo, ["commit", "--quiet", "-m", file]);
}

function harbor() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-where-")));
  const repo = join(root, "harbor");
  mkdirSync(repo);
  git(repo, ["init", "--quiet", "-b", "main"]);
  commit(repo, "tides.ts", "export const tides = 1;\n");
  for (const [branch, file] of [["release/0.9", "notes.md"], ["fix/uploader", "upload.ts"], ["chore/bump-deps", "deps.json"], ["feat/tide-alerts", "alerts.ts"]] as const) {
    git(repo, ["checkout", "--quiet", "-b", branch, "main"]);
    commit(repo, file, `${branch} one\n`);
    commit(repo, file, `${branch} one\n${branch} two\n`);
    git(repo, ["checkout", "--quiet", "main"]);
  }
  // main moves on after the branches left it: a two-dot read would count this too.
  commit(repo, "harbor.ts", "export const harbor = 'Studio';\nexport const berths = 12;\n");
  git(repo, ["tag", "v0.8", "main"]);
  git(repo, ["update-ref", "refs/remotes/origin/main", "main"]);
  const notes = join(root, "harbor-release-notes");
  const uploader = join(root, "harbor-uploader-fix");
  const detached = join(root, "harbor-bisect");
  git(repo, ["worktree", "add", "--quiet", notes, "release/0.9"]);
  git(repo, ["worktree", "add", "--quiet", uploader, "fix/uploader"]);
  git(repo, ["worktree", "add", "--quiet", "--detach", detached, "chore/bump-deps"]);
  writeFileSync(join(notes, "notes.md"), "release/0.9 one\nedited in the worktree, by Bob Tully\n");
  writeFileSync(join(repo, "tides.ts"), "export const tides = 2;\n");
  // Not worktrees: a folder beside them, another repository, a symlink to a worktree and one out of the project.
  const beside = join(root, "harbor-copy");
  mkdirSync(beside);
  const other = join(root, "ledger");
  mkdirSync(other);
  git(other, ["init", "--quiet", "-b", "main"]);
  commit(other, "ledger.ts", "export const ledger = 1;\n");
  const linkToNotes = join(root, "notes-link");
  symlinkSync(notes, linkToNotes);
  const linkOut = join(root, "ledger-link");
  symlinkSync(other, linkOut);
  return { root, repo, notes, uploader, detached, beside, other, linkToNotes, linkOut };
}

const project = (root: string): InboxProject => ({ id: "prj_harbor", key: "prj_harbor-k", name: "harbor", root, created_at: "2026-12-01T00:00:00.000Z" });

function services(repo: string) {
  const p = project(repo);
  const refs = createInboxLocalRefs({ runtime, projects: () => [p], project: (id) => (id === p.id ? p : null), skip: () => false });
  const work = createInboxLocalWork({ runtime, projects: () => [p], skip: () => false });
  return { p, refs, work };
}

describe("New review's Branch row: what the server takes", () => {
  test("a folder only when git lists it as a worktree of the project (symlinks resolved); a branch or base only when it is a local branch", async () => {
    const h = harbor();
    const { p, refs } = services(h.repo);
    const ask = (asked: Partial<{ folder: string; branch: string; base: string }>) => refs.where(p, { folder: asked.folder ?? null, branch: asked.branch ?? null, base: asked.base ?? null });
    expect(await ask({ folder: h.notes })).toEqual({ top: h.notes, folder: h.notes, branch: null, base: null });
    expect(await ask({ folder: h.detached })).toMatchObject({ folder: h.detached });
    expect(await ask({ folder: h.linkToNotes })).toMatchObject({ folder: h.notes });
    expect(await ask({ branch: "feat/tide-alerts", base: "release/0.9" })).toEqual({ top: h.repo, folder: null, branch: "feat/tide-alerts", base: "refs/heads/release/0.9" });
    for (const folder of [h.beside, h.other, h.linkOut, join(h.root, "gone"), "harbor-release-notes", "~/harbor-release-notes", `${h.notes}/../harbor-uploader-fix`, `-${h.notes}`, "--output=/tmp/x", `${h.notes}\0`]) {
      expect([folder, await ask({ folder })]).toEqual([folder, { refused: REVIEW_WHERE_FOLDER_REFUSED }]);
    }
    for (const branch of ["--output=/tmp/x", "-b", "../main", "/etc/passwd", "main..feat/tide-alerts", "origin/main", "v0.8", git(h.repo, ["rev-parse", "main"]), "refs/heads/main", "no-such-branch", "main~1", "main^{commit}", "fix\\uploader", "fix/uploader/"]) {
      expect([branch, await ask({ branch })]).toEqual([branch, { refused: REVIEW_WHERE_BRANCH_REFUSED }]);
      expect([branch, await ask({ base: branch })]).toEqual([branch, { refused: REVIEW_WHERE_BASE_REFUSED }]);
    }
    expect(await ask({ folder: h.notes, branch: "release/0.9" })).toEqual({ refused: REVIEW_WHERE_FOLDER_REFUSED });
    // Nothing named: the project's own folder, as before the row.
    expect(await ask({})).toEqual({ top: h.repo, folder: null, branch: null, base: null });
  });

  test("the refs answer names the project's own checkout and its branch", async () => {
    const h = harbor();
    const { p, refs } = services(h.repo);
    const answer = await refs.refs(p);
    expect(answer?.own?.branch).toBe("main");
    expect(realpathSync(answer!.own!.folder)).toBe(h.repo);
    expect(answer!.folders.map((row) => row.branch).sort()).toEqual([null, "fix/uploader", "release/0.9"].sort());
  });

  test("the summary's numbers are the page's, for every pick", async () => {
    const h = harbor();
    const { p, refs, work } = services(h.repo);
    const size = (patch: string) => inboxReviewPatchSize(patch);
    const cases: { name: string; summary: () => Promise<{ files: number; additions: number; deletions: number }>; page: () => Promise<{ patch: string } | null> }[] = [
      { name: "own checkout, uncommitted", summary: () => readInboxReviewChanges(h.repo, "uncommitted"), page: () => work.diff(p, null) },
      { name: "own checkout, last commit", summary: () => readInboxReviewChanges(h.repo, "last"), page: () => work.diff(p, null, true) },
      // The page opens the own checkout's Whole branch as its branch by ref; checked out here on a feature branch.
      ...(["uncommitted", "last", "branch"] as InboxReviewChanges[]).map((changes) => ({
        name: `worktree release/0.9, ${changes}`,
        summary: () => readInboxReviewChanges(h.notes, changes),
        page: () => refs.diffIn(p, h.notes, changes as "uncommitted" | "last" | "branch", null),
      })),
      { name: "worktree release/0.9's whole branch by ref", summary: () => readInboxReviewChanges(h.notes, "branch"), page: () => work.diff(p, "release/0.9") },
      { name: "no branch, whole branch", summary: () => readInboxReviewChanges(h.detached, "branch"), page: () => refs.diffIn(p, h.detached, "branch", null) },
      { name: "not checked out, last commit", summary: () => readInboxReviewChanges(h.repo, "last", "feat/tide-alerts"), page: () => work.diff(p, "feat/tide-alerts", true) },
      { name: "not checked out, whole branch", summary: () => readInboxReviewChanges(h.repo, "branch", "feat/tide-alerts"), page: () => work.diff(p, "feat/tide-alerts") },
      { name: "not checked out, since release/0.9", summary: () => readInboxReviewChanges(h.repo, "branch", "feat/tide-alerts", undefined, "refs/heads/release/0.9"), page: () => work.diff(p, "feat/tide-alerts", false, "refs/heads/release/0.9") },
      { name: "worktree, since chore/bump-deps", summary: () => readInboxReviewChanges(h.uploader, "branch", null, undefined, "refs/heads/chore/bump-deps"), page: () => refs.diffIn(p, h.uploader, "branch", "refs/heads/chore/bump-deps") },
    ];
    for (const c of cases) {
      const [summary, page] = await Promise.all([c.summary(), c.page()]);
      const { files, additions, deletions } = summary;
      expect([c.name, { files, additions, deletions }]).toEqual([c.name, size(page!.patch)]);
      expect([c.name, files > 0]).toEqual([c.name, true]);
    }
    // A worktree's Uncommitted is its own, not the project's checkout's.
    expect((await refs.diffIn(p, h.notes, "uncommitted", null)).patch).toContain("Bob Tully");
    expect((await work.diff(p, null))!.patch).not.toContain("Bob Tully");
    // Whole branch on a checked-out branch: from the merge base, so what main gained since it left is not counted.
    const whole = await readInboxReviewChanges(h.notes, "branch");
    expect([whole.files, whole.base, whole.branch]).toEqual([1, "main", "release/0.9"]);
    // The project's own checkout on a branch of its own: its Whole branch (the box reads its HEAD, the page its branch by ref).
    git(h.repo, ["checkout", "--quiet", "-b", "feat/own-berths", "main"]);
    commit(h.repo, "berths.ts", "export const own = 1;\n");
    const ownWhole = await readInboxReviewChanges(h.repo, "branch");
    const ownPage = await work.diff(p, "feat/own-berths");
    expect([ownWhole.branch, ownWhole.base, ownWhole.files > 0]).toEqual(["feat/own-berths", "main", true]);
    expect({ files: ownWhole.files, additions: ownWhole.additions, deletions: ownWhole.deletions }).toEqual(size(ownPage!.patch));
  });

  test("a branch whose only commit has no parent: its last commit is read against the empty tree, the box's and the page's alike", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "review-where-root-")));
    const repo = join(root, "quill-docs");
    mkdirSync(repo);
    git(repo, ["init", "--quiet", "-b", "main"]);
    commit(repo, "readme.md", "# quill\n");
    git(repo, ["checkout", "--quiet", "--orphan", "fresh-start"]);
    git(repo, ["rm", "--quiet", "-r", "--cached", "."]);
    commit(repo, "start.md", "a first line\nand a second\n");
    git(repo, ["checkout", "--quiet", "-f", "main"]);
    const { p, work } = services(repo);
    const summary = await readInboxReviewChanges(repo, "last", "fresh-start");
    const page = await work.diff(p, "fresh-start", true);
    expect([summary.files, summary.additions]).toEqual([1, 2]);
    expect(page!.patch).toContain("+a first line");
    expect(inboxReviewPatchSize(page!.patch)).toEqual({ files: summary.files, additions: summary.additions, deletions: summary.deletions });
  });

  test("the refs answer: the default branch read by ref only when local; a worktree a session may start in, by the launch's own rule", async () => {
    const h = harbor();
    const p = project(h.repo);
    const asked: string[] = [];
    const refs = createInboxLocalRefs({ runtime, projects: () => [p], project: () => p, skip: () => false, pickedFolder: async (folder) => (asked.push(folder), folder === h.notes ? folder : null) });
    const answer = await refs.refs(p);
    expect(answer!.base_local).toBe(true);
    expect(answer!.startable).toEqual([h.notes]);
    expect(asked.sort()).toEqual([h.notes, h.uploader, h.detached].sort());
  });

  test("a launch check that fails says the worktree is not startable; the refs answer is still given", async () => {
    const h = harbor();
    const p = project(h.repo);
    for (const pickedFolder of [async (folder: string): Promise<string | null> => (folder === h.notes ? folder : Promise.reject(new Error("launch store unreadable"))), (folder: string): Promise<string | null> => { if (folder !== h.notes) throw new Error("thrown at once"); return Promise.resolve(folder); }]) {
      const refs = createInboxLocalRefs({ runtime, projects: () => [p], project: () => p, skip: () => false, pickedFolder });
      const answer = await refs.refs(p);
      expect(answer!.startable).toEqual([h.notes]);
      expect(answer!.folders.length).toBeGreaterThan(0);
    }
  });

  test("a worktree whose folder name holds a newline is one entry, never a forged second one", async () => {
    const h = harbor();
    const odd = join(h.root, "harbor\nworktree /etc");
    git(h.repo, ["worktree", "add", "--quiet", "--detach", odd, "main"]);
    const { p, refs } = services(h.repo);
    const folders = (await refs.refs(p))!.folders.map((row) => row.folder);
    expect(folders).toContain(odd);
    expect(folders).not.toContain("/etc");
    expect(await refs.where(p, { folder: "/etc", branch: null, base: null })).toEqual({ refused: REVIEW_WHERE_FOLDER_REFUSED });
  });
});
