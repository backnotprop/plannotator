/**
 * New thread's "Claude Code (Cloud)": the repositories a cloud session can start from, and the branch each folder has
 * checked out. `claude --cloud` starts from the folder's `origin` at its current branch, whatever other remotes it has,
 * so that is what is named; the folder is only where the start runs.
 *
 * - `GET /api/inbox/launch/cloud-repos`: `{ repos }`, one per repository, in the projects' own order.
 * - `?project=<id>&checkout=<folder>`: `{ unpushed }`, the commits of that folder no branch of `origin` had when git
 *   last heard from it; null where git can't say.
 * - Only what this computer's git already knows: nothing is fetched, nothing written.
 */
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { InboxCloudRepo, InboxCloudRepoCheckout, InboxProject } from "@plannotator/core/inbox-types";
import { getWorktrees, type ReviewGitRuntime } from "@plannotator/shared/review-core";
import { originOf } from "./inbox-cloud-checkout";
import { inTurn, localWorkGit } from "./inbox-local-work";

const FRESH_MS = 10_000;
const real = (path: string) => realpath(path).catch(() => path);

/** One project's checkout as read: `key` is the same for every folder of one repository. */
export interface CloudProjectRead {
  key: string;
  name: string;
  root: string;
  github: boolean;
  checkouts: InboxCloudRepoCheckout[];
}

/** One line per repository. Two that are not on GitHub and share a name take their parent folder's name too. */
export function cloudReposOf(reads: readonly CloudProjectRead[], uploaded: (roots: readonly string[]) => boolean): InboxCloudRepo[] {
  const byKey = new Map<string, { read: CloudProjectRead; repo: InboxCloudRepo; roots: Set<string> }>();
  for (const read of reads) {
    const known = byKey.get(read.key) ?? { read, repo: { repo: read.name, github: read.github, checkouts: [] }, roots: new Set<string>() };
    byKey.set(read.key, known);
    known.roots.add(read.root);
    for (const one of read.checkouts) {
      // Two projects of one repository both list its worktrees: once is enough.
      if (one.folder && known.roots.has(one.folder)) continue;
      if (one.folder) known.roots.add(one.folder);
      known.repo.checkouts.push(one);
    }
  }
  const all = [...byKey.values()];
  for (const { repo, roots } of all) if (!repo.github || uploaded([...roots])) repo.uploads = true;
  for (const { read, repo } of all) if (!read.github && all.some((other) => other.read !== read && other.read.name === read.name)) repo.repo = `${basename(dirname(read.root))}/${read.name}`;
  return all.map(({ repo }) => repo);
}

export function createInboxCloudRepos(options: {
  runtime: ReviewGitRuntime;
  projects: () => InboxProject[];
  project: (id: string) => InboxProject | null;
  /** The last session started from any of these folders began from a copy Claude took of it, not from GitHub. */
  uploaded: (roots: readonly string[]) => boolean;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let kept: { at: number; repos: Promise<InboxCloudRepo[]> } | null = null;

  const read = async (project: InboxProject): Promise<CloudProjectRead | null> => {
    if (!existsSync(join(project.root, ".git"))) return null;
    const git = localWorkGit(options.runtime);
    const cwd = project.root;
    const [origin, common, trees, own] = await Promise.all([originOf(cwd), git.runGit(["rev-parse", "--git-common-dir"], { cwd }), getWorktrees(git, cwd), real(cwd)]);
    if (common.exitCode !== 0) return null;
    const there = (await Promise.all(trees.map(async (tree) => ({ ...tree, real: await real(tree.path) })))).filter((tree) => !tree.bare && existsSync(tree.path));
    const mine = there.find((tree) => tree.real === own);
    const others = there.filter((tree) => tree !== mine && tree.branch);
    if (others.length > 1) {
      const newest = (await git.runGit(["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads/"], { cwd })).stdout.split("\n");
      const at = new Map(newest.map((name, i) => [name, i]));
      others.sort((a, b) => (at.get(a.branch!) ?? newest.length) - (at.get(b.branch!) ?? newest.length));
    }
    const head = mine?.branch ? { branch: mine.branch } : { branch: null, ...(mine?.head ? { commit: mine.head.slice(0, 7) } : {}) };
    return {
      key: origin.github ? `github:${origin.repo!.toLowerCase()}` : await real(join(common.stdout.trim().startsWith("/") ? "/" : cwd, common.stdout.trim())),
      name: origin.repo ?? project.name,
      root: cwd,
      github: origin.github,
      checkouts: [{ project_id: project.id, ...head }, ...others.map((tree) => ({ project_id: project.id, folder: tree.path, branch: tree.branch }))],
    };
  };

  const list = (): Promise<InboxCloudRepo[]> => {
    if (kept && now() - kept.at < FRESH_MS) return kept.repos;
    const projects = options.projects();
    const reads: (CloudProjectRead | null)[] = [];
    const repos = inTurn(projects.map((project, i) => async () => void (reads[i] = await read(project).catch(() => null)))).then(() =>
      cloudReposOf(reads.filter((one): one is CloudProjectRead => !!one), options.uploaded),
    );
    kept = { at: now(), repos };
    return repos;
  };

  /** A project's own folder, or one of the worktrees git lists for its repository; null for any other. */
  const folderOf = async (project: InboxProject, checkout: string | null): Promise<string | null> => {
    if (checkout === null) return project.root;
    const [asked, trees] = await Promise.all([real(checkout), getWorktrees(localWorkGit(options.runtime), project.root)]);
    for (const tree of trees) if (!tree.bare && existsSync(join(tree.path, ".git")) && (await real(tree.path)) === asked) return tree.path;
    return null;
  };

  const unpushed = async (folder: string): Promise<number | null> => {
    const git = localWorkGit(options.runtime);
    const known = await git.runGit(["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/origin/"], { cwd: folder });
    if (known.exitCode !== 0 || !known.stdout.trim()) return null;
    const counted = await git.runGit(["rev-list", "--count", "HEAD", "--not", "--remotes=origin"], { cwd: folder });
    return counted.exitCode === 0 && /^\d+$/.test(counted.stdout.trim()) ? Number(counted.stdout.trim()) : null;
  };

  return {
    list,
    folderOf,
    unpushed,
    async answer(query: URLSearchParams): Promise<{ status: number; body: unknown }> {
      const id = query.get("project");
      if (id === null) return { status: 200, body: { repos: await list() } };
      const project = options.project(id);
      const folder = project && (await folderOf(project, query.get("checkout")));
      return folder ? { status: 200, body: { unpushed: await unpushed(folder) } } : { status: 404, body: { error: "That folder isn't there any more.", code: "project_not_found" } };
    },
  };
}

export type InboxCloudRepos = ReturnType<typeof createInboxCloudRepos>;
