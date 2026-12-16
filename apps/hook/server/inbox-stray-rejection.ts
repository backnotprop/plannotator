/**
 * The long-lived Inbox process and a stray unhandled promise rejection.
 *
 * Bun ends a process with exit code 1 on a promise rejection nobody handles.
 * The Inbox runs for days and nothing restarts it for most people, so one such
 * rejection (a background job's bug) would take the whole Inbox down. Once the
 * Inbox serves, its CLI entry (inbox-command.ts `serveInbox`) installs this
 * listener: it writes the rejection to inbox/inbox.log and the Inbox goes on.
 *
 * Only the Inbox's CLI entry installs it, never `@plannotator/server/inbox`:
 * tests that start an Inbox in their own process still fail on such a
 * rejection, and the plan, review and annotate servers are unchanged. There
 * is no `uncaughtException` listener: a synchronous throw still ends the
 * process.
 *
 * The listener never throws (a throw inside it would end the process too), and
 * it writes a bounded number of lines: one per distinct message a minute, at
 * most PER_HOUR an hour, and a count of the ones it left out.
 */
import { appendFileSync, fstatSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { inspect } from "node:util";

const SAME_MESSAGE_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const PER_HOUR = 20;
const MESSAGE_MAX = 500;
const STACK_MAX = 4_000;
/** How many distinct messages it remembers for the per-minute limit. */
const KEYS_MAX = 200;

export type StrayRejectionOptions = {
  /** Writes one entry (one or more lines, no trailing newline). */
  write: (text: string) => void;
  now?: () => number;
  sameMessageMs?: number;
  perHour?: number;
};

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** What was rejected, on one line, and its stack when it has one. Never throws. */
export function describeRejection(reason: unknown): { message: string; stack: string | null } {
  let message: string;
  let stack: string | null = null;
  try {
    if (reason instanceof Error) {
      message = `${reason.name}: ${reason.message}`;
      stack = typeof reason.stack === "string" && reason.stack ? reason.stack : null;
    } else if (typeof reason === "string") {
      message = reason;
    } else {
      message = inspect(reason, { depth: 2, breakLength: Infinity });
    }
  } catch {
    try {
      message = Object.prototype.toString.call(reason);
    } catch {
      message = "(a value that could not be read)";
    }
  }
  // Cut first: a reason can be megabytes, and this runs for the rejections it leaves out too.
  message = clip(message.slice(0, MESSAGE_MAX * 2).replace(/\s*\n\s*/g, " ").trim() || "(empty)", MESSAGE_MAX);
  if (stack) {
    // Its frames only: the stack's first lines repeat the message.
    const frames = stack.split("\n").filter((line) => line.trim().startsWith("at "));
    stack = frames.length ? clip(frames.map((line) => `    ${line.trim()}`).join("\n"), STACK_MAX) : null;
  }
  return { message, stack };
}

/** The `unhandledRejection` listener: writes a bounded log of what was rejected, and never throws. */
export function strayRejectionListener(options: StrayRejectionOptions): (reason: unknown) => void {
  const now = options.now ?? Date.now;
  const sameMessageMs = options.sameMessageMs ?? SAME_MESSAGE_MS;
  const perHour = options.perHour ?? PER_HOUR;
  const lastWritten = new Map<string, number>();
  let hourStart = Number.NEGATIVE_INFINITY;
  let writtenThisHour = 0;
  let suppressed = 0;
  return (reason) => {
    try {
      const at = now();
      if (at - hourStart >= HOUR_MS) {
        hourStart = at;
        writtenThisHour = 0;
      }
      const { message, stack } = describeRejection(reason);
      const last = lastWritten.get(message);
      if ((last !== undefined && at - last < sameMessageMs) || writtenThisHour >= perHour) {
        suppressed++;
        return;
      }
      if (lastWritten.size >= KEYS_MAX) {
        for (const [key, when] of lastWritten) if (at - when >= sameMessageMs) lastWritten.delete(key);
        if (lastWritten.size >= KEYS_MAX) lastWritten.clear();
      }
      lastWritten.set(message, at);
      writtenThisHour++;
      const lines: string[] = [];
      if (suppressed > 0) lines.push(`… suppressed ${suppressed} more unhandled promise rejection${suppressed === 1 ? "" : "s"} before this one.`);
      suppressed = 0;
      lines.push(`[${new Date(at).toISOString()}] Unhandled promise rejection; the Inbox kept running: ${message}`);
      if (stack) lines.push(stack);
      options.write(lines.join("\n"));
    } catch {
      // Never a throw from here: it would end the process this listener keeps.
    }
  };
}

/**
 * Writes an entry to stderr, and to `logFile` unless stderr is that file
 * already (a detached Inbox or the login item's start write their output
 * there). Best effort.
 */
export function inboxLogAndStderr(logFile: string): (text: string) => void {
  return (text) => {
    const entry = `${text}\n`;
    let stderrIsLog = false;
    try {
      const err = fstatSync(2);
      const log = statSync(logFile);
      stderrIsLog = err.dev === log.dev && err.ino === log.ino;
    } catch {
      // No log file yet, or no stderr to look at: write both.
    }
    try {
      process.stderr.write(entry);
    } catch {
      // Stderr closed: the log file still has it.
    }
    if (stderrIsLog) return;
    try {
      mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
      appendFileSync(logFile, entry, { mode: 0o600 });
    } catch {
      // The line is lost; the Inbox goes on.
    }
  };
}

let installed = false;

/** Installs the listener once per process; later calls do nothing. Answers whether this call installed it. */
export function keepRunningThroughStrayRejections(write: (text: string) => void): boolean {
  if (installed) return false;
  installed = true;
  process.on("unhandledRejection", strayRejectionListener({ write }));
  return true;
}

/**
 * What the Inbox's CLI entry (inbox-command.ts `serveInbox`) calls once it
 * serves: the listener, writing to `logFile` (`<inbox dir>/inbox.log`).
 *
 * Under the test sandbox only (`PLANNOTATOR_TEST_SANDBOX`), with
 * `PLANNOTATOR_TEST_STRAY_REJECTION=1`, it then leaves one promise rejection
 * unhandled shortly after, so a test can prove a running Inbox outlives one
 * (inbox-stray-rejection-cli.test.ts). Anywhere else that variable does nothing.
 */
export function keepServingThroughStrayRejections(logFile: string, env: NodeJS.ProcessEnv = process.env): void {
  keepRunningThroughStrayRejections(inboxLogAndStderr(logFile));
  if (!env.PLANNOTATOR_TEST_SANDBOX || env.PLANNOTATOR_TEST_STRAY_REJECTION !== "1") return;
  setTimeout(() => void Promise.reject(new Error("stray rejection asked for by the test sandbox")), 200);
}
