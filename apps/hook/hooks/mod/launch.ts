/**
 * Starting the `plannotator` CLI detached, and reading what it leaves behind.
 *
 * `$.process.run` is one shot and ends at ten minutes, so it cannot hold a
 * review open. It runs a tiny shell wrapper instead that starts the CLI in
 * the background with every stream on a file and returns at once. The CLI
 * itself does the rest through files in the launch directory:
 *
 *   stdin        what the CLI reads on stdin (plan JSON, the last message)
 *   ready        PLANNOTATOR_READY_FILE: one JSON line { url, isRemote, port, target? } once listening
 *   result.json  PLANNOTATOR_HOST_RESULT_FILE: the decision record, written atomically
 *   stdout/stderr  the CLI's own output (startup errors land in stderr)
 *   pid          the CLI's pid, for the liveness check
 *   exit         the CLI's exit code, written after it exits
 *   scope-started  Linux: the CLI's own systemd scope began (a failing systemd-run must not launch it twice)
 *   revision.json / revision.json.ack   plan revisions pushed into an open review
 *   messages.json  PLANNOTATOR_HOST_MESSAGES_FILE: `last`'s recent assistant messages, for the picker
 *   watcher.json   which Claude Code process watches this launch (`{ owner, at, touchedAt }`, a heartbeat)
 *   settled/by     the claim: made (mkdir) by the one process that settles the launch, naming it
 *
 * No listener in the mod: it looks at these files on a timer.
 */

import type { SessionKind } from './delivery'
import { isAbsolutePath, trimTrailingSeparators } from './paths'
import { onWindows, shellArgv } from './shell'
import { splitShellWords } from './shell-words'
import { PLAN_APPROVALS_DIR } from './plan'
import { looksLikeFilePath, plannotatorBundleSubject, plannotatorTargetSubject, type PlannotatorTarget } from './tool'

const LAUNCH_WORKER = [
  '  nohup "$@" < "$dir/stdin" > "$dir/stdout" 2> "$dir/stderr" &',
  '  child=$!',
  '  echo "$child" > "$dir/pid"',
  '  wait "$child"',
  '  code=$?',
  '  echo "$code" > "$dir/exit.tmp" && mv "$dir/exit.tmp" "$dir/exit"',
]

// The scoped shell must keep the waiter with the CLI, so the exit file survives too.
// systemd-run (254 and later) expands `$NAME`, `${NAME}` and `$$` in the command
// it runs, so the launch directory and the CLI argv never go on its command
// line: they travel in PLANNOTATOR_SCOPE_ARG_<n> (environment is passed through
// unexpanded) and are put back, byte for byte, as "$@" here. This text sits in
// single quotes in LAUNCH_SCRIPT and systemd-run reads it as a word, so it must
// never contain a single quote, `${` or `$$` (launch.test.ts checks).
export const SCOPED_WORKER = [
  'n=$PLANNOTATOR_SCOPE_ARGC; i=0',
  'set --',
  'while [ "$i" -lt "$n" ]; do',
  '  eval "set -- \\"\\$@\\" \\"\\$PLANNOTATOR_SCOPE_ARG_$i\\""',
  '  unset "PLANNOTATOR_SCOPE_ARG_$i"',
  '  i=$((i + 1))',
  'done',
  'unset PLANNOTATOR_SCOPE_ARGC',
  'dir=$1; shift',
  ': > "$dir/scope-started" || exit 1',
  ...LAUNCH_WORKER,
].join('\n')

/**
 * The wrapper. `$1` is the launch directory; the CLI argv follows.
 *
 * On Linux, when the wrapper runs in some unit other than a login session
 * (T3 Code's per-thread scope, a user service, a desktop app's scope), a
 * manager may stop that unit and kill everything in it, so the CLI starts in a
 * scope of its own through `systemd-run`, falling back to the plain launch when
 * that fails. In a login session (`session-*.scope`: SSH, a console, screen or
 * tmux started there) or when /proc/self/cgroup cannot be read, it takes the
 * plain launch exactly as before: a server there survives logout, which a
 * scope in the user manager would not without lingering.
 * PLANNOTATOR_MOD_CGROUP_FILE stands in for /proc/self/cgroup in tests.
 */
export const LAUNCH_SCRIPT = [
  'dir=$1; shift',
  '(',
  "  trap '' HUP",
  '  scoped=',
  '  if [ "$(uname -s 2>/dev/null)" = Linux ] && command -v systemd-run >/dev/null 2>&1; then',
  '    cg=${PLANNOTATOR_MOD_CGROUP_FILE:-/proc/self/cgroup}',
  '    if [ -r "$cg" ]; then',
  '      while IFS= read -r line; do',
  '        case $line in',
  '          0::*|*:name=systemd:*) case ${line##*/} in session-*.scope) scoped=; break ;; *) scoped=1 ;; esac ;;',
  '        esac',
  '      done < "$cg"',
  '    fi',
  '  fi',
  '  if [ -n "$scoped" ]; then',
  '    rm -f "$dir/scope-started"',
  '    (',
  '      n=0',
  '      for a in "$dir" "$@"; do export "PLANNOTATOR_SCOPE_ARG_$n=$a"; n=$((n + 1)); done',
  '      export PLANNOTATOR_SCOPE_ARGC=$n',
  `      exec systemd-run --user --scope --quiet --collect -- /bin/sh -c '${SCOPED_WORKER}' plannotator-scope`,
  '    ) && exit 0',
  '    { [ -e "$dir/scope-started" ] || [ ! -e "$dir/stdin" ]; } && exit 0',
  '  fi',
  ...LAUNCH_WORKER,
  ') < /dev/null > /dev/null 2>&1 &',
].join('\n')

export const LAUNCH_FILES = {
  stdin: 'stdin',
  ready: 'ready',
  result: 'result.json',
  stdout: 'stdout',
  stderr: 'stderr',
  pid: 'pid',
  exit: 'exit',
  revision: 'revision.json',
  messages: 'messages.json',
  watcher: 'watcher.json',
  overflow: 'feedback.md',
} as const

/** The claim directory `claimArgv` makes, and the file in it naming the claimant. */
export const SETTLED_DIR = 'settled'
export const SETTLED_BY = 'settled/by'
/** A reopenable review's decision, taken under its claim (`takeResultArgv`). */
export const SETTLED_RESULT = 'settled/result.json'

export function fileIn(dir: string, name: keyof typeof LAUNCH_FILES): string {
  return `${dir}/${LAUNCH_FILES[name]}`
}

/** Polls for any of its arguments to exist, 100 ms apart, `$1` times. */
export const WAIT_SCRIPT = [
  'n=$1; shift',
  'i=0',
  'while [ "$i" -lt "$n" ]; do',
  '  for f in "$@"; do [ -e "$f" ] && exit 0; done',
  '  sleep 0.1',
  '  i=$((i+1))',
  'done',
  'exit 1',
].join('\n')

/** `$.process.run` argv that waits for any of `paths` for up to `timeoutMs`. */
export function waitArgv(paths: readonly string[], timeoutMs: number): string[] {
  return shellArgv('wait', WAIT_SCRIPT, 'plannotator-wait', [String(Math.max(1, Math.ceil(timeoutMs / 100))), ...paths])
}

/** `$.process.run` argv for a detached launch of `cliArgv` in `dir`. */
export function launchArgv(dir: string, cliArgv: readonly string[]): string[] {
  return shellArgv('launch', LAUNCH_SCRIPT, 'plannotator-launch', [dir, ...cliArgv])
}

/**
 * What only Plannotator writes into its data directory (`DATA_DIR_MARKERS`
 * in packages/shared/data-dir.ts; a hooks module imports only its own files,
 * so this is a copy, and tests/data-dir-mirrors.test.ts keeps it equal).
 */
export const DATA_DIR_MARKERS = ['history', 'sessions', 'drafts', 'inbox', 'claude-code-mod', 'install-flags.json'] as const

/**
 * The data directory, as the CLI resolves it (`getPlannotatorDataDir`):
 * `PLANNOTATOR_DATA_DIR` (with `~` expanded); else `~/.plannotator` when it
 * exists, unless it holds no Plannotator data while the XDG folder does
 * (a stray folder, #2305); else `$XDG_DATA_HOME/plannotator` when that is
 * absolute; else `~/.plannotator`. A relative `PLANNOTATOR_DATA_DIR`
 * (resolved against the CLI's cwd) is refused: the mod could not name the
 * same directory. `legacyHoldsData` / `xdgHoldsData` matter only when the
 * legacy folder exists (see `resolveDataDir`).
 */
export function dataDirOf(env: {
  home?: string
  dataDir?: string
  xdgDataHome?: string
  legacyExists?: boolean
  legacyHoldsData?: boolean
  xdgHoldsData?: boolean
}): string | null {
  const home = env.home?.replace(/[\\/]+$/, '')
  const custom = env.dataDir?.trim()
  if (custom) {
    if (custom === '~') return home ?? null
    if (custom.startsWith('~/') || custom.startsWith('~\\')) return home ? `${home}/${custom.slice(2)}` : null
    if (isAbsolutePath(custom)) return trimTrailingSeparators(custom)
    return null
  }
  if (!home) return null
  const legacy = `${home}/.plannotator`
  const xdgHome = env.xdgDataHome?.trim()
  const xdg = xdgHome && isAbsolutePath(xdgHome) ? `${xdgHome.replace(/[\\/]+$/, '')}/plannotator` : null
  if (env.legacyExists) return xdg && env.xdgHoldsData && !env.legacyHoldsData ? xdg : legacy
  return xdg ?? legacy
}

/** `dataDirOf`, with the folder checks it needs made through `exists` (only when the legacy folder exists and XDG is set). */
export async function resolveDataDir(
  env: { home?: string; dataDir?: string; xdgDataHome?: string },
  exists: (path: string) => Promise<boolean>,
): Promise<string | null> {
  const home = env.home?.replace(/[\\/]+$/, '')
  if (env.dataDir?.trim() || !home) return dataDirOf(env)
  const legacy = `${home}/.plannotator`
  const legacyExists = await exists(legacy)
  const xdgHome = env.xdgDataHome?.trim()
  if (!legacyExists || !xdgHome || !isAbsolutePath(xdgHome)) return dataDirOf({ ...env, legacyExists })
  const holdsData = async (dir: string) => {
    for (const entry of DATA_DIR_MARKERS) if (await exists(`${dir}/${entry}`)) return true
    return false
  }
  const xdg = `${xdgHome.replace(/\/+$/, '')}/plannotator`
  const xdgHoldsData = (await exists(xdg)) && (await holdsData(xdg))
  const legacyHoldsData = xdgHoldsData ? await holdsData(legacy) : true
  return dataDirOf({ ...env, legacyExists, xdgHoldsData, legacyHoldsData })
}

/**
 * Creates a launch directory owner-only (0700, and any parent it has to
 * create) before anything is written into it: it holds the plan or message on
 * stdin and the reviewer's feedback in stdout and result.json. Prints the
 * working directory the CLI will run in (the session's), which the mod
 * resolves relative targets against.
 */
export function privateDirArgv(dir: string): string[] {
  return shellArgv('mkdir', 'umask 077 && mkdir -p "$1" && chmod 700 "$1" && pwd', 'plannotator-mkdir', [dir])
}

/**
 * `/a/b/../c/./d` → `/a/c/d`, `C:\a\..\b` → `C:/b`, `\\srv\share\..\x` →
 * `//srv/share/x`: a drive or a UNC share stays the root (no symlinks resolved:
 * nothing is looked up).
 */
function normalizeAbsolute(path: string): string {
  const unc = /^\\\\([^\\/]+)[\\/]+([^\\/]+)/.exec(path)
  const root = unc ? `//${unc[1]}/${unc[2]}` : /^[A-Za-z]:/.test(path) ? path.slice(0, 2) : ''
  const out: string[] = []
  // A POSIX path splits on `/` alone: a backslash is an ordinary character in its names.
  for (const segment of path.slice(unc ? unc[0].length : root.length).split(root ? /[\\/]/ : '/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') out.pop()
    else out.push(segment)
  }
  if (unc) return out.length ? `${root}/${out.join('/')}` : root
  return `${root}/${out.join('/')}`
}

/** An absolute path word (`/a/b`, `@/a/b`), normalized; anything else (relative, `~`) is undefined. */
function absoluteWord(word: string): string | undefined {
  const path = word.replace(/^@/, '')
  return isAbsolutePath(path) ? normalizeAbsolute(path) : undefined
}

/**
 * The mod's own idea of what a launch shows, only for a CLI that predates
 * naming its target in the ready file and result record. It never guesses:
 * the CLI may resolve a bare or relative name somewhere else (it searches the
 * project) and reads prose around a review directory as words to ignore, so a
 * confidently wrong path would be worse than none. Only what the words state
 * exactly counts: a URL or PR URL, an absolute path, and a review with no
 * words at all (the session's directory, which the CLI reviews then). In
 * every other case there is no fallback and the message carries no Target
 * line from the mod.
 */
export function modTargetFor(
  kind: SessionKind,
  args: string | readonly string[],
  cwd: string | undefined,
): string | string[] | undefined {
  const all = wordsOf(args)
  const words: string[] = []
  for (let index = 0; index < all.length; index += 1) {
    const word = all[index] as string
    // `--base <ref>` / `--diff-type <id>` take a value that is not a target.
    if (word === '--base' || word === '--diff-type') {
      index += 1
      continue
    }
    if (!word.startsWith('-')) words.push(word)
  }
  switch (kind) {
    case 'plan':
    case 'last':
      return undefined
    case 'review': {
      const pr = words.find((word) => PR_URL.test(word))
      if (pr) return pr
      if (words.length === 0) return cwd && isAbsolutePath(cwd) ? normalizeAbsolute(cwd) : undefined
      return words.length === 1 ? absoluteWord(words[0] as string) : undefined
    }
    case 'annotate': {
      if (isSeveralFilePaths(words)) {
        const paths = [...new Set(words)].map(absoluteWord)
        return paths.every((path): path is string => path !== undefined) ? paths : undefined
      }
      if (words.length !== 1) return undefined
      const target = words[0] as string
      if (/^https?:\/\//i.test(target)) return target
      return absoluteWord(target)
    }
  }
}

/**
 * Removes a settled launch's files, keeping `feedback.md` (Claude reads it
 * later) and the directory when that file is there. Only names this module
 * wrote; never a glob. The claim (`settled/`) goes only with the directory:
 * while `feedback.md` keeps the directory, the claim keeps saying the launch
 * was settled. Files go first, `stdin` among them, so a claim made after this
 * started finds `stdin` gone and loses (`CLAIM_SCRIPT`).
 */
export function cleanupArgv(dir: string): string[] {
  const names = Object.entries(LAUNCH_FILES)
    .filter(([key]) => key !== 'overflow')
    .map(([, name]) => name)
  return shellArgv(
    'cleanup',
    [
      'dir=$1; shift',
      'for f in "$@"; do rm -f "$dir/$f"; done',
      `if [ ! -e "$dir/${LAUNCH_FILES.overflow}" ]; then rm -f "$dir/${SETTLED_BY}" "$dir/${SETTLED_RESULT}" "$dir/${SETTLED_DIR}/delivered" "$dir/${SETTLED_DIR}/reported"; rmdir "$dir/${SETTLED_DIR}" 2>/dev/null; rmdir "$dir" 2>/dev/null; fi`,
      'exit 0',
    ].join('\n'),
    'plannotator-cleanup',
    [dir, ...names, 'revision.json.ack', 'exit.tmp', 'scope-started'],
  )
}

/**
 * A reopenable review's decision, claimed: its record moves under the claim
 * (`settled/result.json`), so the next decision, which the CLI writes to the
 * same file while this one waits to go in, is never taken with it.
 */
export function takeResultArgv(dir: string): string[] {
  return ['/bin/sh', '-c', `mv -f "$1/${LAUNCH_FILES.result}" "$1/${SETTLED_RESULT}"`, 'plannotator-take-result', dir]
}

/**
 * A decision delivered for a review its tab may reopen (the review loop): its
 * claim goes, with the record taken under it, so the review's next decision
 * is claimed afresh.
 */
export function rearmArgv(dir: string): string[] {
  return ['/bin/sh', '-c', `rm -rf "$1/${SETTLED_DIR}"`, 'plannotator-rearm', dir]
}

/** Exit codes of `CLAIM_SCRIPT`. */
export const CLAIM_EXIT = { won: 0, lost: 3, failed: 4 } as const

/**
 * Claims one launch's settlement across Claude Code processes: two processes
 * on one session id (`claude --continue` while the first still runs) both
 * watch the launch, and only the one that makes `$1/settled` (mkdir is atomic
 * and fails when it exists: exactly one winner) settles it, whichever file
 * says it is settled (the result record, the exit code, or a dead pid). The
 * winner writes its id (`$2`) to `settled/by`, so the same instance that
 * claimed but lost the answer (a timed-out process call) wins again on retry
 * (exit 0). A claim made once cleanup removed `stdin` is too late (exit 3).
 * Neither made nor found: try again later (exit 4).
 */
export const CLAIM_SCRIPT = [
  'd=$1; me=$2',
  `if mkdir "$d/${SETTLED_DIR}" 2>/dev/null; then`,
  `  printf '%s' "$me" > "$d/${SETTLED_BY}"`,
  '  [ -e "$d/stdin" ] && exit 0',
  '  exit 3',
  'fi',
  `[ "$(cat "$d/${SETTLED_BY}" 2>/dev/null)" = "$me" ] && exit 0`,
  `[ -d "$d/${SETTLED_DIR}" ] && exit 3`,
  '[ -d "$d" ] || exit 3',
  'exit 4',
].join('\n')

export function claimArgv(dir: string, claimant: string): string[] {
  return shellArgv('claim', CLAIM_SCRIPT, 'plannotator-claim', [dir, claimant])
}

/**
 * Prints each launch directory whose stored record can go. Arguments are
 * directories in three groups, each started by a marker:
 * - `--cleaned`: only when settled or cleaned up (no `stdin` — which the mod
 *   writes before launching and only `cleanupArgv` removes — or no directory
 *   at all; or a `settled/` claim marked delivered or reported, or with no
 *   decision on disk). A claimed decision never marked delivered stays, so
 *   its session can report it when resumed (`UNDELIVERED_AFTER_MS`);
 * - `--dead`: also when no decision waits (`result.json`, `exit`) and the
 *   server's pid no longer answers `kill -0` (or there is none);
 * - `--expired`: also with a decision waiting, unless the server still runs
 *   (a session nobody resumed for a long time).
 * A live server always keeps its record.
 */
export const PRUNE_SCRIPT = [
  'mode=cleaned',
  'for d in "$@"; do',
  '  case "$d" in --cleaned|--dead|--expired) mode=${d#--}; continue ;; esac',
  '  if [ ! -e "$d/stdin" ]; then echo "$d"; continue; fi',
  `  if [ -e "$d/${SETTLED_DIR}" ]; then`,
  // Delivered, reported, or a claim on a server that stopped without a decision.
  `    if [ -e "$d/${SETTLED_DIR}/delivered" ] || [ -e "$d/${SETTLED_DIR}/reported" ] || { [ ! -e "$d/result.json" ] && [ ! -e "$d/${SETTLED_RESULT}" ] && [ ! -e "$d/exit" ]; }; then echo "$d"; continue; fi`,
  // Claimed and maybe never delivered: kept until its session reports it, or it expires.
  '    [ "$mode" = expired ] || continue',
  '  fi',
  '  [ "$mode" = cleaned ] && continue',
  '  pid=$(cat "$d/pid" 2>/dev/null)',
  '  case "$pid" in',
  '    "") alive=0 ;;',
  '    *[!0-9]*) alive=1 ;;',
  '    *) if kill -0 "$pid" 2>/dev/null; then alive=1; else alive=0; fi ;;',
  '  esac',
  '  [ "$alive" = 1 ] && continue',
  '  if [ "$mode" = dead ]; then',
  '    for f in result.json exit; do [ -e "$d/$f" ] && continue 2; done',
  '  fi',
  '  echo "$d"',
  'done',
].join('\n')

export function pruneArgv(groups: { cleaned: readonly string[]; dead: readonly string[]; expired: readonly string[] }): string[] {
  return shellArgv('prune', PRUNE_SCRIPT, 'plannotator-prune', [
    '--cleaned',
    ...groups.cleaned,
    '--dead',
    ...groups.dead,
    '--expired',
    ...groups.expired,
  ])
}

type PruneGroups = { cleaned: readonly string[]; dead: readonly string[]; expired: readonly string[] }

/** Room under Windows' 32,767-character command line for one prune call, the program's path aside. */
export const PRUNE_ARGV_BUDGET = 28_000

/**
 * The prune calls for `groups`: one when everything fits in `budget`
 * characters of command line, else several, each folder keeping its group.
 * Under PowerShell a folder costs about 800 characters (its base64 sits inside
 * the base64 script), so a few dozen records already fill one call.
 */
export function pruneArgvs(groups: PruneGroups, budget = PRUNE_ARGV_BUDGET): string[][] {
  const size = (argv: readonly string[]) => argv.reduce((sum, word) => sum + word.length + 1, 0)
  const empty = (): { cleaned: string[]; dead: string[]; expired: string[] } => ({ cleaned: [], dead: [], expired: [] })
  const base = size(pruneArgv(empty()))
  const batches: Array<ReturnType<typeof empty>> = []
  let batch = empty()
  let used = base
  let count = 0
  for (const mode of ['cleaned', 'dead', 'expired'] as const) {
    for (const dir of groups[mode]) {
      const one = empty()
      one[mode].push(dir)
      const cost = size(pruneArgv(one)) - base
      if (count > 0 && used + cost > budget) {
        batches.push(batch)
        batch = empty()
        used = base
        count = 0
      }
      batch[mode].push(dir)
      used += cost
      count += 1
    }
  }
  if (count > 0) batches.push(batch)
  return batches.map((each) => pruneArgv(each))
}

/** Above this the debug log is moved to `<file>.1` before the next append. */
export const DEBUG_LOG_MAX_BYTES = 1_048_576

/**
 * Appends stdin to the debug log, rotating it once it passes
 * `DEBUG_LOG_MAX_BYTES`. Appending (O_APPEND) is what lets several Claude Code
 * processes share one log: rewriting the whole file from each process's own
 * buffer clobbered the other's lines and could leave NUL bytes behind. The
 * rotation runs under a lock (`<file>.rotating`, mkdir; a lock older than a
 * minute is a dead writer's and is removed) and re-checks the size inside it,
 * so two writers past the limit at once rotate once instead of the second
 * moving the fresh log over the first one's `<file>.1`.
 */
export const DEBUG_APPEND_SCRIPT = [
  'f=$1; lock="$f.rotating"',
  'mkdir -p "$(dirname "$f")" 2>/dev/null',
  `size() { s=$(wc -c < "$f" 2>/dev/null | tr -d ' '); echo "\${s:-0}"; }`,
  `if [ "$(size)" -gt ${DEBUG_LOG_MAX_BYTES} ]; then`,
  '  [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] && rmdir "$lock" 2>/dev/null',
  '  if mkdir "$lock" 2>/dev/null; then',
  `    [ "$(size)" -gt ${DEBUG_LOG_MAX_BYTES} ] && mv -f "$f" "$f.1" 2>/dev/null`,
  '    rmdir "$lock" 2>/dev/null',
  '  fi',
  'fi',
  'cat >> "$f"',
].join('\n')

export function debugAppendArgv(path: string): string[] {
  return shellArgv('debug-append', DEBUG_APPEND_SCRIPT, 'plannotator-debug', [path])
}

/**
 * Prints the pid of the process that started the script: the Claude Code
 * process running the mod. The review CLI reads it from the launch's lease
 * (`watcher.json`) to tell a quit session from a live one whose timer stalled.
 * Git Bash prints nothing: MSYS numbers processes its own way.
 */
export function hostPidArgv(): string[] {
  return shellArgv('host-pid', 'printf \'%s\\n\' "$PPID"', 'plannotator-host-pid', [])
}

/** Liveness probe through the shell's own `kill` (no /bin/kill on every system). */
export function aliveArgv(pid: string): string[] {
  return shellArgv('alive', 'kill -0 "$1" 2>/dev/null', 'plannotator-alive', [pid])
}

/** Exit codes of `STOP_SCRIPT`. */
export const STOP_EXIT = { stopped: 0, decided: 3, notPlannotator: 4, failed: 5, cannotVerify: 6 } as const

/**
 * Stops a CLI that has no host close endpoint (an older Plannotator) with
 * TERM, which ends the server without a decision and never deletes its draft.
 * `$1` is the pid, the rest are files whose presence means the reviewer
 * already decided (the result record, the exit code): then nothing is sent
 * (exit 3), so that decision is still delivered. The pid must still name a
 * `plannotator` process (exit 4 otherwise), so a pid reused after the CLI
 * died (a reboot, a crash) is never signalled. Where `ps` cannot say (missing,
 * as on Debian slim without procps, or without `-p`, as BusyBox's) nothing is
 * signalled either (exit 6): the check is made on the script's own pid first.
 */
export const STOP_SCRIPT = [
  'pid=$1; shift',
  'for f in "$@"; do [ -e "$f" ] && exit 3; done',
  '[ -n "$(ps -o args= -p $$ 2>/dev/null)" ] || exit 6',
  'ps -o args= -p "$pid" 2>/dev/null | grep -q plannotator || exit 4',
  'kill -TERM "$pid" 2>/dev/null || exit 5',
].join('\n')

export function stopArgv(pid: string, decidedFiles: readonly string[]): string[] {
  return shellArgv('stop', STOP_SCRIPT, 'plannotator-stop', [pid, ...decidedFiles])
}

/** Where the session's approved ExitPlanMode calls are recorded for the classic hook (plan.ts, #2007). */
export function planApprovalPathOf(dataDir: string, sessionId: string, toolUseId: string): { dir: string; path: string } {
  const safe = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '_')
  const dir = `${dataDir}/claude-code-mod/${safe(sessionId)}/${PLAN_APPROVALS_DIR}`
  return { dir, path: `${dir}/${safe(toolUseId)}.json` }
}

/** Removes one file the mod wrote; nothing else. */
export function removeFileArgv(path: string): string[] {
  return shellArgv('rm', 'rm -f "$1"', 'plannotator-rm', [path])
}

export function launchDirOf(dataDir: string, sessionId: string, launchId: string): string {
  const safe = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '_')
  return `${dataDir}/claude-code-mod/${safe(sessionId)}/${safe(launchId)}`
}

export interface ReadyInfo {
  url: string
  port: number
  isRemote: boolean
  /** What the server shows, in full, as the CLI resolved it (absent from an older CLI). */
  target?: string | string[]
  /**
   * A `--tailscale` session from a CLI that keeps "Ask this session" over the
   * tailnet (#2166): `ask` true when the machine owner's tab gets it. Absent
   * from every other session, and from an older CLI.
   */
  tailnet?: { ask: boolean }
}

function readyTargetOf(value: unknown): string | string[] | undefined {
  if (typeof value === 'string') return value.trim() ? value : undefined
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && item.trim() !== '')) {
    return value as string[]
  }
  return undefined
}

/** The first well-formed line of the ready file. */
export function parseReadyFile(text: string): ReadyInfo | null {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as Record<string, unknown>
      if (typeof value.url === 'string' && typeof value.port === 'number') {
        const target = readyTargetOf(value.target)
        const tailnet = value.tailnet
        const ask = tailnet && typeof tailnet === 'object' && typeof (tailnet as { ask?: unknown }).ask === 'boolean' ? (tailnet as { ask: boolean }).ask : undefined
        return {
          url: value.url,
          port: value.port,
          isRemote: value.isRemote === true,
          ...(target !== undefined ? { target } : {}),
          ...(ask !== undefined ? { tailnet: { ask } } : {}),
        }
      }
    } catch {
      // A partial line: not ready yet.
    }
  }
  return null
}

// --- Commands ---------------------------------------------------------------

/** The slash commands the mod runs non-blocking, by the name the user types. */
export const COMMANDS = {
  'plannotator-review': {
    kind: 'review',
    description: "Open Plannotator's code review UI; your feedback comes back as a message when you send it.",
    argumentHint: '[directory | PR URL] [--base <ref>] [--diff-type <type>]',
  },
  'plannotator-annotate': {
    kind: 'annotate',
    description: 'Annotate a file, URL or folder in Plannotator; your annotations come back as a message when you send them.',
    argumentHint: '<file | URL | folder>',
  },
  'plannotator-last': {
    kind: 'last',
    description: "Annotate Claude's last message in Plannotator; your annotations come back as a message.",
    argumentHint: '',
  },
} as const satisfies Record<string, { kind: SessionKind; description: string; argumentHint: string }>

export type CommandName = keyof typeof COMMANDS

/**
 * `/plannotator-inbox`: opens the person's Plannotator Inbox and says where it
 * is. Not a review (no launch, no decision): one `plannotator inbox --open`,
 * which starts a stopped Inbox detached and returns at once.
 */
export const INBOX_COMMAND = {
  name: 'plannotator-inbox',
  description: 'Open your Plannotator Inbox in the browser, show its address, and brief Claude on using it.',
} as const

/** How long `/plannotator-inbox` waits: the CLI waits up to 20 s for a starting Inbox. */
export const INBOX_OPEN_TIMEOUT_MS = 30_000

/** The CLI argv `/plannotator-inbox` runs. */
export function inboxOpenArgv(): string[] {
  return ['plannotator', 'inbox', '--open']
}

/** Whether `plannotator inbox --open` opened the Inbox (exit 0 with its address). */
export function inboxOpened(result: { exitCode: number; stdout: string }): boolean {
  return result.exitCode === 0 && /https?:\/\/\S+/.test(result.stdout)
}

/** What `/plannotator-inbox` shows for the CLI's answer. */
export function inboxOpenAnswer(result: { exitCode: number; stdout: string; stderr: string }): string {
  const url = /https?:\/\/\S+/.exec(result.stdout)?.[0]
  // The CLI's stderr says why no browser opened (a remote session, a "none" browser).
  if (result.exitCode === 0 && url) return `Plannotator Inbox: ${url}${result.stderr.trim() ? `\n${result.stderr.trim()}` : ''}`
  const why = result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`
  // A CLI older than --open (or than the Inbox itself).
  if (/unknown inbox option: --open|unknown command/i.test(why)) {
    return 'The plannotator on PATH is older than /plannotator-inbox. Update it with `plannotator update`, or run `plannotator inbox` in a terminal.'
  }
  return `Could not open the Plannotator Inbox: ${why}`
}

export function isModCommand(name: string): name is CommandName {
  return Object.prototype.hasOwnProperty.call(COMMANDS, name)
}

/**
 * A slash command's typed arguments split like its shell line, or words that
 * are already split (a tool call). On Windows a typed backslash stays, since
 * it is a path separator there, not an escape.
 */
export function wordsOf(args: string | readonly string[]): string[] {
  return typeof args === 'string' ? splitShellWords(args, { windows: onWindows() }) : [...args]
}

/** The CLI argv for a command, with the user's words passed through unchanged. */
export function cliArgvFor(kind: Exclude<SessionKind, 'plan'>, args: string | readonly string[]): string[] {
  const words = wordsOf(args)
  switch (kind) {
    case 'review':
      return ['plannotator', 'review', ...words]
    case 'annotate':
      return ['plannotator', 'annotate', ...words]
    case 'last':
      // `last` takes no words but `--tailscale` (the tool's `tailscale`, or a
      // person who typed it after /plannotator-last).
      return ['plannotator', 'annotate-last', '--stdin', ...(words.includes('--tailscale') ? ['--tailscale'] : words.includes('--cloudflare-access') ? ['--cloudflare-access'] : [])]
  }
}

const PR_URL = /^https?:\/\/[^\s/]+\/.+\/(?:pull|pull-requests|merge_requests)\/(\d+)\b/i

function baseName(path: string): string {
  if (!onWindows()) {
    const trimmed = path.replace(/\/+$/, '')
    return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed
  }
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || trimmed
}

/**
 * Whether annotate's words (flags ignored) are several file paths, i.e. a
 * review of several files (the CLI checks they exist; this only reads their
 * shape, for naming the session and for reading an older CLI's refusal).
 */
export function isSeveralFilePaths(words: readonly string[]): boolean {
  const targets = [...new Set(words.filter((word) => !word.startsWith('-')))]
  return targets.length > 1 && targets.every(looksLikeFilePath)
}

/** A review of the session's own working tree, opened with no target words. */
export const LOCAL_CHANGES_SUBJECT = 'local changes'

/**
 * The subject a launch takes once its CLI reports the target it opened (the
 * ready line), or null to keep `typed` (the subject from the typed words).
 * Annotate and review are named from the target, since the CLI may have
 * dropped words (a stray `.`, prose beside a file); plan and last keep theirs.
 * A review typed with no target stays "local changes".
 */
export function subjectFromServerTarget(kind: SessionKind, typed: string, target: PlannotatorTarget | undefined): string | null {
  if (kind === 'plan' || kind === 'last') return null
  if (kind === 'review' && typed === LOCAL_CHANGES_SUBJECT) return null
  return plannotatorTargetSubject(kind, target)
}

/** How the status line, the command output and the plugin turn name a session. */
export function subjectFor(kind: SessionKind, args: string | readonly string[], version?: number): string {
  const words = wordsOf(args).filter((word) => !word.startsWith('-'))
  switch (kind) {
    case 'plan':
      return `Plan v${version ?? 1}`
    case 'last':
      return "Claude's last message"
    case 'review': {
      for (const word of words) {
        const match = PR_URL.exec(word)
        if (match) return /merge_requests/i.test(word) ? `MR !${match[1]}` : `PR #${match[1]}`
      }
      const directory = words[words.length - 1]
      return directory ? `changes in ${baseName(directory)}` : LOCAL_CHANGES_SUBJECT
    }
    case 'annotate': {
      // Several file paths open as one review: name it as a bundle.
      if (isSeveralFilePaths(words)) return plannotatorBundleSubject([...new Set(words)])
      const target = words.find((word) => /^https?:\/\//i.test(word) || /[./]/.test(word)) ?? words[0]
      if (!target) return 'document'
      if (/^https?:\/\//i.test(target)) {
        try {
          return new URL(target).host
        } catch {
          return target
        }
      }
      return baseName(target)
    }
  }
}

/**
 * `last`'s subject when the reviewer can pick among several messages: the
 * feedback may be about an older one (its excerpt rides in the feedback).
 */
export const RECENT_MESSAGES_SUBJECT = "Claude's recent messages"

/** The classic `annotate-last` picker's limit (RECENT_MESSAGES_LIMIT in the CLI). */
export const RECENT_MESSAGES_LIMIT = 25
/** The CLI's limits on the messages file (`apps/hook/server/host-messages.ts`): raw text per message. */
export const MAX_PICKER_MESSAGE_BYTES = 2 * 1024 * 1024
/** The CLI's cap on the whole SERIALIZED file. */
export const MAX_PICKER_FILE_BYTES = 8 * 1024 * 1024
/**
 * What the mod lets the serialized file reach: under the CLI's cap with a
 * margin. Measured on the JSON as written, since escaping inflates text
 * (quotes and newlines double, a control character such as ESC becomes
 * `\u001b`, six bytes).
 */
export const PICKER_FILE_BUDGET_BYTES = MAX_PICKER_FILE_BYTES - 256 * 1024

/** Another plugin's prompt as the transcript keeps it, framed by the engine. */
const PLUGIN_FRAME = /^The [^\n]{1,200}? plugin sent a message:\s*/

/**
 * Whether a prompt wakes the agent for a review round (#1116): a round is not
 * a message, so `last`'s picker leaves out what the agent writes in its turn.
 * Read on the prompt's first line, through another plugin's frame:
 *
 * - a screen's send, as this mod submits it (`sendDeliveryFor`), and the line
 *   a terminal client pastes (`plannotator threads send`), headed alike:
 *   `Plannotator: notes.md (pn-3f2a9c) — Round 2 done · 3 comments. …`
 *   (`plannotatorSendOutcome`);
 * - the line a reopen of an ended review becomes (`Plannotator: notes.md
 *   (pn-3f2a9c) — Reopened. …`);
 * - the Inbox's wake on comments alone, named by the oldest send's id:
 *   `Plannotator Inbox: <subject> (snd_…)` (`inboxWakeText`).
 */
export function isRoundWakeText(text: string): boolean {
  const first = text.trim().replace(PLUGIN_FRAME, '').split('\n', 1)[0] ?? ''
  return /^Plannotator: .+ — (?:Round \d+ (?:done|still open) · |Reopened\. )/.test(first) || /^Plannotator Inbox: .*\(snd_[0-9A-HJKMNP-TV-Z]{26}\)$/.test(first.trimEnd())
}

/**
 * The assistant messages that have text, newest first, at most `limit`.
 * Consecutive assistant rows (no user row between them) are one response, so
 * their texts are joined, as the transcript path groups chunks by message id.
 * With `skipRounds` (the review loop on), what the agent writes in a turn a
 * round's wake started (`isRoundWakeText`, up to the next prompt; a tool
 * result is no prompt) is left out: a round is not a message.
 */
export function recentAssistantTexts(
  messages: readonly { role: string; text: string; toolResult?: boolean }[],
  limit: number = RECENT_MESSAGES_LIMIT,
  options: { skipRounds?: boolean } = {},
): string[] {
  if (options.skipRounds) {
    let round = false
    messages = messages.map((message) => {
      if (message.role !== 'assistant') {
        if (!message.toolResult) round = isRoundWakeText(message.text)
        return message
      }
      return round ? { ...message, text: '' } : message
    })
  }
  const texts: string[] = []
  let run: string[] = []
  const flush = () => {
    const text = run.join('\n')
    run = []
    if (text.trim()) texts.push(text)
  }
  for (let index = messages.length - 1; index >= 0 && texts.length < limit; index -= 1) {
    const message = messages[index]
    if (!message) continue
    if (message.role === 'assistant') {
      if (message.text.trim()) run.unshift(message.text)
    } else {
      flush()
    }
  }
  if (texts.length < limit) flush()
  return texts
}

export interface PickerMessage {
  messageId: string
  text: string
}

export interface PickerFile {
  messages: PickerMessage[]
  /** Exactly what is written to `messages.json`, within PICKER_FILE_BUDGET_BYTES. */
  json: string
}

/**
 * The picker list the CLI reads from `messages.json`: `texts` newest first,
 * each with an id derived from its content (stable across launches, so a
 * message keeps its id as newer ones arrive), and the file text itself. The
 * budget is the serialized size: older messages that would push the file past
 * it (or are over the CLI's per-message limit) are left out. When the newest
 * alone does not fit, the list is empty and the launch hands over stdin alone.
 */
export async function pickerFile(
  texts: readonly string[],
  sha256: (text: string) => Promise<string>,
  budgetBytes: number = PICKER_FILE_BUDGET_BYTES,
): Promise<PickerFile> {
  const encoder = new TextEncoder()
  const size = (text: string) => encoder.encode(text).length
  const empty = { messages: [], json: JSON.stringify({ v: 1, messages: [] }) }
  const picked: PickerMessage[] = []
  const used = new Map<string, number>()
  // `{"v":1,"messages":[]}`, then each entry's JSON plus a comma between entries.
  let total = size(empty.json)
  for (const [index, text] of texts.entries()) {
    const fits = size(text) <= MAX_PICKER_MESSAGE_BYTES
    const base = fits ? `cc-${(await sha256(text)).slice(0, 16)}` : ''
    const seen = used.get(base) ?? 0
    const message = { messageId: seen === 0 ? base : `${base}-${seen + 1}`, text }
    const cost = size(JSON.stringify(message)) + (picked.length > 0 ? 1 : 0)
    if (!fits || total + cost > budgetBytes) {
      if (index === 0) return empty
      continue
    }
    total += cost
    used.set(base, seen + 1)
    picked.push(message)
  }
  return { messages: picked, json: JSON.stringify({ v: 1, messages: picked }) }
}

/** The command's own output once the server is up. */
export function openedText(kind: SessionKind, subject: string, url: string, extra?: string): string {
  const detail = extra ? ` · ${extra}` : ''
  const second = kind === 'review'
    ? 'Take your time. Feedback comes back here when you send it.'
    : 'Your annotations come back here as a message when you send them.'
  return `Opened ${subject} in Plannotator${detail} · ${url}\n${second}`
}

/** Startup failure: what the CLI printed, trimmed for the transcript. */
export function failedText(subject: string, stderr: string, stdout: string, exitCode: number | null): string {
  const output = (stderr.trim() || stdout.trim()).slice(0, 4000)
  const code = exitCode === null ? '' : ` (exit ${exitCode})`
  return output
    ? `Plannotator could not open ${subject}${code}:\n${output}`
    : `Plannotator could not open ${subject}${code}.`
}
