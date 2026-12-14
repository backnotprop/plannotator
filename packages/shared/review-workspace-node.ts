import { existsSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { basename, relative, resolve } from "node:path";

import {
  formatDiffMetadataPathToken,
  formatPatchPathToken,
  parseDiffFilePathLines,
  parseDiffGitHeader,
  parseDiffMetadataPathLines,
  parseDiffMetadataPathToken,
  parsePatchPathToken,
  splitPatchFiles,
} from "./diff-paths";
import { validateFilePath } from "./review-core";
import { getFileBrowserMaxFiles } from "./resolve-file";

const SKIP_DIRS = new Set([
  ".git",
  ".jj",
  "node_modules",
  ".turbo",
  ".next",
  "dist",
  "build",
  "coverage",
]);

const VCS_MARKERS = [".jj", ".git"] as const;

/**
 * What a workspace walk is over, in the words the person can act on. A folder
 * that is not a repo and holds none below it used to answer "no repositories
 * were found" with no target named, which reads as "you have no repos" when the
 * walk simply started somewhere else (the home folder spends its budget in
 * `~/Library` and dot-folders before it reaches `~/Desktop`).
 */
export function noWorkspaceReposMessage(
  root: string,
  options: { command?: string } = {},
): string {
  return [
    `No Git, JJ or GitButler repository in ${root} or the folders below it (hidden folders are skipped).`,
    `Point it at a repository, or at a folder that holds them: ${options.command ?? "plannotator review <path>"}`,
  ].join("\n");
}

/** `name`'s hidden folders: caches, settings and editor state live there, and
 *  walking them spends the discovery budget before real projects. */
function isHiddenDirectory(name: string): boolean {
  return name.startsWith(".");
}

export interface WorkspacePathEntry {
  label: string;
}

export interface WorkspacePatchEntry {
  label: string;
  selected: boolean;
  rawPatch: string;
  gitRef?: string;
  error?: string;
}

export interface WorkspacePathResolution<T extends WorkspacePathEntry> {
  repo: T;
  repoRelativePath: string;
}

export interface WorkspacePatchAggregate {
  rawPatch: string;
  gitRef: string;
  errors: string[];
}

export function normalizeWorkspacePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

function prefixRepoPath(label: string, filePath: string): string {
  if (filePath === "/dev/null") return filePath;
  const normalizedFilePath = normalizeWorkspacePath(filePath);
  return `${normalizeWorkspacePath(label)}/${normalizedFilePath}`;
}

function rewritePatchLine(line: string, label: string): string {
  if (line.startsWith("--- ")) {
    const parsed = parsePatchPathToken(line.slice(4), "a");
    if (parsed === "/dev/null") return line;
    if (parsed) return `--- ${formatPatchPathToken("a", prefixRepoPath(label, parsed))}`;
    return line;
  }

  if (line.startsWith("+++ ")) {
    const parsed = parsePatchPathToken(line.slice(4), "b");
    if (parsed === "/dev/null") return line;
    if (parsed) return `+++ ${formatPatchPathToken("b", prefixRepoPath(label, parsed))}`;
    return line;
  }

  if (line.startsWith("rename from ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("rename from ".length));
    if (parsed === "/dev/null") return line;
    return `rename from ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }
  if (line.startsWith("rename to ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("rename to ".length));
    if (parsed === "/dev/null") return line;
    return `rename to ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }
  if (line.startsWith("copy from ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("copy from ".length));
    if (parsed === "/dev/null") return line;
    return `copy from ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }
  if (line.startsWith("copy to ")) {
    const parsed = parseDiffMetadataPathToken(line.slice("copy to ".length));
    if (parsed === "/dev/null") return line;
    return `copy to ${formatDiffMetadataPathToken(prefixRepoPath(label, parsed))}`;
  }

  return line;
}

function rewritePatchChunk(chunk: string, label: string): string {
  const lines = chunk.split("\n");
  // Paths are rewritten only in the file's header, before its first hunk: in
  // a hunk, `--- a/x` is a removed line `-- a/x` and `+++ b/x` an added one.
  const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
  const headerEnd = firstHunk === -1 ? lines.length : firstHunk;
  const fromFileLines = parseDiffFilePathLines(lines);
  const fromMetadata = parseDiffMetadataPathLines(lines);
  const fromHeader = parseDiffGitHeader(lines[0] ?? "");
  const oldPath = fromFileLines.oldPath ?? fromMetadata.oldPath ?? fromHeader.oldPath;
  const newPath = fromFileLines.newPath ?? fromMetadata.newPath ?? fromHeader.newPath;
  const headerOldPath = oldPath ?? newPath;
  const headerNewPath = newPath ?? oldPath;

  if (lines[0]?.startsWith("diff --git ") && headerOldPath && headerNewPath) {
    const prefixedOld = prefixRepoPath(label, headerOldPath);
    const prefixedNew = prefixRepoPath(label, headerNewPath);
    lines[0] = `diff --git ${formatPatchPathToken("a", prefixedOld)} ${formatPatchPathToken("b", prefixedNew)}`;
  }

  return lines.map((line, index) => index === 0 || index >= headerEnd ? line : rewritePatchLine(line, label)).join("\n");
}

/**
 * Files start only at a `diff --git ` that opens the patch or follows a `\n`
 * (`splitPatchFiles`): a changed line holding a lone `\r`, U+2028 or U+2029
 * before `diff --git a/x b/y` is content, not a chunk whose text gets
 * prefixed as if it were a path.
 */
export function prefixWorkspacePatchPaths(rawPatch: string, label: string): string {
  if (!rawPatch.trim()) return rawPatch;
  const { prefix, files } = splitPatchFiles(rawPatch);
  if (files.length === 0) {
    return rawPatch
      .split("\n")
      .map((line) => rewritePatchLine(line, label))
      .join("\n");
  }

  return prefix + files.map((file) => rewritePatchChunk(file, label)).join("");
}

export function resolveWorkspaceFilePath<T extends WorkspacePathEntry>(
  repos: T[],
  prefixedPath: string,
): WorkspacePathResolution<T> | null {
  const normalizedPath = normalizeWorkspacePath(prefixedPath);
  validateFilePath(normalizedPath);

  const sorted = [...repos].sort((a, b) => b.label.length - a.label.length);

  for (const repo of sorted) {
    const label = normalizeWorkspacePath(repo.label);
    const prefix = `${label}/`;
    if (normalizedPath.startsWith(prefix)) {
      const repoRelativePath = normalizedPath.slice(prefix.length);
      if (!repoRelativePath) return null;
      return {
        repo,
        repoRelativePath,
      };
    }
  }

  return null;
}

function hasVcsMarker(dirPath: string): boolean {
  return VCS_MARKERS.some((marker) => existsSync(resolve(dirPath, marker)));
}

function resolveDirectoryRealPath(path: string): string | null {
  try {
    if (!statSync(path).isDirectory()) return null;
    return realpathSync(path);
  } catch {
    return null;
  }
}

function compareDirentsByName(a: Dirent, b: Dirent): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

interface WorkspaceScanState {
  visitedRealPaths: Set<string>;
  readonly limit: number;
}

function collectWorkspaceRepos(
  root: string,
  current: string,
  state: WorkspaceScanState,
  results: string[],
): void {
  if (state.visitedRealPaths.size >= state.limit) return;
  const realPath = resolveDirectoryRealPath(current);
  if (!realPath || state.visitedRealPaths.has(realPath)) return;
  state.visitedRealPaths.add(realPath);

  let entries: Dirent[];
  try {
    entries = readdirSync(current, { withFileTypes: true }).sort(compareDirentsByName);
  } catch {
    return;
  }

  if (current !== root && hasVcsMarker(current)) {
    results.push(current);
    return;
  }

  for (const entry of entries) {
    if (state.visitedRealPaths.size >= state.limit) return;
    if (SKIP_DIRS.has(entry.name) || isHiddenDirectory(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    collectWorkspaceRepos(root, resolve(current, entry.name), state, results);
  }
}

/**
 * Discovers the first Git, GitButler, or JJ repository below each workspace path.
 *
 * A repository that sits in a hidden folder is not discovered (the workspace
 * root itself is always read, so `review ~/.dots` still works), and neither are
 * the folders in `SKIP_DIRS`.
 *
 * Directory symlinks and junctions are followed while their logical paths are
 * retained for labels and file routing. Each canonical directory is traversed
 * at most once, so cycles and duplicate aliases cannot duplicate repositories.
 * Unreadable, broken, and non-directory entries are ignored.
 *
 * The walk visits at most `PLANNOTATOR_FILE_BROWSER_MAX_FILES` directories.
 * Symlinks may legitimately lead outside the workspace root (that is how
 * symlinked repos are discovered), so a link into a huge unrelated tree cannot
 * be fenced by path — the visit budget is what keeps discovery from scanning
 * indefinitely before the server starts.
 */
export function discoverWorkspaceRepoPaths(root: string): string[] {
  const resolvedRoot = resolve(root);
  const results: string[] = [];
  collectWorkspaceRepos(
    resolvedRoot,
    resolvedRoot,
    { visitedRealPaths: new Set<string>(), limit: getFileBrowserMaxFiles() },
    results,
  );
  return results.sort();
}

function buildRepoLabel(root: string, cwd: string, used: Set<string>): string {
  const rel = normalizeWorkspacePath(relative(root, cwd));
  const preferred = rel && rel !== "" ? rel : basename(cwd);
  if (!used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }

  const fallback = normalizeWorkspacePath(basename(cwd));
  if (!used.has(fallback)) {
    used.add(fallback);
    return fallback;
  }

  let counter = 2;
  let next = `${fallback}-${counter}`;
  while (used.has(next)) {
    counter += 1;
    next = `${fallback}-${counter}`;
  }
  used.add(next);
  return next;
}

export function buildWorkspaceRepoLabels(root: string, repoPaths: string[]): string[] {
  const resolvedRoot = resolve(root);
  const usedLabels = new Set<string>();
  return repoPaths.map((cwd) => buildRepoLabel(resolvedRoot, cwd, usedLabels));
}

export function aggregateWorkspacePatch(repos: WorkspacePatchEntry[]): WorkspacePatchAggregate {
  const selected = repos.filter((repo) => repo.selected);
  const trimmedPatches = selected
    .map((repo) => repo.rawPatch)
    .filter((patch) => patch.trim().length > 0)
    .map((patch) => patch.replace(/\n+$/, ""));
  return {
    rawPatch: trimmedPatches.join("\n\n"),
    gitRef: selected.map((repo) => repo.gitRef || repo.label).filter(Boolean).join(" | ") || "Workspace review",
    errors: repos.flatMap((repo) => repo.error ? [`${repo.label}: ${repo.error}`] : []),
  };
}
