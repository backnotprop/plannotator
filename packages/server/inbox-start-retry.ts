/**
 * An agent on boat that is started again for a message that waits, and does not take it (inbox-launch.ts `maybeRespawn`): when it is
 * tried next. One failed start used to leave every waiting message there until a newer one came or the Inbox restarted
 * (2026-12-25: 44 hours). The pauses double to an hour and stay there for as long as something waits.
 *
 * Kept in the launch's own folder, so a restart goes on with it. After one each is tried soon, whatever pause it was
 * in, but one after the other (`BOOT_APART_MS`), and those that failed together drift apart (`random`).
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeAgentFileAtomic } from "./agent-files";

export const START_RETRY_FIRST_MS = 2 * 60_000;
export const START_RETRY_MAX_MS = 60 * 60_000;
const BOOT_APART_MS = 5_000;

export interface StartRetry {
  /** The newest message that waited at the last try. */
  for: string;
  tries: number;
  /** When it is tried next. */
  at: number;
  /** Why the last try that failed did; "" when none has. */
  text: string;
}

export function createStartRetries(options: { launchDir: (id: string) => string; now: () => number; random?: () => number }) {
  const { now } = options;
  const random = options.random ?? Math.random;
  const kept = new Map<string, StartRetry | null>();
  const fileOf = (id: string) => join(options.launchDir(id), "start-retry.json");
  const bootAt = now();
  let fromBefore = 0;

  const of = (id: string): StartRetry | null => {
    let one = kept.get(id);
    if (one !== undefined) return one;
    one = null;
    try {
      const read = existsSync(fileOf(id)) ? (JSON.parse(readFileSync(fileOf(id), "utf8")) as StartRetry) : null;
      if (read && typeof read.for === "string" && typeof read.tries === "number" && typeof read.at === "number") one = { ...read, at: Math.min(read.at, bootAt + BOOT_APART_MS * fromBefore++), text: String(read.text ?? "") };
    } catch {
      // Cut short: as if it had never failed.
    }
    kept.set(id, one);
    return one;
  };

  const keep = (id: string, one: Omit<StartRetry, "at">) => {
    const pause = Math.min(START_RETRY_FIRST_MS * 2 ** Math.min(one.tries - 1, 10), START_RETRY_MAX_MS);
    const next = { ...one, at: now() + Math.round(pause * (0.8 + 0.2 * random())) };
    kept.set(id, next);
    try {
      writeAgentFileAtomic(fileOf(id), JSON.stringify(next), 0o600);
    } catch {
      // Kept in memory.
    }
  };

  return {
    of,
    due: (id: string): boolean => now() >= (of(id)?.at ?? Number.POSITIVE_INFINITY),
    /** A try begins. Counted here, so one that starts and does not stay, or an Inbox that ends during it, has its pause too. */
    begins(id: string, reply: string): void {
      const before = of(id);
      keep(id, { for: reply, tries: (before?.tries ?? 0) + 1, text: before?.text ?? "" });
    },
    /** It failed; the pause runs from now. Answers whether the reason is another than the last one, so a log says each once. */
    failed(id: string, text: string): boolean {
      const before = of(id);
      if (before) keep(id, { ...before, text });
      return before?.text !== text;
    },
    /** Nothing waits for it any more. */
    clear(id: string): void {
      if (!of(id)) return;
      kept.set(id, null);
      rmSync(fileOf(id), { force: true });
    },
  };
}
