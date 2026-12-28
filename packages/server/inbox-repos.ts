/**
 * Each Inbox project's git remote, so bare `#123` refs in its messages link to
 * the right forge (#1840).
 *
 * The remote is the one `gh repo set-default` picked (`remote.<name>.gh-resolved
 * = base`), else `origin`, parsed by the same `parseRemoteUrl` /
 * `parseRemoteHost` plan and code review use for `repoInfo`. A remote written
 * as a bare SSH nickname is resolved through the person's ssh config first, so
 * `git@forgejo-alias:alice/private-repo.git` names its real forge (#4700). It is resolved off
 * the request path: once per project just after the Inbox starts listening and
 * when a project is first seen, then again in the background when a read finds
 * it older than `INBOX_REPO_TTL_MS`, with at most `INBOX_REPO_MAX_CONCURRENT`
 * gits at once. A read never waits for git; it answers what the cache holds
 * (null until the first resolve lands). A folder that is not a git
 * repository, a repository without `origin`, an unparseable URL, a git that
 * fails or runs past the timeout: all null, cached like any answer until the
 * TTL runs out.
 *
 * When gh's pick names another remote than `origin` (a fork clone), the read runs one more `git remote get-url origin`
 * and keeps its repository beside the answer (`origin`), for inbox-pull-upstream.ts to tell a fork by.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { INBOX_REPO_TTL_MS, type InboxProjectRepo } from "@plannotator/core/inbox-types";
import { askFolders } from "@plannotator/shared/inbox/folder-asks";
import { isSshNickname, parseRemoteHost, parseRemoteUrl } from "@plannotator/shared/repo";
import { runtime } from "./git";

/** How long a resolved remote counts as fresh before a read refreshes it in the background (kept in core: the window reads it too). */
export { INBOX_REPO_TTL_MS };
/** Each git a read runs (the gh pick, then `git remote get-url`) never runs longer than this. */
export const INBOX_REPO_GIT_TIMEOUT_MS = 3_000;
/** At most this many `git remote get-url` run at once. */
export const INBOX_REPO_MAX_CONCURRENT = 4;

/** A read's answer: the repository, and `origin`'s when gh's pick named another remote that parsed. */
export type InboxProjectRepoRead = InboxProjectRepo & { origin?: InboxProjectRepo };

export interface InboxProjectRepoReadOptions {
  /** The ssh config text a bare remote nickname is resolved through; read from `~/.ssh/config` when absent. */
  sshConfig?: string | null;
}

/** The repository a project root's gh default remote (else `origin`) names, or null. Never throws. */
export async function readInboxProjectRepo(root: string, timeoutMs = INBOX_REPO_GIT_TIMEOUT_MS, options: InboxProjectRepoReadOptions = {}): Promise<InboxProjectRepoRead | null> {
  let sshConfig = options.sshConfig;
  const sshConfigText = (): string | null => {
    if (sshConfig !== undefined) return sshConfig;
    try {
      sshConfig = readFileSync(join(homedir(), ".ssh", "config"), "utf8");
    } catch {
      sshConfig = null;
    }
    return sshConfig;
  };
  try {
    // `prepareGitCommand` (inside runGit) keeps color and pagers out; "forbid"
    // also rules out a credential prompt, though get-url never asks for one.
    // A fork checkout points `gh repo set-default` at the canonical remote
    // (`remote.<name>.gh-resolved = base`); refs mean what `gh issue view` means there (#3585).
    const resolved = await runtime.runGit(["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"], { cwd: root, timeoutMs, interaction: "forbid" });
    const key = resolved.exitCode === 0
      ? resolved.stdout.split("\n").map((line) => line.trim().split(/\s+/)).find(([, value]) => value === "base")?.[0]
      : undefined;
    const picked = key ? key.slice("remote.".length, -".gh-resolved".length) : null;
    // gh's pick first; a pick git cannot name or parse (a key left after its URL went) falls back to origin.
    const remoteRepo = async (remote: string): Promise<InboxProjectRepo | null> => {
      const result = await runtime.runGit(["remote", "get-url", remote], { cwd: root, timeoutMs, interaction: "forbid" });
      if (result.exitCode !== 0) return null;
      const url = result.stdout.trim();
      const display = parseRemoteUrl(url);
      if (!display) return null;
      const host = parseRemoteHost(url);
      return { display, host: isSshNickname(host) ? parseRemoteHost(url, sshConfigText()) : host };
    };
    if (picked && picked !== "origin") {
      const repo = await remoteRepo(picked);
      if (repo) {
        const origin = await remoteRepo("origin");
        return origin ? { ...repo, origin } : repo;
      }
    }
    return await remoteRepo("origin");
  } catch {
    return null;
  }
}

export interface InboxRepoCache {
  /** The cached repo for a root (null when unknown or none); refreshes it in the background when missing or stale. */
  get(root: string): InboxProjectRepo | null;
  /** What the cache holds for a root, however old; never runs git. For a read too frequent to refresh from. */
  peek(root: string): InboxProjectRepo | null;
  /** Whether a read for the root has landed (its answer may be null: no `origin`), however old. Never runs git. */
  known(root: string): boolean;
  /** Resolve a root now (deduplicated while one is running); resolves once the cache holds the answer. */
  refresh(root: string): Promise<InboxProjectRepo | null>;
  /** The roots whose folder had not answered when last asked for: nothing asks again by itself. */
  held(): string[];
  /** Whether a read is running or queued, so a `peek` may not hold the answer yet. Never runs git. */
  reading(): boolean;
  /** `origin`'s repository when gh's pick named another remote (a fork clone), as last read; else null. Never runs git. */
  origin(root: string): InboxProjectRepo | null;
}

export function createInboxRepoCache(options: {
  ttlMs?: number;
  now?: () => number;
  read?: (root: string) => Promise<InboxProjectRepoRead | null>;
  /** At most this many reads run at once; the rest wait their turn. */
  maxConcurrent?: number;
  /** Told of a root whose repo is another one than was known, its first included. */
  onChange?: (root: string) => void;
} = {}): InboxRepoCache {
  const ttlMs = options.ttlMs ?? INBOX_REPO_TTL_MS;
  const now = options.now ?? Date.now;
  const read = options.read ?? ((root: string) => readInboxProjectRepo(root));
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? INBOX_REPO_MAX_CONCURRENT);
  const entries = new Map<string, { repo: InboxProjectRepo | null; origin: InboxProjectRepo | null; at: number }>();
  const pending = new Map<string, Promise<InboxProjectRepo | null>>();
  const held = new Set<string>();
  let running = 0;
  const waiting: (() => void)[] = [];

  /** Run one read once a slot is free (an Inbox start with hundreds of projects never forks hundreds of gits). */
  const limited = async (root: string): Promise<InboxProjectRepoRead | null> => {
    // A finished read hands its slot straight to the next waiter, so the count never overshoots.
    if (running >= maxConcurrent) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await read(root);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };

  const refresh = (root: string): Promise<InboxProjectRepo | null> => {
    const inFlight = pending.get(root);
    if (inFlight) return inFlight;
    const job = askFolders([root])
      .then((waits) => (waits ? undefined : limited(root).catch(() => null)))
      .then((read) => {
        // Its folder hasn't answered: what was known stays.
        if (read === undefined) {
          held.add(root);
          return entries.get(root)?.repo ?? null;
        }
        held.delete(root);
        // `origin` stays here: the repository is what windows and links are given.
        const { origin = null, ...rest } = read ?? {};
        const repo = read ? (rest as InboxProjectRepo) : null;
        const was = entries.get(root)?.repo;
        entries.set(root, { repo, origin, at: now() });
        if (JSON.stringify(was) !== JSON.stringify(repo)) options.onChange?.(root);
        return repo;
      })
      .finally(() => pending.delete(root));
    pending.set(root, job);
    return job;
  };

  return {
    get(root) {
      const entry = entries.get(root);
      if (!entry || now() - entry.at >= ttlMs) void refresh(root);
      return entry?.repo ?? null;
    },
    peek: (root) => entries.get(root)?.repo ?? null,
    known: (root) => entries.has(root),
    refresh,
    held: () => [...held],
    reading: () => pending.size > 0,
    origin: (root) => entries.get(root)?.origin ?? null,
  };
}
