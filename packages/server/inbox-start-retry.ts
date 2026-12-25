/**
 * An agent on boat that is started again for a message that waits, and does not take it (inbox-launch.ts `maybeRespawn`): when it is
 * tried next. One failed start used to leave every waiting message there until a newer one came or the Inbox restarted
 * (2026-12-25: 44 hours). The pauses double to an hour and stay there for as long as something waits.
 *
 * When in doubt a failure passes. One that surely does not (Codex signed out, no account linked) has no next try of its own: `lasting`.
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
/** Two tries can come seconds apart, while the home still fills: only one this long after the first is believed. */
export const LOST_APART_MS = 2 * 60_000;

export interface StartRetry {
  /** The newest message that waited at the last try. */
  for: string;
  tries: number;
  /** When it is tried next. */
  at: number;
  /** Why the last try that failed did; "" when none has. */
  text: string;
  /** Only Try again, a newer message or a boat account linked again starts it. */
  lasting?: true;
  /** Since when each try found no conversation on its machine, whose home may not have been filled yet (`lostLong`). */
  lost?: number;
}

/** How a try failed: what passes, what surely lasts, or a conversation that was not there (yet). */
export type StartFailure = "passes" | "lasts" | "lost";

export function createStartRetries(options: { launchDir: (id: string) => string; now: () => number; random?: () => number }) {
  const { now } = options;
  const random = options.random ?? Math.random;
  const kept = new Map<string, StartRetry | null>();
  const fileOf = (id: string) => join(options.launchDir(id), "start-retry.json");
  const bootAt = now();
  let fromBefore = 0;
  const slot = () => bootAt + BOOT_APART_MS * fromBefore++;
  const slots = new Map<string, number>();

  const of = (id: string): StartRetry | null => {
    let one = kept.get(id);
    if (one !== undefined) return one;
    one = null;
    try {
      const read = existsSync(fileOf(id)) ? (JSON.parse(readFileSync(fileOf(id), "utf8")) as StartRetry) : null;
      if (read && typeof read.for === "string" && typeof read.tries === "number" && typeof read.at === "number") one = { ...read, at: read.lasting ? read.at : Math.min(read.at, slot()), text: String(read.text ?? ""), lost: typeof read.lost === "number" ? read.lost : undefined };
    } catch {
      // Cut short: as if it had never failed.
    }
    kept.set(id, one);
    return one;
  };

  const save = (id: string, next: StartRetry) => {
    kept.set(id, next);
    try {
      writeAgentFileAtomic(fileOf(id), JSON.stringify(next), 0o600);
    } catch {
      // Kept in memory.
    }
  };

  const keep = (id: string, one: Omit<StartRetry, "at">) => {
    const pause = Math.min(START_RETRY_FIRST_MS * 2 ** Math.min(one.tries - 1, 10), START_RETRY_MAX_MS);
    save(id, { ...one, at: Math.max(now() + Math.round(pause * (0.8 + 0.2 * random())), (one.lost ?? Number.NEGATIVE_INFINITY) + LOST_APART_MS) });
  };

  return {
    of,
    due(id: string): boolean {
      const one = of(id);
      if (!one || one.lasting) return false;
      // The clock was set back meanwhile.
      one.at = Math.min(one.at, now() + START_RETRY_MAX_MS);
      return now() >= one.at;
    },
    /** One this Inbox found waiting at its start and that never failed: whether its turn has come. */
    bootDue(id: string): boolean {
      let at = slots.get(id);
      if (at === undefined) slots.set(id, (at = slot()));
      return now() >= at || now() < bootAt;
    },
    /** A try begins. Counted here, so one that starts and does not stay, or an Inbox that ends during it, has its pause too. */
    begins(id: string, reply: string): void {
      const before = of(id);
      keep(id, { for: reply, tries: (before?.tries ?? 0) + 1, text: before?.text ?? "", ...(before?.lost !== undefined ? { lost: before.lost } : {}) });
    },
    /** It failed; the pause runs from now. Answers whether the reason is another than the last one, so a log says each once. */
    failed(id: string, text: string, how: StartFailure = "passes"): boolean {
      const before = of(id);
      const lost = how === "lost" ? Math.min(before?.lost ?? now(), now()) : null;
      if (before) keep(id, { for: before.for, tries: before.tries, text, ...(how === "lasts" ? { lasting: true as const } : {}), ...(lost !== null ? { lost } : {}) });
      return before?.text !== text;
    },
    /** A try that found no conversation now is believed: the first that found none was long enough ago. */
    lostLong(id: string): boolean {
      const since = of(id)?.lost;
      return since !== undefined && now() - since >= LOST_APART_MS;
    },
    /** Its conversation was there after all. */
    found(id: string): void {
      const one = of(id);
      if (one?.lost === undefined) return;
      const { lost: _lost, ...rest } = one;
      save(id, rest);
    },
    /** A boat account was linked: each is tried now, one after the other. */
    linked(ids: readonly string[]): void {
      let next = now();
      for (const id of ids) {
        const one = of(id);
        if (!one) continue;
        save(id, { for: one.for, tries: one.tries, text: one.text, at: next });
        next += BOOT_APART_MS;
      }
    },
    /** Nothing waits for it any more. */
    clear(id: string): void {
      if (!of(id)) return;
      kept.set(id, null);
      rmSync(fileOf(id), { force: true });
    },
  };
}
