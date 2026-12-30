/**
 * A plan-usage reader that asks the agent's own program (inbox-opencode-usage.ts, inbox-antigravity-usage.ts). One run
 * at a time, and an answer, a failure's too, serves for `ttlMs`. A caller waits `waitMs`; the run goes on, since the
 * program may be renewing its login, and its answer serves the next ask. Nothing polls here, and nothing goes on disk.
 */
/** The agents a linked computer is asked about by their own door route (`accounts-<tool>`). */
export type PlanUsageTool = "antigravity" | "opencode";

export interface KeptUsageReader<T> {
  read(): Promise<T>;
  /** The last answer that did not fail, else the kept one, and when it came; starts nothing. */
  last(): { at: number; read: T } | null;
  /** When it last read, failed or not. */
  readAt(): number | null;
}

/** How long one answer serves every window, a failure's too. */
export const USAGE_TTL_MS = 30_000;
/** How long a person waits. */
export const USAGE_WAIT_MS = 20_000;
/** Last resort for a run that is truly stuck; a slow login renewal ends long before this. */
export const USAGE_HARD_LIMIT_MS = 120_000;

/** `failed`: the answer for a run that failed or is still going; `isFailed` tells it apart from a good one. */
export function keptUsageReader<T>(options: { readOnce: () => Promise<T>; failed: T; isFailed: (answer: T) => boolean; now?: () => number; waitMs?: number; ttlMs?: number }): KeptUsageReader<T> {
  const { readOnce, failed, isFailed, now = Date.now, waitMs = USAGE_WAIT_MS, ttlMs = USAGE_TTL_MS } = options;
  let kept: { at: number; read: T } | null = null;
  let good: { at: number; read: T } | null = null;
  /** The run under way: a later ask joins it, also after an earlier one stopped waiting. */
  let running: Promise<T> | null = null;
  return {
    read() {
      if (kept && now() - kept.at < ttlMs && now() >= kept.at) return Promise.resolve(kept.read);
      running ??= readOnce()
        .catch(() => failed)
        .then((read) => {
          kept = { at: now(), read };
          if (!isFailed(read)) good = kept;
          return read;
        })
        .finally(() => {
          running = null;
        });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<T>((done) => {
        timer = setTimeout(() => done(failed), waitMs);
      });
      return Promise.race([running, waited]).finally(() => clearTimeout(timer));
    },
    last: () => good ?? kept,
    readAt: () => kept?.at ?? null,
  };
}
