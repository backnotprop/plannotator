/**
 * Where "Claude Code (Cloud)" says it starts, against scratch repositories. What regresses: a fork named by its
 * upstream instead of the `origin` Claude starts from; a worktree's folder on another branch's name, or listed as a
 * second repository; a detached head read as some branch; a folder with no remote called a GitHub repository (Claude
 * uploads it, unsaid); commits never pushed not counted, or every commit counted where nothing was ever fetched; a
 * start taking a folder that is no worktree of the project.
 */
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxProject } from "@plannotator/core/inbox-types";
import { runtime } from "./git";
import { createInboxCloudRepos } from "./inbox-cloud-repos";

const root = realpathSync(mkdtempSync(join(tmpdir(), "cloud-repos-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => {
  const ran = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(ran.stderr);
  return ran.stdout.trim();
};
let clock = 1_700_000_000;
const commit = (cwd: string) => git(cwd, "-c", `user.name=T${clock++}`, "commit", "-q", "--allow-empty", "-m", "work");
const repo = (path: string, remotes: Record<string, string> = {}) => {
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commit(dir);
  for (const [name, url] of Object.entries(remotes)) git(dir, "remote", "add", name, url);
  return dir;
};
const project = (id: string, dir: string) => ({ id, name: dir.split("/").pop()!, root: dir }) as InboxProject;
const reposOf = (projects: InboxProject[], uploaded: (roots: readonly string[]) => boolean = () => false) =>
  createInboxCloudRepos({ runtime, projects: () => projects, project: (id) => projects.find((p) => p.id === id) ?? null, uploaded });

test("a fork with two remotes is its origin, and a clone and its worktrees are one repository with a branch each", async () => {
  const fork = repo("harbor", { upstream: "https://github.com/acme/harbor.git", origin: "git@github.com:sam/harbor.git" });
  const tide = join(root, "trees", "tide");
  git(fork, "worktree", "add", "-q", "-b", "fix/tide-table", tide);
  git(fork, "worktree", "add", "-q", "--detach", join(root, "trees", "loose"));
  const clone = repo("copies/harbor", { origin: "https://github.com/Sam/Harbor.git" });
  git(clone, "checkout", "-q", "-b", "docs");
  const repos = reposOf([project("prj_a", fork), project("prj_b", clone), project("prj_c", tide)]);
  expect(await repos.list()).toEqual([
    { repo: "sam/harbor", github: true, checkouts: [{ project_id: "prj_a", branch: "main" }, { project_id: "prj_a", folder: tide, branch: "fix/tide-table" }, { project_id: "prj_b", branch: "docs" }, expect.objectContaining({ project_id: "prj_c", branch: "fix/tide-table" })] },
  ]);
  expect(await repos.folderOf(project("prj_a", fork), tide)).toBe(tide);
  expect(await repos.folderOf(project("prj_a", fork), clone)).toBeNull();
});

test("a detached head is its commit, on no branch", async () => {
  const dir = repo("loose", { origin: "https://github.com/acme/loose.git" });
  git(dir, "checkout", "-q", "--detach");
  expect((await reposOf([project("prj_l", dir)]).list())[0]!.checkouts).toEqual([{ project_id: "prj_l", branch: null, commit: git(dir, "rev-parse", "HEAD").slice(0, 7) }]);
});

test("no remote, or one that is not github.com, is a copy; two of one name are told apart; a plain folder is none", async () => {
  const plain = join(root, "notes");
  mkdirSync(plain);
  const list = await reposOf([project("prj_1", repo("work/ferry")), project("prj_2", repo("play/ferry")), project("prj_3", repo("tide", { origin: "https://gitlab.com/acme/tide.git" })), project("prj_4", plain)]).list();
  expect(list.map((r) => [r.repo, r.github, r.uploads])).toEqual([["work/ferry", false, true], ["play/ferry", false, true], ["acme/tide", false, true]]);
});

test("a GitHub repository Claude had to copy last time says so again", async () => {
  const dir = repo("buoy", { origin: "https://github.com/acme/buoy.git" });
  expect((await reposOf([project("prj_u", dir)], (roots) => roots.includes(dir)).list())[0]).toMatchObject({ github: true, uploads: true });
});

test("commits never pushed are counted for the branch picked; nothing ever fetched counts none", async () => {
  const dir = repo("crane", { origin: "https://github.com/acme/crane.git" });
  const repos = reposOf([project("prj_n", dir)]);
  expect(await repos.unpushed(dir)).toBeNull();
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "update-ref", "refs/remotes/upstream/main", "HEAD");
  expect(await repos.unpushed(dir)).toBe(0);
  const tree = join(root, "trees", "crane-2");
  git(dir, "worktree", "add", "-q", "-b", "two", tree);
  commit(tree);
  commit(tree);
  git(dir, "update-ref", "refs/remotes/upstream/two", "two");
  const asked = async (query: string) => (await repos.answer(new URLSearchParams(query))).body;
  expect(await asked(`project=prj_n&checkout=${encodeURIComponent(tree)}`)).toEqual({ unpushed: 2 });
  expect(await asked("project=prj_n")).toEqual({ unpushed: 0 });
});
