import { lstat, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseHgDiffType } from "@plannotator/core/diff-type";
import { parseDiffToFiles } from "@plannotator/core/diff-files";
import { MAX_REVIEW_FILE_CONTENT_BYTES, diffUntrackedPaths, validateFilePath, type DiffType, type GitCommandResult, type GitDiffOptions, type ReviewGitRuntime } from "./review-core";
import { readRepoFile } from "./repo-file";
import type { VcsProvider } from "./vcs-core";

export interface ReviewHgRuntime {
  getRoot(cwd?: string): Promise<string | null>;
  runHg(args: string[], cwd?: string, maxOutputBytes?: number): Promise<GitCommandResult>;
}

const NULL = "0".repeat(40);
const WDIR = "f".repeat(40);
const isNode = (node: string) => /^[0-9a-f]{40}$/.test(node) && node !== WDIR;
const literal = (revision: string) => `'${revision}'`;
const file = (path: string) => `filepath:${path}`;
const diffArgs = [
  "diff", "--git", "--binary", "--nodates", "-U3",
  ...["noprefix", "nobinary", "showfunc", "ignorews", "ignorewsamount", "ignoreblanklines", "ignorewseol", "word-diff", "merge"]
    .flatMap(key => ["--config", `diff.${key}=false`]),
  "--config", "experimental.extendedheader.similarity=false",
  "--config", "experimental.extendedheader.index=0",
  "--config", "experimental.xdiff=false",
];

type HgMode = NonNullable<ReturnType<typeof parseHgDiffType>>;
type Status = { path: string; status: string; source?: string };

function checked(result: GitCommandResult, operation: string): string {
  if (result.truncated || result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `hg ${operation} failed`);
  }
  return result.stdout;
}

function assertPath(path: string) {
  validateFilePath(path);
  if (!path || path.includes("\0")) throw new Error("Invalid Mercurial file path.");
}

function normalizeScope(paths: readonly string[]): string[] {
  const normalized = paths.map(input => {
    const path = input.replace(/^(?:\.\/)+|\/+$/g, "");
    assertPath(path);
    if (path.includes("\\") || /[\x00-\x1f\x7f]/.test(path) || path.includes("//") || path.split("/").includes(".hg")) {
      throw new Error(`Invalid Mercurial scope path ${JSON.stringify(input)}.`);
    }
    return path;
  });
  if (!normalized.length) throw new Error("A Mercurial scope needs at least one path.");
  return [...new Set(normalized)].sort();
}

// Select both ends of a rename, but not a copy's otherwise unchanged source.
function scopeMatcher(paths: readonly string[], status: Status[]) {
  const requested = (path: string) => paths.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
  const removed = new Set(status.filter(row => row.status === "R").map(row => row.path));
  const paired = new Set<string>();
  for (const { path, source } of status) {
    if (source && removed.has(source) && (requested(source) || requested(path))) {
      if (!requested(source)) paired.add(source);
      if (!requested(path)) paired.add(path);
    }
  }
  return {
    matches: (path: string) => requested(path) || paired.has(path),
    args: [...paths.map(path => `path:${path}`), ...[...paired].sort().map(file)],
  };
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

export function createHgProvider(runtime: ReviewHgRuntime, gitRuntime: ReviewGitRuntime): VcsProvider {
  const { getRoot } = runtime;

  async function rootFor(cwd?: string) {
    const root = await getRoot(cwd);
    if (!root) throw new Error("Mercurial repository not found.");
    return root;
  }

  async function hg(root: string, args: string[]) {
    return checked(await runtime.runHg(args, root), args[0]!);
  }

  async function revisions(root: string) {
    const parents = (await hg(root, ["parents", "-T", "{node}\\n"])).trim().split(/\s+/).filter(Boolean);
    if (parents.length > 2 || !parents.every(isNode)) throw new Error("Invalid Mercurial working-copy parents.");
    return parents;
  }

  async function nodeFor(root: string, name: string) {
    if (isNode(name)) return name;
    const node = (await hg(root, ["log", "-r", literal(name), "-T", "{node}\\n"])).trim();
    if (!isNode(node)) throw new Error(`Mercurial revision ${name} must name one committed revision.`);
    return node;
  }

  async function endpoints(root: string, mode: HgMode) {
    if (mode.kind === "working") {
      const parents = await revisions(root);
      if (mode.parent && !parents[1]) throw new Error("The Mercurial working copy has no second parent.");
      return { base: parents[mode.parent] ?? NULL };
    }
    if (!isNode(mode.end)) throw new Error("Mercurial review requires a pinned changeset node ID.");
    if (mode.kind === "range") {
      if (!isNode(mode.base)) throw new Error("Mercurial review requires a pinned base node ID.");
      return { base: mode.base, end: mode.end };
    }
    const template = mode.parent ? "{p2node}\\n" : "{p1node}\\n";
    const base = (await hg(root, ["log", "-r", literal(mode.end), "-T", template])).trim();
    if (!isNode(base)) throw new Error("Invalid Mercurial changeset parent.");
    if (mode.parent && base === NULL) throw new Error("The Mercurial changeset has no second parent.");
    return { base, end: mode.end };
  }

  async function diffReplacements(root: string, base: string, paths: string[], options?: GitDiffOptions) {
    const scratch = await mkdtemp(join(tmpdir(), "plannotator-hg-base-"));
    try {
      await hg(root, ["archive", "--config", "ui.archivemeta=false", "-r", literal(base),
        ...paths.flatMap(path => ["-I", file(path)]), join(scratch, "a")]);
      await symlink(root, join(scratch, "b"), "junction");
      let patch = "";
      for (const path of paths) {
        const info = await gitRuntime.getFileInfo(root, path);
        if (!info?.isFile && !info?.isSymbolicLink) throw new Error(`Cannot read untracked Mercurial file ${JSON.stringify(path)}.`);
        const result = await gitRuntime.runGit([
          "diff", "--no-index", "--no-prefix", "--no-ext-diff", "--no-textconv", "--binary", "-U3",
          ...(options?.hideWhitespace ? ["-w"] : []), "--", `a/${path}`, `b/${path}`,
        ], { cwd: scratch, maxOutputBytes: 32 * 1024 * 1024 });
        if (result.truncated || (result.exitCode !== 0 && result.exitCode !== 1)) {
          throw new Error(result.stderr.trim() || `Cannot compare Mercurial path ${JSON.stringify(path)}.`);
        }
        patch += result.stdout;
      }
      return patch;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  async function workingPatch(root: string, base: string, paths?: readonly string[], options?: GitDiffOptions) {
    const [statusText, resolveText, comparison] = await Promise.all([
      hg(root, ["status", "--copies", "-Tjson"]),
      hg(root, ["resolve", "--list", "-Tjson"]),
      paths && hg(root, ["status", "--copies", "--rev", literal(base), "-Tjson"]),
    ]);
    const scope = comparison === undefined ? undefined : scopeMatcher(paths!, JSON.parse(comparison) as Status[]);
    const unresolved = (JSON.parse(resolveText) as { path: string; mergestatus: string }[])
      .filter(row => row.mergestatus === "U").map(row => row.path);
    if (unresolved.length) throw new Error(`Unresolved Mercurial merge: ${unresolved.map(path => JSON.stringify(path)).join(", ")}.`);

    const missing = new Set<string>();
    const untracked = new Set<string>();
    for (const { path, status } of JSON.parse(statusText) as Status[]) {
      if (scope && !scope.matches(path)) continue;
      if (status !== "R" && status !== "!" && status !== "?") continue;
      assertPath(path);
      if (status === "R" && await present(resolve(root, path))) {
        throw new Error(`${JSON.stringify(path)} is marked removed but present on disk; delete it or hg add it, then reopen.`);
      }
      if (status === "!") missing.add(path);
      if (status === "?") untracked.add(path);
    }

    const args = [...diffArgs, ...(options?.hideWhitespace ? ["-w"] : []), "-r", literal(base)];
    let patch = await hg(root, [...args, ...(scope ? ["--", ...scope.args] : [])]);
    const replacements: string[] = [];
    if (missing.size || untracked.size) {
      const files = parseDiffToFiles(patch);
      if (files.reduce((length, entry) => length + entry.patch.length, 0) !== patch.length) {
        throw new Error("Mercurial produced a patch with an unreadable file header.");
      }
      const keep = files.filter(entry => {
        if (entry.status === "deleted") {
          missing.delete(entry.path);
          if (untracked.delete(entry.path)) {
            replacements.push(entry.path);
            return false;
          }
        } else if (entry.oldPath && entry.patch.includes("\nrename from ")) {
          missing.delete(entry.oldPath);
        }
        return true;
      });
      if (replacements.length) patch = keep.map(entry => entry.patch).join("");
    }
    if (missing.size) {
      // Hg normally omits physical deletions from `diff -r BASE`. Diff just
      // those paths from BASE to null to retain the original bytes and mode.
      patch += await hg(root, [...args, "-r", literal(NULL), ...[...missing].sort().flatMap(path => ["-I", file(path)])]);
    }
    if (untracked.size) {
      const paths = [...untracked].sort();
      for (const path of paths) {
        const info = await gitRuntime.getFileInfo(root, path);
        if (!info?.isFile && !info?.isSymbolicLink) throw new Error(`Cannot read untracked Mercurial file ${JSON.stringify(path)}.`);
      }
      const { diff } = await diffUntrackedPaths(gitRuntime, root, paths, options, "strict", true);
      patch += diff;
    }
    if (replacements.length) patch += await diffReplacements(root, base, replacements, options);
    return patch;
  }

  return {
    id: "hg",
    getRoot,
    async detect(cwd) { return (await getRoot(cwd)) !== null; },
    ownsDiffType(diffType) { return parseHgDiffType(diffType) !== null; },
    async pinDiffType(diffType, cwd) {
      const mode = parseHgDiffType(diffType);
      if (!mode || mode.kind === "working") return diffType;
      const root = cwd ?? await rootFor();
      const end = await nodeFor(root, mode.end);
      if (mode.kind === "range") return `hg-range:${await nodeFor(root, mode.base)}..${end}`;
      return mode.parent ? `hg-commit-p2:${end}` : `hg-commit:${end}`;
    },
    async getContext(cwd) {
      const root = await rootFor(cwd);
      const [parents, branch] = await Promise.all([revisions(root), hg(root, ["branch"])]);
      const diffOptions = [{ id: "hg-uncommitted", label: "Working copy vs first parent (no subrepos)" }];
      if (parents[1]) diffOptions.push({ id: "hg-uncommitted-p2", label: "Working copy vs second parent (no subrepos)" });
      if (parents[0]) diffOptions.push({ id: `hg-commit:${parents[0]}`, label: "Current changeset (no subrepos)" });
      return {
        currentBranch: branch.trim(), defaultBranch: parents[0] ?? NULL, diffOptions,
        availableBranches: { local: [], remote: [] }, worktrees: [], vcsType: "hg", cwd: root, root,
      };
    },
    async runDiff(diffType, _defaultBranch, cwd, options) {
      const label = `${diffType} (no subrepos)`;
      try {
        const mode = parseHgDiffType(diffType);
        if (!mode) throw new Error(`Invalid Mercurial diff type: ${diffType}`);
        const root = await rootFor(cwd);
        const scope = options?.hgScope;
        if (scope && (scope.root !== root || scope.diffType !== diffType)) {
          throw new Error("Reopen the scoped Mercurial review to change its repository or diff type.");
        }
        const { base, end } = await endpoints(root, mode);
        const paths = scope && normalizeScope(scope.paths);
        if (scope?.parent !== undefined && scope.parent !== base) {
          throw new Error("The Mercurial working-copy parent changed. Reopen the scoped review.");
        }
        const revisions = end === undefined ? [] : ["-r", literal(base), "-r", literal(end)];
        const scopeArgs = paths && end !== undefined
          ? scopeMatcher(paths, JSON.parse(await hg(root, ["status", "--copies", ...revisions, "-Tjson"])) as Status[]).args
          : undefined;
        const patch = end === undefined
          ? await workingPatch(root, base, paths, options)
          : await hg(root, [...diffArgs, ...(options?.hideWhitespace ? ["-w"] : []), ...revisions, ...(scopeArgs ? ["--", ...scopeArgs] : [])]);
        if (scope && end === undefined && (await endpoints(root, mode)).base !== base) {
          throw new Error("The Mercurial working-copy parent changed. Reopen the scoped review.");
        }
        if (!scope || !paths) return { patch, label };
        return {
          patch,
          label: `${label} — scoped to ${paths.map(path => JSON.stringify(path)).join(", ")} (includes both rename paths)`,
          hgScope: { ...scope, paths, parent: end === undefined ? base : undefined },
        };
      } catch (error) {
        return { patch: "", label, error: error instanceof Error ? error.message : String(error) };
      }
    },
    async getFileContents(diffType: DiffType, _defaultBranch, path, oldPath, cwd) {
      const mode = parseHgDiffType(diffType);
      if (!mode) throw new Error(`Invalid Mercurial diff type: ${diffType}`);
      assertPath(path);
      if (oldPath !== undefined) assertPath(oldPath);
      const root = await rootFor(cwd);
      const { base, end } = await endpoints(root, mode);
      async function cat(revision: string, name: string) {
        const result = await runtime.runHg(["cat", "-r", literal(revision), "--", file(name)], root, MAX_REVIEW_FILE_CONTENT_BYTES);
        return result.exitCode === 0 && !result.truncated ? result.stdout : null;
      }
      const [oldContent, newContent] = await Promise.all([
        cat(base, oldPath ?? path),
        end === undefined ? readRepoFile(root, path).then(result => result.ok ? result.content : null) : cat(end, path),
      ]);
      return { oldContent, newContent };
    },
  };
}
