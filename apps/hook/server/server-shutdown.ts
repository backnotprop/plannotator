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
  settlePendingPresentations,
} from "@plannotator/shared/presenter";

export type FatalSignal = "SIGINT" | "SIGTERM";

export interface SignalExitOptions {
  exit: (code: number) => void;
  /** True while a presentation is open or being opened. */
  hasPresentations?: () => boolean;
  /** Resolves once the presents in flight have settled (opened or failed). */
  settlePending?: () => Promise<void>;
  dismissAll?: () => Promise<void>;
  /**
   * Upper bound on each of the two waits (the present in flight, then the
   * dismiss). Above PRESENTER_DISMISS_TIMEOUT_MS so a dismiss that times out
   * still resolves inside it. A present still running at the bound is killed
   * by the exit (presenter.ts), and the pane it may have made stays open.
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
  settlePending = settlePendingPresentations,
  dismissAll = dismissAllPresentations,
  timeoutMs = SIGNAL_DISMISS_BUDGET_MS,
}: SignalExitOptions): (signal: FatalSignal) => Promise<void> {
  let started = false;
  const bounded = async (work: () => Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        work().catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  return async (signal) => {
    const code = exitCodeForSignal(signal);
    if (started || !hasPresentations()) {
      exit(code);
      return;
    }
    started = true;
    try {
      // A present still opening its pane is let finish first, so the pane it
      // makes has a handle; then everything open is dismissed, with the
      // dismiss getting its own full window.
      await bounded(settlePending);
      await bounded(dismissAll);
    } finally {
      exit(code);
    }
  };
}
