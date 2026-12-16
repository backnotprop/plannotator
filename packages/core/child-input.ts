/**
 * Writing to a process a server started, on its stdin (Bun's FileSink).
 *
 * A child that is gone (it crashed, was stopped, or closed its stdin) makes the write fail with EPIPE, and Bun
 * reports that in more than one way: write() or end() throws; write(), flush() and end() share one pending promise
 * that rejects when the write was still under way (a line larger than the pipe holds); or write() hands back its own
 * already rejected promise (the child already gone, as on Linux CI) while end() answers a number (Bun 1.4.4). A
 * try/catch sees only the throw. A rejected promise that nothing holds is an unhandled rejection, and Bun ends the
 * process on one: the whole server, Inbox included. Every step here is caught, thrown or rejected.
 *
 * In core so that both the server (`@plannotator/server/child-input` re-exports it) and the Ask AI providers
 * (`@plannotator/ai`, which depends on core only) use it.
 */

/** The part of a FileSink these helpers use; a fake one in tests. */
export interface ChildInput {
  write(chunk: string): unknown;
  flush?(): unknown;
  end(): unknown;
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === "object" || typeof value === "function") && value !== null && typeof (value as { then?: unknown }).then === "function";

/** Runs one sink step; a throw or a later rejection goes to `failed`. Answers false when the step threw. */
function settle(step: () => unknown, failed: (error: unknown) => void): boolean {
  try {
    const result = step();
    if (isThenable(result)) result.then(undefined, failed);
    return true;
  } catch (error) {
    failed(error);
    return false;
  }
}

/**
 * Write one message to a child and flush it. `onFailed` runs once, whether the write throws now or its promise
 * rejects later, so a caller that answers "the agent is not running" on a failed write answers it either way.
 * Answers false when the write failed at once.
 */
export function writeToChild(sink: ChildInput, text: string, onFailed?: (error: unknown) => void): boolean {
  let failed = false;
  const fail = (error: unknown) => {
    if (failed) return;
    failed = true;
    // A callback that throws must not become a rejection of its own (it runs inside the write's promise chain).
    try {
      onFailed?.(error);
    } catch {}
  };
  return settle(() => sink.write(text), fail) && settle(() => sink.flush?.(), fail);
}

/** Close a child's stdin; a child already gone is not an error here (its exit is reported where it is watched). */
export function closeChildInput(sink: ChildInput): void {
  settle(() => sink.end(), () => {});
}

/**
 * Hand a command its whole input on stdin and close it. A command that exits before reading its input (gh signed
 * out, a bad flag) closes the pipe; its exit code and stderr are the answer, so the write's failure is dropped. A
 * write can only fail when the command closed its input before the end, and gh reads `--input -` to its end before
 * it sends anything, so a write error never stands for a send that worked.
 */
export function writeInputAndClose(sink: ChildInput, input: string): void {
  settle(() => sink.write(input), () => {});
  closeChildInput(sink);
}
