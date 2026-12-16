/**
 * How a pull request list read (the person's own lists, or Others) fails calmly (inbox-pulls.ts):
 *
 * - A failed read is tried again after a backoff that grows with each failure in a row (`INBOX_PULLS_BACKOFF_MS`: 30 s,
 *   1 min, 2 min, then every 5 min) and starts over after a read that answers.
 * - A forced refresh (the window's `refresh=1`: its focus came back, or the person asked) reads during a backoff at
 *   most once per `INBOX_PULLS_FORCE_GAP_MS`.
 * - The window is told a list is failing only when that is sustained: `INBOX_PULLS_FAILING_AFTER` failures in a row
 *   and no good answer newer than `INBOX_PULLS_GOOD_RECENT_MS`. While the last good answer is recent it is shown with
 *   no word of the failure. With no answer at all, the first failure is told: the list would otherwise read as
 *   "Nothing open", which is not true.
 * - Each failure writes one line to the Inbox's own log (`healthLogLine`): which list, the host, the error's kind, how
 *   long the read took, and the step of the backoff. Never a title or anything a read answered.
 */

export const INBOX_PULLS_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;
export const INBOX_PULLS_FAILING_AFTER = 3;
export const INBOX_PULLS_GOOD_RECENT_MS = 10 * 60_000;
export const INBOX_PULLS_FORCE_GAP_MS = 60_000;

export type PullsReadError = "rate_limited" | "unavailable";

/** One list's failures in a row. */
export interface ReadHealth {
  error: PullsReadError | null;
  failedAt: number;
  /** Failed reads in a row; 0 after one that answered. */
  failures: number;
  /** When a forced refresh last read during a backoff. */
  forcedAt: number;
}

export const freshHealth = (): ReadHealth => ({ error: null, failedAt: 0, failures: 0, forcedAt: 0 });

/** How long after the last failure the next read waits. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return INBOX_PULLS_BACKOFF_MS[Math.min(failures, INBOX_PULLS_BACKOFF_MS.length) - 1]!;
}

/**
 * Whether the backoff lets a read run now. `forced`: a refresh the window asked for, which may read during a backoff
 * once per `INBOX_PULLS_FORCE_GAP_MS` (and is counted here when it does).
 */
export function backoffAllows(health: ReadHealth, now: number, forced: boolean): boolean {
  if (health.failures === 0 || now - health.failedAt >= backoffMs(health.failures)) return true;
  if (!forced || now - health.forcedAt < INBOX_PULLS_FORCE_GAP_MS) return false;
  health.forcedAt = now;
  return true;
}

export function noteFailure(health: ReadHealth, now: number, error: PullsReadError): void {
  health.error = error;
  health.failedAt = now;
  health.failures += 1;
}

export function noteSuccess(health: ReadHealth): void {
  health.error = null;
  health.failures = 0;
  health.failedAt = 0;
}

/**
 * The error the window is told of, or null: only a sustained failure, or one with nothing at all to show. `answerAt`:
 * the shown answer's time, null when it does not stand for this list (another set of repositories, or kept from
 * before a restart and older than `INBOX_PULLS_GOOD_RECENT_MS`): a failure is then told at once.
 */
export function reportedError(health: ReadHealth, answerAt: number | null, now: number): PullsReadError | null {
  if (!health.error) return null;
  if (answerAt === null) return health.error;
  if (health.failures < INBOX_PULLS_FAILING_AFTER) return null;
  return now - answerAt > INBOX_PULLS_GOOD_RECENT_MS ? health.error : null;
}

/** The time `reportedError` takes for a shown answer (see there): null when it does not stand for the list asked. */
export function reportedAnswerAt(answer: { at: number; repos: string; restored?: true } | null, reposKey: string, now: number): number | null {
  if (!answer || answer.repos !== reposKey) return null;
  return answer.restored && now - answer.at > INBOX_PULLS_GOOD_RECENT_MS ? null : answer.at;
}

/** What went wrong, in a word for the log: from the runner's answer, never its output. */
export function failureKind(result: { exitCode: number; stderr: string; timedOut?: boolean } | null, error: PullsReadError): string {
  if (!result) return "threw";
  if (result.timedOut || /\btimed out\b/.test(result.stderr)) return "timeout";
  if (error === "rate_limited") return "rate_limited";
  if (result.exitCode === 0) return "bad_answer";
  if (result.exitCode === 127) return "cli_missing";
  const m = /\bHTTP (\d{3})\b/.exec(result.stderr);
  return m ? `http_${m[1]}` : `exit_${result.exitCode}`;
}

/**
 * The log line for a failed read: `Inbox: pull requests (others) on github.com not read: timeout after 15003 ms;
 * failure 2 in a row, next try in 60 s` (`partial`: a later page failed, the pages before it kept). Names no PR and
 * nothing the forge answered.
 */
export function healthLogLine(input: { list: "own" | "others"; host: string; kind: string; ms: number; health: ReadHealth; partial?: boolean; groups?: number; details?: { missing: number; of: number } }): string {
  const host = input.host.replace(/[^A-Za-z0-9.:-]/g, "").slice(0, 120);
  if (input.details) return `Inbox: pull requests (${input.list}) on ${host}: the details of ${input.details.missing} of ${input.details.of} not read (${input.kind} after ${Math.round(input.ms)} ms); those rows keep their last`;
  if (input.groups) return `Inbox: pull requests (${input.list}) on ${host} read in part: ${input.groups} search${input.groups === 1 ? "" : "es"} failed (${input.kind} after ${Math.round(input.ms)} ms); their repositories keep their last rows`;
  if (input.partial) return `Inbox: pull requests (${input.list}) on ${host} read in part: a later page failed (${input.kind} after ${Math.round(input.ms)} ms); the pages before it are kept`;
  const next = Math.round(backoffMs(input.health.failures) / 1000);
  return `Inbox: pull requests (${input.list}) on ${host} not read: ${input.kind} after ${Math.round(input.ms)} ms; failure ${input.health.failures} in a row, next try in ${next} s`;
}
