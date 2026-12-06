/**
 * A process in a systemd scope of its own, on Linux.
 *
 * A systemd unit that is stopped kills every process in it (KillMode's
 * default, control-group). So a process that must outlive whatever started it
 * starts in a scope of its own through `systemd-run --user --scope` when its
 * starter runs in a unit other than a login session: the detached Inbox
 * (apps/hook/server/inbox-own-scope.ts), and the Inbox's Claude Code calls,
 * any of which may start the person's shared Claude supervisor
 * (inbox-launch-claude.ts). A login session (`session-*.scope`), another OS or
 * an unreadable /proc/self/cgroup keeps the plain start, since a scope in the
 * user manager would not outlive logout. The same rule as the Claude Code
 * mod's launch wrapper (`LAUNCH_SCRIPT` in apps/hook/hooks/mod/launch.ts).
 */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentEnvironment, AgentRunResult } from "./inbox-agents";

/** Whether /proc/self/cgroup's text puts this process in a unit other than a login session. */
export function inStoppableUnit(cgroup: string | null): boolean {
  let unit = false;
  for (const line of (cgroup ?? "").split("\n")) {
    if (!line.startsWith("0::") && !line.includes(":name=systemd:")) continue;
    if (/^session-.*\.scope$/.test(line.slice(line.lastIndexOf("/") + 1))) return false;
    unit = true;
  }
  return unit;
}

/** This process's /proc/self/cgroup, or null off Linux or when it can't be read. */
export function ownCgroup(): string | null {
  if (process.platform !== "linux") return null;
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return null;
  }
}

// Runs inside the new scope. systemd-run (254 and later) expands `${NAME}`,
// `$$` and a word that is `$NAME` in the command it runs, so the marker and the
// argv never go on its command line: they travel in PLANNOTATOR_SCOPE_ARG_<n>
// and are put back here as "$@". This text sits in single quotes and must
// never hold a single quote, `${` or `$$`.
export const SCOPE_WORKER = [
  'n=$PLANNOTATOR_SCOPE_ARGC; i=0',
  'set --',
  'while [ "$i" -lt "$n" ]; do',
  '  eval "set -- \\"\\$@\\" \\"\\$PLANNOTATOR_SCOPE_ARG_$i\\""',
  '  unset "PLANNOTATOR_SCOPE_ARG_$i"',
  '  i=$((i + 1))',
  'done',
  'unset PLANNOTATOR_SCOPE_ARGC',
  'marker=$1; shift',
  ': > "$marker" || exit 1',
  'exec "$@"',
].join("\n");

/** The env that carries `words` (the marker first, then the argv) into SCOPE_WORKER. */
export function scopeWordsEnv(words: readonly string[]): Record<string, string> {
  const env: Record<string, string> = { PLANNOTATOR_SCOPE_ARGC: String(words.length) };
  words.forEach((word, i) => (env[`PLANNOTATOR_SCOPE_ARG_${i}`] = word));
  return env;
}

/**
 * `e.run(argv, options)`, in a systemd scope of its own when `cgroup` puts this process in a unit other than a login
 * session and `systemd-run` is on the run's PATH; otherwise exactly `e.run(argv, options)`. systemd-run execs the
 * command in place, so its stdout, stderr, exit code and pid are the command's own. SCOPE_WORKER makes a marker in
 * `markerDir` just before it execs the command: when the scoped run ends without one (no user manager, a refused
 * scope, any systemd-run exit before the exec), the command never ran, and it runs plainly instead (`fellBack` says
 * why), so a start never fails for want of a scope and never runs twice. The marker must be where both this process
 * and the scope see the same file (a data dir, not a private /tmp).
 */
export async function runInOwnScope(
  e: AgentEnvironment,
  argv: readonly string[],
  options: Parameters<AgentEnvironment["run"]>[1],
  scope: { cgroup: string | null; markerDir: string; fellBack?: (line: string) => void },
): Promise<AgentRunResult> {
  const systemdRun = inStoppableUnit(scope.cgroup) ? e.which("systemd-run") : null;
  if (!systemdRun) return e.run(argv, options);
  const marker = join(scope.markerDir, `.scope-started-${randomUUID()}`);
  const scoped = await e.run([systemdRun, "--user", "--scope", "--quiet", "--collect", "--", "/bin/sh", "-c", SCOPE_WORKER, "plannotator-scope"], {
    ...options,
    env: { ...options.env, ...scopeWordsEnv([marker, ...argv]) },
  });
  if (existsSync(marker)) {
    rmSync(marker, { force: true });
    return scoped;
  }
  scope.fellBack?.(`systemd-run exited ${scoped.exitCode}${scoped.timedOut ? " (timed out)" : ""} before ${argv[0]} ran (${scoped.stderr.trim().split("\n")[0] ?? ""}); ran it without a scope of its own`);
  return e.run(argv, options);
}
