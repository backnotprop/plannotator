import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getFileContentsForDiff as getGitFileContentsForDiff,
  getGitDiffFingerprint,
  isSameCwdCommitSwitch,
  listPatchFiles,
  parseCommitRangeDiffType,
  parseWorktreeDiffType,
  runGitDiff,
  type ReviewGitRuntime,
} from "./review-core";
import { createGitProvider } from "./vcs-core";

// A run of commits picked in the Commits panel (`commits:<oldest>..<newest>`)
// is reviewed as ONE diff: from the oldest commit's first parent to the newest.

const GIT_ENV: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const dirs: string[] = [];

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8", env: GIT_ENV });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function runtimeFor(cwd: string): ReviewGitRuntime {
  return {
    async runGit(args, options) {
      const result = spawnSync("git", args, { cwd: options?.cwd ?? cwd, encoding: "utf-8", env: GIT_ENV, input: options?.stdin });
      return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", exitCode: result.status ?? 1 };
    },
    async readTextFile() { return null; },
    async getFileInfo() { return null; },
    async readLink() { return null; },
  } as ReviewGitRuntime;
}

/**
 * harbor's history, first parent down the left:
 *
 *   root -> one -> two -> three -> merge -> four
 *                    \-> side --/
 *
 * `merge` takes `side` in as its second parent, so the first-parent list the
 * panel shows is four, merge, three, two, one, root (never `side`).
 */
function initHarbor() {
  const repo = mkdtempSync(join(tmpdir(), "plannotator-commit-range-"));
  dirs.push(repo);
  git(repo, ["init", "-q"]);
  git(repo, ["branch", "-M", "main"]);
  git(repo, ["config", "user.email", "charlie.dunn@example.invalid"]);
  git(repo, ["config", "user.name", "Charlie Dunn"]);
  const commit = (message: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", message]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  const root = commit("root", { "dock.ts": "export const berths = 1;\n" });
  const one = commit("one", { "dock.ts": "export const berths = 2;\n", "tide.ts": "export const tide = 'low';\n" });
  const two = commit("two", { "tide.ts": "export const tide = 'high';\n" });
  git(repo, ["checkout", "-q", "-b", "side"]);
  const side = commit("side", { "crane.ts": "export const crane = true;\n" });
  git(repo, ["checkout", "-q", "main"]);
  const three = commit("three", { "dock.ts": "export const berths = 3;\n" });
  git(repo, ["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
  const merge = git(repo, ["rev-parse", "HEAD"]);
  const four = commit("four", { "tide.ts": "export const tide = 'slack';\n" });
  return { repo, root, one, two, side, three, merge, four };
}

const short = (repo: string, sha: string) => git(repo, ["rev-parse", "--short", sha]);
const paths = (patch: string) => listPatchFiles(patch).map((file) => file.path).sort();

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("commits:<oldest>..<newest>", () => {
  test("is the oldest commit's parent against the newest commit, labelled with its count", async () => {
    const h = initHarbor();
    const runtime = runtimeFor(h.repo);
    const result = await runGitDiff(runtime, `commits:${h.two}..${h.four}`, "main");
    expect(result.error).toBeUndefined();
    // two, three, merge and four on the first-parent list: four commits, not five.
    expect(result.label).toBe(`4 commits: ${short(h.repo, h.two)}..${short(h.repo, h.four)}`);
    const expected = git(h.repo, ["diff", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", `${h.one}..${h.four}`]);
    expect(result.patch.trim()).toBe(expected);
  });

  test("a merge inside the range brings in what it merged", async () => {
    const h = initHarbor();
    const result = await runGitDiff(runtimeFor(h.repo), `commits:${h.three}..${h.merge}`, "main");
    expect(paths(result.patch)).toEqual(["crane.ts", "dock.ts"]);
    expect(result.label).toBe(`2 commits: ${short(h.repo, h.three)}..${short(h.repo, h.merge)}`);
  });

  test("a range from the root commit diffs against the empty tree", async () => {
    const h = initHarbor();
    const result = await runGitDiff(runtimeFor(h.repo), `commits:${h.root}..${h.one}`, "main");
    expect(result.error).toBeUndefined();
    expect(result.label).toBe(`2 commits: ${short(h.repo, h.root)}..${short(h.repo, h.one)}`);
    expect(paths(result.patch)).toEqual(["dock.ts", "tide.ts"]);
    expect(result.patch).toContain("new file mode");
    expect(result.patch).not.toContain("berths = 1");
  });

  test("a one-commit range is exactly that commit's own diff", async () => {
    const h = initHarbor();
    const runtime = runtimeFor(h.repo);
    for (const sha of [h.root, h.two, h.merge]) {
      const range = await runGitDiff(runtime, `commits:${sha}..${sha}`, "main");
      const single = await runGitDiff(runtime, `commit:${sha}`, "main");
      expect(range.patch).toBe(single.patch);
    }
  });

  test("two commits that are not one run of history are refused", async () => {
    const h = initHarbor();
    const backwards = await runGitDiff(runtimeFor(h.repo), `commits:${h.four}..${h.two}`, "main");
    expect(backwards.patch).toBe("");
    expect(backwards.error).toBeTruthy();
  });

  test("a commit reached only through a merge's second parent is not an end of a run", async () => {
    const h = initHarbor();
    const runtime = runtimeFor(h.repo);
    // `side` IS an ancestor of `merge` and `four`, but the panel never lists it.
    for (const newest of [h.merge, h.four]) {
      const result = await runGitDiff(runtime, `commits:${h.side}..${newest}`, "main");
      expect(result.patch).toBe("");
      expect(result.error).toBeTruthy();
    }
    // The same ends picked by their short shas still resolve along the line.
    const shortEnds = await runGitDiff(runtime, `commits:${short(h.repo, h.two)}..${short(h.repo, h.four)}`, "main");
    expect(shortEnds.error).toBeUndefined();
    expect(shortEnds.label).toBe(`4 commits: ${short(h.repo, h.two)}..${short(h.repo, h.four)}`);
  });

  test("file contents read the oldest commit's parent and the newest commit", async () => {
    const h = initHarbor();
    const contents = await getGitFileContentsForDiff(runtimeFor(h.repo), `commits:${h.two}..${h.four}`, "main", "tide.ts");
    expect(contents.oldContent).toBe("export const tide = 'low';\n");
    expect(contents.newContent).toBe("export const tide = 'slack';\n");
    const fromRoot = await getGitFileContentsForDiff(runtimeFor(h.repo), `commits:${h.root}..${h.one}`, "main", "dock.ts");
    expect(fromRoot.oldContent).toBeNull();
    expect(fromRoot.newContent).toBe("export const berths = 2;\n");
  });

  test("the staleness fingerprint ignores new commits and changes when an end is gone", async () => {
    const h = initHarbor();
    const runtime = runtimeFor(h.repo);
    const diffType = `commits:${h.one}..${h.three}` as const;
    const before = await getGitDiffFingerprint(runtime, diffType, "main");
    writeFileSync(join(h.repo, "dock.ts"), "export const berths = 9;\n");
    git(h.repo, ["commit", "-q", "-am", "five"]);
    expect(await getGitDiffFingerprint(runtime, diffType, "main")).toBe(before);
    const missing = await getGitDiffFingerprint(runtime, `commits:${h.one}..${"f".repeat(40)}`, "main");
    expect(missing).not.toBe(before);
    expect(missing).toContain(":gone");
  });

  test("works inside a worktree and keeps the context like a single commit", () => {
    expect(parseCommitRangeDiffType("commits:abcd123..ef45678")).toEqual({ oldest: "abcd123", newest: "ef45678" });
    expect(parseCommitRangeDiffType("commits:abcd123")).toBeNull();
    expect(parseCommitRangeDiffType("commits:HEAD~2..HEAD")).toBeNull();
    expect(parseWorktreeDiffType("worktree:/srv/fern-api:commits:abcd123..ef45678")).toEqual({
      path: "/srv/fern-api",
      subType: "commits:abcd123..ef45678",
    });
    expect(isSameCwdCommitSwitch("commit:abcd123", "commits:abcd123..ef45678")).toBe(true);
    expect(isSameCwdCommitSwitch("worktree:/srv/a:uncommitted", "commits:abcd123..ef45678")).toBe(false);
  });

  test("belongs to the git provider and can be snapshotted", () => {
    const provider = createGitProvider(runtimeFor(tmpdir()));
    expect(provider.ownsDiffType("commits:abcd123..ef45678")).toBe(true);
    expect(provider.supportsSnapshot?.("commits:abcd123..ef45678")).toBe(true);
  });
});
