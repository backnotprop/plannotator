import { isAbsolute, relative, resolve } from "node:path";

import type { DiffOption, DiffResult, DiffSide, DiffType, FileBytesRead, GitContext, GitDiffOptions, RepoFileListing } from "./review-core";
import { compareRepoPaths } from "./review-core";
import {
  aggregateWorkspacePatch,
  buildWorkspaceRepoLabels,
  discoverWorkspaceRepoPaths,
  normalizeWorkspacePath,
  prefixWorkspacePatchPaths,
  resolveWorkspaceFilePath,
} from "./review-workspace-node";

export type WorkspaceDiffType =
  | "workspace-current"
  | "workspace-staged"
  | "workspace-unstaged"
  | "workspace-last";

// The prompt-context types moved to @plannotator/core/review-prompt
// (browser-safe); re-exported so existing importers keep working unchanged.
import type {
  WorkspaceChildVcsType,
  WorkspacePromptRepoContext,
  WorkspaceReviewPromptContext,
} from "@plannotator/core/review-prompt";
export type { WorkspaceChildVcsType, WorkspacePromptRepoContext, WorkspaceReviewPromptContext };

export interface WorkspaceRepoState {
  id: string;
  label: string;
  cwd: string;
  selected: boolean;
  vcsType?: WorkspaceChildVcsType;
  diffType?: DiffType;
  gitContext?: GitContext;
  diffOptions?: DiffOption[];
  error?: string;
}

export interface WorkspaceRepoRuntimeState extends WorkspaceRepoState {
  rawPatch: string;
  gitRef: string;
}

export interface WorkspaceReviewState {
  mode: "workspace";
  root: string;
  diffType: WorkspaceDiffType;
  diffOptions: DiffOption[];
  repos: WorkspaceRepoState[];
}

export interface WorkspaceReviewRuntime {
  /** Best-effort provider detection used to fail closed when context loading fails. */
  detectVcsType?(cwd?: string): Promise<string | undefined>;
  getVcsContext(cwd?: string): Promise<GitContext>;
  runVcsDiff(
    diffType: DiffType,
    defaultBranch?: string,
    cwd?: string,
    options?: GitDiffOptions,
  ): Promise<DiffResult>;
  getVcsFileContentsForDiff(
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath?: string,
    cwd?: string,
  ): Promise<{ oldContent: string | null; newContent: string | null }>;
  /** Byte reader for image previews; absent means the preview is unavailable. */
  getVcsFileBytesForDiff?(
    diffType: DiffType,
    defaultBranch: string,
    filePath: string,
    oldPath: string | undefined,
    side: DiffSide,
    maxBytes: number,
    cwd?: string,
  ): Promise<FileBytesRead>;
  /** The repository at a child's new side (All files); absent means no All files. */
  listVcsFiles?(diffType: DiffType, defaultBranch: string, cwd?: string): Promise<RepoFileListing | null>;
  canStageFiles(diffType: string, cwd?: string): Promise<boolean>;
  stageFile(diffType: string, filePath: string, cwd?: string): Promise<void>;
  unstageFile(diffType: string, filePath: string, cwd?: string): Promise<void>;
  /** Optional staleness fingerprint probe (see vcs-core). Absent or `null`
   * results are treated as always-fresh. */
  getVcsDiffFingerprint?(
    diffType: DiffType,
    defaultBranch?: string,
    cwd?: string,
    options?: GitDiffOptions,
  ): Promise<string | null>;
}

export interface WorkspaceReviewBuildOptions {
  requestedDiffType?: DiffType | WorkspaceDiffType;
  configuredDiffType?: DiffType;
  hideWhitespace?: boolean;
}

export interface WorkspaceDiffSnapshot {
  rawPatch: string;
  gitRef: string;
  error?: string;
}

const WORKSPACE_CURRENT: DiffOption = { id: "workspace-current", label: "Current changes" };
const WORKSPACE_STAGED: DiffOption = { id: "workspace-staged", label: "Staged changes" };
const WORKSPACE_UNSTAGED: DiffOption = { id: "workspace-unstaged", label: "Unstaged changes" };
const WORKSPACE_LAST: DiffOption = { id: "workspace-last", label: "Last change" };

const WORKSPACE_DIFF_TYPES = new Set<WorkspaceDiffType>([
  "workspace-current",
  "workspace-staged",
  "workspace-unstaged",
  "workspace-last",
]);

function isWorkspaceDiffType(value: string | undefined): value is WorkspaceDiffType {
  return !!value && WORKSPACE_DIFF_TYPES.has(value as WorkspaceDiffType);
}

function normalizeVcsType(value: string | undefined): WorkspaceChildVcsType | undefined {
  return value === "git" || value === "gitbutler" || value === "jj" ? value : undefined;
}

export function mapWorkspaceModeToRepoDiffType(
  workspaceDiffType: WorkspaceDiffType,
  vcsType: WorkspaceChildVcsType | undefined,
): DiffType | null {
  if (vcsType === "jj") {
    switch (workspaceDiffType) {
      case "workspace-current":
        return "jj-current";
      case "workspace-last":
        return "jj-last";
      default:
        return null;
    }
  }

  if (vcsType === "gitbutler") {
    return workspaceDiffType === "workspace-current" ? "gitbutler:workspace" : null;
  }

  if (vcsType === "git") {
    switch (workspaceDiffType) {
      case "workspace-current":
        return "uncommitted";
      case "workspace-staged":
        return "staged";
      case "workspace-unstaged":
        return "unstaged";
      case "workspace-last":
        return "last-commit";
    }
  }

  return null;
}

export function mapRepoDiffTypeToWorkspaceMode(
  diffType: DiffType | WorkspaceDiffType | undefined,
): WorkspaceDiffType | undefined {
  if (isWorkspaceDiffType(diffType)) return diffType;
  switch (diffType) {
    case "uncommitted":
    case "jj-current":
    case "gitbutler:workspace":
      return "workspace-current";
    case "staged":
      return "workspace-staged";
    case "unstaged":
      return "workspace-unstaged";
    case "last-commit":
    case "jj-last":
      return "workspace-last";
    default:
      return undefined;
  }
}

export function resolveWorkspaceInitialDiffType(
  repos: WorkspaceRepoRuntimeState[],
  requested?: DiffType | WorkspaceDiffType,
  configured?: DiffType,
): WorkspaceDiffType {
  for (const candidate of [
    mapRepoDiffTypeToWorkspaceMode(requested),
    mapRepoDiffTypeToWorkspaceMode(configured),
    "workspace-current" as const,
  ]) {
    if (candidate && workspaceModeAvailable(repos, candidate)) return candidate;
  }
  return "workspace-current";
}

export function workspaceModeAvailable(
  repos: WorkspaceRepoRuntimeState[],
  diffType: WorkspaceDiffType,
): boolean {
  if (diffType === "workspace-staged" || diffType === "workspace-unstaged") {
    const detectedRepos = repos.filter((repo) => repo.vcsType);
    return detectedRepos.length > 0 && detectedRepos.every((repo) => repo.vcsType === "git");
  }
  if (diffType === "workspace-last") {
    return repos.every((repo) => repo.vcsType !== "gitbutler");
  }
  return true;
}

export function getWorkspaceDiffOptions(repos: WorkspaceRepoRuntimeState[]): DiffOption[] {
  const options = [WORKSPACE_CURRENT];
  if (workspaceModeAvailable(repos, "workspace-staged")) {
    options.push(WORKSPACE_STAGED, WORKSPACE_UNSTAGED);
  }
  if (workspaceModeAvailable(repos, "workspace-last")) {
    options.push(WORKSPACE_LAST);
  }
  return options;
}

function aggregateRepos(repos: WorkspaceRepoRuntimeState[]): WorkspaceDiffSnapshot {
  const aggregate = aggregateWorkspacePatch(repos);
  return {
    rawPatch: aggregate.rawPatch,
    gitRef: aggregate.gitRef,
    error: aggregate.errors.length > 0 ? aggregate.errors.join("\n") : undefined,
  };
}

// Guards a normalizeWorkspacePath(relative(...)) result: on Windows,
// path.relative cannot relativize across drives and returns the target's
// absolute path instead (after backslash normalization, e.g. "L:/other/..."),
// which must be treated as escaping the repo the same as "..".
export function isRepoRelative(rel: string): boolean {
  return Boolean(rel) && !rel.startsWith("..") && !rel.startsWith("/") && !/^[A-Za-z]:/.test(rel);
}

function normalizeAgentPath(root: string, repos: WorkspaceRepoRuntimeState[], filePath: string): string {
  const normalized = normalizeWorkspacePath(filePath);
  if (resolveWorkspaceFilePath(repos, normalized)) return normalized;

  const sorted = [...repos].sort((a, b) => b.cwd.length - a.cwd.length);
  for (const repo of sorted) {
    const rel = normalizeWorkspacePath(relative(repo.cwd, filePath));
    if (isRepoRelative(rel)) {
      return `${normalizeWorkspacePath(repo.label)}/${rel}`;
    }
  }

  const rootRel = normalizeWorkspacePath(relative(root, filePath));
  if (isRepoRelative(rootRel)) {
    if (resolveWorkspaceFilePath(repos, rootRel)) return rootRel;
  }

  const changedRepos = repos.filter((repo) => repo.selected && repo.rawPatch.trim());
  if (!isAbsolute(filePath) && changedRepos.length === 1 && normalized && !normalized.startsWith("..")) {
    return `${normalizeWorkspacePath(changedRepos[0].label)}/${normalized}`;
  }

  if (isRepoRelative(rootRel)) return rootRel;
  return normalized;
}

export class WorkspaceReviewSession implements WorkspaceReviewState {
  readonly mode = "workspace" as const;
  readonly root: string;
  repos: WorkspaceRepoRuntimeState[];
  diffType: WorkspaceDiffType;
  diffOptions: DiffOption[];
  rawPatch: string;
  gitRef: string;
  error?: string;
  hideWhitespace: boolean;

  private constructor(
    private readonly runtime: WorkspaceReviewRuntime,
    root: string,
    repos: WorkspaceRepoRuntimeState[],
    diffType: WorkspaceDiffType,
    hideWhitespace: boolean,
  ) {
    this.root = resolve(root);
    this.repos = repos;
    this.diffType = diffType;
    this.hideWhitespace = hideWhitespace;
    this.diffOptions = getWorkspaceDiffOptions(repos);
    const snapshot = aggregateRepos(repos);
    this.rawPatch = snapshot.rawPatch;
    this.gitRef = snapshot.gitRef;
    this.error = snapshot.error;
  }

  static async create(
    runtime: WorkspaceReviewRuntime,
    root: string,
    options: WorkspaceReviewBuildOptions = {},
  ): Promise<WorkspaceReviewSession> {
    const resolvedRoot = resolve(root);
    const repoPaths = discoverWorkspaceRepoPaths(resolvedRoot);
    const labels = buildWorkspaceRepoLabels(resolvedRoot, repoPaths);

    const repos = await Promise.all(repoPaths.map(async (cwd, index) => {
      const label = labels[index];
      try {
        const gitContext = await runtime.getVcsContext(cwd);
        const vcsType = normalizeVcsType(gitContext.vcsType);
        return {
          id: `repo-${index + 1}`,
          label,
          cwd,
          selected: false,
          vcsType,
          gitContext,
          diffOptions: gitContext.diffOptions,
          rawPatch: "",
          gitRef: "",
        } satisfies WorkspaceRepoRuntimeState;
      } catch (error) {
        let vcsType: WorkspaceChildVcsType | undefined;
        try {
          vcsType = normalizeVcsType(await runtime.detectVcsType?.(cwd));
        } catch {
          // Preserve the original context error; detection is only a safety hint.
        }
        return {
          id: `repo-${index + 1}`,
          label,
          cwd,
          selected: false,
          vcsType,
          rawPatch: "",
          gitRef: "",
          error: error instanceof Error ? error.message : String(error),
        } satisfies WorkspaceRepoRuntimeState;
      }
    }));

    const diffType = resolveWorkspaceInitialDiffType(
      repos.filter((repo) => repo.vcsType),
      options.requestedDiffType,
      options.configuredDiffType,
    );
    const session = new WorkspaceReviewSession(
      runtime,
      resolvedRoot,
      repos,
      diffType,
      options.hideWhitespace ?? false,
    );
    await session.rebuild({ diffType, hideWhitespace: options.hideWhitespace });
    return session;
  }

  async rebuild(options: {
    diffType?: DiffType | WorkspaceDiffType;
    hideWhitespace?: boolean;
  } = {}): Promise<WorkspaceDiffSnapshot> {
    const requestedMode = mapRepoDiffTypeToWorkspaceMode(options.diffType) ?? this.diffType;
    if (!workspaceModeAvailable(this.repos, requestedMode)) {
      throw new Error(`Workspace diff mode is not available: ${requestedMode}`);
    }

    const hideWhitespace = options.hideWhitespace ?? this.hideWhitespace;
    const repos = await this.#buildRepos(requestedMode, hideWhitespace);
    this.repos = repos;
    this.diffType = requestedMode;
    this.hideWhitespace = hideWhitespace;
    this.diffOptions = getWorkspaceDiffOptions(repos);
    const snapshot = aggregateRepos(repos);
    this.rawPatch = snapshot.rawPatch;
    this.gitRef = snapshot.gitRef;
    this.error = snapshot.error;
    return snapshot;
  }

  /** Recompute for approval without replacing the snapshot used by other requests. */
  async recomputePatch(diffType: WorkspaceDiffType, hideWhitespace: boolean): Promise<string | null> {
    const repos = await this.#buildRepos(diffType, hideWhitespace);
    if (repos.some((repo) => repo.diffType && repo.error)) return null;
    return aggregateRepos(repos).rawPatch;
  }

  #buildRepos(requestedMode: WorkspaceDiffType, hideWhitespace: boolean): Promise<WorkspaceRepoRuntimeState[]> {

    return Promise.all(this.repos.map(async (repo) => {
      if (!repo.vcsType || !repo.gitContext) {
        return { ...repo, selected: false, rawPatch: "", gitRef: "" };
      }

      const repoDiffType = mapWorkspaceModeToRepoDiffType(requestedMode, repo.vcsType);
      if (!repoDiffType) {
        return {
          ...repo,
          selected: false,
          diffType: undefined,
          rawPatch: "",
          gitRef: "",
          error: `Workspace diff mode ${requestedMode} is not available for ${repo.vcsType}`,
        };
      }

      try {
        const diff = await this.runtime.runVcsDiff(repoDiffType, repo.gitContext.defaultBranch, repo.cwd, {
          hideWhitespace,
        });
        return {
          ...repo,
          selected: !!diff.patch.trim(),
          diffType: repoDiffType,
          rawPatch: prefixWorkspacePatchPaths(diff.patch, repo.label),
          gitRef: diff.label,
          error: diff.error,
        };
      } catch (error) {
        return {
          ...repo,
          selected: false,
          diffType: repoDiffType,
          rawPatch: "",
          gitRef: "",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }));
  }

  /** Combined staleness fingerprint across EVERY child repo (selected or not —
   * a repo with no changes at snapshot time still alters the workspace diff if
   * it gains changes later). `null` when the runtime has no fingerprint probe. */
  async getFingerprint(): Promise<string | null> {
    const probe = this.runtime.getVcsDiffFingerprint;
    if (!probe) return null;
    const parts: string[] = ["workspace", this.diffType];
    for (const repo of this.repos) {
      if (!repo.vcsType || !repo.gitContext) continue;
      const repoDiffType =
        repo.diffType ?? mapWorkspaceModeToRepoDiffType(this.diffType, repo.vcsType);
      if (!repoDiffType) continue;
      const fingerprint = await probe(repoDiffType, repo.gitContext.defaultBranch, repo.cwd, {
        hideWhitespace: this.hideWhitespace,
      });
      // "unknown" is stable across probes, so an unfingerprintable child never
      // flip-flops the combined result.
      parts.push(`${repo.id}=${fingerprint ?? "unknown"}`);
    }
    return parts.join("|");
  }

  getPromptContext(): WorkspaceReviewPromptContext {
    return {
      root: this.root,
      repos: this.repos
        .filter((repo) => (repo.selected && repo.rawPatch.trim()) || repo.error)
        .map((repo) => ({
          label: repo.label,
          cwd: repo.cwd,
          changed: repo.selected && !!repo.rawPatch.trim(),
          vcsType: repo.vcsType,
          gitRef: repo.gitRef,
          error: repo.error,
        })),
    };
  }

  normalizeAnnotationPath(filePath: string): string {
    return normalizeAgentPath(this.root, this.repos, filePath);
  }

  /** Map workspace display paths onto one child repository's diff. */
  private resolveFileTarget(filePath: string, oldPath?: string) {
    const resolved = resolveWorkspaceFilePath(this.repos, filePath);
    if (!resolved) throw new Error("File is not part of this workspace review");

    const resolvedOld = oldPath ? resolveWorkspaceFilePath(this.repos, oldPath) : null;
    if (oldPath && (!resolvedOld || resolvedOld.repo.id !== resolved.repo.id)) {
      throw new Error("Old path is not part of the same workspace repository");
    }

    const diffType = resolved.repo.diffType
      ?? mapWorkspaceModeToRepoDiffType(this.diffType, resolved.repo.vcsType);
    if (!diffType) throw new Error("VCS context is unavailable for this workspace repository");

    return {
      diffType,
      defaultBranch: resolved.repo.gitContext?.defaultBranch ?? "main",
      filePath: resolved.repoRelativePath,
      oldPath: resolvedOld?.repoRelativePath,
      cwd: resolved.repo.cwd,
    };
  }

  async getFileContents(
    filePath: string,
    oldPath?: string,
  ): Promise<{ oldContent: string | null; newContent: string | null }> {
    const target = this.resolveFileTarget(filePath, oldPath);
    return this.runtime.getVcsFileContentsForDiff(
      target.diffType,
      target.defaultBranch,
      target.filePath,
      target.oldPath,
      target.cwd,
    );
  }

  async getFileBytes(
    filePath: string,
    oldPath: string | undefined,
    side: DiffSide,
    maxBytes: number,
  ): Promise<FileBytesRead> {
    if (!this.runtime.getVcsFileBytesForDiff) return { kind: "unavailable" };
    const target = this.resolveFileTarget(filePath, oldPath);
    return this.runtime.getVcsFileBytesForDiff(
      target.diffType,
      target.defaultBranch,
      target.filePath,
      target.oldPath,
      side,
      maxBytes,
      target.cwd,
    );
  }

  /**
   * Every child repository's files at its new side, folder-prefixed like the
   * workspace diff (All files). The workspace is live when any child lists its
   * working tree; a child that cannot be listed is left out.
   */
  async listFiles(): Promise<RepoFileListing | null> {
    const list = this.runtime.listVcsFiles;
    if (!list) return null;
    const paths: string[] = [];
    const diskRoots: Array<{ prefix: string; root: string }> = [];
    let live = false;
    let listed = 0;
    for (const repo of this.repos) {
      if (!repo.vcsType || !repo.gitContext) continue;
      const diffType = repo.diffType ?? mapWorkspaceModeToRepoDiffType(this.diffType, repo.vcsType);
      if (!diffType) continue;
      const result = await list(diffType, repo.gitContext.defaultBranch, repo.cwd).catch(() => null);
      if (!result) continue;
      listed += 1;
      live ||= result.live;
      const prefix = `${normalizeWorkspacePath(repo.label)}/`;
      if (result.live && result.root) diskRoots.push({ prefix, root: result.root });
      for (const path of result.paths) paths.push(prefix + path);
    }
    if (listed === 0) return null;
    paths.sort(compareRepoPaths);
    const allWorktree = live;
    return {
      paths,
      revision: allWorktree ? { kind: "worktree", label: "working tree" } : { kind: "commit", label: "the workspace" },
      live,
      root: this.root,
      diskRoots,
    };
  }

  async stageFile(filePath: string, undo?: boolean): Promise<void> {
    const resolved = resolveWorkspaceFilePath(this.repos, filePath);
    if (!resolved) throw new Error("File is not part of this workspace review");

    const diffType = resolved.repo.diffType
      ?? mapWorkspaceModeToRepoDiffType(this.diffType, resolved.repo.vcsType);
    if (!diffType) throw new Error("VCS context is unavailable for this workspace repository");
    if (!(await this.runtime.canStageFiles(diffType, resolved.repo.cwd))) {
      throw new Error("Staging not available");
    }

    if (undo) {
      await this.runtime.unstageFile(diffType, resolved.repoRelativePath, resolved.repo.cwd);
    } else {
      await this.runtime.stageFile(diffType, resolved.repoRelativePath, resolved.repo.cwd);
    }
  }
}
