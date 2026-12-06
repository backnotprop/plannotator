#!/usr/bin/env bash
# The Inbox in the person's login session, on a real Mac (packages/server/inbox-launchd.ts).
#
# GitHub's macOS runner has a GUI login session for its own throwaway account. This turns routines on for two scratch
# data dirs (config.json `inboxScheduledThreads`), pre-writes each one's launchd job file ($dir/inbox/ai.plannotator.inbox.plist,
# by the product's own generator, carrying the probe below as SHELL; the Inbox keeps those entries when it writes the
# file again) and starts the Inbox from OUTSIDE that session (over `ssh` to this machine; where sshd cannot be had, from
# launchd's system bootstrap via `sudo launchctl bsexec 1`). The rule under test: a start made outside the session ends
# up inside it, as that data dir's launchd job, carrying the starter's listed settings; a start made inside stays a
# detached child with its whole environment; a second data dir never touches the first one's job; and nothing is ever
# written to ~/Library/LaunchAgents (no login item: the owner, 2026-12-05).
#
# Each scenario asserts where the Inbox that ends up serving runs: a child it spawns (its login shell read, which runs
# the probe below as $SHELL) must be in the "Aqua" session and read a keychain item this script stored in the login
# keychain; PLANNOTATOR_INBOX_DEBUG=1, set only in the starter's environment, must reach it (its debug log grows).
#   1. a start from outside, the job not loaded
#   2. `plannotator inbox restart` from outside, right after the job's instance ran a few seconds (launchd's throttle)
#   3. an older Plannotator's detached restart started outside (the incident's first update)
#   3b. an Inbox already running outside, then its window's Restart (Update, a linked computer's Update)
#   5. a second data dir, with its own job file and routines on, never kicks the first one's job
#   4. the window's Restart of the Inbox that is the job: stays inside, a detached child, its environment kept
#
# Only values made here: a random keychain item, a fresh ssh key, scratch data dirs. Everything is removed at exit.
# It changes the account it runs in, so it refuses to run anywhere but GitHub Actions.
#
# Usage: scripts/smoke-inbox-login-session.sh <plannotator binary for this Mac>
set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = true ] && [ "${CI:-}" = true ] || { echo "smoke-inbox-login-session: GitHub Actions only (it edits this account's launchd jobs, keychain and ssh keys)" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || { echo "smoke-inbox-login-session: macOS only" >&2; exit 2; }
[ -n "${1:-}" ] && [ -f "$1" ] || { echo "usage: $0 <plannotator binary>" >&2; exit 2; }

REPO=$(cd "$(dirname "$0")/.." && pwd)
BINARY="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
chmod +x "$BINARY"
ME=$(id -un)
UID_NUM=$(id -u)
LABEL=ai.plannotator.inbox
SERVICE_TARGET="gui/$UID_NUM/$LABEL"
# Where older versions put the login item: this script refuses to run over one, and checks none appears.
LOGIN_ITEM="$HOME/Library/LaunchAgents/$LABEL.plist"
WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/plannotator-login-session.XXXXXX")
DATA="$WORK/data"
DATA2="$WORK/data-second"
PROBE="$WORK/probe-shell"
PROBE_LOG="$WORK/probe.log"
SERVICE="plannotator-ci-login-session-$(uuidgen)"
ACCOUNT="plannotator-ci"
SECRET="throwaway-$(uuidgen)"
SSH_KEY="$WORK/ssh-key"
AUTH_KEYS="$HOME/.ssh/authorized_keys"
# PLANNOTATOR_BROWSER is NO_BROWSER's macOS value (tests/helpers/no-browser.ts): a program that exits at once, not a sentinel.
QUIET_ENV="PLANNOTATOR_UPDATE_CHECK=0 PLANNOTATOR_INBOX_CONNECT=0 PLANNOTATOR_INBOX_NOTES=0 NO_ANON_PING=1 PLANNOTATOR_BROWSER=/usr/bin/true PLANNOTATOR_RELAY_URL=http://127.0.0.1:9"
MODE=""
FAILED=0

[ ! -e "$LOGIN_ITEM" ] || { echo "::error::$LOGIN_ITEM is there already; this script never replaces one"; exit 1; }

cleanup() {
  set +e
  for dir in "$DATA" "$DATA2"; do
    echo "--- $dir/inbox/inbox.log (last 40 lines) ---"
    tail -n 40 "$dir/inbox/inbox.log" 2>/dev/null
  done
  echo "--- probe.log ---"
  cat "$PROBE_LOG" 2>/dev/null
  env PLANNOTATOR_DATA_DIR="$DATA2" "$BINARY" inbox stop >/dev/null 2>&1
  env PLANNOTATOR_DATA_DIR="$DATA" "$BINARY" inbox stop >/dev/null 2>&1
  launchctl bootout "$SERVICE_TARGET" >/dev/null 2>&1
  rm -f "$LOGIN_ITEM"
  security delete-generic-password -s "$SERVICE" -a "$ACCOUNT" >/dev/null 2>&1
  if [ -f "$WORK/authorized_keys.before" ]; then
    cp "$WORK/authorized_keys.before" "$AUTH_KEYS"
  elif [ -f "$WORK/authorized_keys.none" ]; then
    rm -f "$AUTH_KEYS"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

check() {
  if eval "$2"; then echo "ok: $1"; else echo "::error::$1"; FAILED=1; fi
}

# ── The runner itself: a GUI login session to prove against ──
echo "this step's session: $(launchctl managername 2>&1)"
launchctl print "gui/$UID_NUM" >/dev/null 2>&1 || { echo "::error::no GUI login session (gui/$UID_NUM) on this runner: nothing can be proven here"; exit 1; }

# ── A secret in the login keychain, made here ──
security add-generic-password -s "$SERVICE" -a "$ACCOUNT" -w "$SECRET" -A
[ "$(security find-generic-password -s "$SERVICE" -a "$ACCOUNT" -w)" = "$SECRET" ] || { echo "::error::the keychain item made here cannot be read back in this session"; exit 1; }

# ── A probe the Inbox runs as its login shell: one line per run, naming the Inbox that ran it (its parent) ──
cat > "$PROBE" <<EOF
#!/bin/sh
s=\$(/bin/launchctl managername 2>/dev/null)
if [ "\$(/usr/bin/security find-generic-password -s '$SERVICE' -a '$ACCOUNT' -w 2>/dev/null)" = '$SECRET' ]; then k=read; else k=unreadable; fi
echo "ppid=\$PPID session=\$s keychain=\$k" >> '$PROBE_LOG'
exec /bin/zsh "\$@"
EOF
chmod +x "$PROBE"
: > "$PROBE_LOG"

# ── The Inbox and routines turned on for two scratch data dirs, each with its own job file, none loaded ──
# Routines on is what makes a start from outside go through launchd; the job file pre-written here carries the probe as
# SHELL and QUIET_ENV, which the Inbox keeps when it writes the file again at the hand-over.
write_job() {
  # shellcheck disable=SC2086
  bun "$REPO/scripts/smoke-inbox-login-session-plist.ts" "$BINARY" "$1" "$1/inbox/$LABEL.plist" "SHELL=$PROBE" $QUIET_ENV
  plutil -lint "$1/inbox/$LABEL.plist" >/dev/null
}
for dir in "$DATA" "$DATA2"; do
  mkdir -p "$dir/inbox"
  printf '{"on":true,"by":"command","at":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$dir/inbox/turned-on"
  printf '{"inboxScheduledThreads":true}\n' > "$dir/config.json"
  write_job "$dir"
done
grep -q '<key>ThrottleInterval</key>' "$DATA/inbox/$LABEL.plist" || echo "::warning::the generated plist has no ThrottleInterval"
launchctl bootout "$SERVICE_TARGET" >/dev/null 2>&1 || true

# ── Outside the session: ssh to this machine, else launchd's system bootstrap ──
ssh_ok() { ssh -i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 -o LogLevel=ERROR "$ME@127.0.0.1" true 2>/dev/null; }
ssh-keygen -q -t ed25519 -N '' -C plannotator-ci-login-session -f "$SSH_KEY"
mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
if [ -f "$AUTH_KEYS" ]; then cp "$AUTH_KEYS" "$WORK/authorized_keys.before"; else : > "$WORK/authorized_keys.none"; fi
cat "$SSH_KEY.pub" >> "$AUTH_KEYS"
chmod 600 "$AUTH_KEYS"
if ! ssh_ok; then
  sudo launchctl enable system/com.openssh.sshd >/dev/null 2>&1 || true
  sudo launchctl bootstrap system /System/Library/LaunchDaemons/ssh.plist >/dev/null 2>&1 || true
  sudo systemsetup -setremotelogin on >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do ssh_ok && break; sleep 2; done
fi
if ssh_ok; then MODE=ssh; else MODE=bsexec; fi

outside() {
  if [ "$MODE" = ssh ]; then
    ssh -i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$ME@127.0.0.1" "$1"
  else
    sudo launchctl bsexec 1 /usr/bin/sudo -u "$ME" -H /bin/sh -c "$1"
  fi
}
# The starter's own settings: the probe as its shell, and the debug log, which only the starter's environment turns on.
START_ENV="SHELL='$PROBE' PLANNOTATOR_INBOX_DEBUG=1 $QUIET_ENV"
start_env() { echo "PLANNOTATOR_DATA_DIR='$1' $START_ENV"; }

echo "outside the session by: $MODE"
echo "a process started there: session $(outside '/bin/launchctl managername 2>&1' || true); keychain item $(outside "/usr/bin/security find-generic-password -s '$SERVICE' -a '$ACCOUNT' -w >/dev/null 2>&1 && echo readable || echo unreadable" || true)"
[ "$(outside '/bin/launchctl managername 2>/dev/null' || true)" != Aqua ] || { echo "::error::the 'outside' context is in the Aqua session: it proves nothing"; exit 1; }

# ── What is looked at ──
# A number field of a data dir's inbox/inbox.json (the registry), e.g. pid or port.
registry_field() { grep -o "\"$2\"[[:space:]]*:[[:space:]]*[0-9][0-9]*" "$1/inbox/inbox.json" 2>/dev/null | head -n 1 | grep -o '[0-9][0-9]*$'; }
job_print() { launchctl print "$SERVICE_TARGET" 2>/dev/null; }
job_state() { job_print | grep -E '^[[:space:]]*state = ' | head -n 1 | sed 's/^[[:space:]]*state = //'; }
job_pid() { job_print | grep -E '^[[:space:]]*pid = [0-9]+$' | head -n 1 | grep -o '[0-9][0-9]*$'; }
login_lines() { grep -c -E 'Inbox login (session|item):' "$1/inbox/inbox.log" 2>/dev/null || true; }
wait_running() {
  for _ in $(seq 1 60); do
    env PLANNOTATOR_DATA_DIR="$1" "$BINARY" inbox status >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}
# The serving Inbox is the data dir's launchd job: launchd's pid for it, running.
is_the_job() {
  local pid
  pid=$(registry_field "$1" pid) || return 1
  echo "  serving pid $pid; job: state $(job_state || echo '?'), pid $(job_pid || echo none)"
  [ "$(job_state)" = running ] && [ "$(job_pid)" = "$pid" ]
}
# Ask the serving Inbox for New message's data, which reads its login shell once (the probe), and look for its line.
probe_of_serving() {
  local pid port
  pid=$(registry_field "$1" pid) || return 1
  port=$(registry_field "$1" port) || return 1
  curl -fsS -m 15 "http://127.0.0.1:$port/api/inbox/sessions" -o /dev/null || echo "  (the sessions read did not answer 2xx)"
  for _ in $(seq 1 30); do
    grep -q "^ppid=$pid " "$PROBE_LOG" 2>/dev/null && break
    sleep 0.5
  done
  grep "^ppid=$pid " "$PROBE_LOG" | tail -n 1
}
inside_with_keychain() { probe_of_serving "$1" | grep -q ' session=Aqua keychain=read$'; }
# PLANNOTATOR_INBOX_DEBUG=1 reached the serving Inbox: a request makes its debug log grow.
debug_on() {
  local port before
  port=$(registry_field "$1" port) || return 1
  before=$(wc -c < "$1/inbox/debug.log" 2>/dev/null || echo 0)
  curl -fsS -m 10 "http://127.0.0.1:$port/api/inbox/sessions" -o /dev/null || true
  for _ in $(seq 1 20); do
    [ "$(wc -c < "$1/inbox/debug.log" 2>/dev/null || echo 0)" -gt "$before" ] && return 0
    sleep 0.5
  done
  return 1
}
show_log() { grep -E 'Inbox login (session|item):' "$1/inbox/inbox.log" 2>/dev/null | tail -n 3 | sed 's/^/  log: /' || true; }
ended_inside() {
  local name=$1
  check "$name: the Inbox answers" "wait_running '$DATA'"
  check "$name: the Inbox serving is its launchd job in gui/$UID_NUM" "is_the_job '$DATA'"
  check "$name: a child it spawns is in the Aqua session and reads the login keychain item made here" "inside_with_keychain '$DATA'"
  check "$name: the starter's PLANNOTATOR_INBOX_DEBUG reached it" "debug_on '$DATA'"
  show_log "$DATA"
}

# 1. A start from outside (an agent's, or a person's --background over SSH), the job not loaded: bootstrap.
echo "== 1. start from outside, job not loaded"
outside "env $(start_env "$DATA") '$BINARY' inbox --background" || echo "::warning::inbox --background from outside exited non-zero"
ended_inside "1. start from outside"

# 2. `plannotator inbox restart` from outside, a few seconds after the job's instance started (under launchd's throttle).
echo "== 2. restart from outside"
outside "env $(start_env "$DATA") '$BINARY' inbox restart" || echo "::warning::inbox restart from outside exited non-zero"
ended_inside "2. restart from outside"

# 3. The incident's first update: an older Plannotator's detached restart, started outside (its own markers only).
echo "== 3. an older version's detached restart, outside"
env PLANNOTATOR_DATA_DIR="$DATA" "$BINARY" inbox stop >/dev/null 2>&1 || true
outside "env $(start_env "$DATA") PLANNOTATOR_INBOX_LOCK_HELD=1 PLANNOTATOR_INBOX_DETACHED=1 nohup '$BINARY' inbox --no-open >/dev/null 2>&1 </dev/null &" || true
ended_inside "3. an older version's detached restart"

# 3b. An Inbox already running outside the session (placed there by its starter), then its window's Restart.
echo "== 3b. an Inbox running outside, then its window's Restart"
env PLANNOTATOR_DATA_DIR="$DATA" "$BINARY" inbox stop >/dev/null 2>&1 || true
outside "env $(start_env "$DATA") PLANNOTATOR_INBOX_LOCK_HELD=1 PLANNOTATOR_INBOX_DETACHED=1 PLANNOTATOR_INBOX_LAUNCHD_TRIED=1 nohup '$BINARY' inbox --no-open >/dev/null 2>&1 </dev/null &" || true
check "3b. the Inbox outside answers" "wait_running '$DATA'"
outside_line=$(probe_of_serving "$DATA" || true)
echo "  before the Restart: ${outside_line:-no probe line}"
check "3b. before the Restart it runs outside the session (the case being fixed)" "printf '%s\n' '$outside_line' | grep -q 'keychain=unreadable'"
port=$(registry_field "$DATA" port || true)
before=$(registry_field "$DATA" pid || true)
curl -fsS -X POST -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/inbox/restart" >/dev/null || echo "::warning::the restart route did not answer 2xx"
for _ in $(seq 1 60); do [ "$(registry_field "$DATA" pid || true)" != "$before" ] && break; sleep 0.5; done
ended_inside "3b. the outside Inbox's Restart"

# 5. A second data dir, with its own job file and routines on, never touches the first one's job: one label, so the
# job loaded is the first's and the second one's start from outside runs here instead.
echo "== 5. a second data dir"
job_before=$(job_pid || true)
outside "env $(start_env "$DATA2") '$BINARY' inbox --background" || echo "::warning::the second data dir's start exited non-zero"
check "5. the second data dir's Inbox answers" "wait_running '$DATA2'"
check "5. the first one's job runs on, the same pid ($job_before)" "[ -n '$job_before' ] && [ \"\$(job_pid)\" = '$job_before' ] && [ \"\$(registry_field '$DATA' pid)\" = '$job_before' ]"
outside "env $(start_env "$DATA2") '$BINARY' inbox restart" || echo "::warning::the second data dir's restart exited non-zero"
check "5. the second data dir's Inbox answers after its restart" "wait_running '$DATA2'"
check "5. its restart left the first one's job alone, the same pid ($job_before)" "[ \"\$(job_pid)\" = '$job_before' ] && [ \"\$(registry_field '$DATA' pid)\" = '$job_before' ]"
check "5. it saw the loaded job is another data dir's" "grep -q 'another data dir' '$DATA2/inbox/inbox.log'"
show_log "$DATA2"
env PLANNOTATOR_DATA_DIR="$DATA2" "$BINARY" inbox stop >/dev/null 2>&1 || true

# 4. The window's Restart of the Inbox that is the job (inside): a detached child, inside, with its environment.
echo "== 4. the window's Restart, inside"
lines_before=$(login_lines "$DATA")
port=$(registry_field "$DATA" port || true)
before=$(registry_field "$DATA" pid || true)
curl -fsS -X POST -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/inbox/restart" >/dev/null || echo "::warning::the restart route did not answer 2xx"
for _ in $(seq 1 60); do [ "$(registry_field "$DATA" pid || true)" != "$before" ] && break; sleep 0.5; done
check "4. the Inbox answers" "wait_running '$DATA'"
check "4. a new Inbox serves (pid $before before)" "[ \"\$(registry_field '$DATA' pid)\" != '$before' ]"
check "4. a child it spawns is in the Aqua session and reads the login keychain item made here" "inside_with_keychain '$DATA'"
check "4. its environment is kept (PLANNOTATOR_INBOX_DEBUG)" "debug_on '$DATA'"
check "4. launchd was not asked: no login session line" "[ \"\$(login_lines '$DATA')\" = '$lines_before' ]"
echo "  serving pid $(registry_field "$DATA" pid); job: state $(job_state || echo '?')"

# No login item: no start above wrote one where launchd would load it at login.
check "no login item: $LOGIN_ITEM was never created" "[ ! -e '$LOGIN_ITEM' ]"

[ "$FAILED" = 0 ] && echo "OK: every start ended in the login session ($MODE)" || exit 1
