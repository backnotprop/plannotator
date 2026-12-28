import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readlinkSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import {
  getGitDiffFingerprint,
  MAX_REVIEW_FILE_CONTENT_BYTES,
  type ReviewGitRuntime,
} from "./review-core";

// Real-git runtime against a throwaway repo — fingerprints are only meaningful
// against actual VCS behavior, so no mocks.
const runtime: ReviewGitRuntime = {
  async runGit(args, options) {
    const proc = Bun.spawn(["git", ...args], {
      cwd: options?.cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: options?.stdin === undefined
        ? "ignore"
        : new TextEncoder().encode(options.stdin),
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const exitCode = await proc.exited;
    return { exitCode, stdout, stderr };
  },
  async readTextFile(path) {
    try {
      return await Bun.file(path).text();
    } catch {
      return null;
    }
  },
  async getFileInfo(basePath, path) {
    const fullPath = resolvePath(basePath ?? "", path);
    try {
      const fileStat = lstatSync(fullPath);
      return {
        path: fullPath,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        isFile: fileStat.isFile(),
        isSymbolicLink: fileStat.isSymbolicLink(),
        isExecutable: (fileStat.mode & 0o111) !== 0,
      };
    } catch {
      return null;
    }
  },
  async readLink(path) {
    try {
      return readlinkSync(path);
    } catch {
      return null;
    }
  },
};

let repo: string;

async function git(...args: string[]): Promise<void> {
  const result = await runtime.runGit(args, { cwd: repo });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "pn-fingerprint-"));
  await git("init", "-b", "main");
  await git("config", "user.email", "test@test");
  await git("config", "user.name", "test");
  writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
  await git("add", "-A");
  await git("commit", "-m", "init");
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("getGitDiffFingerprint", () => {
  test("uncommitted: stable when nothing changes", async () => {
    const a = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    const b = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(a).not.toBeNull();
    expect(a).toBe(b!);
  });

  test("uncommitted: changes when a tracked file is edited — and again on a second edit", async () => {
    const before = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    writeFileSync(join(repo, "a.txt"), "one\nTWO\nthree\n");
    const afterFirstEdit = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(afterFirstEdit).not.toBe(before!);
    // The critical case `git status` alone cannot see: an ALREADY-modified
    // file modified again.
    writeFileSync(join(repo, "a.txt"), "one\nTWO!\nthree\n");
    const afterSecondEdit = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(afterSecondEdit).not.toBe(afterFirstEdit!);
  });

  test("uncommitted: a changed file saved again with the same content is not a change", async () => {
    writeFileSync(join(repo, "a.txt"), "one\nTWO\nthree\n");
    const before = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    utimesSync(join(repo, "a.txt"), new Date(0), new Date(0));
    expect(await getGitDiffFingerprint(runtime, "uncommitted", "main", repo)).toBe(before!);
  });

  test.skipIf(process.platform === "win32")("uncommitted: a file with a line break in its name, saved unchanged, is not a change", async () => {
    const path = join(repo, "line\nbreak.txt");
    writeFileSync(path, "x\n");
    await git("add", "--", path);
    await git("commit", "-m", "line break");
    await git("config", "diff.autoRefreshIndex", "false"); // Git then lists the touched file as changed
    const before = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    utimesSync(path, new Date(0), new Date(0));
    expect(await getGitDiffFingerprint(runtime, "uncommitted", "main", repo)).toBe(before!);
    await git("config", "--unset", "diff.autoRefreshIndex");
    await git("reset", "--soft", "HEAD~1");
    await git("rm", "--cached", "--", path);
    rmSync(path);
  });

  test("uncommitted: editing any one of many new files is a change, and so is making it executable", async () => {
    const paths = Array.from({ length: 30 }, (_, n) => join(repo, `many-${String(n).padStart(2, "0")}.txt`));
    for (const path of paths) writeFileSync(path, "new\n");
    const before = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    writeFileSync(paths[29]!, "edited\n");
    const edited = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(edited).not.toBe(before!);
    if (process.platform !== "win32") {
      chmodSync(paths[0]!, 0o755);
      expect(await getGitDiffFingerprint(runtime, "uncommitted", "main", repo)).not.toBe(edited!);
    }
    for (const path of paths) rmSync(path);
  });

  test("uncommitted: changes when an untracked file appears and when its CONTENT changes", async () => {
    const before = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    writeFileSync(join(repo, "new.txt"), "hello\n");
    const created = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(created).not.toBe(before!);
    writeFileSync(join(repo, "new.txt"), "hello world\n");
    const edited = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(edited).not.toBe(created!);
  });

  test("large untracked files use metadata without entering the JS heap", async () => {
    const path = join(repo, "large-untracked.bin");
    writeFileSync(path, Buffer.alloc(MAX_REVIEW_FILE_CONTENT_BYTES + 1));
    let largeFileReads = 0;
    const guardedRuntime: ReviewGitRuntime = {
      ...runtime,
      async readTextFile(requestedPath) {
        if (requestedPath === path) largeFileReads++;
        return runtime.readTextFile(requestedPath);
      },
    };

    const before = await getGitDiffFingerprint(guardedRuntime, "uncommitted", "main", repo);
    writeFileSync(path, Buffer.alloc(MAX_REVIEW_FILE_CONTENT_BYTES + 2, 1));
    const after = await getGitDiffFingerprint(guardedRuntime, "uncommitted", "main", repo);

    expect(largeFileReads).toBe(0);
    expect(after).not.toBe(before);
  });

  test("uncommitted: changes when a commit lands (HEAD moves)", async () => {
    const before = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    await git("add", "-A");
    await git("commit", "-m", "snapshot");
    const after = await getGitDiffFingerprint(runtime, "uncommitted", "main", repo);
    expect(after).not.toBe(before!);
  });

  test("since-base: tracks visible working-tree and untracked content", async () => {
    const before = await getGitDiffFingerprint(runtime, "since-base", "main", repo);
    writeFileSync(join(repo, "a.txt"), "since-base edit\n");
    const trackedEdit = await getGitDiffFingerprint(runtime, "since-base", "main", repo);
    expect(trackedEdit).not.toBe(before!);
    writeFileSync(join(repo, "since-base-new.txt"), "new\n");
    const untrackedCreated = await getGitDiffFingerprint(runtime, "since-base", "main", repo);
    expect(untrackedCreated).not.toBe(trackedEdit!);
    writeFileSync(join(repo, "since-base-new.txt"), "newer\n");
    const untrackedEdited = await getGitDiffFingerprint(runtime, "since-base", "main", repo);
    expect(untrackedEdited).not.toBe(untrackedCreated!);
  });

  test("last-commit: stable across working-tree edits, changes on commit", async () => {
    const before = await getGitDiffFingerprint(runtime, "last-commit", "main", repo);
    writeFileSync(join(repo, "a.txt"), "working tree noise\n");
    const duringEdit = await getGitDiffFingerprint(runtime, "last-commit", "main", repo);
    expect(duringEdit).toBe(before!);
    await git("add", "-A");
    await git("commit", "-m", "another");
    const afterCommit = await getGitDiffFingerprint(runtime, "last-commit", "main", repo);
    expect(afterCommit).not.toBe(before!);
  });

  test("merge-base: changes when the branch tip moves", async () => {
    await git("checkout", "-b", "feature");
    writeFileSync(join(repo, "b.txt"), "feature\n");
    await git("add", "-A");
    await git("commit", "-m", "feature work");
    const before = await getGitDiffFingerprint(runtime, "merge-base", "main", repo);
    expect(before).not.toBeNull();
    writeFileSync(join(repo, "b.txt"), "feature 2\n");
    await git("add", "-A");
    await git("commit", "-m", "more feature work");
    const after = await getGitDiffFingerprint(runtime, "merge-base", "main", repo);
    expect(after).not.toBe(before!);
  });

  test("staged: changes when the index changes, not on unstaged edits", async () => {
    const before = await getGitDiffFingerprint(runtime, "staged", "main", repo);
    writeFileSync(join(repo, "a.txt"), "unstaged edit only\n");
    const unstagedOnly = await getGitDiffFingerprint(runtime, "staged", "main", repo);
    expect(unstagedOnly).toBe(before!);
    await git("add", "a.txt");
    const staged = await getGitDiffFingerprint(runtime, "staged", "main", repo);
    expect(staged).not.toBe(before!);
  });

  test("unknown diff type returns null (treated as always-fresh)", async () => {
    const result = await getGitDiffFingerprint(runtime, "p4-default" as never, "main", repo);
    expect(result).toBeNull();
  });
});
