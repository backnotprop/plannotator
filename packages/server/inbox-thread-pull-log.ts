/**
 * The Inbox's own log line (inbox.log) for a thread's PR that could not be read
 * (inbox-thread-pulls.ts). A PR's state once read "unknown" for hours on one
 * computer and nothing said why: a failed read was logged nowhere, and its
 * reason reached only the card of a window that had it open. Now each change
 * of why a PR is not read writes one line: when a problem appears, changes
 * (the rate-limit hold growing counts) or clears. Never one per poll.
 *
 * The line names the PR as owner/repo#number and its host, the problem's code
 * (`tool.signed_out`, `tool.rate_limited`, …) or, for a failure that sets no
 * problem, which one it was (`ThreadPullSilentFailure`), and the private
 * detail the reader keeps (the tool's exit, time and last line), cut and with
 * anything token-like taken out (`cleanLogLine`). Nothing here is shown to the
 * person or to an agent.
 */

import type { ProblemDiag } from "@plannotator/core/problem";
import { cleanLogLine } from "./cf-ready";

/** A failed read that sets no problem (the card shows none): which one it was. */
export type ThreadPullSilentFailure =
  /** The read threw (not a refused slot). */
  | "read_threw"
  /** The reads' queue was full or stalled: the batch was refused a slot. */
  | "slot_refused"
  /** The lookup of why the read failed threw. */
  | "reason_threw"
  /** gh answered for the repository, with no PR at that number. */
  | "no_entry"
  /** The stored key does not match the PR's URL. */
  | "key_mismatch"
  /** The card (GitLab, Bitbucket) answered with no state, or failed with no tool to name. */
  | "card_failed";

/** What the log compares: a line is written only when this changes. Null: read, nothing wrong. */
export function threadPullLogState(problem: { code: string } | null | undefined, silent: ThreadPullSilentFailure | null, holdMs: number | null): string | null {
  if (problem) return holdMs ? `${problem.code} hold ${holdMs}` : problem.code;
  return silent ? `silent ${silent}` : null;
}

/** "o/r#3 on github.com" from a key like `github.com/o/r#3` or `gitlab.com/acme/api#3:pull`. */
function pullOf(key: string): string {
  const m = /^([^/\s]+)\/([^#\s]+)#(\d+)(?::pull)?$/.exec(key);
  return m ? `${m[2]}#${m[3]} on ${m[1]}` : cleanLogLine(key).slice(0, 200);
}

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

/**
 * One log line, or null when nothing changed. `before` and `now` are `threadPullLogState`s.
 * Shape: `Inbox: PR o/r#3 on github.com not read: tool.rate_limited (hold 120 s); exit 1 after 812 ms: "<last line>"`,
 * `Inbox: PR o/r#3 on github.com not read: no problem set (slot_refused)`, `Inbox: PR o/r#3 on github.com read again (was tool.signed_out)`.
 */
export function threadPullLogLine(input: {
  key: string;
  before: string | null;
  now: string | null;
  problem: { code: string } | null | undefined;
  silent: ThreadPullSilentFailure | null;
  holdMs: number | null;
  diag: ProblemDiag | null | undefined;
}): string | null {
  if (input.before === input.now) return null;
  const pull = pullOf(input.key);
  if (input.now === null) return `Inbox: PR ${pull} read again (was ${(input.before ?? "").replace(/ hold \d+$/, "").replace(/^silent /, "")})`;
  const why = input.problem ? `${input.problem.code}${input.holdMs ? ` (hold ${seconds(input.holdMs)})` : ""}` : `no problem set (${input.silent})`;
  const diag = input.diag;
  const ran = diag && (diag.exit !== null || diag.ms !== null || diag.last_line)
    ? `; exit ${diag.exit ?? "?"}${diag.ms !== null ? ` after ${diag.ms} ms` : ""}${diag.last_line ? `: "${cleanLogLine(diag.last_line).replace(/"/g, "'")}"` : ""}`
    : "";
  return `Inbox: PR ${pull} not read: ${why}${ran}`;
}
