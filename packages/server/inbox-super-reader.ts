/**
 * Super Threads "An agent curates": who may read events from outside, and the bookkeeping of the reader launches
 * the Inbox starts for them.
 *
 * Event text comes from outside (GitHub, Stripe, Zendesk, Jira…): text an attacker controls. A reader is therefore
 * only ever a NEW Claude Code agent started in the background by the Inbox, with a flag-only setup that ignores the
 * person's own Claude configuration (inbox-launch-claude.ts `CLAUDE_READER_ARGS`). Every other agent kind, every
 * other "Starts in" place, and a running session (it has whatever powers it already has) are refused, and a record
 * saved with one of them reads as having no reader: its events land as-is.
 *
 * Each reader launch runs in a fresh, empty folder `<dataDir>/inbox/super/<id>/reader-workspace/<launchId>`, removed
 * with the launch's settings folder and its Claude session when the launch ends. The running ones are kept in
 * `<dataDir>/inbox/super/reader-launches.json` so an Inbox started again can still stop and clean them, and folders
 * no record names are swept at Inbox start.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InboxStartIn } from "@plannotator/core/inbox-types";

/** The one agent that may read Super Thread events. */
export const SUPER_READER_AGENT = "claude-code";

/** How long a reader launch may be left before an Inbox start cleans it: past the 10-minute verdict timeout. */
export const SUPER_READER_MAX_AGE_MS = 11 * 60 * 1000;

const SUPER_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
const LAUNCH_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;

/** A reader target as the curate engine resolves it (`InboxSuperCurator`), reduced to what decides whether it may read. */
export type SuperReaderTarget = { kind: "session" } | { kind: "launch"; agent: string; start_in?: InboxStartIn };

/** Only a new Claude Code agent started by the Inbox in the background may read outside text. */
export function superReaderAllowed(target: SuperReaderTarget | null | undefined): boolean {
  if (!target || target.kind !== "launch") return false;
  return target.agent === SUPER_READER_AGENT && (target.start_in === undefined || target.start_in === "inbox");
}

/** Where a super thread's reader folders live, or null for an id that is not a plain id. */
export function superReaderWorkspaceRoot(dataDir: string, superThreadId: string): string | null {
  return SUPER_ID_RE.test(superThreadId) ? join(dataDir, "inbox", "super", superThreadId, "reader-workspace") : null;
}

/** A running reader launch, as kept on disk. */
export interface SuperReaderLaunchRecord {
  id: string;
  super_id: string;
  agent: string;
  /** The host's own handle (Claude Code's short id). */
  ref: string;
  session: string;
  folder: string;
  started_at_ms: number;
}

/** What the bookkeeping needs of a launch host. */
export interface SuperReaderHost {
  stop(ref: string): Promise<unknown>;
  remove(ref: string): Promise<unknown>;
  purge?(folder: string): Promise<unknown>;
}

const isRecord = (value: unknown): value is SuperReaderLaunchRecord => {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    LAUNCH_ID_RE.test(v.id) &&
    typeof v.super_id === "string" &&
    SUPER_ID_RE.test(v.super_id) &&
    typeof v.agent === "string" &&
    typeof v.ref === "string" &&
    typeof v.session === "string" &&
    typeof v.folder === "string" &&
    typeof v.started_at_ms === "number"
  );
};

export function createSuperReaderLaunches(options: {
  dataDir: string;
  /** The launch's own folder (its settings file, start log): removed with it. */
  launchDir: (launchId: string) => string;
  hostOf: (agent: string) => SuperReaderHost | null;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const superDir = join(options.dataDir, "inbox", "super");
  const file = join(superDir, "reader-launches.json");
  const running = new Map<string, SuperReaderLaunchRecord>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const save = (): void => {
    try {
      if (running.size === 0 && !existsSync(file)) return;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify([...running.values()], null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, file);
    } catch (error) {
      log(`Super reader launches: could not save ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const load = (): SuperReaderLaunchRecord[] => {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
    } catch {
      return [];
    }
  };

  /** Remove a reader folder, only when it is exactly `<root>/<launchId>` under its own super thread's root. */
  const removeFolder = (superId: string, launchId: string, folder: string): void => {
    const root = superReaderWorkspaceRoot(options.dataDir, superId);
    if (!root || !LAUNCH_ID_RE.test(launchId)) return;
    let real = root;
    try {
      real = realpathSync(root);
    } catch {
      // Gone already: nothing under it to remove.
    }
    if (folder !== join(root, launchId) && folder !== join(real, launchId)) return;
    rmSync(folder, { recursive: true, force: true });
  };

  const removeLaunchDir = (launchId: string): void => {
    if (!LAUNCH_ID_RE.test(launchId)) return;
    rmSync(options.launchDir(launchId), { recursive: true, force: true });
  };

  /** Stop and remove the session, purge what Claude keeps for its folder, then remove the folder and settings. */
  const clean = async (record: SuperReaderLaunchRecord): Promise<void> => {
    const host = options.hostOf(record.agent);
    if (host) {
      for (const step of ["stop", "remove"] as const) {
        try {
          await host[step](record.ref);
        } catch (error) {
          log(`Super reader ${record.id}: ${step} ${record.ref} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      try {
        await host.purge?.(record.folder);
      } catch {
        // Best effort: the folder goes below either way.
      }
    }
    try {
      removeFolder(record.super_id, record.id, record.folder);
      removeLaunchDir(record.id);
    } catch (error) {
      log(`Super reader ${record.id}: cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const api = {
    /**
     * A fresh, empty folder for one reader launch: `<root>/<launchId>`. A folder already there with anything in it
     * is refused (thrown), never trusted or reused.
     */
    makeFolder(superThreadId: string, launchId: string): string {
      const root = superReaderWorkspaceRoot(options.dataDir, superThreadId);
      if (!root || !LAUNCH_ID_RE.test(launchId)) throw new Error("reader folder: not a plain id");
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const folder = join(root, launchId);
      try {
        mkdirSync(folder, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readdirSync(folder).length > 0) {
          throw new Error(`reader folder ${folder} is not empty`);
        }
      }
      return folder;
    },

    /** A start that failed: its folder and settings go; there is no session. */
    discard(superThreadId: string, launchId: string, folder: string): void {
      try {
        removeFolder(superThreadId, launchId, folder);
        removeLaunchDir(launchId);
      } catch {
        // Best effort.
      }
    },

    started(record: SuperReaderLaunchRecord): void {
      running.set(record.id, record);
      save();
    },

    has(launchId: string): boolean {
      return running.has(launchId);
    },

    running(): SuperReaderLaunchRecord[] {
      return [...running.values()];
    },

    /** The launch ended (verdict, timeout, stop, thread off or deleted): stop, remove and clean it. */
    async stop(launchId: string): Promise<boolean> {
      const record = running.get(launchId);
      if (!record) return false;
      running.delete(launchId);
      const timer = timers.get(launchId);
      if (timer) clearTimeout(timer);
      timers.delete(launchId);
      save();
      await clean(record);
      return true;
    },

    /**
     * At Inbox start: launches older than `maxAgeMs` are cleaned now; younger ones are kept (a verdict may still
     * come) and cleaned when they reach it. Reader folders no kept launch names are leftovers of a crash: removed.
     */
    async sweep(maxAgeMs = SUPER_READER_MAX_AGE_MS): Promise<void> {
      const at = now();
      const stale: SuperReaderLaunchRecord[] = [];
      for (const record of load()) {
        if (running.has(record.id)) continue;
        const age = at - record.started_at_ms;
        if (!(age >= 0 && age < maxAgeMs)) {
          stale.push(record);
          continue;
        }
        running.set(record.id, record);
        const timer = setTimeout(() => void api.stop(record.id), maxAgeMs - age);
        if (typeof timer === "object" && "unref" in timer) timer.unref();
        timers.set(record.id, timer);
      }
      save();
      for (const record of stale) await clean(record);
      let supers: string[] = [];
      try {
        supers = readdirSync(superDir);
      } catch {
        return;
      }
      const kept = new Set(running.keys());
      for (const superId of supers) {
        const root = superReaderWorkspaceRoot(options.dataDir, superId);
        if (!root) continue;
        let names: string[] = [];
        try {
          names = readdirSync(root);
        } catch {
          continue;
        }
        for (const name of names) {
          const folder = join(root, name);
          if (kept.has(name)) continue;
          try {
            removeFolder(superId, name, folder);
          } catch {
            // Best effort.
          }
        }
      }
    },
  };
  return api;
}

export type SuperReaderLaunches = ReturnType<typeof createSuperReaderLaunches>;
