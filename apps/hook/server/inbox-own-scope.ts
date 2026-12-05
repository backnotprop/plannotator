/**
 * The detached Inbox in a systemd scope of its own, on Linux.
 *
 * A systemd unit that is stopped kills every process in it, and T3 Code stops
 * each thread's scope (`app-t3code.slice/…/t3code-claude-<id>.scope`) minutes
 * after a turn. The detached Inbox has its own session (`detached: true`), so
 * the process-group kill that comes with it misses it, but it stayed in the
 * scope of the agent that started it and was stopped with that scope. So when
 * the starter runs in a unit other than a login session, the Inbox starts in a
 * scope of its own through `systemd-run --user --scope`, falling back to the
 * plain start when that fails. The same rule as the Claude Code mod's launch
 * wrapper (`LAUNCH_SCRIPT` in apps/hook/hooks/mod/launch.ts): a login session
 * (`session-*.scope`), another OS or an unreadable /proc/self/cgroup keeps the
 * plain start, since a scope in the user manager would not outlive logout.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

function ownCgroup(): string | null {
  if (process.platform !== "linux") return null;
  try {
    return readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return null;
  }
}

// Runs inside the new scope. systemd-run (254 and later) expands `${NAME}`,
// `$$` and a word that is `$NAME` in the command it runs, so the marker and the
// Inbox's argv never go on its command line: they travel in
// PLANNOTATOR_SCOPE_ARG_<n> and are put back here as "$@". This text sits in
// single quotes and must never hold a single quote, `${` or `$$`.
const SCOPE_WORKER = [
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

/**
 * `$1` is a marker file the scoped start creates; the Inbox's argv follows.
 * Exits 0 once the Inbox runs in its scope; when systemd-run ends without
 * starting it, runs it here instead (the marker keeps a start that did happen
 * from running twice).
 */
export const INBOX_SCOPE_LAUNCH = [
  'marker=$1',
  'n=0',
  'for a in "$@"; do export "PLANNOTATOR_SCOPE_ARG_$n=$a"; n=$((n + 1)); done',
  'export PLANNOTATOR_SCOPE_ARGC=$n',
  `systemd-run --user --scope --quiet --collect -- /bin/sh -c '${SCOPE_WORKER}' plannotator-inbox-scope &`,
  'runner=$!',
  'while kill -0 "$runner" 2>/dev/null; do',
  '  if [ -e "$marker" ]; then rm -f "$marker"; exit 0; fi',
  '  sleep 0.05',
  'done',
  'if [ -e "$marker" ]; then rm -f "$marker"; exit 0; fi',
  'i=0',
  'while [ "$i" -lt "$n" ]; do unset "PLANNOTATOR_SCOPE_ARG_$i"; i=$((i + 1)); done',
  'unset PLANNOTATOR_SCOPE_ARGC',
  'shift',
  'exec "$@"',
].join("\n");

/**
 * The argv that starts the detached Inbox: `argv` itself, or, in a unit other
 * than a login session, `argv` through INBOX_SCOPE_LAUNCH with its marker in
 * `dir`. `cgroup` is /proc/self/cgroup's text (null off Linux); tests pass it.
 */
export function detachedInboxArgv(argv: readonly string[], dir: string, cgroup: string | null = ownCgroup()): string[] {
  if (!inStoppableUnit(cgroup)) return [...argv];
  return ["/bin/sh", "-c", INBOX_SCOPE_LAUNCH, "plannotator-inbox-launch", join(dir, `.scope-started-${randomUUID()}`), ...argv];
}
