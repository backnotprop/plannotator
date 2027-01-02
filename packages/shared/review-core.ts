/**
 * Runtime-agnostic code-review core shared by Bun runtimes and Pi.
 *
 * Pi consumes a build-time copy of this file so its published package stays
 * self-contained while review diff logic remains sourced from one module.
 */

import {
  formatDiffMetadataPathToken,
  formatPatchPathToken,
  unquoteGitPath,
  parsePatchPathToken,
  parseDiffFilePathLines,
  parseDiffGitHeader,
  parseDiffMetadataPathLines,
  patchHeaderLines,
  OVERSIZED_REVIEW_STUB_MARKER,
  oversizedReviewStubBytesLine,
  parseLfsPointerDiff,
  isGitBinaryPatchHeader,
  isReviewImagePath,
  splitPatchFiles,
  type LfsPointer,
} from "./diff-paths";
import { parseDiffToFiles } from "@plannotator/core/diff-files";

import {
  BARE_HEX_SHA_RE,
  JJ_TRUNK_REVSET,
  commitFamilyId,
  commitRangeFamily,
  jjCommitRevset,
  jjCompareTargetRevset,
  jjLineBaseRevset,
  parseCommitDiffType,
  parseCommitRangeDiffType,
  parseJjCommitDiffType,
  parseJjCommitRangeDiffType,
  parseRemoteBookmark,
  parseWorktreeDiffType,
  type CommitRange,
  type DiffType,
} from "@plannotator/core/diff-type";

// Moved to @plannotator/core/diff-type (browser-safe); re-exported so every
// existing importer of review-core keeps working unchanged.
export {
  BARE_HEX_SHA_RE,
  JJ_TRUNK_REVSET,
  commitFamilyId,
  commitRangeFamily,
  jjCommitRevset,
  jjCompareTargetRevset,
  jjLineBaseRevset,
  parseCommitDiffType,
  parseCommitRangeDiffType,
  parseJjCommitDiffType,
  parseJjCommitRangeDiffType,
  parseRemoteBookmark,
  parseWorktreeDiffType,
};
export type { CommitRange, DiffType };

/** Maximum regular-file payload accepted for Git diff expansion. */
export const MAX_REVIEW_FILE_CONTENT_BYTES = 5 * 1024 * 1024;

const MAX_UNTRACKED_DIFF_CONCURRENCY = 4;
// Fingerprints run every few seconds, so use a deliberately lower read ceiling
// than one-shot diff generation. Larger files use size + mtime metadata.
const MAX_UNTRACKED_FINGERPRINT_CONTENT_BYTES = 1024 * 1024;

export interface DiffOption {
  id: string;
  label: string;
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string;
  /** git's `bare` line: the bare repository a worktree hangs off, no working folder of its own. */
  bare?: boolean;
}

export interface AvailableBranches {
  local: string[];
  remote: string[];
}

export interface CompareTargetPickerCopy {
  rowLabel: string;
  triggerLabel: string;
  triggerTitlePrefix: string;
  searchPlaceholder: string;
  emptyText: string;
  localGroupLabel: string;
  remoteGroupLabel: string;
}

export interface CompareTargetConfig {
  diffTypes: string[];
  fallback: string;
  picker: CompareTargetPickerCopy;
}

export interface RepositoryContext {
  displayFallback?: string;
}

export interface ReviewBaseCandidate {
  revision: string;
  labels: string[];
  subject: string;
}

export interface ReviewDiffFallback {
  requestedDiffType: string;
  effectiveDiffType: string;
  message: string;
  candidates?: ReviewBaseCandidate[];
}

export interface DiffAvailability {
  fallbackDiffType: string;
  message: string;
  candidates?: ReviewBaseCandidate[];
}

export interface JjRevisionInfo {
  /** Full immutable commit ID used for every review computation. */
  commitId: string;
  /** Names that pointed at this revision when it was resolved. */
  bookmarks: string[];
  /** First line of the revision description, for disambiguation in pickers. */
  subject: string;
}

export type JjLineBaseResolution =
  | { kind: "resolved"; revision: JjRevisionInfo }
  | { kind: "ambiguous"; candidates: JjRevisionInfo[] }
  | { kind: "unavailable"; reason: string };

export interface JjEvoLogEntry {
  /** Short commit ID (12 hex chars) */
  commitId: string;
  /** First line of the commit message */
  description: string;
  /** Human-readable age string, e.g. "2 hours ago" */
  age?: string;
}

export interface RecentCommit {
  /** Full SHA — sent back as the diff base. */
  sha: string;
  /** Abbreviated SHA for display. */
  shortSha: string;
  /** First line of the commit message. */
  subject: string;
  /** Human-readable age string, e.g. "2 hours ago". */
  relativeDate: string;
  /** Committer-name; shown after the subject in the picker. */
  author: string;
}

export interface GitContext {
  currentBranch: string;
  defaultBranch: string;
  diffOptions: DiffOption[];
  worktrees: WorktreeInfo[];
  availableBranches: AvailableBranches;
  compareTarget?: CompareTargetConfig;
  repository?: RepositoryContext;
  /** Provider-authored fallback for modes that cannot resolve in this repository. */
  diffAvailability?: Record<string, DiffAvailability>;
  /** Requested and effective modes when startup used one of those fallbacks. */
  diffFallback?: ReviewDiffFallback;
  cwd?: string;
  /** Absolute repository top level (`git rev-parse --show-toplevel`). Patch
   *  paths are relative to it, while `cwd` may be the subfolder the review
   *  was started from. Git only; absent when it could not be resolved. */
  root?: string;
  vcsType?: "git" | "gitbutler" | "jj" | "p4";
  /** Hash of the exact GitButler branch/commit topology used for this context. */
  gitButlerRevision?: string;
  /** Automatic line-of-work base resolution (jj only). */
  jjLineBase?: JjLineBaseResolution;
  /** Evolution log entries for the current jj change (jj only). */
  jjEvologs?: JjEvoLogEntry[];
  /** HEAD ancestry, newest first. Powers the commit-based baseline picker (#709). */
  recentCommits?: RecentCommit[];
}

/** Far more changed files than a review shows; a runaway build folder must not hold up the diff. */
const MAX_REPO_STATE_FILES = 10_000;

/** A diff's freshness baseline, or a function when reading it would hold up the diff. */
export type DiffFingerprint = string | (() => Promise<string | null>);

export interface DiffResult {
  patch: string;
  label: string;
  /** Git file identities captured during patch generation, never on a viewed click. */
  fileIdentities?: Record<string, string>;
  error?: string;
  /**
   * Provider context captured from the same source revision as `patch`.
   * Providers whose topology can change independently of Git refs use this
   * to let the server publish one atomic review snapshot.
   */
  gitContext?: GitContext;
  /** Freshness baseline captured from the same source revision as `patch`. */
  fingerprint?: DiffFingerprint;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /**
   * Set when `maxOutputBytes` was reached and the runtime stopped reading. The
   * command was killed, so `exitCode` reports the signal, not the command's own
   * verdict, and `stdout` is a prefix — never a usable result.
   */
  truncated?: boolean;
}

/** Per-command execution policy understood by every review Git runtime. */
export interface GitCommandOptions {
  cwd?: string;
  timeoutMs?: number;
  /** UTF-8 data written to stdin, then closed before waiting for output. */
  stdin?: string;
  /** Whether the command may ask the user for credentials. Defaults to `"allow"`. */
  interaction?: "allow" | "forbid";
  /**
   * Hard ceiling on buffered stdout. The runtime stops reading and kills the
   * command once the limit is passed, so a command that can emit an unbounded
   * tree (a whole-repository diff) bounds real memory growth instead of being
   * rejected after it has already been held in full. The result is flagged
   * `truncated`. Omitted means no ceiling.
   */
  maxOutputBytes?: number;
  /**
   * Extra Git configuration for this one command, injected through the
   * `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`
   * environment variables at the process boundary (`prepareGitCommand`).
   * Deliberately NOT passed as `-c` argv flags: callers and tests match on
   * the exact argv a command was invoked with, so config must never change
   * the argument vector.
   */
  config?: Record<string, string>;
  /** Extra environment for this one command (e.g. `GIT_NO_LAZY_FETCH`), set last. */
  env?: Record<string, string>;
}

/** Runtime-neutral Git arguments and subprocess policy produced at the process boundary. */
export interface PreparedGitCommand {
  /** Arguments passed after the `git` executable. */
  args: string[];
  /** Per-process environment. Omitted when the inherited environment is unchanged. */
  env?: Record<string, string | undefined>;
  /** Whether the runtime must put the command in its own killable process group. */
  isolateProcessGroup: boolean;
}

/** Filesystem metadata resolved by the host runtime, never by browser-safe core code. */
export interface ReviewFileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isSymbolicLink: boolean;
  isExecutable: boolean;
}

export interface ReviewGitRuntime {
  runGit: (
    args: string[],
    options?: GitCommandOptions,
  ) => Promise<GitCommandResult>;
  readTextFile: (path: string) => Promise<string | null>;
  /** Resolve and stat one file relative to a repository root or other base path. */
  getFileInfo: (
    basePath: string | undefined,
    path: string,
  ) => Promise<ReviewFileInfo | null>;
  /** Read a symlink payload without following its target. */
  readLink: (path: string) => Promise<string | null>;
  /**
   * Run git and return stdout as raw bytes (never UTF-8 decoded), honoring
   * `maxOutputBytes`. Optional: a runtime without it cannot serve binary file
   * sides, and the image preview reports itself unavailable.
   */
  runGitBytes?: (
    args: string[],
    options?: GitCommandOptions,
  ) => Promise<GitBytesCommandResult>;
  /** Read at most `maxBytes + 1` bytes of a regular file (null on any error). */
  readFileBytes?: (path: string, maxBytes: number) => Promise<Uint8Array | null>;
  /** Canonical path with every symlink resolved (null on any error). */
  realPath?: (path: string) => Promise<string | null>;
}

/** `GitCommandResult` with undecoded stdout, for binary blobs. */
export interface GitBytesCommandResult {
  stdout: Uint8Array;
  stderr: string;
  exitCode: number;
  /** Same meaning as `GitCommandResult.truncated`. */
  truncated?: boolean;
}

/**
 * One side of a changed file as raw bytes, for the code-review image preview.
 * `missing` covers an absent object, a vanished worktree file, a symlink, and a
 * path that escapes the repository; `unavailable` means the runtime or mode
 * cannot read bytes at all.
 */
export type FileBytesRead =
  | { kind: "ok"; bytes: Uint8Array; etag?: string }
  | { kind: "missing" }
  | { kind: "too-large"; size: number }
  | { kind: "unavailable" };

export type DiffSide = "old" | "new";

/**
 * Where one side of a changed file lives: a git object (`<rev>:<path>`, read
 * with `cat-file`, never `show`) or the working tree (path relative to the
 * repository toplevel).
 */
export type DiffSideSource =
  | { kind: "object"; rev: string; path: string }
  | { kind: "worktree"; path: string };

export interface DiffSideSources {
  /** Repository the sources resolve in (a `worktree:` diff overrides it). */
  cwd?: string;
  old: DiffSideSource | null;
  new: DiffSideSource | null;
}

function quoteGitSshPath(path: string): string {
  return `"${path.replace(/["\\$`]/g, "\\$&")}"`;
}

function inheritedSshCommand(environment: Readonly<Record<string, string | undefined>>): string {
  const command = environment.GIT_SSH_COMMAND?.trim();
  if (command) return command;
  const executable = environment.GIT_SSH?.trim();
  return executable ? quoteGitSshPath(executable) : "ssh";
}

function usesPlink(
  environment: Readonly<Record<string, string | undefined>>,
  sshCommand: string,
): boolean {
  const variant = environment.GIT_SSH_VARIANT?.trim().toLowerCase();
  if (variant === "plink" || variant === "tortoiseplink") return true;
  if (variant === "ssh" || variant === "simple") return false;
  return /(?:^|[\\/])(?:tortoise)?plink(?:\.exe)?(?:[\s"']|$)/i.test(sshCommand);
}

/**
 * Translate `GitCommandOptions.config` into `GIT_CONFIG_*` environment
 * variables. Entries append after any config already injected through the
 * inherited environment (git reads keys `0..COUNT-1`), so a caller-provided
 * `GIT_CONFIG_COUNT` keeps working. Returns null when there is nothing to add.
 */
function gitConfigEnvironment(
  config: Record<string, string> | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> | null {
  const entries = Object.entries(config ?? {});
  if (entries.length === 0) return null;
  const inheritedCount = Number(environment.GIT_CONFIG_COUNT ?? "0");
  const offset =
    Number.isSafeInteger(inheritedCount) && inheritedCount > 0 ? inheritedCount : 0;
  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(offset + entries.length),
  };
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${offset + index}`] = key;
    env[`GIT_CONFIG_VALUE_${offset + index}`] = value;
  });
  return env;
}

/**
 * Global options that keep color and pagers out of every Git command
 * Plannotator parses, whatever the user's git config says (#1661).
 *
 * `color.ui=never` alone is NOT enough: a more specific key such as an
 * explicit `color.diff = always` wins over `color.ui`. With it, every line of
 * a patch arrived wrapped in ANSI escapes, so the parser found 0 files and
 * viewed-file identity capture found 0 identities. Each command-specific color
 * key that Plannotator's output could hit is set too. `-c` on argv is the
 * highest-precedence config scope. `--no-pager` rules out a `pager.<cmd>`
 * setting (a pager only starts on a TTY, which these pipes never are).
 */
const GIT_COLOR_FREE_CONFIG: Readonly<Record<string, string>> = Object.freeze({
  "color.ui": "never",
  "color.diff": "never",
  "color.status": "never",
  "color.branch": "never",
  "color.grep": "never",
  "color.showBranch": "never",
  "color.interactive": "never",
});

export const GIT_COLOR_FREE_ARGS: readonly string[] = Object.freeze([
  "--no-pager",
  ...Object.entries(GIT_COLOR_FREE_CONFIG).flatMap(([key, value]) => ["-c", `${key}=${value}`]),
]);

/**
 * Output settings every command pins on argv after the color ones, whatever
 * the user's config says:
 * - `core.quotePath=false`: non-ASCII paths print as they are;
 * - `diff.relative=false`: with it on, a review started in a subdirectory
 *   lists only that subdirectory, with paths relative to it, while hunk
 *   expansion, stage and unstage, and untracked files use paths from the root;
 * - `log.showSignature=false`: with it on, `log` and `show` print a signature
 *   check before the formatted fields, so a commit's SHA reads wrong.
 */
export const GIT_OUTPUT_ARGS: readonly string[] = Object.freeze([
  "-c",
  "core.quotePath=false",
  "-c",
  "diff.relative=false",
  "-c",
  "log.showSignature=false",
]);

/**
 * The same color-off settings as `GIT_CONFIG_*` environment variables, for
 * processes Plannotator spawns that run git themselves (review and
 * guide agent jobs). Inherited `GIT_CONFIG_*` entries are kept. Git 2.31+
 * reads these; an older git ignores them, which only costs color in the
 * agent's own tool output.
 */
export function gitColorFreeEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return gitConfigEnvironment({ ...GIT_COLOR_FREE_CONFIG }, environment) ?? {};
}

/**
 * Prepare one Git subprocess without mutating the parent environment.
 *
 * Commands that forbid interaction disable Git credential prompts, request SSH
 * batch mode (including PuTTY/plink), and request process-group isolation so
 * the runtime can terminate transport children on timeout. Interactive Git
 * commands retain the caller's exact authentication behavior. Per-command
 * config rides `GIT_CONFIG_*` environment variables, never argv.
 */
export function prepareGitCommand(
  args: string[],
  options: GitCommandOptions | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): PreparedGitCommand {
  const configEnv = gitConfigEnvironment(options?.config, environment);
  const interaction = options?.interaction ?? "allow";
  if (interaction === "allow") {
    return {
      args: [...GIT_COLOR_FREE_ARGS, ...GIT_OUTPUT_ARGS, ...args],
      ...(configEnv || options?.env ? { env: { ...environment, ...configEnv, ...options?.env } } : {}),
      isolateProcessGroup: false,
    };
  }

  const sshCommand = inheritedSshCommand(environment);
  const connectTimeoutSeconds = Math.max(1, Math.ceil((options?.timeoutMs ?? 5_000) / 1_000));
  const sshBatchOptions = usesPlink(environment, sshCommand)
    ? "-batch"
    : `-o BatchMode=yes -o ConnectTimeout=${connectTimeoutSeconds}`;

  return {
    args: [
      ...GIT_COLOR_FREE_ARGS,
      ...GIT_OUTPUT_ARGS,
      "-c",
      "credential.interactive=false",
      ...args,
    ],
    env: {
      ...environment,
      ...configEnv,
      GIT_TERMINAL_PROMPT: "0",
      GIT_SSH_COMMAND: `${sshCommand} ${sshBatchOptions}`,
      SSH_ASKPASS_REQUIRE: "never",
      ...options?.env,
    },
    isolateProcessGroup: true,
  };
}

export interface GitDiffOptions {
  /** For a review session: also record each file's identity and the diff's freshness baseline. */
  captureFileIdentities?: boolean;
  hideWhitespace?: boolean;
}

export async function getCurrentBranch(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<string> {
  const result = await runtime.runGit(
    ["rev-parse", "--abbrev-ref", "HEAD"],
    { cwd },
  );
  return result.exitCode === 0 ? result.stdout.trim() || "HEAD" : "HEAD";
}

export async function getDefaultBranch(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<string> {
  // Prefer the remote tracking ref (e.g. `origin/main`) so diffs run against
  // the upstream tip, not a potentially stale local copy. Only fall back to
  // a local ref when there's no remote configured at all.
  const remoteHead = await runtime.runGit(
    ["symbolic-ref", "refs/remotes/origin/HEAD"],
    { cwd },
  );
  if (remoteHead.exitCode === 0) {
    const ref = remoteHead.stdout.trim();
    if (ref) {
      // `symbolic-ref` only tells us what origin/HEAD *points at* — it does
      // not guarantee that the target ref was actually fetched. In narrow
      // or partial clones the pointer can be set while the target is
      // missing, in which case a later `git diff origin/main..HEAD` would
      // error. Verify the target exists before trusting it.
      const verify = await runtime.runGit(
        ["show-ref", "--verify", "--quiet", ref],
        { cwd },
      );
      if (verify.exitCode === 0) return ref.replace("refs/remotes/", "");
    }
  }

  // origin/HEAD is often unset (feature-only clones, CI checkouts, extra
  // worktrees, `clone --branch X`). Those setups routinely have NO local
  // main/master either — but the remote-tracking ref is fetched and diffable.
  // Check it before the local names (matching the prefer-upstream intent
  // above) and before the blind "master" guess, or since-base gets suppressed
  // for the whole session on a repo that could serve it fine.
  const originMain = await runtime.runGit(
    ["show-ref", "--verify", "--quiet", "refs/remotes/origin/main"],
    { cwd },
  );
  if (originMain.exitCode === 0) return "origin/main";

  const mainBranch = await runtime.runGit(
    ["show-ref", "--verify", "refs/heads/main"],
    { cwd },
  );
  if (mainBranch.exitCode === 0) return "main";

  const originMaster = await runtime.runGit(
    ["show-ref", "--verify", "--quiet", "refs/remotes/origin/master"],
    { cwd },
  );
  if (originMaster.exitCode === 0) return "origin/master";

  return "master";
}

/**
 * How long a successful remote-default probe stays good (#1553). The probe is
 * a real network round trip — and on a smartcard-backed SSH setup, a physical
 * touch prompt — so it is rate limited rather than run on the 5s freshness
 * cadence.
 */
export const REMOTE_BASE_CHECK_INTERVAL_MS = 60_000;

/**
 * Ceiling for the failure backoff (#1553). A remote that cannot answer is
 * usually still unable a minute later, and retrying on the base cadence for
 * the life of the session is what made an idle review keep waking a hardware
 * key. Doubling from 60s reaches 16 minutes, so 15 minutes is the last step
 * at or under the cap.
 */
export const REMOTE_BASE_CHECK_MAX_INTERVAL_MS = 900_000;

/**
 * Next probe interval after an attempt: reset to the base interval when the
 * remote answered, otherwise double up to the cap. Pure so both runtimes share
 * one policy (and so the policy is testable without a network).
 */
export function nextRemoteBaseCheckInterval(
  currentIntervalMs: number,
  succeeded: boolean,
): number {
  if (succeeded) return REMOTE_BASE_CHECK_INTERVAL_MS;
  return Math.min(currentIntervalMs * 2, REMOTE_BASE_CHECK_MAX_INTERVAL_MS);
}

export interface RemoteDefaultInfo {
  /** Tracking ref name, e.g. `origin/main`. */
  branch: string;
  /** The remote's current tip SHA for that branch (from the same ls-remote
   * response), or null if it couldn't be parsed. */
  remoteHeadSha: string | null;
}

/**
 * Query the remote for its default branch via `ls-remote --symref`. Returns
 * `origin/<name>` plus the remote tip SHA if the remote answers and the
 * tracking ref exists locally, otherwise `null`. Designed to run in the
 * background at server startup — the caller fires it with `.then()` and uses
 * the result if/when it arrives.
 *
 * Noninteractive and timeout-guarded: credential/SSH prompts are forbidden,
 * and a slow or absent network resolves with `null` once the timeout fires.
 * Never throws.
 */
export async function detectRemoteDefaultInfo(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<RemoteDefaultInfo | null> {
  try {
    const lsRemote = await runtime.runGit(
      ["ls-remote", "--symref", "origin", "HEAD"],
      { cwd, timeoutMs: 5000, interaction: "forbid" },
    );
    if (lsRemote.exitCode !== 0) return null;
    const match = lsRemote.stdout.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD/m);
    if (!match) return null;
    const remoteBranch = `origin/${match[1]}`;
    const refExists = await runtime.runGit(
      ["show-ref", "--verify", "--quiet", `refs/remotes/${remoteBranch}`],
      { cwd },
    );
    if (refExists.exitCode !== 0) return null;
    // The same response carries the remote tip: `<sha>\tHEAD`.
    const shaMatch = lsRemote.stdout.match(/^([0-9a-f]{40,64})\s+HEAD$/m);
    return { branch: remoteBranch, remoteHeadSha: shaMatch ? shaMatch[1] : null };
  } catch {
    return null;
  }
}

/** Back-compat wrapper: just the tracking ref name. */
export async function detectRemoteDefaultBranch(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<string | null> {
  return (await detectRemoteDefaultInfo(runtime, cwd))?.branch ?? null;
}

const RECENT_COMMIT_LIMIT_DEFAULT = 20;
// US (\x1F) separator avoids collisions with commit subjects, author names, and
// dates while staying compatible with `git log --pretty=format`.
export const COMMIT_FIELD_SEP = "\x1f";

/**
 * Split a COMMIT_FIELD_SEP-formatted git output into exactly
 * `head + 1 + tail` fields. A literal US byte inside the one free-text field
 * (subject or body) over-splits the raw string; the fixed-shape head and tail
 * fields let us rejoin the middle losslessly. Returns null when the input has
 * fewer fields than the format guarantees. Shared by every %x1f parser
 * (here and commit-history.ts) so the over-split edge case lives in one place.
 */
export function splitCommitFormatFields(value: string, head: number, tail: number): string[] | null {
  const parts = value.split(COMMIT_FIELD_SEP);
  if (parts.length < head + tail + 1) return null;
  return [
    ...parts.slice(0, head),
    parts.slice(head, parts.length - tail).join(COMMIT_FIELD_SEP),
    ...parts.slice(parts.length - tail),
  ];
}

/**
 * Walk HEAD's ancestry and return the most-recent commits for the
 * commit-baseline picker. Single `git log` call — fast (~ms).
 */
export async function listRecentCommits(
  runtime: ReviewGitRuntime,
  cwd?: string,
  limit: number = RECENT_COMMIT_LIMIT_DEFAULT,
): Promise<RecentCommit[]> {
  const fmt = ["%H", "%h", "%s", "%cr", "%an"].join(COMMIT_FIELD_SEP);
  const result = await runtime.runGit(
    ["log", `--max-count=${limit}`, `--pretty=format:${fmt}`, "HEAD"],
    { cwd },
  );
  if (result.exitCode !== 0) return [];

  const commits: RecentCommit[] = [];
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const fields = splitCommitFormatFields(line, 2, 2);
    if (!fields) continue;
    const [sha, shortSha, subject, relativeDate, author] = fields;
    commits.push({ sha, shortSha, subject, relativeDate, author });
  }
  return commits;
}

export async function listBranches(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<AvailableBranches> {
  // Emit `<full-refname>\t<short-name>` so we can classify by ref prefix
  // without guessing from the short form — local branches can contain `/`
  // (e.g. `feature/foo`), so `name.includes("/")` would misclassify them.
  const result = await runtime.runGit(
    [
      "for-each-ref",
      "--format=%(refname)\t%(refname:short)",
      "refs/heads",
      "refs/remotes",
    ],
    { cwd },
  );
  if (result.exitCode !== 0) return { local: [], remote: [] };

  const local: string[] = [];
  const remote: string[] = [];

  for (const line of result.stdout.split("\n")) {
    const [fullRef, shortName] = line.split("\t");
    if (!fullRef || !shortName) continue;
    if (shortName.endsWith("/HEAD")) continue;
    if (fullRef.startsWith("refs/heads/")) {
      local.push(shortName);
    } else if (fullRef.startsWith("refs/remotes/")) {
      remote.push(shortName);
    }
  }

  // Keep both local and remote refs — they can point to different commits
  // (stale local tracking branches are common) and users need to be able to
  // pick either explicitly. The picker groups them separately for clarity.
  local.sort();
  remote.sort();

  return { local, remote };
}

/**
 * Pick a safe base branch. Trusts the caller verbatim if they supplied one,
 * otherwise falls back to the detected default. Shared by Bun (`review.ts`)
 * and Pi (`serverReview.ts`) so both runtimes behave identically.
 *
 * Why trust the caller: the UI picker only ever sends refs from the known
 * list, and external/programmatic callers may pass tags, SHAs, or refs under
 * non-`origin` remotes that we must not silently rewrite (a tag `release` is
 * not the same commit as a branch `origin/release`). Invalid refs surface as
 * git errors on the next diff call, which is better than silently producing
 * a patch against the wrong commit.
 */
export function resolveBaseBranch(
  requested: string | undefined,
  detected: string,
): string {
  return requested || detected;
}

export async function getWorktrees(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<WorktreeInfo[]> {
  // `-z` (git 2.36+): each field ends in NUL, so a folder whose path holds a newline can't forge a second entry. An
  // older git refuses it: then the newline-separated form, as before.
  const zeroed = await runtime.runGit(["worktree", "list", "--porcelain", "-z"], { cwd });
  const result = zeroed.exitCode === 0 ? zeroed : await runtime.runGit(["worktree", "list", "--porcelain"], { cwd });
  if (result.exitCode !== 0) return [];

  const entries: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> = {};

  for (const line of result.stdout.split(zeroed.exitCode === 0 ? "\0" : "\n")) {
    if (line.startsWith("worktree ")) {
      if (current.path) {
        entries.push({
          path: current.path,
          head: current.head || "",
          branch: current.branch ?? null,
          ...(current.bare ? { bare: true } : {}),
        });
      }
      current = { path: line.slice("worktree ".length) };
    } else if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ")) {
      current.branch = line
        .slice("branch ".length)
        .replace("refs/heads/", "");
    } else if (line === "detached") {
      current.branch = null;
    } else if (line === "bare") {
      current.bare = true;
    }
  }

  if (current.path) {
    entries.push({
      path: current.path,
      head: current.head || "",
      branch: current.branch ?? null,
      ...(current.bare ? { bare: true } : {}),
    });
  }

  return entries;
}

export async function getGitContext(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<GitContext> {
  const [
    currentBranch,
    { defaultBranch, baseResolves },
    availableBranches,
    recentCommits,
    upstreamBranch,
    worktrees,
    currentTreePathResult,
  ] = await Promise.all([
    getCurrentBranch(runtime, cwd),
    getDefaultBranch(runtime, cwd).then(async (branch) => ({
      defaultBranch: branch,
      baseResolves: !!branch && (await runtime.runGit(
        ["rev-parse", "--verify", "--quiet", "--end-of-options", `${branch}^{commit}`],
        { cwd },
      )).exitCode === 0,
    })),
    listBranches(runtime, cwd),
    listRecentCommits(runtime, cwd),
    getCurrentUpstreamBranch(runtime, cwd),
    getWorktrees(runtime, cwd),
    runtime.runGit(["rev-parse", "--show-toplevel"], { cwd }),
  ]);

  const diffOptions: DiffOption[] = [];

  // "Since <base>" — the composite default: merge-base(base, HEAD) vs the
  // working tree plus untracked. Everything a PR would show if pushed now.
  // Emitted first so it wins resolveInitialDiffType's diffOptions[0] fallback.
  //
  // Only offer it when the base ref actually resolves. getDefaultBranch returns
  // a literal "master" as a last resort even when no such ref exists (a repo
  // whose trunk is e.g. `trunk`, or a clone with no origin/HEAD). If we offered
  // since-base there it would become the auto-default, then merge-base fails and
  // the diff degrades to HEAD — silently hiding all committed branch work. When
  // it's absent, resolveInitialDiffType falls through to `uncommitted`.
  if (baseResolves) {
    diffOptions.push({ id: "since-base", label: `All changes since ${displayRef(defaultBranch)}` });
  }

  if (upstreamBranch) {
    diffOptions.push({ id: "local-vs-remote", label: "Local vs remote branch" });
  }

  diffOptions.push(
    { id: "uncommitted", label: "Uncommitted changes" },
    { id: "staged", label: "Staged changes" },
    { id: "unstaged", label: "Unstaged changes" },
    { id: "last-commit", label: "Last commit" },
  );

  // Always offer Branch diff / PR Diff when a default branch exists. The
  // older guard hid them when the reviewer was on the default branch (the
  // `vs <default>` diff from the default branch itself is always empty), but
  // the base picker now lets reviewers compare against any branch from any
  // branch, so there's no meaningless-by-construction option. Also: preserving
  // diff mode across worktree switches and Pi's `initialBase` can land the
  // reviewer on the default branch with branch/merge-base already active — the
  // old guard hid the active mode's option, trapping them. Unconditional
  // emission keeps the active option reachable in every flow.
  if (defaultBranch) {
    diffOptions.push({ id: "merge-base", label: "Committed changes (PR view)" });
  }

  diffOptions.push({ id: "all", label: "Every file (HEAD)" });

  const currentTreePath =
    currentTreePathResult.exitCode === 0
      ? currentTreePathResult.stdout.trim()
      : null;

  return {
    currentBranch,
    defaultBranch,
    diffOptions,
    worktrees: worktrees.filter((wt) => wt.path !== currentTreePath),
    availableBranches,
    compareTarget: {
      diffTypes: ["since-base", "branch", "merge-base"],
      fallback: "main",
      picker: {
        rowLabel: "compare against",
        triggerLabel: "base",
        triggerTitlePrefix: "Review base",
        searchPlaceholder: "Search branches…",
        emptyText: "No branches match.",
        localGroupLabel: "Local",
        remoteGroupLabel: "Remote",
      },
    },
    cwd,
    ...(currentTreePath ? { root: currentTreePath } : {}),
    vcsType: "git",
    recentCommits,
  };
}

/**
 * Remove tracked DELETION blocks whose path also exists as an untracked file.
 * `git rm --cached f` (optionally then editing f) reports f as BOTH a tracked
 * deletion and an untracked file — the file is still on disk, so the working-tree
 * (untracked) side carries the real content. Keep THAT and drop the misleading
 * deletion: exactly one diff entry per path (no path-keyed dock/nav collision)
 * AND the reviewer sees the actual content, not a phantom delete.
 *
 * The deletion's path is read from its `--- a/<path>` line via the shared
 * parsePatchPathToken (handles C-quoting and git's unquoted-space trailing-tab).
 * Binary deletions carry no `--- ` line, so a binary `rm --cached` isn't deduped
 * — an accepted edge (binary + untracked + unstaged-delete is vanishingly rare).
 *
 * Known accepted edge (since-base): a deletion COMMITTED on the branch whose
 * path was then recreated untracked is also deduped — the review shows the
 * recreated file as a plain untracked addition and hides that a base version
 * was removed. Distinguishing it (file absent at HEAD) would mean emitting two
 * same-path entries, which the path-keyed UI (dock panel, nav, sections map,
 * viewed state) cannot represent; showing the current content wins.
 */
function removeTrackedDeletions(patch: string, untrackedPaths: Set<string>): string {
  if (!patch || untrackedPaths.size === 0) return patch;
  const lines = patch.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith("diff --git ")) {
      out.push(lines[i]);
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < lines.length && !lines[i].startsWith("diff --git ")) i++;
    const block = lines.slice(start, i);
    const isDeletion = block.some(
      (l) => l.startsWith("deleted file mode") || l === "+++ /dev/null",
    );
    let delPath: string | null = null;
    if (isDeletion) {
      const minus = block.find((l) => l.startsWith("--- "));
      if (minus) {
        const p = parsePatchPathToken(minus.slice(4), "a");
        if (p && p !== "/dev/null") delPath = p;
      }
    }
    if (!(isDeletion && delPath && untrackedPaths.has(delPath))) out.push(...block);
  }
  return out.join("\n");
}

/**
 * Resolve the repo toplevel for path resolution. Patch/porcelain paths are
 * repo-ROOT-relative; a review launched from a repo SUBDIRECTORY has its cwd
 * inside the repo, and resolving root-relative paths against that cwd
 * double-prefixes them (or aims git pathspecs at the wrong subtree). Every
 * place that turns a patch path into a filesystem path or git pathspec must
 * go through this. Falls back to the given cwd when rev-parse fails.
 */
async function resolveRepoToplevel(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<string | undefined> {
  const top = await runtime.runGit(["rev-parse", "--show-toplevel"], { cwd });
  const trimmed = top.exitCode === 0 ? top.stdout.trim() : "";
  return trimmed || cwd;
}

interface RawDiffEntry {
  oldMode: string;
  newMode: string;
  oldObjectId: string;
  newObjectId: string;
  status: string;
  oldPath: string | null;
  newPath: string | null;
}

interface OversizedTrackedDiffEntry extends RawDiffEntry {
  oldObjectId: string;
  newObjectId: string;
  oldSize?: number | null;
  newSize?: number | null;
}

const NULL_OBJECT_ID = /^0+$/;

function parseRawDiffEntries(output: string): RawDiffEntry[] {
  const fields = output.split("\0");
  const entries: RawDiffEntry[] = [];
  let index = 0;

  while (index < fields.length) {
    const header = fields[index++];
    if (!header) continue;
    if (!header.startsWith(":")) {
      throw new Error("git diff --raw returned an invalid record");
    }

    const metadata = header.slice(1).split(" ");
    if (metadata.length !== 5 || !metadata[4]) {
      throw new Error("git diff --raw returned malformed metadata");
    }
    const [oldMode, newMode, oldObjectId, newObjectId, status] = metadata;
    const renamedOrCopied = status[0] === "R" || status[0] === "C";
    const oldPath = fields[index++] ?? null;
    const newPath = renamedOrCopied ? fields[index++] ?? null : oldPath;
    if (!oldPath || !newPath) {
      throw new Error("git diff --raw returned a record without a path");
    }

    entries.push({
      oldMode,
      newMode,
      oldObjectId,
      newObjectId,
      status,
      oldPath: status[0] === "A" ? null : oldPath,
      newPath: status[0] === "D" ? null : newPath,
    });
  }

  return entries;
}

function isNullObjectId(objectId: string): boolean {
  return NULL_OBJECT_ID.test(objectId);
}

function isGitlink(entry: RawDiffEntry): boolean {
  return entry.oldMode === "160000" || entry.newMode === "160000";
}

/**
 * Batch-probe object sizes for the oversized-path preflight.
 *
 * Returns `null` when the batch command itself fails (locked or corrupt
 * object database, resource exhaustion, a hung git killed by the timeout).
 * Callers must then treat blob sizes as unknown-but-bounded and rely on the
 * git-native `core.bigFileThreshold` bound applied to every rendered diff
 * (`BOUNDED_DIFF_GIT_CONFIG`) — the old behavior of marking EVERY object
 * oversized replaced the whole review with binary stubs on one failed probe.
 * Working-tree sizes come from filesystem stat and never from this probe.
 *
 * A probe that ran answers per object with a size or with `null`, which means
 * "unknown", never "oversized": an object the batch reports as `missing`,
 * omits from its output, or answers with an unparseable/negative size has no
 * usable size. `missing` is routine for tree-vs-worktree diffs — every path
 * pulled into rename/copy detection gets its WORKING-TREE content hashed by
 * git and that hash printed in `--raw` output without ever being written to
 * the object database — and it also happens in partial clones. Mapping those
 * to infinity excluded files git can plainly diff, so a renamed-and-edited
 * file rendered as an empty binary stub (#1167). Callers bound an unknown new
 * side by filesystem stat, and every ODB blob stays bounded by
 * `core.bigFileThreshold` (`BOUNDED_DIFF_GIT_CONFIG`).
 */
async function getGitObjectSizes(
  runtime: ReviewGitRuntime,
  objectIds: string[],
  cwd?: string,
): Promise<Map<string, number | null> | null> {
  const uniqueObjectIds = [...new Set(objectIds.filter((objectId) => !isNullObjectId(objectId)))];
  const sizes = new Map<string, number | null>();
  if (uniqueObjectIds.length === 0) return sizes;

  const result = await runtime.runGit(
    ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
    {
      cwd,
      stdin: `${uniqueObjectIds.join("\n")}\n`,
      timeoutMs: 5000,
      interaction: "forbid",
    },
  );
  if (result.exitCode !== 0) return null;

  for (const line of result.stdout.split("\n")) {
    const [objectId, objectType, objectSize] = line.split(" ");
    if (!objectId || objectType === "missing") continue;
    const size = Number(objectSize);
    sizes.set(objectId, Number.isFinite(size) && size >= 0 ? size : null);
  }
  for (const objectId of uniqueObjectIds) {
    if (!sizes.has(objectId)) sizes.set(objectId, null);
  }
  return sizes;
}

async function getWorkingTreeFileInfo(
  runtime: ReviewGitRuntime,
  root: string | undefined,
  path: string | null,
): Promise<ReviewFileInfo | null> {
  if (!path) return null;
  try {
    const fileInfo = await runtime.getFileInfo(root, path);
    return fileInfo?.isFile || fileInfo?.isSymbolicLink ? fileInfo : null;
  } catch {
    return null;
  }
}

async function hashOversizedWorkingTreeFile(
  runtime: ReviewGitRuntime,
  path: string,
  file: ReviewFileInfo,
  cwd?: string,
): Promise<string> {
  const result = await runtime.runGit(
    ["hash-object", "--no-filters", "--", file.path],
    { cwd },
  );
  if (result.exitCode === 0 && /^[0-9a-f]{40,64}$/i.test(result.stdout.trim())) {
    return result.stdout.trim();
  }
  // The patch remains safely omitted even if a concurrently deleted file
  // cannot be hashed. Retain deterministic stat metadata for freshness.
  return hashFingerprintPart(`${path}:${file.size}:${file.mtimeMs}`);
}

function buildOversizedTrackedStub(entry: OversizedTrackedDiffEntry): string {
  const headerOldToken = formatPatchPathToken("a", entry.oldPath ?? entry.newPath!);
  const headerNewToken = formatPatchPathToken("b", entry.newPath ?? entry.oldPath!);
  const oldToken = entry.oldPath ? formatPatchPathToken("a", entry.oldPath) : "/dev/null";
  const newToken = entry.newPath ? formatPatchPathToken("b", entry.newPath) : "/dev/null";
  const oldId = isNullObjectId(entry.oldObjectId) ? "000000000000" : entry.oldObjectId.slice(0, 12);
  const newId = isNullObjectId(entry.newObjectId) ? "000000000000" : entry.newObjectId.slice(0, 12);
  // The marker tells the UI this is OUR size-cap stub rather than a real
  // binary file, so the card can say why it has no contents.
  const lines = [
    `diff --git ${headerOldToken} ${headerNewToken}`,
    OVERSIZED_REVIEW_STUB_MARKER,
  ];
  const bytesLine = oversizedReviewStubBytesLine({ old: entry.oldPath ? entry.oldSize : null, new: entry.newPath ? entry.newSize : null });
  if (bytesLine) lines.push(bytesLine);

  if (!entry.oldPath) lines.push(`new file mode ${entry.newMode}`);
  if (!entry.newPath) lines.push(`deleted file mode ${entry.oldMode}`);
  if (entry.status[0] === "R") {
    const similarity = Number(entry.status.slice(1));
    if (Number.isFinite(similarity)) lines.push(`similarity index ${similarity}%`);
    lines.push(`rename from ${formatDiffMetadataPathToken(entry.oldPath!)}`);
    lines.push(`rename to ${formatDiffMetadataPathToken(entry.newPath!)}`);
  } else if (entry.status[0] === "C") {
    const similarity = Number(entry.status.slice(1));
    if (Number.isFinite(similarity)) lines.push(`similarity index ${similarity}%`);
    lines.push(`copy from ${formatDiffMetadataPathToken(entry.oldPath!)}`);
    lines.push(`copy to ${formatDiffMetadataPathToken(entry.newPath!)}`);
  }
  if (entry.oldPath && entry.newPath && entry.oldMode !== entry.newMode) {
    lines.push(`old mode ${entry.oldMode}`);
    lines.push(`new mode ${entry.newMode}`);
  }
  lines.push(
    `index ${oldId}..${newId}${entry.oldMode === entry.newMode ? ` ${entry.newMode}` : ""}`,
  );
  if (entry.oldObjectId !== entry.newObjectId) {
    lines.push(`Binary files ${oldToken} and ${newToken} differ`);
  }
  lines.push("");
  return lines.join("\n");
}

interface BoundedTrackedDiff {
  patch: string;
  fingerprintMetadata: string[];
}

/**
 * Git-native memory bound for rendered review diffs. `core.bigFileThreshold`
 * makes git itself treat blobs above the review content cap as binary and
 * emit tiny `Binary files ... differ` stubs instead of formatting their
 * bytes, so patch output stays bounded even when the JS-side size probe
 * cannot run. Injected as `GIT_CONFIG_*` environment entries (never `-c`
 * argv flags) so every diff invocation keeps a byte-identical argv.
 */
const BOUNDED_DIFF_GIT_CONFIG: Record<string, string> = {
  "core.bigFileThreshold": String(MAX_REVIEW_FILE_CONTENT_BYTES),
  // Keep gitlinks as parseable pointer hunks even if interactive Git uses log or inline diffs.
  "diff.submodule": "short",
  // Keep the space on a blank context row: without it the viewer's parser skips the row and every later line number is one off.
  "diff.suppressBlankEmpty": "false",
};

/**
 * Render a tracked diff without ever asking Git to format an oversized file.
 *
 * A raw, no-textconv preflight identifies changed paths and object sizes first.
 * Every over-limit path is then excluded with a top-level literal pathspec and
 * represented by a small, parseable binary stub. The stub's object ids retain
 * a content-sensitive fingerprint without putting file bytes in patch output.
 *
 * The size probe is best-effort: every rendered diff also carries
 * `BOUNDED_DIFF_GIT_CONFIG`, so git itself never formats an oversized blob
 * even when the probe fails and blob-side exclusion is skipped. Oversized
 * working-tree sides are excluded from filesystem stat, independent of the
 * probe.
 */
async function buildBoundedTrackedDiff(
  runtime: ReviewGitRuntime,
  args: string[],
  cwd?: string,
  fingerprintMode = false,
  fileIdentities?: Record<string, string>,
): Promise<BoundedTrackedDiff> {
  const diffIndex = args.indexOf("diff");
  if (diffIndex === -1) throw new Error("Expected a git diff command");
  // Textconv is disabled only for the machine-readable preflight. The rendered
  // diff retains Git's normal textconv behavior for sub-threshold paths, while
  // every oversized path is excluded before that rendered invocation begins.
  const rawFlags = args.includes("--no-textconv") ? [] : ["--no-textconv"];
  const listEntries = async (diffArgs: string[]): Promise<RawDiffEntry[]> => {
    const rawArgs = [
      ...diffArgs.slice(0, diffIndex + 1),
      ...rawFlags,
      "--raw",
      "-z",
      "--no-abbrev",
      ...diffArgs.slice(diffIndex + 1),
    ];
    return parseRawDiffEntries(assertGitSuccess(await runtime.runGit(rawArgs, { cwd }), rawArgs).stdout);
  };
  // `--raw -w` makes Git compare the text of every changed file, as slow as
  // the render itself. The size check only needs the changed paths, so it asks
  // without -w and re-asks with it only when a file turns out oversized.
  const optionsEnd = args.indexOf("--end-of-options");
  const sizeCheckArgs = args.filter((arg, index) => arg !== "-w" || (optionsEnd !== -1 && index > optionsEnd));
  const [entries, root] = await Promise.all([listEntries(sizeCheckArgs), resolveRepoToplevel(runtime, cwd)]);
  // Set once any side's size is unknown and nothing else bounds it, so the
  // rendered diff relies on core.bigFileThreshold alone. Git consults that
  // threshold only when it decides binaryness itself, and a textconv driver
  // skips that decision and formats the whole converted blob (#1206). Such a
  // render therefore turns textconv off.
  let gitBoundOnly = false;
  const render = async (patchArgs: string[], displayed: RawDiffEntry[]) => {
    const flags = [
      ...(gitBoundOnly && !args.includes("--no-textconv") ? ["--no-textconv"] : []),
      ...(fileIdentities ? ["--raw", "-z", "--patch", "--no-abbrev"] : []),
    ];
    const command = [...patchArgs.slice(0, diffIndex + 1), ...flags, ...patchArgs.slice(diffIndex + 1)];
    const rendering = runtime.runGit(command, { cwd, config: BOUNDED_DIFF_GIT_CONFIG });
    if (!fileIdentities) return assertGitSuccess(await rendering, command).stdout;
    // Hashed while Git renders: each hash is checked against the patch below.
    const [result, hashes] = await Promise.all([
      rendering,
      hashWorktreeFiles(runtime, root, displayed.filter(isUnhashedWorktreeEntry).map((entry) => entry.newPath!)),
    ]);
    const parsed = splitReviewPatchOutput(assertGitSuccess(result, command).stdout);
    await resolveReviewFileIdentities([parsed], async () => hashes, fileIdentities);
    return parsed.patch;
  };
  if (entries.length === 0) {
    return {
      patch: await render(args, entries),
      fingerprintMetadata: [],
    };
  }

  const oversized: OversizedTrackedDiffEntry[] = [];
  const fingerprintMetadata: string[] = [];
  const nonGitlinks = entries.filter((entry) => !isGitlink(entry));
  const objectSizes = await getGitObjectSizes(
    runtime,
    nonGitlinks.flatMap((entry) => [entry.oldObjectId, entry.newObjectId]),
    cwd,
  );
  // A failed batch probe (null) used to mark every object oversized, which
  // replaced the ENTIRE review with binary stubs and no visible error. The
  // memory bound no longer depends on the probe:
  //  - Blob sides live in the object database, where BOUNDED_DIFF_GIT_CONFIG
  //    makes git itself stub oversized content, so an unknown blob size reads
  //    as "not oversized" and the file renders (git-bounded) instead of being
  //    excluded.
  //  - Working-tree sides are NOT covered by core.bigFileThreshold (git hashes
  //    the file for the index line and content-based binary detection wins),
  //    but their sizes come from filesystem stat, not the probe, so that
  //    exclusion door keeps working below regardless of the probe outcome.
  //  - An id the probe answered for but could not size (`missing`, omitted,
  //    unparseable) is unknown, not oversized. git prints such an id for every
  //    worktree path that rename/copy detection hashed, and for blobs a
  //    partial clone has not fetched; a file git can plainly diff must never
  //    be replaced by a content-free binary stub (#1167).
  const probedSize = (objectId: string): number | null =>
    isNullObjectId(objectId) || objectSizes === null
      ? null
      : objectSizes.get(objectId) ?? null;
  const sized = await Promise.all(nonGitlinks.map(async (entry) => {
    const newObjectSize = probedSize(entry.newObjectId);
    // The working-tree file is what git formats whenever the new side has no
    // readable object behind it: an unhashed worktree side (all-zero id), or
    // an id the probe that RAN could not find. Either way its stat size is the
    // authoritative bound. A probe that FAILED outright says nothing about any
    // single object, so those ids keep relying on core.bigFileThreshold rather
    // than on a working-tree file that may not be the diff's new side at all.
    const newSideUnreadable = isNullObjectId(entry.newObjectId)
      || (objectSizes !== null && newObjectSize === null);
    const workingTreeInfo = newSideUnreadable
      ? await getWorkingTreeFileInfo(runtime, root, entry.newPath)
      : null;
    return {
      entry,
      oldSize: probedSize(entry.oldObjectId),
      newSize: newObjectSize ?? workingTreeInfo?.size ?? null,
      workingTreeInfo,
    };
  }));
  const isOversized = ({ oldSize, newSize }: (typeof sized)[number]) =>
    (oldSize ?? 0) > MAX_REVIEW_FILE_CONTENT_BYTES || (newSize ?? 0) > MAX_REVIEW_FILE_CONTENT_BYTES;
  const shown = sizeCheckArgs.length < args.length && sized.some(isOversized)
    ? new Set((await listEntries(args)).map((entry) => entry.newPath ?? entry.oldPath))
    : null;
  for (const file of sized) {
    const { entry, oldSize, newSize, workingTreeInfo } = file;
    if ((!isNullObjectId(entry.oldObjectId) && oldSize === null)
      || (!isNullObjectId(entry.newObjectId) && newSize === null)) {
      gitBoundOnly = true;
    }
    if (!isOversized(file)) continue;
    if (shown && !shown.has(entry.newPath ?? entry.oldPath)) continue;
    // Fingerprint polling follows the large-untracked policy: path, byte
    // size, and mtime avoid re-reading a large file every few seconds. As with
    // untracked files, same-size edits within a filesystem timestamp tick can
    // collide; one-shot patch generation still hashes exact content.
    if (fingerprintMode && workingTreeInfo && entry.newPath) {
      fingerprintMetadata.push(
        `large:${entry.newPath}:${workingTreeInfo.size}:${workingTreeInfo.mtimeMs}`,
      );
    }
    // Only an all-zero new side needs a synthesized content-sensitive id. When
    // git printed a real id it already hashed this exact working-tree content,
    // so the stub keeps it instead of re-hashing an oversized file.
    const workingObjectId = !fingerprintMode
      && isNullObjectId(entry.newObjectId)
      && workingTreeInfo
      && entry.newPath
      ? await hashOversizedWorkingTreeFile(runtime, entry.newPath, workingTreeInfo, cwd)
      : null;
    oversized.push({
      ...entry,
      newObjectId: workingObjectId ?? entry.newObjectId,
      oldSize,
      newSize,
    });
  }

  if (oversized.length === 0) {
    return {
      patch: await render(args, entries),
      fingerprintMetadata,
    };
  }

  const exclusions = oversized.flatMap((entry) => [
    ...(entry.oldPath ? [`:(top,exclude,literal)${entry.oldPath}`] : []),
    ...(entry.newPath && entry.newPath !== entry.oldPath
      ? [`:(top,exclude,literal)${entry.newPath}`]
      : []),
  ]);
  const patchArgs = [...args, "--", ...exclusions];
  const excluded = new Set(oversized.map((entry) => entry.newPath));
  const boundedPatch = await render(patchArgs, entries.filter((entry) => !excluded.has(entry.newPath)));
  return {
    patch: boundedPatch + oversized.map(buildOversizedTrackedStub).join(""),
    fingerprintMetadata,
  };
}

export async function runBoundedTrackedDiff(
  runtime: ReviewGitRuntime,
  args: string[],
  cwd?: string,
  fileIdentities?: Record<string, string>,
): Promise<string> {
  return (await buildBoundedTrackedDiff(runtime, args, cwd, false, fileIdentities)).patch;
}

/** --raw --patch keeps the rendered patch byte-identical, including Git's
 * configured index abbreviation. Raw metadata supplies full identities even
 * for mode-only changes and pure renames, whose patches have no index line.
 */
interface ReviewPatchOutput {
  patch: string;
  entries: RawDiffEntry[];
}

function splitReviewPatchOutput(output: string): ReviewPatchOutput {
  const separator = output.indexOf("\0\0");
  if (separator === -1) return { patch: output.startsWith(":") ? "" : output, entries: [] };
  return {
    patch: output.slice(separator + 2),
    entries: parseRawDiffEntries(output.slice(0, separator)),
  };
}

const OBJECT_ID_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/**
 * `--stdin-paths` reads one path per line and C-unquotes a line that starts
 * with a double quote, so a path with a line break, a carriage return (which
 * Git's line reader strips), or a leading quote cannot be passed through it
 * verbatim. Those few are named as arguments instead.
 */
function isStdinPathSafe(path: string): boolean {
  return !/[\n\r]/.test(path) && !path.startsWith('"');
}

/** A changed file whose new side is on disk: Git leaves its raw id zero. */
function isUnhashedWorktreeEntry(entry: RawDiffEntry): boolean {
  return !!entry.newPath && isNullObjectId(entry.newObjectId) && !isGitlink(entry);
}

/**
 * The blob ids Git would give these worktree files, in ONE `git hash-object
 * --stdin-paths` call (symlinks, which hash their link text rather than their
 * target, each take a `--stdin` call). Paths are root-relative with cwd at the
 * root, so clean filters and attributes resolve exactly as they do for the
 * diff. A file that is oversized or gone has no entry.
 */
async function hashWorktreeFiles(
  runtime: ReviewGitRuntime,
  root: string | undefined,
  paths: string[],
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  const infos = await Promise.all(paths.map((path) => getWorkingTreeFileInfo(runtime, root, path)));
  const onStdin: string[] = [];
  const asArguments: string[] = [];
  const symlinks: { path: string; info: ReviewFileInfo }[] = [];
  paths.forEach((path, index) => {
    const info = infos[index];
    if (!info || info.size > MAX_REVIEW_FILE_CONTENT_BYTES) return;
    if (info.isSymbolicLink) symlinks.push({ path, info });
    else (isStdinPathSafe(path) ? onStdin : asArguments).push(path);
  });

  const hashAll = async (batch: string[], args: string[], stdin?: string): Promise<void> => {
    if (batch.length === 0) return;
    const result = await runtime.runGit(["hash-object", ...args], { cwd: root, stdin });
    // One line per input path, in order. A path that vanished mid-snapshot
    // makes Git stop there: the lines it printed are still a correct prefix,
    // and every later file simply goes without a hash.
    const lines = result.stdout.split("\n");
    batch.forEach((path, index) => {
      const line = lines[index]?.trim();
      if (line && OBJECT_ID_RE.test(line) && (result.exitCode === 0 || index < lines.length - 1)) {
        hashes.set(path, line);
      }
    });
  };
  await Promise.all([
    hashAll(onStdin, ["--stdin-paths"], `${onStdin.join("\n")}\n`),
    hashAll(asArguments, ["--", ...asArguments]),
  ]);
  for (const { path, info } of symlinks) {
    const link = await runtime.readLink(info.path);
    if (link === null) continue;
    const result = await runtime.runGit(["hash-object", "--stdin"], { cwd: root, stdin: link });
    const id = result.stdout.trim();
    if (result.exitCode === 0 && OBJECT_ID_RE.test(id)) hashes.set(path, id);
  }
  return hashes;
}

/**
 * Record every file's identity for one snapshot. Worktree files are hashed by
 * `hashWorktree`; each hash is verified against the displayed patch's index
 * line, so an edit between the diff and the hash cannot mark a version the
 * reviewer never saw as reviewed.
 */
async function resolveReviewFileIdentities(
  outputs: ReviewPatchOutput[],
  hashWorktree: (paths: string[]) => Promise<ReadonlyMap<string, string>>,
  identities: Record<string, string>,
): Promise<void> {
  const record = (entry: RawDiffEntry, path: string, newId: string) => {
    identities[path] = JSON.stringify([
      entry.oldPath, entry.newPath, entry.oldMode, entry.newMode, entry.oldObjectId, newId,
    ]);
  };
  const pending: { entry: RawDiffEntry; path: string; patch: string }[] = [];
  for (const output of outputs) {
    if (output.entries.length === 0) continue;
    const files = new Map(parseDiffToFiles(output.patch).map(file => [file.path, file]));
    for (const entry of output.entries) {
      const path = entry.newPath ?? entry.oldPath!;
      const file = files.get(path);
      if (!file || isGitlink(entry)) continue;
      if (isUnhashedWorktreeEntry(entry)) {
        pending.push({ entry, path, patch: file.patch });
      } else {
        record(entry, path, entry.newObjectId);
      }
    }
  }
  if (pending.length === 0) return;

  const hashes = await hashWorktree(pending.map(item => item.path));
  for (const item of pending) {
    const newId = hashes.get(item.path);
    if (!newId) continue;
    const index = item.patch.match(/^index [a-f0-9]+\.\.([a-f0-9]+)/m);
    if (index ? !newId.startsWith(index[1]) : newId !== item.entry.oldObjectId) continue;
    record(item.entry, item.path, newId);
  }
}

async function getUntrackedFileDiffs(
  runtime: ReviewGitRuntime,
  srcPrefix = "a/",
  dstPrefix = "b/",
  cwd?: string,
  options?: GitDiffOptions,
  failurePolicy: UntrackedFailurePolicy = "best-effort",
  includeBinaryPayloads = false,
  fileIdentities?: Record<string, string>,
): Promise<{ diff: string; paths: string[] }> {
  // git ls-files scopes to the CWD subtree and returns CWD-relative paths,
  // unlike git diff HEAD which always covers the full repo with root-relative
  // paths.  Resolve the repo root so untracked files from the entire repo are
  // included and their paths match the tracked-diff output.
  const rootCwd = await resolveRepoToplevel(runtime, cwd);

  const lsResult = await runtime.runGit(
    ["ls-files", "--others", "--exclude-standard"],
    { cwd: rootCwd },
  );
  if (lsResult.exitCode !== 0) {
    if (failurePolicy === "strict") {
      assertGitSuccess(lsResult, ["ls-files", "--others", "--exclude-standard"]);
    }
    return { diff: "", paths: [] };
  }

  // ls-files C-quotes unusual paths (unicode, control chars — NOT plain
  // spaces). The quoted form breaks everything downstream: the --no-index
  // diff can't access the literal quoted filename (the file silently drops
  // out of the review), and the returned paths would never match the
  // unquoted deletion paths in removeTrackedDeletions.
  // A leading or trailing space is part of an unquoted Git path.
  const files = lsResult.stdout
    .split("\n")
    .filter((file) => file.length > 0)
    .map((file) => unquoteGitPath(file));

  if (files.length === 0) return { diff: "", paths: [] };

  const mapWithConcurrency = async <T, R>(
    items: T[],
    concurrency: number,
    mapper: (item: T) => Promise<R>,
  ): Promise<R[]> => {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, items.length) },
      async () => {
        while (nextIndex < items.length) {
          const index = nextIndex++;
          results[index] = await mapper(items[index]);
        }
      },
    );
    await Promise.all(workers);
    return results;
  };

  const diffs = await mapWithConcurrency(
    files,
    MAX_UNTRACKED_DIFF_CONCURRENCY,
    async (file) => {
      // Avoid asking Git to inspect arbitrarily large untracked payloads. They
      // remain visible in the review as binary additions, but their bytes never
      // enter Git's diff machinery or the server's buffered stdout.
      let fileInfo: ReviewFileInfo | null = null;
      try {
        fileInfo = await runtime.getFileInfo(rootCwd, file);
      } catch {
        // Preserve the existing best-effort/strict behavior below: Git reports
        // the authoritative read error for files that disappear mid-snapshot.
      }
      if (
        !includeBinaryPayloads
        && fileInfo?.isFile
        && fileInfo.size > MAX_REVIEW_FILE_CONTENT_BYTES
      ) {
        const mode = fileInfo.isExecutable ? "100755" : "100644";
        const oldToken = formatPatchPathToken("a", file);
        const newToken = formatPatchPathToken("b", file);
        return [
          `diff --git ${oldToken} ${newToken}`,
          // Same size-cap marker the tracked stub carries (see
          // buildOversizedTrackedStub) so the UI explains both the same way.
          OVERSIZED_REVIEW_STUB_MARKER,
          oversizedReviewStubBytesLine({ new: fileInfo.size })!,
          `new file mode ${mode}`,
          `Binary files /dev/null and ${newToken} differ`,
          "",
        ].join("\n");
      }

      const diffResult = await runtime.runGit(
        [
          "diff",
          "--no-ext-diff",
          ...(includeBinaryPayloads ? ["--binary", "--full-index"] : []),
          ...(fileIdentities ? ["--raw", "-z", "--patch", "--no-abbrev"] : []),
          ...(options?.hideWhitespace ? ["-w"] : []),
          "--no-index",
          `--src-prefix=${srcPrefix}`,
          `--dst-prefix=${dstPrefix}`,
          "/dev/null",
          file,
        ],
        { cwd: rootCwd },
      );
      // `git diff --no-index` uses 1 for a normal difference. Anything above
      // 1 is a real read/command failure: ordinary Git stays best-effort, while
      // authoritative callers fail closed through the strict policy.
      if (diffResult.exitCode !== 0 && diffResult.exitCode !== 1) {
        if (failurePolicy === "best-effort") return "";
        const stderr = diffResult.stderr.trim();
        throw new Error(
          stderr
            ? `git diff --no-index failed for ${JSON.stringify(file)}: ${stderr}`
            : `git diff --no-index failed for ${JSON.stringify(file)} with exit code ${diffResult.exitCode}`,
        );
      }
      return diffResult.stdout;
    },
  );

  if (!fileIdentities) return { diff: diffs.join(""), paths: files };
  // Identities are resolved once for every untracked file together: one
  // hash-object process for the snapshot, not one (plus a rev-parse) per file.
  const outputs = diffs.map(splitReviewPatchOutput);
  await resolveReviewFileIdentities(outputs, (paths) => hashWorktreeFiles(runtime, rootCwd, paths), fileIdentities);
  return { diff: outputs.map(output => output.patch).join(""), paths: files };
}

/**
 * A tracked diff against the working tree plus the untracked files, read side
 * by side. Each half records its own identities: a path in both (`git rm
 * --cached`) keeps the untracked one, like the patch does.
 */
async function getWorkingTreeDiff(
  runtime: ReviewGitRuntime,
  trackedArgs: string[],
  cwd?: string,
  options?: GitDiffOptions,
  untrackedFailurePolicy: UntrackedFailurePolicy = "best-effort",
  fileIdentities?: Record<string, string>,
): Promise<string> {
  const untrackedIdentities: Record<string, string> | undefined = fileIdentities && Object.create(null);
  const [tracked, untracked] = await Promise.all([
    runBoundedTrackedDiff(runtime, trackedArgs, cwd, fileIdentities),
    getUntrackedFileDiffs(runtime, "a/", "b/", cwd, options, untrackedFailurePolicy, false, untrackedIdentities),
  ]);
  if (fileIdentities) Object.assign(fileIdentities, untrackedIdentities);
  return removeTrackedDeletions(tracked, new Set(untracked.paths)) + untracked.diff;
}

/** How a working-tree diff handles failures while reading untracked files. */
export type UntrackedFailurePolicy = "best-effort" | "strict";

/**
 * Diff one already-resolved Git object directly against the working tree,
 * including untracked files. Unlike `since-base`, this never discovers or
 * substitutes another base; callers that receive an authoritative base from
 * another VCS can request the strict policy and fail closed instead of
 * silently degrading. Ordinary Git uses the best-effort default.
 */
export async function getWorkingTreeDiffFromBase(
  runtime: ReviewGitRuntime,
  base: string,
  cwd?: string,
  options?: GitDiffOptions,
  untrackedFailurePolicy: UntrackedFailurePolicy = "best-effort",
  fileIdentities?: Record<string, string>,
): Promise<string> {
  const args = [
    "diff",
    "--no-ext-diff",
    ...(options?.hideWhitespace ? ["-w"] : []),
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--end-of-options",
    base,
  ];
  return getWorkingTreeDiff(runtime, args, cwd, options, untrackedFailurePolicy, fileIdentities);
}

/** Resolve the remote-tracking branch configured for the current local branch. */
export async function getCurrentUpstreamBranch(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<string | null> {
  const result = await runtime.runGit(
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    { cwd },
  );
  if (result.exitCode !== 0) return null;
  const branch = result.stdout.trim();
  return branch && branch !== "@{upstream}" ? branch : null;
}

/**
 * Build the exact, applyable patch used to materialize immutable analysis snapshots.
 *
 * The ordinary review patch remains bounded and human-readable. This separate
 * machine patch includes Git binary payloads and full object ids so a binary
 * file elsewhere in the review cannot make `git apply --binary` reject the
 * synthetic snapshot.
 */
export async function getGitSnapshotMaterializationPatch(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string = "main",
  externalCwd?: string,
): Promise<string | null> {
  let cwd = externalCwd;
  let effectiveDiffType = diffType as string;
  const worktree = parseWorktreeDiffType(effectiveDiffType);
  if (effectiveDiffType.startsWith("worktree:")) {
    if (!worktree) throw new Error("Could not parse the worktree snapshot.");
    cwd = worktree.path;
    effectiveDiffType = worktree.subType;
  }
  if (
    effectiveDiffType !== "since-base"
    && effectiveDiffType !== "local-vs-remote"
    && effectiveDiffType !== "uncommitted"
    && effectiveDiffType !== "staged"
    && effectiveDiffType !== "unstaged"
  ) {
    return null;
  }

  const binaryDiff = async (args: string[]): Promise<string> =>
    assertGitSuccess(await runtime.runGit(args, { cwd }), args).stdout;
  const common = [
    "diff",
    "--no-ext-diff",
    "--binary",
    "--full-index",
    "--src-prefix=a/",
    "--dst-prefix=b/",
  ];
  const untracked = async (): Promise<{ diff: string; paths: string[] }> =>
    getUntrackedFileDiffs(runtime, "a/", "b/", cwd, undefined, "strict", true);

  if (effectiveDiffType === "staged") {
    return binaryDiff([...common, "--staged"]);
  }
  if (effectiveDiffType === "unstaged") {
    const files = await untracked();
    const tracked = await binaryDiff(common);
    return removeTrackedDeletions(tracked, new Set(files.paths)) + files.diff;
  }

  const hasHead = (await runtime.runGit(["rev-parse", "--verify", "HEAD"], { cwd })).exitCode === 0;
  const files = await untracked();
  if (!hasHead) return files.diff;
  if (effectiveDiffType === "uncommitted") {
    const tracked = await binaryDiff([...common, "HEAD"]);
    return removeTrackedDeletions(tracked, new Set(files.paths)) + files.diff;
  }

  if (effectiveDiffType === "local-vs-remote") {
    const upstreamBranch = await getCurrentUpstreamBranch(runtime, cwd);
    if (!upstreamBranch) throw new Error("The current branch does not have a remote tracking branch.");
    const tracked = await binaryDiff([...common, "--end-of-options", upstreamBranch]);
    return removeTrackedDeletions(tracked, new Set(files.paths)) + files.diff;
  }

  const mergeBaseResult = await runtime.runGit(
    ["merge-base", "--end-of-options", defaultBranch, "HEAD"],
    { cwd },
  );
  const mergeBase = mergeBaseResult.exitCode === 0 ? mergeBaseResult.stdout.trim() : "HEAD";
  const tracked = await binaryDiff([...common, "--end-of-options", mergeBase]);
  return removeTrackedDeletions(tracked, new Set(files.paths)) + files.diff;
}

/**
 * If `ref` looks like a full or long hex SHA, return its 7-char prefix for
 * display. Branch names, tags, and `HEAD~N` pass through unchanged.
 */
function displayRef(ref: string): string {
  return /^[0-9a-f]{7,}$/i.test(ref) ? ref.slice(0, 7) : ref;
}

/** Resolve the empty-tree object id (hash-object honors repo hash algorithm;
 * the SHA-1 constant is the fallback for the degenerate no-repo case). */
export async function getEmptyTreeSha(
  runtime: ReviewGitRuntime,
  cwd?: string,
): Promise<string> {
  const result = await runtime.runGit(["hash-object", "-t", "tree", "--stdin"], { cwd });
  return result.exitCode === 0
    ? result.stdout.trim()
    : "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
}

function assertGitSuccess(
  result: GitCommandResult,
  args: string[],
): GitCommandResult {
  if (result.exitCode === 0) return result;

  const command = `git ${args.join(" ")}`;
  const stderr = result.stderr.trim();
  throw new Error(
    stderr
      ? `${command} failed: ${stderr}`
      : `${command} failed with exit code ${result.exitCode}`,
  );
}

/**
 * True when switching to `nextDiffType` is a commit:<sha> diff within the
 * same cwd as `previousDiffType` (plain or worktree-prefixed). The commit-rail
 * hot path: such a switch cannot change branches, worktrees, or recent
 * commits, so the /api/diff/switch handlers skip their gitContext recompute.
 * Only the NEW type must be a commit diff — the context is invalidated by
 * where you land, not where you came from.
 */
export function isSameCwdCommitSwitch(
  previousDiffType: string,
  nextDiffType: string,
): boolean {
  const next = parseWorktreeDiffType(nextDiffType);
  if (!commitFamilyId(nextDiffType) && !commitRangeFamily(nextDiffType)) return false;
  return (next?.path ?? null) === (parseWorktreeDiffType(previousDiffType)?.path ?? null);
}

/**
 * Resolve a `commits:<oldest>..<newest>` range for its diff: the base it
 * diffs from (the oldest commit's first parent, or the empty tree when the
 * oldest is a root commit) and its label ("3 commits: abc1234..def5678").
 * Throws when the oldest commit is not on the newest one's first-parent line
 * (the straight run the Commits panel lists): two unrelated commits, or a
 * commit reached only through a merge's second parent, are not a picked run.
 */
export async function resolveGitCommitRange(
  runtime: ReviewGitRuntime,
  range: CommitRange,
  cwd?: string,
): Promise<{ baseRef: string; label: string; count: number }> {
  const refuse = () =>
    new Error(`${range.oldest.slice(0, 7)} is not an earlier commit of ${range.newest.slice(0, 7)}`);
  // Steps down the newest commit's first-parent line until the oldest one's
  // history; the oldest is on that line exactly when `newest~steps` IS it.
  const [stepsResult, oldestResult] = await Promise.all([
    runtime.runGit(["rev-list", "--first-parent", "--count", range.newest, `^${range.oldest}`, "--"], { cwd }),
    runtime.runGit(["rev-parse", "--verify", "--quiet", `${range.oldest}^{commit}`], { cwd }),
  ]);
  const steps = stepsResult.exitCode === 0 ? Number.parseInt(stepsResult.stdout.trim(), 10) : Number.NaN;
  if (!Number.isInteger(steps) || oldestResult.exitCode !== 0) throw refuse();
  const lineResult = await runtime.runGit(
    ["rev-parse", "--verify", "--quiet", `${range.newest}~${steps}^{commit}`],
    { cwd },
  );
  if (lineResult.exitCode !== 0 || lineResult.stdout.trim() !== oldestResult.stdout.trim()) throw refuse();
  const hasParent =
    (await runtime.runGit(["rev-parse", "--verify", "--quiet", `${range.oldest}^`], { cwd })).exitCode === 0;
  const baseRef = hasParent ? `${range.oldest}^` : await getEmptyTreeSha(runtime, cwd);
  const shortResult = await runtime.runGit(
    ["rev-parse", "--short", "--end-of-options", range.oldest, range.newest],
    { cwd },
  );
  const shorts = shortResult.exitCode === 0 ? shortResult.stdout.trim().split("\n") : [];
  const shortOldest = shorts[0]?.trim() || range.oldest.slice(0, 7);
  const shortNewest = shorts[1]?.trim() || range.newest.slice(0, 7);
  const count = steps + 1;
  const label = count === 1 || shortOldest === shortNewest
    ? `1 commit: ${shortNewest}`
    : `${count > 0 ? count : "Several"} commits: ${shortOldest}..${shortNewest}`;
  return { baseRef, label, count };
}

const fileStamp = (info: ReviewFileInfo | null) => info && [info.size, info.mtimeMs, info.isExecutable];

/**
 * What a save, a stage or a commit moves, read without opening a file: HEAD and
 * the base, Git's own list of changes with their index blobs, and each changed
 * file's size and time. Cheap enough to wait for before a diff.
 */
async function readRepoState(runtime: ReviewGitRuntime, base: string, cwd?: string): Promise<string | null> {
  const [status, tips, root] = await Promise.all([
    runtime.runGit(["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z", "-uall"], { cwd }),
    runtime.runGit(["rev-parse", "--verify", "--quiet", "--end-of-options", base], { cwd }),
    resolveRepoToplevel(runtime, cwd),
  ]);
  if (status.exitCode !== 0) return null;
  const upstream = status.stdout.match(/# branch\.upstream ([^\0]+)/)?.[1];
  const upstreamTip = upstream && await runtime.runGit(["rev-parse", "--verify", "--quiet", "--end-of-options", upstream], { cwd });
  const paths: string[] = [];
  const records = status.stdout.split("\0");
  // Fields before the path: changed 8, renamed 9 (its old path is the next record), conflicted 10, untracked 1.
  const fieldsBefore: Record<string, number> = { "1": 8, "2": 9, u: 10, "?": 1 };
  for (let index = 0; index < records.length; index++) {
    const fields = records[index]!.split(" ");
    const skip = fieldsBefore[fields[0]!];
    if (skip) paths.push(fields.slice(skip).join(" "));
    if (fields[0] === "2") index++;
  }
  const infos = await Promise.all(paths.slice(0, MAX_REPO_STATE_FILES).map((path) => runtime.getFileInfo(root, path)));
  return JSON.stringify([
    status.stdout, tips.stdout, upstreamTip && upstreamTip.stdout,
    infos.map(fileStamp),
  ]);
}

export async function runGitDiff(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string = "main",
  externalCwd?: string,
  options?: GitDiffOptions,
): Promise<DiffResult> {
  let patch = "";
  let label = "";
  const fileIdentities = options?.captureFileIdentities ? Object.create(null) as Record<string, string> : undefined;
  let cwd: string | undefined = externalCwd;
  let effectiveDiffType = diffType as string;

  if (diffType.startsWith("worktree:")) {
    const parsed = parseWorktreeDiffType(diffType);
    if (!parsed) {
      return {
        patch: "",
        label: "Worktree error",
        error: "Could not parse worktree diff type",
      };
    }
    cwd = parsed.path;
    effectiveDiffType = parsed.subType;
  }

  const wFlag = options?.hideWhitespace ? ["-w"] : [];
  // Looked at before the diff: a file saved while it renders then shows as out
  // of date. Looked at only after it, that save would pass for part of the diff.
  // Commits and the index are named by a few ids, so there the fingerprint itself is cheap.
  const readState = ["since-base", "uncommitted", "unstaged", "local-vs-remote"].includes(effectiveDiffType)
    ? () => readRepoState(runtime, defaultBranch, cwd)
    : () => getGitDiffFingerprint(runtime, diffType, defaultBranch, externalCwd);
  const before = options?.captureFileIdentities ? await readState() : null;

  try {
    // `commit:<sha>` — one historical commit vs its first parent (git-show
    // style). Handled before the switch: the sha makes it a family of types,
    // not a literal case label.
    const commitRef = parseCommitDiffType(effectiveDiffType);
    if (commitRef) {
      const { sha } = commitRef;
      const infoArgs = ["log", "-1", `--pretty=format:%h${COMMIT_FIELD_SEP}%s`, "--end-of-options", sha];
      const info = assertGitSuccess(await runtime.runGit(infoArgs, { cwd }), infoArgs);
      const sepIdx = info.stdout.indexOf(COMMIT_FIELD_SEP);
      const shortSha = sepIdx === -1 ? sha.slice(0, 7) : info.stdout.slice(0, sepIdx);
      const subject = sepIdx === -1 ? "" : info.stdout.slice(sepIdx + 1).split("\n")[0];
      // Root commit has no parent — diff against the empty tree instead.
      const hasParent =
        (await runtime.runGit(["rev-parse", "--verify", "--quiet", `${sha}^`], { cwd }))
          .exitCode === 0;
      const baseRef = hasParent ? `${sha}^` : await getEmptyTreeSha(runtime, cwd);
      const commitDiffArgs = [
        "diff",
        "--no-ext-diff",
        ...wFlag,
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--end-of-options",
        `${baseRef}..${sha}`,
      ];
      patch = await runBoundedTrackedDiff(runtime, commitDiffArgs, cwd, fileIdentities);
      label = subject ? `Commit ${shortSha} — ${subject}` : `Commit ${shortSha}`;
    } else if (effectiveDiffType.startsWith("commit:")) {
      return { patch: "", label: `Error: ${diffType}`, error: "Invalid commit ref" };
    } else if (effectiveDiffType.startsWith("commits:")) {
      const range = parseCommitRangeDiffType(effectiveDiffType);
      if (!range) return { patch: "", label: `Error: ${diffType}`, error: "Invalid commit range" };
      const resolved = await resolveGitCommitRange(runtime, range, cwd);
      const rangeDiffArgs = [
        "diff",
        "--no-ext-diff",
        ...wFlag,
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--end-of-options",
        `${resolved.baseRef}..${range.newest}`,
      ];
      patch = await runBoundedTrackedDiff(runtime, rangeDiffArgs, cwd, fileIdentities);
      label = resolved.label;
    } else switch (effectiveDiffType) {
      case "local-vs-remote": {
        const upstreamBranch = await getCurrentUpstreamBranch(runtime, cwd);
        if (!upstreamBranch) {
          throw new Error("The current branch does not have a remote tracking branch.");
        }
        patch = await getWorkingTreeDiffFromBase(runtime, upstreamBranch, cwd, options);
        label = `Local vs ${displayRef(upstreamBranch)}`;
        break;
      }

      case "since-base": {
        // The composite "GitHub view": merge-base(base, HEAD) vs the working
        // tree (note: no right-hand ref on the diff), plus untracked files.
        // Exactly what a PR would show if the user committed and pushed now.
        const [head, mergeBaseResult] = await Promise.all([
          runtime.runGit(["rev-parse", "--verify", "HEAD"], { cwd }),
          runtime.runGit(["merge-base", "--end-of-options", defaultBranch, "HEAD"], { cwd }),
        ]);
        let base: string;
        if (head.exitCode === 0) {
          // Fall back to HEAD when the requested branch cannot be resolved.
          base = mergeBaseResult.exitCode === 0 ? mergeBaseResult.stdout.trim() : "HEAD";
        } else {
          base = await getEmptyTreeSha(runtime, cwd);
        }
        patch = await getWorkingTreeDiffFromBase(runtime, base, cwd, options, "best-effort", fileIdentities);
        label = `All changes since ${displayRef(defaultBranch)}`;
        break;
      }

      case "uncommitted": {
        const hasHead =
          (await runtime.runGit(["rev-parse", "--verify", "HEAD"], { cwd }))
            .exitCode === 0;
        const base = hasHead ? "HEAD" : await getEmptyTreeSha(runtime, cwd);
        patch = await getWorkingTreeDiffFromBase(runtime, base, cwd, options, "best-effort", fileIdentities);
        label = "Uncommitted changes";
        break;
      }

      case "staged": {
        const stagedDiffArgs = [
          "diff",
          "--no-ext-diff",
          ...wFlag,
          "--staged",
          "--src-prefix=a/",
          "--dst-prefix=b/",
        ];
        patch = await runBoundedTrackedDiff(runtime, stagedDiffArgs, cwd, fileIdentities);
        label = "Staged changes";
        break;
      }

      case "unstaged": {
        const trackedDiffArgs = [
          "diff",
          "--no-ext-diff",
          ...wFlag,
          "--src-prefix=a/",
          "--dst-prefix=b/",
        ];
        patch = await getWorkingTreeDiff(runtime, trackedDiffArgs, cwd, options, "best-effort", fileIdentities);
        label = "Unstaged changes";
        break;
      }

      case "last-commit": {
        const hasParent = await runtime.runGit(
          ["rev-parse", "--verify", "HEAD~1"],
          { cwd },
        );
        const baseRef = hasParent.exitCode === 0 ? "HEAD~1" : await getEmptyTreeSha(runtime, cwd);
        const args = ["diff", "--no-ext-diff", ...wFlag, "--src-prefix=a/", "--dst-prefix=b/", `${baseRef}..HEAD`];
        patch = await runBoundedTrackedDiff(runtime, args, cwd, fileIdentities);
        label = "Last commit";
        break;
      }

      case "branch": {
        // `--end-of-options` hardens against a caller-supplied `defaultBranch`
        // that starts with `-` being parsed as a git flag (e.g. `--output=...`
        // would redirect diff output to an attacker-chosen path). Same pattern
        // applied wherever user-controlled refs flow into a git argv.
        const branchDiffArgs = [
          "diff",
          "--no-ext-diff",
          ...wFlag,
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "--end-of-options",
          `${defaultBranch}..HEAD`,
        ];
        patch = await runBoundedTrackedDiff(runtime, branchDiffArgs, cwd, fileIdentities);
        label = `Changes vs ${displayRef(defaultBranch)}`;
        break;
      }

      case "merge-base": {
        const mergeBaseLookupArgs = ["merge-base", "--end-of-options", defaultBranch, "HEAD"];
        const mergeBaseResult = assertGitSuccess(
          await runtime.runGit(mergeBaseLookupArgs, { cwd }),
          mergeBaseLookupArgs,
        );
        const mergeBase = mergeBaseResult.stdout.trim();
        const mergeBaseDiffArgs = [
          "diff",
          "--no-ext-diff",
          ...wFlag,
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "--end-of-options",
          `${mergeBase}..HEAD`,
        ];
        patch = await runBoundedTrackedDiff(runtime, mergeBaseDiffArgs, cwd, fileIdentities);
        label = `PR diff vs ${displayRef(defaultBranch)}`;
        break;
      }

      case "all": {
        // Diff from the empty tree to HEAD — shows every tracked file as an addition.
        const emptyTree = await getEmptyTreeSha(runtime, cwd);
        const allDiffArgs = [
          "diff",
          "--no-ext-diff",
          ...wFlag,
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "--end-of-options",
          `${emptyTree}..HEAD`,
        ];
        patch = await runBoundedTrackedDiff(runtime, allDiffArgs, cwd, fileIdentities);
        label = "Every file";
        break;
      }

      default:
        return { patch: "", label: "Unknown diff type" };
    }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    // Git dumps its entire --help output on some failures; keep only the
    // first meaningful line so the UI doesn't vomit a wall of text.
    const firstLine = raw.split("\n").find((l) => l.trim().length > 0) ?? raw;
    const message = firstLine.length > 200 ? firstLine.slice(0, 200) + "…" : firstLine;
    return {
      patch: "",
      label: cwd ? "Worktree error" : `Error: ${diffType}`,
      error: message,
    };
  }

  if (cwd) {
    const branch = await getCurrentBranch(runtime, cwd);
    label =
      branch && branch !== "HEAD"
        ? `${branch}: ${label}`
        : `${cwd.split("/").pop()}: ${label}`;
  }

  const fingerprint: DiffFingerprint | undefined = before === null ? undefined : async () => {
    const baseline = await getGitDiffFingerprint(runtime, diffType, defaultBranch, externalCwd, options);
    return await readState() === before ? baseline : "changed-while-loading";
  };

  return { patch, label, ...(fingerprint && { fingerprint }), ...(fileIdentities ? {
    fileIdentities: Object.fromEntries(Object.entries(fileIdentities).sort(([a], [b]) => a.localeCompare(b))),
  } : {}) };
}

export async function runGitDiffWithContext(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  gitContext: GitContext,
  options?: GitDiffOptions,
): Promise<DiffResult> {
  return runGitDiff(runtime, diffType, gitContext.defaultBranch, gitContext.cwd, options);
}

// --- Diff staleness fingerprint ---------------------------------------------
//
// A fingerprint is a small string capturing "what the repo looked like when
// this diff was computed". The server stores it beside the cached patch and
// recomputes it on demand; a mismatch means the diff on screen is stale (the
// agent/user changed files mid-review). `null` means "cannot fingerprint this
// mode" — callers must treat that as always-fresh (no staleness banner), never
// as stale.
//
// Per mode:
//  - Commit-anchored modes (last-commit, all, branch, merge-base) change only
//    when refs move → pure `rev-parse` fingerprints, ~10ms.
//  - Working-tree modes (uncommitted, staged, unstaged) must reflect CONTENT,
//    not just `git status` paths — a file that is already modified and gets
//    modified again produces identical porcelain output. So these name both
//    blobs of every changed file (Git's raw entries, with worktree files
//    hashed), which is all the patch is a function of, without rendering it.
//    Where Git's own reading decides (-w, submodules, conflicts), they hash
//    the rendered diff. Plus untracked file contents (capped).

/** djb2-xor hash — cheap change-detection fingerprint, not cryptographic. */
export function hashFingerprintPart(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash * 33) ^ value.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

const MAX_UNTRACKED_FINGERPRINT_FILES = 20;

/**
 * Circuit-breaker for the fingerprint's untracked enumeration. The freshness
 * poll runs `git status --porcelain -uall` every few seconds; on a repo with
 * a huge un-ignored tree (a forgotten `node_modules/`) that's megabytes of
 * output and sustained CPU for the whole session. Once a cwd's -uall output
 * exceeds the cap, it degrades PERMANENTLY (per process) to collapsed
 * `-unormal` — edits INSIDE untracked directories stop flipping the
 * fingerprint on that repo, which is the right trade on a repo that
 * pathological. The switch itself makes one probe hash differently, so the
 * staleness banner may fire once spuriously right after degrading.
 */
const UNTRACKED_STATUS_OUTPUT_CAP = 2 * 1024 * 1024;
const collapsedUntrackedCwds = new Set<string>();

type ReadOnlyGitRunner = (
  args: string[],
  options?: GitCommandOptions,
) => Promise<GitCommandResult>;

/**
 * The tracked change as blob ids. Null when ids alone cannot say what the diff
 * shows: a submodule's dirty state, a conflicted path, or a file that could
 * not be hashed.
 */
async function trackedBlobsFingerprint(
  runReadOnlyGit: ReadOnlyGitRunner,
  runtime: ReviewGitRuntime,
  args: string[],
  cwd?: string,
): Promise<string[] | null> {
  const [raw, root] = await Promise.all([
    runReadOnlyGit(["diff", "--no-textconv", "--raw", "-z", "--no-abbrev", "--no-ext-diff", ...args]),
    resolveRepoToplevel(runtime, cwd),
  ]);
  if (raw.exitCode !== 0) return null;
  const entries = parseRawDiffEntries(raw.stdout);
  if (entries.some((entry) => isGitlink(entry) || entry.status.startsWith("U"))) return null;

  const onDisk = entries.filter(isUnhashedWorktreeEntry).map((entry) => entry.newPath!);
  const infos = new Map(await Promise.all(
    onDisk.map(async (path) => [path, await getWorkingTreeFileInfo(runtime, root, path)] as const),
  ));
  const hashes = await hashWorktreeFiles(runtime, root, onDisk);
  const blobs: string[] = [];
  for (const entry of entries) {
    let newId: string | undefined = entry.newObjectId;
    if (isUnhashedWorktreeEntry(entry)) {
      const info = infos.get(entry.newPath!);
      // Path, byte size and mtime avoid re-reading a large file every few
      // seconds. Same-size edits within a filesystem timestamp tick can collide.
      newId = info && info.size > MAX_REVIEW_FILE_CONTENT_BYTES
        ? `large:${info.size}:${info.mtimeMs}`
        : hashes.get(entry.newPath!);
      if (!newId) return null;
    }
    // Touched but unchanged: Git lists it raw and renders nothing for it.
    if (entry.status === "M" && newId === entry.oldObjectId && entry.oldMode === entry.newMode) continue;
    blobs.push(JSON.stringify([
      entry.status, entry.oldMode, entry.newMode, entry.oldObjectId, newId, entry.oldPath, entry.newPath,
    ]));
  }
  return [hashFingerprintPart(blobs.join("\n"))];
}

async function trackedDiffFingerprint(
  runReadOnlyGit: ReadOnlyGitRunner,
  runtime: ReviewGitRuntime,
  whitespaceArgs: string[],
  args: string[],
  cwd?: string,
): Promise<string[] | null> {
  try {
    const blobs = whitespaceArgs.length === 0
      ? await trackedBlobsFingerprint(runReadOnlyGit, runtime, args, cwd)
      : null;
    if (blobs) return blobs;
    const diff = await buildBoundedTrackedDiff(
      {
        runGit: (diffArgs, options) => runReadOnlyGit(diffArgs, options),
        readTextFile: async () => null,
        getFileInfo: runtime.getFileInfo,
        readLink: runtime.readLink,
      },
      ["diff", "--no-ext-diff", ...whitespaceArgs, ...args],
      undefined,
      true,
    );
    return [hashFingerprintPart(diff.patch), ...diff.fingerprintMetadata];
  } catch {
    return null;
  }
}

async function untrackedFingerprint(
  runtime: ReviewGitRuntime,
  runReadOnlyGit: ReadOnlyGitRunner,
  cwd?: string,
): Promise<string[] | null> {
  // -uall: without it, an untracked directory collapses to a single `?? dir/`
  // line, so edits to files inside it never change the fingerprint and the
  // "Diff out of date" banner never fires — even though the patch enumerates
  // individual files. Permanently collapse a pathological repo after its
  // output crosses the circuit-breaker cap.
  const cwdKey = cwd ?? "";
  const collapsed = collapsedUntrackedCwds.has(cwdKey);
  const status = await runReadOnlyGit([
    "status",
    "--porcelain",
    collapsed ? "-unormal" : "-uall",
  ]);
  if (status.exitCode !== 0) return null;
  if (!collapsed && status.stdout.length > UNTRACKED_STATUS_OUTPUT_CAP) {
    collapsedUntrackedCwds.add(cwdKey);
  }
  const parts = [hashFingerprintPart(status.stdout)];
  const allUntracked = status.stdout
    .split("\n")
    .filter((line) => line.startsWith("?? "))
    .map((line) => unquoteGitPath(line.slice(3)));
  const untracked = allUntracked.slice(0, MAX_UNTRACKED_FINGERPRINT_FILES);
  if (untracked.length > 0) {
    const baseDir = await resolveRepoToplevel(runtime, cwd);
    for (const path of untracked) {
      try {
        const fileInfo = await runtime.getFileInfo(baseDir, path);
        if (!fileInfo) {
          parts.push("unreadable");
          continue;
        }
        if (fileInfo.isSymbolicLink) {
          // Hash the link payload Git records without following it into a
          // potentially huge target file.
          const link = await runtime.readLink(fileInfo.path);
          parts.push(link != null ? hashFingerprintPart(`symlink:${link}`) : "unreadable");
          continue;
        }
        if (!fileInfo.isFile) {
          parts.push(`non-file:${fileInfo.size}:${fileInfo.mtimeMs}`);
          continue;
        }
        if (fileInfo.size > MAX_UNTRACKED_FINGERPRINT_CONTENT_BYTES) {
          // A metadata fingerprint avoids decoding a multi-GB binary into a JS
          // string every five seconds. Size/mtime changes still invalidate the
          // review, while small files retain content-accurate detection.
          parts.push(`large:${fileInfo.size}:${fileInfo.mtimeMs}`);
          continue;
        }
        const content = await runtime.readTextFile(fileInfo.path);
        parts.push(content != null ? `${hashFingerprintPart(content)}${fileInfo.isExecutable ? "x" : ""}` : "unreadable");
      } catch {
        parts.push("unreadable");
      }
    }
    const rest = allUntracked.slice(MAX_UNTRACKED_FINGERPRINT_FILES, MAX_REPO_STATE_FILES);
    const infos = await Promise.all(rest.map((path) => runtime.getFileInfo(baseDir, path)));
    parts.push(hashFingerprintPart(JSON.stringify(infos.map(fileStamp))));
  }
  return parts;
}

export async function getGitDiffFingerprint(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string = "main",
  externalCwd?: string,
  options?: GitDiffOptions,
): Promise<string | null> {
  let cwd: string | undefined = externalCwd;
  let effectiveDiffType = diffType as string;
  if (diffType.startsWith("worktree:")) {
    const parsed = parseWorktreeDiffType(diffType);
    if (!parsed) return null;
    cwd = parsed.path;
    effectiveDiffType = parsed.subType;
  }

  const wFlag = options?.hideWhitespace ? ["-w"] : [];

  try {
    // --no-optional-locks: fingerprint probes run in the background (polled
    // every few seconds) and must NEVER take git's index lock — `status`/`diff`
    // opportunistically refresh the index by default, which races concurrent
    // `git add`/commit operations (the agent working while the user reviews).
    const runReadOnlyGit = (args: string[], options?: GitCommandOptions) =>
      runtime.runGit(["--no-optional-locks", ...args], { ...options, cwd });

    // commit:<sha> — the diff is anchored to an immutable object, so the
    // fingerprint is the sha plus whether it still resolves. Deliberately NOT
    // headSha-coupled: new commits landing mid-review don't change this diff,
    // so they must not raise the staleness banner. If the commit vanishes from
    // the repo (rebase + gc), present→gone flips the fingerprint and the
    // banner fires — refreshing then surfaces the git error honestly.
    if (effectiveDiffType.startsWith("commit:")) {
      const commitRef = parseCommitDiffType(effectiveDiffType);
      if (!commitRef) return null;
      const resolves =
        (await runReadOnlyGit(["rev-parse", "--verify", "--quiet", `${commitRef.sha}^{commit}`]))
          .exitCode === 0;
      return `git:commit:${commitRef.sha}:${resolves ? "present" : "gone"}`;
    }
    // commits:<oldest>..<newest> — the same rule over both immutable ends.
    if (effectiveDiffType.startsWith("commits:")) {
      const range = parseCommitRangeDiffType(effectiveDiffType);
      if (!range) return null;
      const resolves = async (sha: string) =>
        (await runReadOnlyGit(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])).exitCode === 0;
      const [oldest, newest] = await Promise.all([resolves(range.oldest), resolves(range.newest)]);
      return `git:commits:${range.oldest}..${range.newest}:${oldest && newest ? "present" : "gone"}`;
    }

    const headTip = runReadOnlyGit(["rev-parse", "HEAD"])
      .then((head) => (head.exitCode === 0 ? head.stdout.trim() : "no-head"));

    const trackedParts = (args: string[]): Promise<string[] | null> =>
      trackedDiffFingerprint(runReadOnlyGit, runtime, wFlag, args, cwd);

    // Untracked files: porcelain `??` lines capture existence; hash their
    // contents too so editing a freshly-created (untracked) file is detected.
    // Capped — a pathological number of untracked files degrades to
    // existence-only detection rather than unbounded reads.
    const untrackedParts = (): Promise<string[] | null> =>
      untrackedFingerprint(runtime, runReadOnlyGit, cwd);

    // The reads of one probe are independent, so they run side by side; any
    // part that cannot be read makes the whole fingerprint unknown.
    const joinParts = async (...reads: Promise<string[] | null>[]): Promise<string | null> => {
      const [headSha, ...parts] = await Promise.all([headTip, ...reads]);
      return parts.includes(null) ? null : ["git", effectiveDiffType, headSha, ...parts.flat()].join(":");
    };

    switch (effectiveDiffType) {
      case "local-vs-remote": {
        const upstreamBranch = await getCurrentUpstreamBranch(runtime, cwd);
        if (!upstreamBranch) return null;
        const upstreamTip = runReadOnlyGit(["rev-parse", "--end-of-options", upstreamBranch])
          .then((tip) => [upstreamBranch, tip.exitCode === 0 ? tip.stdout.trim() : "no-upstream"]);
        return joinParts(upstreamTip, trackedParts(["--end-of-options", upstreamBranch]), untrackedParts());
      }
      case "since-base": {
        // Content hash of the mb→worktree diff catches edits; headSha (always
        // in the fingerprint) catches commits that only re-partition the
        // sections; the status hash in the untracked parts catches
        // stage/unstage flips.
        const sinceBase = async (): Promise<string[] | null> => {
          const [headSha, mb] = await Promise.all([
            headTip,
            runReadOnlyGit(["merge-base", "--end-of-options", defaultBranch, "HEAD"]),
          ]);
          if (headSha === "no-head") return trackedParts([await getEmptyTreeSha(runtime, cwd)]);
          // Degrade to HEAD when merge-base fails (base ref unresolvable, or the
          // base and HEAD have unrelated histories). runGitDiff/getSinceBaseSections/
          // getFileContentsForDiff all fall back to HEAD; the fingerprint must too,
          // or `null` here would report "always fresh" and the staleness banner
          // would never fire for the whole session on such repos.
          const mergeBase = mb.exitCode === 0 ? mb.stdout.trim() : "HEAD";
          const tracked = await trackedParts(["--end-of-options", mergeBase]);
          return tracked && [mergeBase, ...tracked];
        };
        return joinParts(sinceBase(), untrackedParts());
      }
      case "uncommitted": {
        const sinceHead = async () =>
          trackedParts([await headTip === "no-head" ? await getEmptyTreeSha(runtime, cwd) : "HEAD"]);
        return joinParts(sinceHead(), untrackedParts());
      }
      case "staged":
        return joinParts(trackedParts(["--staged"]));
      case "unstaged":
        return joinParts(trackedParts([]), untrackedParts());
      case "branch":
      case "merge-base": {
        return joinParts(runReadOnlyGit(["rev-parse", "--end-of-options", defaultBranch])
          .then((tip) => [tip.exitCode === 0 ? tip.stdout.trim() : "no-base"]));
      }
      case "last-commit":
      case "all":
        // HEAD alone identifies these.
        return joinParts();
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Which object each side of a changed file is, per git diff type. The single
 * ref table behind both the text reader (`getFileContentsForDiff`, hunk
 * expansion) and the byte reader (`readDiffSideBytes`, image previews), so the
 * two can never read different revisions. `null` for a side the diff type has
 * no old/new content for; `null` overall for an unknown diff type.
 */
export async function resolveDiffSideSources(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath?: string,
  cwd?: string,
): Promise<DiffSideSources | null> {
  const oldFilePath = oldPath || filePath;

  let effectiveDiffType = diffType as string;
  if (diffType.startsWith("worktree:")) {
    const parsed = parseWorktreeDiffType(diffType);
    if (!parsed) return null;
    cwd = parsed.path;
    effectiveDiffType = parsed.subType;
  }

  const object = (rev: string, path: string): DiffSideSource => ({ kind: "object", rev, path });
  const worktree = (path: string): DiffSideSource => ({ kind: "worktree", path });

  // commit:<sha> — old side is the first parent (null on a root commit, which
  // correctly renders every file as an addition), new side the commit itself.
  const commitRef = parseCommitDiffType(effectiveDiffType);
  if (commitRef) {
    return { cwd, old: object(`${commitRef.sha}^`, oldFilePath), new: object(commitRef.sha, filePath) };
  }
  // commits:<oldest>..<newest> — old side the oldest commit's first parent
  // (null on a root commit, as above), new side the newest commit.
  const range = parseCommitRangeDiffType(effectiveDiffType);
  if (range) {
    return { cwd, old: object(`${range.oldest}^`, oldFilePath), new: object(range.newest, filePath) };
  }

  switch (effectiveDiffType) {
    case "local-vs-remote": {
      const upstreamBranch = await getCurrentUpstreamBranch(runtime, cwd);
      return {
        cwd,
        old: upstreamBranch ? object(upstreamBranch, oldFilePath) : null,
        new: worktree(filePath),
      };
    }
    case "since-base": {
      const mbResult = await runtime.runGit(["merge-base", "--end-of-options", defaultBranch, "HEAD"], { cwd });
      // Degrade to HEAD (matching runGitDiff), not defaultBranch — when the base
      // doesn't resolve, the patch is computed against HEAD, so the expanded
      // old-side content must come from HEAD too or it won't match what the
      // reviewer is reading.
      const mb = mbResult.exitCode === 0 ? mbResult.stdout.trim() : "HEAD";
      return { cwd, old: object(mb, oldFilePath), new: worktree(filePath) };
    }
    case "uncommitted":
      return { cwd, old: object("HEAD", oldFilePath), new: worktree(filePath) };
    case "staged":
      return { cwd, old: object("HEAD", oldFilePath), new: object(":0", filePath) };
    case "unstaged":
      return { cwd, old: object(":0", oldFilePath), new: worktree(filePath) };
    case "last-commit":
      return { cwd, old: object("HEAD~1", oldFilePath), new: object("HEAD", filePath) };
    case "branch":
      return { cwd, old: object(defaultBranch, oldFilePath), new: object("HEAD", filePath) };
    case "merge-base": {
      const mbResult = await runtime.runGit(["merge-base", "--end-of-options", defaultBranch, "HEAD"], { cwd });
      const mb = mbResult.exitCode === 0 ? mbResult.stdout.trim() : defaultBranch;
      return { cwd, old: object(mb, oldFilePath), new: object("HEAD", filePath) };
    }
    case "all":
      return { cwd, old: null, new: object("HEAD", filePath) };
    default:
      return null;
  }
}

// --- The repository at the review's new side (All files, #explorer) ---------
//
// "All files" in the review tree lists the whole repository at the revision
// the diff's new side reads: the working tree for uncommitted, unstaged,
// since-base and local-vs-remote reviews, the index for staged, and a commit
// otherwise. One table decides it (`resolveDiffSideSources`), so the tree
// always shows the files the diff's own new side would read.

/** Where the review's new side lives, for listing and reading any path. */
export type RepoSideSource =
  | { kind: "worktree"; cwd?: string }
  | { kind: "index"; cwd?: string }
  | { kind: "commit"; rev: string; cwd?: string };

/** One revision of the repository as the tree names it. */
export interface RepoRevisionInfo {
  kind: "worktree" | "index" | "commit";
  /** "working tree", "index", or a short commit id. */
  label: string;
}

/** Every file of one revision, sorted, plus whether it can change while the review is open. */
export interface RepoFileListing {
  paths: string[];
  revision: RepoRevisionInfo;
  /** The working tree: files come and go while the review is open. */
  live: boolean;
  /** Repository root the paths are relative to (live watching); absent for remote listings. */
  root?: string;
  /**
   * Where listed paths are files on disk (the working tree): a path under
   * `prefix` is `root` joined with the rest. Absent: a single working-tree
   * listing reads from `root` when `live`. A multi-repo workspace names each
   * child that lists its working tree, so a child at a commit never reads disk.
   */
  diskRoots?: Array<{ prefix: string; root: string }>;
  /** The listing is known to be incomplete (a platform API truncated it). */
  truncated?: boolean;
}

const REPO_LIST_TIMEOUT_MS = 5 * 60_000;

function splitNulList(output: string): string[] {
  if (!output) return [];
  const parts = output.split("\0");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** Map a git diff type onto where its new side lives (null: no new side to list). */
export async function resolveGitNewSide(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string,
  cwd?: string,
): Promise<RepoSideSource | null> {
  // The path is irrelevant to which revision a side reads.
  const sources = await resolveDiffSideSources(runtime, diffType, defaultBranch, "", undefined, cwd);
  const side = sources?.new;
  if (!side) return null;
  if (side.kind === "worktree") return { kind: "worktree", cwd: sources.cwd };
  if (side.rev === ":0") return { kind: "index", cwd: sources.cwd };
  return { kind: "commit", rev: side.rev, cwd: sources.cwd };
}

/**
 * List every file of one side, sorted. The working tree follows `.gitignore`
 * (`ls-files --cached --others --exclude-standard`, minus files deleted on
 * disk), so build output and dependencies never appear unless committed.
 */
export async function listGitSideFiles(
  runtime: ReviewGitRuntime,
  side: RepoSideSource,
): Promise<RepoFileListing | null> {
  const root = await resolveRepoToplevel(runtime, side.cwd);
  const opts = { cwd: root, timeoutMs: REPO_LIST_TIMEOUT_MS };
  let paths: string[];
  let revision: RepoRevisionInfo;
  if (side.kind === "worktree") {
    const [listed, deleted] = await Promise.all([
      runtime.runGit(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], opts),
      runtime.runGit(["ls-files", "-z", "--deleted"], opts),
    ]);
    if (listed.exitCode !== 0 || deleted.exitCode !== 0) return null;
    const removed = new Set(splitNulList(deleted.stdout));
    // Unmerged entries are listed once per stage; the Set dedupes them.
    paths = [...new Set(splitNulList(listed.stdout))].filter((path) => !removed.has(path));
    revision = { kind: "worktree", label: "working tree" };
  } else if (side.kind === "index") {
    const listed = await runtime.runGit(["ls-files", "-z", "--cached"], opts);
    if (listed.exitCode !== 0) return null;
    paths = [...new Set(splitNulList(listed.stdout))];
    revision = { kind: "index", label: "index" };
  } else {
    const [listed, short] = await Promise.all([
      runtime.runGit(["ls-tree", "-r", "-z", "--name-only", "--full-tree", "--end-of-options", side.rev], opts),
      runtime.runGit(["rev-parse", "--short", "--end-of-options", `${side.rev}^{commit}`], opts),
    ]);
    if (listed.exitCode !== 0) return null;
    paths = splitNulList(listed.stdout);
    revision = { kind: "commit", label: short.exitCode === 0 ? short.stdout.trim() : side.rev };
  }
  paths.sort(compareRepoPaths);
  return { paths, revision, live: side.kind === "worktree", root };
}

/** The one sort order every listing uses (code-unit order, so prefix ranges are contiguous). */
export function compareRepoPaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** List the repository at a git review's new side. */
export async function listGitFilesForDiff(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string,
  cwd?: string,
): Promise<RepoFileListing | null> {
  const side = await resolveGitNewSide(runtime, diffType, defaultBranch, cwd);
  return side ? listGitSideFiles(runtime, side) : null;
}

/** Read one side as text for hunk expansion (the 5 MB text cap applies). */
export async function readDiffSideText(
  runtime: ReviewGitRuntime,
  source: DiffSideSource | null,
  cwd?: string,
): Promise<string | null> {
  if (!source) return null;
  if (source.kind === "object") {
    const object = `${source.rev}:${source.path}`;
    const sizeResult = await runtime.runGit(
      ["cat-file", "-s", "--", object],
      { cwd },
    );
    if (sizeResult.exitCode !== 0) return null;
    const size = Number(sizeResult.stdout.trim());
    if (!Number.isFinite(size) || size > MAX_REVIEW_FILE_CONTENT_BYTES) return null;
    // `--end-of-options` hardens against user-supplied refs starting with `-`.
    const result = await runtime.runGit(["show", "--end-of-options", object], { cwd });
    return result.exitCode === 0 ? result.stdout : null;
  }

  // Patch paths are repo-root-relative; resolve against the toplevel, not
  // cwd — from a subdirectory launch, cwd-resolution double-prefixes the
  // path and hunk expansion silently returns null. (The `git show ref:path`
  // sibling is immune: ref paths are root-relative regardless of cwd.)
  const baseDir = await resolveRepoToplevel(runtime, cwd);
  try {
    const fileInfo = await runtime.getFileInfo(baseDir, source.path);
    if (!fileInfo) return null;
    // Git stores the link destination as the blob contents. Reading the link
    // itself preserves expansion without following an arbitrarily large
    // target.
    if (fileInfo.isSymbolicLink) return await runtime.readLink(fileInfo.path);
    if (!fileInfo.isFile || fileInfo.size > MAX_REVIEW_FILE_CONTENT_BYTES) return null;
    return runtime.readTextFile(fileInfo.path);
  } catch {
    return null;
  }
}

export async function getFileContentsForDiff(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath?: string,
  cwd?: string,
): Promise<{ oldContent: string | null; newContent: string | null }> {
  const sources = await resolveDiffSideSources(runtime, diffType, defaultBranch, filePath, oldPath, cwd);
  if (!sources) return { oldContent: null, newContent: null };
  const [oldContent, newContent] = await Promise.all([
    readDiffSideText(runtime, sources.old, sources.cwd),
    readDiffSideText(runtime, sources.new, sources.cwd),
  ]);
  return { oldContent, newContent };
}

function isPathInside(root: string, child: string): boolean {
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = normalize(root);
  const c = normalize(child);
  return c === r || c.startsWith(`${r}/`);
}

/**
 * One blob's bytes by any spec git takes (`<rev>:<path>`, or a blob id, whole
 * or abbreviated), capped at `maxBytes`: the size is read first, and the blob
 * stream stops at the cap. The spec goes on stdin, never argv.
 */
export async function readGitObjectBytes(
  runtime: ReviewGitRuntime,
  spec: string,
  maxBytes: number,
  cwd?: string,
): Promise<FileBytesRead> {
  if (!runtime.runGitBytes) return { kind: "unavailable" };
  if (/[\r\n]/.test(spec)) return { kind: "missing" };
  const check = await runtime.runGit(
    ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
    { cwd, stdin: `${spec}\n` },
  );
  if (check.exitCode !== 0) return { kind: "missing" };
  const match = check.stdout.trim().match(/^([0-9a-f]{40,64}) (\S+) (\d+)$/);
  if (!match || match[2] !== "blob") return { kind: "missing" };
  const size = Number(match[3]);
  if (size > maxBytes) return { kind: "too-large", size };
  const blob = await runtime.runGitBytes(["cat-file", "blob", match[1]], {
    cwd,
    maxOutputBytes: maxBytes,
  });
  if (blob.truncated) return { kind: "too-large", size };
  if (blob.exitCode !== 0) return { kind: "missing" };
  return { kind: "ok", bytes: blob.stdout, etag: `"${match[1]}"` };
}

/**
 * Read one side as raw bytes for the image preview, capped at `maxBytes`.
 *
 * Objects: `cat-file --batch-check` names the blob id, type and size in one
 * call (the size gate runs before any byte is read), then `cat-file blob <id>`
 * streams it undecoded. The spec is built by the caller from session state and
 * is passed on stdin, never argv, so it can never be taken for an option.
 *
 * Worktree: the final component must be a regular file (never a symlink, which
 * git would store as its target text), and its canonical path must stay inside
 * the canonical repository toplevel, which blocks an intermediate directory
 * swapped for a symlink after the diff was taken.
 */
export async function readDiffSideBytes(
  runtime: ReviewGitRuntime,
  source: DiffSideSource,
  maxBytes: number,
  cwd?: string,
): Promise<FileBytesRead> {
  if (source.kind === "object") {
    return readGitObjectBytes(runtime, `${source.rev}:${source.path}`, maxBytes, cwd);
  }

  if (!runtime.readFileBytes || !runtime.realPath) return { kind: "unavailable" };
  const root = await resolveRepoToplevel(runtime, cwd);
  if (!root) return { kind: "unavailable" };
  const info = await runtime.getFileInfo(root, source.path);
  if (!info || info.isSymbolicLink || !info.isFile) return { kind: "missing" };
  if (info.size > maxBytes) return { kind: "too-large", size: info.size };
  const [realRoot, realFile] = await Promise.all([
    runtime.realPath(root),
    runtime.realPath(info.path),
  ]);
  if (!realRoot || !realFile || !isPathInside(realRoot, realFile)) return { kind: "missing" };
  const bytes = await runtime.readFileBytes(realFile, maxBytes);
  if (!bytes) return { kind: "missing" };
  if (bytes.byteLength > maxBytes) return { kind: "too-large", size: bytes.byteLength };
  return { kind: "ok", bytes, etag: `W/"${info.size}-${Math.trunc(info.mtimeMs)}"` };
}

interface RepoLook {
  readers: number;
  answers: Map<string, Promise<GitCommandResult>>;
}
const repoLooks = new WeakMap<ReviewGitRuntime, RepoLook>();
const isRepoQuestion = (args: string[]): boolean => args[0] === "merge-base" || args[0] === "rev-parse";

/**
 * Side reads that overlap (the pictures of one diff) share one look at the
 * repository: its root and merge base are asked once, not once per side.
 * Nothing outlives the last of them, so a later read sees a new commit.
 */
async function withRepoLook<T>(
  runtime: ReviewGitRuntime,
  read: (runtime: ReviewGitRuntime) => Promise<T>,
): Promise<T> {
  const look = repoLooks.get(runtime) ?? { readers: 0, answers: new Map() };
  repoLooks.set(runtime, look);
  look.readers++;
  try {
    return await read({
      ...runtime,
      runGit: (args, options) => {
        if (!isRepoQuestion(args)) return runtime.runGit(args, options);
        const question = JSON.stringify([options?.cwd, args]);
        const answer = look.answers.get(question) ?? runtime.runGit(args, options);
        look.answers.set(question, answer);
        return answer;
      },
    });
  } finally {
    look.readers--;
    if (look.readers === 0) repoLooks.delete(runtime);
  }
}

/** Resolve and read one side of a git diff as bytes (see `readDiffSideBytes`). */
export async function getFileBytesForDiff(
  runtime: ReviewGitRuntime,
  diffType: DiffType,
  defaultBranch: string,
  filePath: string,
  oldPath: string | undefined,
  side: DiffSide,
  maxBytes: number,
  cwd?: string,
): Promise<FileBytesRead> {
  return withRepoLook(runtime, async (look) => {
    const sources = await resolveDiffSideSources(look, diffType, defaultBranch, filePath, oldPath, cwd);
    if (!sources) return { kind: "unavailable" };
    const source = side === "old" ? sources.old : sources.new;
    if (!source) return { kind: "missing" };
    return readDiffSideBytes(look, source, maxBytes, sources.cwd);
  });
}

// --- Since-base sections -----------------------------------------------------
//
// The "since-base" composite diff is one patch (merge-base → working tree +
// untracked); the UI's three-stack panel groups its files by lifecycle state.
// This sidecar carries that grouping. Per-file A/M/D/R status is NOT here —
// the client already derives it from the patch itself.

export interface SinceBaseSectionEntry {
  group: "committed" | "changes" | "untracked";
  /** True when the file has staged (index) changes — porcelain column X.
   *  SNAPSHOT value from when the sidecar was computed. For DISPLAY, always
   *  render from the client's effective stagedFiles set (useGitAdd folds
   *  this in with session overrides) — never OR this flag back in, or files
   *  unstaged mid-session keep a stale staged indicator. */
  staged: boolean;
  /** The index and the working tree both have changes to this path. */
  partiallyStaged?: boolean;
}

export interface SinceBaseSections {
  /** The base ref the merge-base was computed against, e.g. `origin/main`. */
  base: string;
  /** Resolved merge-base SHA ("" when the repo has no HEAD yet). */
  mergeBase: string;
  /** Repo-root-relative path → section entry. Paths match the patch's. */
  files: Record<string, SinceBaseSectionEntry>;
}

/**
 * Split a porcelain rename/copy path token (`<from> -> <to>`) into its two
 * sides. Git double-quotes a side when it contains a double quote, backslash,
 * control char, or (with core.quotePath on) non-ASCII — in those cases the
 * real separator is the ` -> ` OUTSIDE the quoted span, so a leading quote is
 * skipped before searching. Plain spaces are NOT quoted by porcelain v1,
 * which means a filename literally containing ` -> ` (and nothing else
 * unusual) is emitted unquoted and ambiguous — only `--porcelain -z` fully
 * disambiguates. Accepted edge: such a name splits at its first separator
 * and both sides misgroup to "committed" in the sidebar; nothing else breaks.
 * Returns [from, to] for a rename/copy, or [token] otherwise.
 */
export function splitPorcelainRename(rest: string): string[] {
  let searchFrom = 0;
  if (rest.startsWith('"')) {
    // Skip past the closing quote of the (quoted) from-path, honoring \" escapes.
    let i = 1;
    for (; i < rest.length; i++) {
      if (rest[i] === "\\") { i++; continue; }
      if (rest[i] === '"') { i++; break; }
    }
    searchFrom = i;
  }
  const sep = rest.indexOf(" -> ", searchFrom);
  return sep !== -1 ? [rest.slice(0, sep), rest.slice(sep + 4)] : [rest];
}

/** Paths committed since the merge base (no HEAD yet: none), or null when Git cannot say. */
async function listCommittedSinceBase(
  runtime: ReviewGitRuntime,
  defaultBranch: string,
  cwd?: string,
): Promise<{ mergeBase: string; paths: string[] } | null> {
  const [head, mergeBaseResult] = await Promise.all([
    runtime.runGit(["--no-optional-locks", "rev-parse", "--verify", "HEAD"], { cwd }),
    runtime.runGit(["--no-optional-locks", "merge-base", "--end-of-options", defaultBranch, "HEAD"], { cwd }),
  ]);
  if (head.exitCode !== 0) return { mergeBase: "", paths: [] };
  // Degrade to HEAD when the base can't be resolved (matches runGitDiff):
  // the "committed since base" set becomes empty rather than nulling the
  // whole sidecar, so the panel still renders Changes/Untracked.
  const mergeBase = mergeBaseResult.exitCode === 0 ? mergeBaseResult.stdout.trim() : "HEAD";
  const committed = await runtime.runGit(
    ["--no-optional-locks", "diff", "--no-ext-diff", "--name-only", "--end-of-options", `${mergeBase}..HEAD`],
    { cwd },
  );
  if (committed.exitCode !== 0) return null;
  return { mergeBase, paths: committed.stdout.split("\n").map(unquoteGitPath).filter(Boolean) };
}

/**
 * Partition the since-base file set by `git status` state:
 *  - `??`                → untracked
 *  - any other dirty XY  → changes (staged = column X is set)
 *  - in mb..HEAD, clean  → committed
 *
 * Best-effort: returns null when the repo can't answer (callers omit the
 * sidecar rather than failing the diff).
 */
export async function getSinceBaseSections(
  runtime: ReviewGitRuntime,
  defaultBranch: string,
  cwd?: string,
): Promise<SinceBaseSections | null> {
  try {
    // --no-optional-locks: never take the index lock for a read-only sidecar
    // (the agent may be running git concurrently). -uall lists untracked
    // files individually so entries match the patch's per-file paths instead
    // of collapsing whole untracked directories.
    const [status, committed] = await Promise.all([
      runtime.runGit(["--no-optional-locks", "status", "--porcelain", "-uall"], { cwd }),
      listCommittedSinceBase(runtime, defaultBranch, cwd),
    ]);
    if (status.exitCode !== 0 || !committed) return null;

    const files: Record<string, SinceBaseSectionEntry> = {};
    for (const line of status.stdout.split("\n")) {
      if (line.length < 4) continue;
      const x = line[0];
      const y = line[1];
      const rest = line.slice(3);

      if (x === "?" && y === "?") {
        // Untracked. Don't clobber an existing tracked entry for the same
        // path: `git rm --cached f` emits BOTH `D  f` (staged delete) and
        // `?? f` (now-untracked file) — the tracked/staged signal wins.
        const path = unquoteGitPath(rest);
        if (path && !files[path]) files[path] = { group: "untracked", staged: false };
        continue;
      }

      // Tracked change (always wins over a prior untracked entry). Renames /
      // copies list `orig -> dest`; record BOTH sides as changes. If a rename
      // is followed by a working-tree edit that drops similarity below git's
      // threshold, the since-base patch emits SEPARATE delete(orig)+add(dest)
      // chunks — recording only dest would leave the deleted `orig` half with
      // no sidecar entry, defaulting it to Committed. Both-sides prevents that.
      const staged = x !== " " && x !== "?";
      // Both columns can also be filled for conflicts (UU, AA, DD, ...).
      // Only the destination of a staged rename can have a further edit.
      const partial = "MTARC".includes(x) && "MTD".includes(y);
      const tokens = splitPorcelainRename(rest);
      for (const token of tokens) {
        const path = unquoteGitPath(token);
        if (!path) continue;
        files[path] = { group: "changes", staged };
        if (partial && token === tokens.at(-1)) files[path].partiallyStaged = true;
      }
    }

    for (const path of committed.paths) {
      // Dirty state wins: a file with both committed and working-tree
      // changes lives in "changes" (its diff still shows the full story).
      if (!files[path]) files[path] = { group: "committed", staged: false };
    }

    return { base: defaultBranch, mergeBase: committed.mergeBase, files };
  } catch {
    return null;
  }
}

/**
 * Refuse repo-escaping paths: absolute paths and any path SEGMENT made only of
 * dots (either separator). That covers `..`, and also `...`, which is
 * Perforce's recursive wildcard (P4 file content runs `p4 print` on the path)
 * and which Windows trims to nothing. Dots inside a name (`a..b.png`) are an
 * ordinary file name.
 */
export function validateFilePath(filePath: string): void {
  if (
    filePath.startsWith("/") ||
    filePath.startsWith("\\") ||
    /^[A-Za-z]:/.test(filePath) ||
    filePath.split(/[\\/]/).some((segment) => /^\.+$/.test(segment))
  ) {
    throw new Error("Invalid file path");
  }
}

async function ensureGitSuccess(
  runtime: ReviewGitRuntime,
  args: string[],
  cwd?: string,
): Promise<void> {
  const result = await runtime.runGit(args, { cwd });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  }
}

export async function gitAddFile(
  runtime: ReviewGitRuntime,
  filePath: string,
  cwd?: string,
): Promise<void> {
  validateFilePath(filePath);
  // Patch paths are repo-root-relative; from a subdirectory launch the
  // pathspec must be applied at the toplevel or `git add` fails with
  // "did not match any files".
  await ensureGitSuccess(runtime, ["add", "--", `:(top,literal)${filePath}`], await resolveRepoToplevel(runtime, cwd));
}

export async function gitResetFile(
  runtime: ReviewGitRuntime,
  filePath: string,
  cwd?: string,
): Promise<void> {
  validateFilePath(filePath);
  // Toplevel for the same reason as gitAddFile.
  await ensureGitSuccess(runtime, ["reset", "HEAD", "--", `:(top,literal)${filePath}`], await resolveRepoToplevel(runtime, cwd));
}

export function parseP4DiffType(
  diffType: string,
): { changelist: string | "default" } | null {
  if (diffType === "p4-default") return { changelist: "default" };
  if (diffType.startsWith("p4-changelist:")) {
    return { changelist: diffType.slice("p4-changelist:".length) };
  }
  return null;
}

export function isP4DiffType(diffType: string): boolean {
  return parseP4DiffType(diffType) !== null;
}

/**
 * Extract per-file path + line-count stats from a raw unified diff patch.
 * Mirrors the client's packages/review-editor/utils/diffParser.ts chunk-split
 * and additions/deletions counting logic, but only needs path/additions/
 * deletions (no status/oldPath) — used server-side to give agent-job
 * providers (e.g. Guided Review) the authoritative changed-file set to plan
 * against, without duplicating the VCS-agnostic diff-splitting logic.
 */
export function listPatchFiles(
  patch: string,
): { path: string; additions: number; deletions: number }[] {
  return parseDiffToFiles(patch).map(({ path, additions, deletions }) => ({ path, additions, deletions }));
}

/** One changed file's chunk in a patch, as the server sees it. */
export interface PatchFileEntry {
  /** The display path the chunk is keyed by (new side, else old side). */
  path: string;
  /** Old-side path; absent for an added file. */
  oldPath?: string;
  /** New-side path; absent for a deleted file. */
  newPath?: string;
  status: "added" | "deleted" | "modified" | "renamed";
  hasHunks: boolean;
  isBinary: boolean;
  isOversizedStub: boolean;
  lfsPointers?: { old?: LfsPointer; new?: LfsPointer };
}

/**
 * Find the chunk for `filePath` in `patch` (matched by its display path, the
 * same key the client and `isBinaryPatchFile` use). Headers are read only
 * before the first hunk, so a path that merely appears inside hunk content can
 * never match. Null when no chunk names the path. A chunk starts only after a
 * `\n` (`splitPatchFiles`), so a changed line holding a lone CR, U+2028 or
 * U+2029 before `diff --git ` neither cuts its file short nor names a file.
 */
export function findPatchFileEntry(patch: string, filePath: string): PatchFileEntry | null {
  for (const chunk of splitPatchFiles(patch).files) {
    const entry = patchChunkEntry(chunk, filePath);
    if (entry) return entry;
  }
  return null;
}

/**
 * The entry of every chunk whose header names an image path, in patch order,
 * each the one `findPatchFileEntry` gives for its path. Only those chunks are
 * split past their header, so a large diff is read once.
 */
export function* imagePatchFileEntries(patch: string): Generator<PatchFileEntry> {
  const seen = new Set<string>();
  for (const chunk of splitPatchFiles(patch).files) {
    const { path, header, fileLines, metadata } = patchChunkPaths(patchHeaderLines(chunk));
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    if (![header, fileLines, metadata].some((pair) => isReviewImagePath(pair.newPath) || isReviewImagePath(pair.oldPath))) continue;
    const entry = patchChunkEntry(chunk, path);
    if (entry) yield entry;
  }
}

function patchChunkPaths(lines: string[]) {
  const header = parseDiffGitHeader(lines[0] ?? "");
  const fileLines = parseDiffFilePathLines(lines);
  const metadata = parseDiffMetadataPathLines(lines);
  const path =
    metadata.newPath ??
    fileLines.newPath ??
    header.newPath ??
    metadata.oldPath ??
    fileLines.oldPath ??
    header.oldPath;
  return { path, header, fileLines, metadata };
}

function patchChunkEntry(chunk: string, filePath: string): PatchFileEntry | null {
  const lines = chunk.split("\n");
  const { path, header, fileLines, metadata } = patchChunkPaths(lines);
  if (path !== filePath) return null;

  const hunkIndex = lines.findIndex((line) => line.startsWith("@@ "));
  const headerLines = hunkIndex === -1 ? lines : lines.slice(0, hunkIndex);
  const binaryLine = headerLines.find(
    (line) => isGitBinaryPatchHeader(line) || line.startsWith("Binary files "),
  );
  const added =
    headerLines.some((line) => line.startsWith("new file mode ") || line === "--- /dev/null") ||
    (binaryLine?.startsWith("Binary files /dev/null and ") ?? false);
  const deleted =
    headerLines.some((line) => line.startsWith("deleted file mode ") || line === "+++ /dev/null") ||
    (binaryLine?.endsWith(" and /dev/null differ") ?? false);
  const oldPath = added ? undefined : metadata.oldPath ?? fileLines.oldPath ?? header.oldPath;
  const newPath = deleted ? undefined : metadata.newPath ?? fileLines.newPath ?? header.newPath;
  const status = added
    ? "added"
    : deleted
      ? "deleted"
      : oldPath && newPath && oldPath !== newPath
        ? "renamed"
        : "modified";
  // Only an image chunk with a hunk can be an LFS image preview: skip the parse for the rest.
  const pointers = hunkIndex !== -1 && (isReviewImagePath(newPath) || isReviewImagePath(oldPath))
    ? parseLfsPointerDiff(chunk)
    : null;
  const lfsPointers = pointers && !!pointers.old === !!oldPath && !!pointers.new === !!newPath ? pointers : null;
  return {
    path,
    ...(oldPath ? { oldPath } : {}),
    ...(newPath ? { newPath } : {}),
    status,
    hasHunks: hunkIndex !== -1,
    isBinary: binaryLine !== undefined,
    isOversizedStub: headerLines.includes(OVERSIZED_REVIEW_STUB_MARKER),
    ...(lfsPointers ? { lfsPointers } : {}),
  };
}

/** Whether the named file's patch chunk contains a Git binary marker. */
export function isBinaryPatchFile(patch: string, filePath: string): boolean {
  return findPatchFileEntry(patch, filePath)?.isBinary ?? false;
}

/**
 * The `static-patch` diff type: the session's content is caller-supplied
 * unified-diff bytes (`plannotator review --patch-file`), not something a VCS
 * computed. Nothing in the session may read the working tree.
 */
export const STATIC_PATCH_DIFF_TYPE = "static-patch";

/**
 * Where the session's diff came from, advertised on every diff payload
 * (`/api/diff` and the switch/PR endpoints) beside `approvalNotesSupported`.
 * ABSENT reads as `"vcs"`, so an old server is unchanged and an old client
 * ignoring the field behaves exactly as it always has.
 *
 * `"patch"` means static-patch mode: there is no repository, no working tree
 * and no VCS behind the diff, so every affordance that would touch one
 * (staging, hunk-context expansion, open-in-app, code navigation, diff-type /
 * base switching, commit history, baseline freshness) is unavailable and the
 * corresponding endpoints answer 400.
 */
export type ReviewSourceKind = "vcs" | "patch";
