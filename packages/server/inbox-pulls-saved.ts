/**
 * The pull request lists' last good answers, kept past a restart in the Inbox's own folder (`pull-lists.json`, as
 * inbox-pull-departed.ts keeps its PRs): after a restart the Reviews page shows what was last read, marked with its
 * time, while the first read runs, and a forge that does not answer then leaves the page as it was, not empty.
 *
 * Per host and CLI: the person's own lists (scoped to the projects, and everywhere) and Others, each as the reader
 * kept it. No token, no command output: the PRs as the window gets them, their authors' picture URLs, and when they
 * were read. Bounds: `SAVED_HOSTS_MAX` hosts, `SAVED_PULLS_MAX` PRs a list, and an answer older than `SAVED_MAX_AGE_MS`
 * is not taken back. Written only when it changed (temp file, then rename; 0600); a read that changed nothing but its
 * time writes at most once per `SAVED_TIME_ONLY_MS`. A host signed out, or Code review turned off, takes its lists off
 * the file (`drop`, `clear`: written over through the same writer).
 */

import type { InboxPull } from "@plannotator/core/inbox-types";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const SAVED_HOSTS_MAX = 8;
export const SAVED_PULLS_MAX = 400;
export const SAVED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Answers that changed only their read time are written at most this often (their time still says how old they are). */
export const SAVED_TIME_ONLY_MS = 10 * 60_000;

/** The file's text with every read time left out: what says whether anything but the time changed. */
const withoutTimes = (text: string) => text.replace(/"at":\d+/g, '"at":0');

/** One list's answer as kept: `at` (ms) and the PRs, with whatever else the reader keeps beside them (kept as it was). */
export interface SavedAnswer {
  at: number;
  pulls: InboxPull[];
  avatars: Record<string, string>;
}

export interface SavedHost {
  cli: "gh" | "glab";
  own?: SavedAnswer;
  wide?: SavedAnswer;
  others?: SavedAnswer;
}

// Read back, the file is checked field by field: only the keys the reader writes, each of its type and within a
// length, so a file edited by hand or cut short can never make a list throw.
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const https = (v: unknown): v is string => text(v, 4_000) && /^https:\/\//.test(v);
const oneOf = <T extends string>(v: unknown, values: readonly T[]): v is T => typeof v === "string" && (values as readonly string[]).includes(v);

/** A kept row as the reader wrote it, or null: the required fields typed, the optional ones kept only when they are. */
function pullOf(value: unknown): InboxPull | null {
  if (!isObj(value)) return null;
  const p = value;
  const nameOrNull = (v: unknown) => v === null || text(v, 200);
  if (!text(p.key, 600) || !oneOf(p.platform, ["github", "gitlab"] as const) || !text(p.host, 300) || !text(p.repo, 400) || !count(p.number)) return null;
  if (!text(p.url, 2_000) || !text(p.title, 2_000) || !nameOrNull(p.author) || !oneOf(p.state, ["open", "draft", "merged", "closed"] as const)) return null;
  if (!text(p.base, 500) || !text(p.head, 500) || !(p.head_repo === null || text(p.head_repo, 400)) || !count(p.additions) || !count(p.deletions) || !count(p.files)) return null;
  if (!(p.review === null || oneOf(p.review, ["approved", "changes_requested", "review_required"] as const)) || !nameOrNull(p.approved_by)) return null;
  if (!(p.checks === null || oneOf(p.checks, ["success", "failure", "pending"] as const)) || !text(p.updated_at, 40) || !(p.merged_at === null || text(p.merged_at, 40))) return null;
  if (!Array.isArray(p.reviewers) || p.reviewers.length > 50 || !p.reviewers.every((r) => text(r, 200))) return null;
  return {
    key: p.key,
    platform: p.platform,
    host: p.host,
    repo: p.repo,
    number: p.number,
    url: p.url,
    title: p.title,
    author: p.author as string | null,
    mine: p.mine === true,
    ...(p.author_member === true ? { author_member: true as const } : {}),
    requested: p.requested === true,
    ...(typeof p.assigned === "boolean" ? { assigned: p.assigned } : {}),
    state: p.state,
    base: p.base,
    head: p.head,
    head_repo: p.head_repo as string | null,
    ...(p.head_sha === null || text(p.head_sha, 64) ? { head_sha: p.head_sha as string | null } : {}),
    additions: p.additions,
    deletions: p.deletions,
    files: p.files,
    review: p.review as InboxPull["review"],
    approved_by: p.approved_by as string | null,
    reviewers: p.reviewers as string[],
    checks: p.checks as InboxPull["checks"],
    ...(typeof p.conflicts === "boolean" ? { conflicts: p.conflicts } : {}),
    ...(text(p.default_branch, 500) ? { default_branch: p.default_branch } : {}),
    updated_at: p.updated_at,
    merged_at: p.merged_at as string | null,
  };
}

/** The answer fields beside its rows that the reader keeps (`HostAnswer`, `OthersAnswer` in inbox-pulls.ts), checked. */
function answerFields(a: Json): Json {
  const out: Json = {};
  if (a.login === null || text(a.login, 200)) out.login = a.login;
  if (typeof a.scoped === "boolean") out.scoped = a.scoped;
  if (text(a.repos, 100_000)) out.repos = a.repos;
  if (a.total === null || count(a.total)) out.total = a.total;
  if (isObj(a.capped) && count(a.capped.shown) && count(a.capped.total)) out.capped = { shown: a.capped.shown, total: a.capped.total };
  for (const key of ["cut_url", "refused_url"] as const) if (https(a[key])) out[key] = a[key];
  if (Array.isArray(a.covered)) out.covered = a.covered.filter((r): r is string => text(r, 400)).slice(0, 5_000);
  if (a.paging === true) out.paging = true;
  if (isObj(a.carried)) {
    const carried = Object.entries(a.carried).filter(([key, at]) => key.length <= 600 && typeof at === "number" && Number.isFinite(at)).slice(0, SAVED_PULLS_MAX);
    if (carried.length > 0) out.carried = Object.fromEntries(carried);
  }
  return out;
}

function answerOf(value: unknown, now: number): SavedAnswer | undefined {
  if (!isObj(value)) return undefined;
  const a = value;
  if (typeof a.at !== "number" || !Number.isFinite(a.at) || !Array.isArray(a.pulls) || now - a.at > SAVED_MAX_AGE_MS) return undefined;
  const avatars: Record<string, string> = {};
  for (const [login, url] of Object.entries(isObj(a.avatars) ? a.avatars : {})) {
    if (login.length <= 200 && https(url)) avatars[login] = url;
  }
  const pulls = a.pulls
    .slice(0, SAVED_PULLS_MAX)
    .map(pullOf)
    .filter((p): p is InboxPull => p !== null);
  return { ...answerFields(a), at: a.at, pulls, avatars } as SavedAnswer;
}

/** Only the pictures of the people the kept PRs name. */
function trimmed(answer: SavedAnswer): SavedAnswer {
  const pulls = answer.pulls.slice(0, SAVED_PULLS_MAX);
  const named = new Set(pulls.flatMap((p) => [p.author, p.approved_by, ...p.reviewers]).filter((n): n is string => !!n));
  return { ...answer, pulls, avatars: Object.fromEntries(Object.entries(answer.avatars).filter(([login]) => named.has(login))) };
}

export function createSavedPullLists(options: { file?: string; now: () => number }) {
  const file = options.file ?? null;
  const hosts = new Map<string, SavedHost>();
  let written = "";
  let writtenAt = 0;
  /** The file is there (read or written): only then does taking lists off it write. */
  let onDisk = false;
  const write = (force: boolean) => {
    if (!file) return;
    const text = `${JSON.stringify({ v: 1, hosts: Object.fromEntries(hosts) })}\n`;
    if (text === written) return;
    if (!force && withoutTimes(text) === withoutTimes(written) && options.now() - writtenAt < SAVED_TIME_ONLY_MS) return;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, text, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, file);
      written = text;
      writtenAt = options.now();
      onDisk = true;
    } catch {
      // A read-only folder: kept in memory only.
    }
  };
  if (file) {
    try {
      const raw = readFileSync(file, "utf8");
      onDisk = true;
      const saved = JSON.parse(raw) as { v?: unknown; hosts?: unknown };
      const entries = saved.v === 1 && saved.hosts && typeof saved.hosts === "object" ? Object.entries(saved.hosts as Record<string, unknown>) : [];
      for (const [host, value] of entries.slice(0, SAVED_HOSTS_MAX)) {
        const h = value as Partial<SavedHost> | null;
        if (!h || (h.cli !== "gh" && h.cli !== "glab")) continue;
        const kept: SavedHost = { cli: h.cli };
        for (const part of ["own", "wide", "others"] as const) {
          const answer = answerOf(h[part], options.now());
          if (answer) kept[part] = answer;
        }
        hosts.set(host, kept);
      }
    } catch {
      // None yet, or unreadable: nothing kept from before.
    }
  }
  return {
    /** What was kept for this host when its CLI is the same. */
    get(host: string, cli: "gh" | "glab"): SavedHost | null {
      const h = hosts.get(host);
      return h && h.cli === cli ? h : null;
    },
    /** Keep a host's answers (its newest first), and write them if anything changed. */
    put(host: string, value: SavedHost): void {
      const next: SavedHost = { cli: value.cli };
      for (const part of ["own", "wide", "others"] as const) if (value[part]) next[part] = trimmed(value[part]!);
      hosts.delete(host);
      hosts.set(host, next);
      while (hosts.size > SAVED_HOSTS_MAX) hosts.delete(hosts.keys().next().value!);
      write(false);
    },
    /** A host no CLI here is signed in to any more: its lists leave the file. */
    drop(host: string): void {
      if (!hosts.delete(host) || !onDisk) return;
      write(true);
    },
    /** Code review is off: every list leaves the file (written over empty; nothing is read back from it). */
    clear(): void {
      hosts.clear();
      if (onDisk) write(true);
    },
  };
}
