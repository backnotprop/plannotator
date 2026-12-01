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

const isPull = (value: unknown): value is InboxPull => {
  const p = value as Partial<InboxPull> | null;
  return !!p && typeof p === "object" && typeof p.key === "string" && typeof p.host === "string" && typeof p.repo === "string" && typeof p.number === "number" && typeof p.state === "string" && typeof p.updated_at === "string";
};

function answerOf(value: unknown, now: number): SavedAnswer | undefined {
  const a = value as Partial<SavedAnswer> | null;
  if (!a || typeof a !== "object" || typeof a.at !== "number" || !Array.isArray(a.pulls) || now - a.at > SAVED_MAX_AGE_MS) return undefined;
  const avatars: Record<string, string> = {};
  for (const [login, url] of Object.entries(a.avatars && typeof a.avatars === "object" ? a.avatars : {})) {
    if (typeof url === "string" && /^https:\/\//.test(url)) avatars[login] = url;
  }
  return { ...a, at: a.at, pulls: a.pulls.filter(isPull).slice(0, SAVED_PULLS_MAX), avatars } as SavedAnswer;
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
