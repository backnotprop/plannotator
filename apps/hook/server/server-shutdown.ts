/**
 * Signal exits for the hook CLI that close an external presentation first.
 *
 * A session shown by an external presenter (packages/shared/presenter.ts)
 * lives in a surface the presenter owns (a terminal host's browser pane), so
 * a Ctrl-C or SIGTERM must dismiss it before the process dies, or the pane
 * stays open on a dead server. Without an open presentation (every session
 * with no presenter configured) the first signal exits at once, as before.
 * A second signal always exits at once.
 */

import {
  PRESENTER_DISMISS_TIMEOUT_MS,
  dismissAllPresentations,
  hasActivePresentations,
  hasPendingPresentations,
} from "@plannotator/shared/presenter";

export type FatalSignal = "SIGINT" | "SIGTERM";

export interface SignalExitOptions {
  exit: (code: number) => void;
  /** True while a presentation is open or being opened. */
  hasPresentations?: () => boolean;
  dismissAll?: () => Promise<void>;
  /**
   * Upper bound on the wait. Above PRESENTER_DISMISS_TIMEOUT_MS so a dismiss
   * that times out still resolves inside it.
   */
  timeoutMs?: number;
}

export const SIGNAL_DISMISS_BUDGET_MS = PRESENTER_DISMISS_TIMEOUT_MS + 2_000;

export function exitCodeForSignal(signal: FatalSignal): number {
  return signal === "SIGINT" ? 130 : 143;
}

export function createSignalExit({
  exit,
  hasPresentations = () => hasActivePresentations() || hasPendingPresentations(),
  dismissAll = dismissAllPresentations,
  timeoutMs = SIGNAL_DISMISS_BUDGET_MS,
}: SignalExitOptions): (signal: FatalSignal) => Promise<void> {
  let started = false;
  return async (signal) => {
    const code = exitCodeForSignal(signal);
    if (started || !hasPresentations()) {
      exit(code);
      return;
    }
    started = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        dismissAll().catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      exit(code);
    }
  };
}
