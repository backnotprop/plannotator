/**
 * A fake `claude` for the Accounts tests: a shell script in a folder of its own, which a test gives the Inbox as its
 * whole PATH, so no test can reach the real Claude Code or a real login. It answers only the usage read
 * (inbox-claude-usage.ts), one answer per account: Main (no `CLAUDE_CONFIG_DIR`) is `main`, an added account is its
 * folder's id (`<data dir>/accounts/claude/<id>`, listed with `writeAccountFolders`). Node-safe (the e2e specs run
 * under node). POSIX only, like the specs.
 *
 * Each run appends the account it was for to `calls.log`. The answers can change between reads: call
 * `writeFakeClaude` again. Its files are replaced by rename, so a run never reads one half-written, and a run takes
 * its answer when it starts, in one read. An account with no answer prints nothing, as a Claude Code that never
 * answered. Anything but the usage read (`claude -p …`) exits 2.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** One usage window as Claude Code reports it: percent used, and when it resets. */
export interface FakeClaudeWindow {
  pct: number;
  resetsAt: string;
}

export type FakeClaudeAnswer =
  | { signedIn: { plan?: string; email?: string; fiveHour?: FakeClaudeWindow | null; sevenDay?: FakeClaudeWindow | null; opus?: FakeClaudeWindow | null; sonnet?: FakeClaudeWindow | null }; delay?: number }
  /** No saved login in that folder. */
  | { signedOut: true; delay?: number }
  /** Billed per token: an `ANTHROPIC_API_KEY`. */
  | { apiKey: true; delay?: number }
  /** Exactly this on stdout, and this exit code. */
  | { stdout: string; exit?: number; delay?: number }
  /** Never answers: appends to `ticks` every 50 ms until it is killed. */
  | { hang: true };

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

function replaceFile(file: string, content: string, mode: number) {
  const temp = `${file}.tmp`;
  writeFileSync(temp, content);
  chmodSync(temp, mode);
  renameSync(temp, file);
}

const line = (id: string, response: unknown) => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
const limit = (window: FakeClaudeWindow | null | undefined) => (window ? { utilization: window.pct, resets_at: window.resetsAt } : null);

/** What Claude Code prints for that answer (its two control responses), as `claude -p --output-format stream-json` does. */
export function fakeClaudeStdout(answer: Exclude<FakeClaudeAnswer, { hang: true }>): string {
  if ('stdout' in answer) return answer.stdout;
  if ('signedIn' in answer) {
    const { plan = 'max', email, fiveHour = null, sevenDay = null, opus = null, sonnet = null } = answer.signedIn;
    return [
      line('init', { account: { tokenSource: 'claude.ai', ...(email ? { email } : {}) } }),
      line('usage', { subscription_type: plan, rate_limits_available: true, rate_limits: { five_hour: limit(fiveHour), seven_day: limit(sevenDay), seven_day_opus: limit(opus), seven_day_sonnet: limit(sonnet) } }),
    ].join('\n');
  }
  const account = 'apiKey' in answer ? { tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY' } : { tokenSource: 'none' };
  return [line('init', { account }), line('usage', { subscription_type: null, rate_limits_available: false, rate_limits: null })].join('\n');
}

/** Write (or replace) the fake in `dir`, made if missing, with an answer per account. Returns `dir`, the PATH to give the Inbox. */
export function writeFakeClaude(dir: string, answers: Record<string, FakeClaudeAnswer>): string {
  mkdirSync(join(dir, 'answers'), { recursive: true });
  for (const [key, answer] of Object.entries(answers)) {
    // One file, its mode on the first line and the text after it, so a run never takes one answer's text with another's exit.
    const mode = 'hang' in answer ? 'hang 0' : `${answer.delay ?? 0} ${'exit' in answer ? (answer.exit ?? 0) : 0}`;
    replaceFile(join(dir, 'answers', key), `${mode}\n${'hang' in answer ? '' : fakeClaudeStdout(answer)}`, 0o644);
  }
  replaceFile(
    join(dir, 'claude'),
    [
      '#!/bin/sh',
      // Only the usage read: anything else (a sign-in, a sign-out) is not this fake's to answer.
      '[ "$1" = -p ] || exit 2',
      'key=main',
      '[ -n "$CLAUDE_CONFIG_DIR" ] && key=$(/usr/bin/basename "$CLAUDE_CONFIG_DIR")',
      `printf '%s\\n' "$key" >> ${quoted(join(dir, 'calls.log'))}`,
      `answer=${quoted(join(dir, 'answers'))}/$key`,
      '[ -f "$answer" ] || exit 0',
      'all=$(/bin/cat "$answer")',
      'set -- $(printf \'%s\\n\' "$all" | /usr/bin/head -n 1)',
      'out=$(printf \'%s\\n\' "$all" | /usr/bin/tail -n +2)',
      `[ "$1" = hang ] && { while kill -0 ${process.pid} 2>/dev/null; do printf . >> ${quoted(join(dir, 'ticks'))}; /bin/sleep 0.05; done; exit 0; }`,
      '[ "$1" != 0 ] && /bin/sleep "$1"',
      // A subshell: a closed pipe ends only it, and the run still goes on to its end.
      `(printf '%s\\n' "$out")`,
      'exit "$2"',
      '',
    ].join('\n'),
    0o755,
  );
  return dir;
}

/** No `claude` in `dir` any more: not installed. */
export function removeFakeClaude(dir: string): void {
  rmSync(join(dir, 'claude'), { force: true });
}

/** The account each run was for (`main` or a folder id), oldest first. */
export function fakeClaudeCalls(dir: string): string[] {
  const file = join(dir, 'calls.log');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

/** How many ticks a hanging fake has made. */
export function fakeClaudeTicks(dir: string): number {
  const file = join(dir, 'ticks');
  return existsSync(file) ? readFileSync(file, 'utf8').length : 0;
}

/** List added accounts in `dataDir` (`inbox/accounts.json`) and make their empty folders, as Add leaves them. */
export function writeAccountFolders(dataDir: string, accounts: { id: string; name: string }[]): void {
  mkdirSync(join(dataDir, 'inbox'), { recursive: true });
  for (const account of accounts) mkdirSync(join(dataDir, 'accounts', 'claude', account.id), { recursive: true });
  writeFileSync(join(dataDir, 'inbox', 'accounts.json'), JSON.stringify({ claude: accounts.map((account) => ({ ...account, addedAt: '2026-12-14T00:00:00.000Z' })) }));
}
