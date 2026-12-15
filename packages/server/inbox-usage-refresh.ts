/**
 * Plan usage read again for `plannotator inbox coordinator usage`, so a coordinator at work while the Inbox is not in
 * front sees figures of now (the person, 2026-12-14: "Yes, at most every 15 minutes").
 *
 * What must stay true here: a read makes the agent's own program ask its provider, and may make it renew its login.
 *  - Only when `usage` is asked for. Nothing polls.
 *  - Only a reader whose last reading, the page's or one from here, is `COORDINATOR_USAGE_OLD_MS` old, and from here
 *    never twice in that time: a failed read waits as long as a good one. While the page reads, nothing is read here.
 *  - The same readers as the Accounts page, so one run at a time, and its answer is the page's too.
 * Whoever asks meanwhile joins the reads under way. Each asker waits `USAGE_REFRESH_WAIT_MS`, then gets what there is;
 * the read goes on, for the next ask.
 */
import { COORDINATOR_USAGE_OLD_MS } from "@plannotator/shared/inbox/coordinator-usage";

/** Within the command's own 30 s for an answer. */
export const USAGE_REFRESH_WAIT_MS = 20_000;

export interface UsageReader {
  /** When it last read, as its `last()` says; null when it has not. */
  readAt: () => number | null;
  read: () => Promise<unknown>;
}

/** `readers`: the ones in use now, by name (Claude Code's is one of two, by the switch `accounts`). */
export function createUsageRefresh(readers: () => Record<string, UsageReader>, { now = Date.now, waitMs = USAGE_REFRESH_WAIT_MS }: { now?: () => number; waitMs?: number } = {}) {
  const asked = new Map<string, number>();
  const running = new Map<string, Promise<void>>();

  return async (): Promise<void> => {
    const t = now();
    // A time ahead of now is a clock set back: not a reason to wait for it to catch up.
    const recent = (at: number | null | undefined) => at != null && t >= at && t - at < COORDINATOR_USAGE_OLD_MS;
    for (const [name, reader] of Object.entries(readers())) {
      if (running.has(name) || recent(asked.get(name)) || recent(reader.readAt())) continue;
      asked.set(name, t);
      const read = (async () => void (await reader.read()))().catch(() => {}).finally(() => running.delete(name));
      running.set(name, read);
    }
    if (running.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(done, waitMs);
    });
    await Promise.race([Promise.all(running.values()), late]).finally(() => clearTimeout(timer));
  };
}
