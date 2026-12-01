#!/usr/bin/env bash
# The Inbox in the person's login session, on a real Mac (packages/server/inbox-launchd.ts).
#
# GitHub's macOS runner has a GUI login session for its own throwaway account. This installs the routines login item
# (~/Library/LaunchAgents/ai.plannotator.inbox.plist, written by the product's own generator) for a scratch data dir,
# starts the Inbox the wrong way, from OUTSIDE that session (over `ssh` to this machine; where sshd cannot be had, from
# launchd's system bootstrap via `sudo launchctl bsexec 1`), and asserts that the Inbox that ends up serving is the
# login item's launchd job in gui/<uid>, and that a child it spawns is in the "Aqua" session and reads a keychain item
# this script stored in the login keychain. Then the same after `plannotator inbox restart` from outside, after an
# Inbox shaped like the incident's (an older Plannotator's detached restart, started outside), and after the window's
# Restart (the path a linked computer's Update ends in).
#
# Only values made here: a random keychain item, a fresh ssh key, a scratch data dir. Everything is removed at exit.
# It changes the account it runs in, so it refuses to run anywhere but GitHub Actions.
#
# Usage: scripts/smoke-inbox-login-session.sh <plannotator binary for this Mac>
set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = true ] && [ "${CI:-}" = true ] || { echo "smoke-inbox-login-session: GitHub Actions only (it edits this account's LaunchAgents, keychain and ssh keys)" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || { echo "smoke-inbox-login-session: macOS only" >&2; exit 2; }
[ -n "${1:-}" ] && [ -f "$1" ] || { echo "usage: $0 <plannotator binary>" >&2; exit 2; }

REPO=$(cd "$(dirname "$0")/.." && pwd)
BINARY="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
chmod +x "$BINARY"
ME=$(id -un)
UID_NUM=$(id -u)
LABEL=ai.plannotator.inbox
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/plannotator-login-session.XXXXXX")
DATA="$WORK/data"
PROBE_LOG="$WORK/probe.log"
SERVICE="plannotator-ci-login-session-$(uuidgen)"
ACCOUNT="plannotator-ci"
SECRET="throwaway-$(uuidgen)"
SSH_KEY="$WORK/ssh-key"
AUTH_KEYS="$HOME/.ssh/authorized_keys"
QUIET_ENV="PLANNOTATOR_UPDATE_CHECK=0 PLANNOTATOR_INBOX_CONNECT=0 PLANNOTATOR_INBOX_NOTES=0 NO_ANON_PING=1 PLANNOTATOR_BROWSER=/usr/bin/true PLANNOTATOR_RELAY_URL=http://127.0.0.1:9"
MODE=""
FAILED=0

[ ! -e "$PLIST" ] || { echo "::error::$PLIST is there already; this script never replaces one"; exit 1; }

cleanup() {
  set +e
  echo "--- inbox.log (last 60 lines) ---"
  tail -n 60 "$DATA/inbox/inbox.log" 2>/dev/null
  env PLANNOTATOR_DATA_DIR="$DATA" "$BINARY" inbox stop >/dev/null 2>&1
  launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1
  rm -f "$PLIST"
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

# ── A probe the Inbox runs as its login shell (the login item's PATH read runs `$SHELL -ilc` once per start) ──
cat > "$WORK/probe-shell" <<EOF
#!/bin/sh
{
  echo "session=\$(/bin/launchctl managername 2>/dev/null)"
  if [ "\$(/usr/bin/security find-generic-password -s '$SERVICE' -a '$ACCOUNT' -w 2>/dev/null)" = '$SECRET' ]; then echo keychain=read; else echo keychain=unreadable; fi
} >> '$PROBE_LOG'
exec /bin/zsh "\$@"
EOF
chmod +x "$WORK/probe-shell"

# ── The Inbox turned on for a scratch data dir, and the login item installed but not loaded (the incident's state) ──
mkdir -p "$DATA/inbox" "$HOME/Library/LaunchAgents"
printf '{"on":true,"by":"command","at":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DATA/inbox/turned-on"
# shellcheck disable=SC2086
bun "$REPO/scripts/smoke-inbox-login-session-plist.ts" "$BINARY" "$DATA" "$PLIST" "SHELL=$WORK/probe-shell" $QUIET_ENV
plutil -lint "$PLIST"
launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true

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
START_ENV="PLANNOTATOR_DATA_DIR='$DATA' $QUIET_ENV"

echo "outside the session by: $MODE"
echo "a process started there: session $(outside '/bin/launchctl managername 2>&1' || true); keychain item $(outside "/usr/bin/security find-generic-password -s '$SERVICE' -a '$ACCOUNT' -w >/dev/null 2>&1 && echo readable || echo unreadable" || true)"
[ "$(outside '/bin/launchctl managername 2>/dev/null' || true)" != Aqua ] || { echo "::error::the 'outside' context is in the Aqua session: it proves nothing"; exit 1; }

# ── Assertions ──
# A number field of inbox/inbox.json (the registry), e.g. pid or port.
registry_field() { grep -o "\"$1\"[[:space:]]*:[[:space:]]*[0-9][0-9]*" "$DATA/inbox/inbox.json" 2>/dev/null | head -n 1 | grep -o '[0-9][0-9]*$'; }
registry_pid() { registry_field pid; }
wait_running() {
  for _ in $(seq 1 60); do
    env PLANNOTATOR_DATA_DIR="$DATA" "$BINARY" inbox status >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}
owned_by_launchd() {
  local pid out
  pid=$(registry_pid) || return 1
  out=$(launchctl print "gui/$UID_NUM/$LABEL" 2>&1) || { echo "  launchctl print: $out" | head -n 3; return 1; }
  echo "  serving pid $pid; launchd: $(printf '%s\n' "$out" | grep -E '^[[:space:]]*(pid|state) = ' | tr -s '\t ' ' ' | tr '\n' ';')"
  printf '%s\n' "$out" | grep -Eq "^[[:space:]]*pid = $pid\$" && printf '%s\n' "$out" | grep -Eq '^[[:space:]]*state = running'
}
probe_says() { grep -qx "$1" "$PROBE_LOG" 2>/dev/null; }
scenario() {
  local name=$1
  echo "== $name"
  check "$name: the Inbox answers" wait_running
  check "$name: the Inbox serving is the login item's launchd job in gui/$UID_NUM" owned_by_launchd
  check "$name: a child it spawns is in the Aqua session" "probe_says session=Aqua"
  check "$name: a child it spawns reads the login keychain item made here" "probe_says keychain=read"
  grep -E 'Inbox login (session|item):' "$DATA/inbox/inbox.log" 2>/dev/null | tail -n 3 | sed 's/^/  log: /' || true
  : > "$PROBE_LOG"
}

# 1. An agent's or a person's start from outside, the job not loaded: launchd is asked to bootstrap it.
: > "$PROBE_LOG"
outside "env $START_ENV '$BINARY' inbox --background" || echo "::warning::inbox --background from outside exited non-zero"
scenario "start from outside, job not loaded"

# 2. `plannotator inbox restart` from outside, the job loaded: kickstart.
outside "env $START_ENV '$BINARY' inbox restart" || echo "::warning::inbox restart from outside exited non-zero"
scenario "restart from outside"

# 3. The incident's shape: an older Plannotator's detached restart, started outside (its own markers, no launchd).
outside "env $START_ENV '$BINARY' inbox stop" || true
outside "env $START_ENV PLANNOTATOR_INBOX_LOCK_HELD=1 PLANNOTATOR_INBOX_DETACHED=1 nohup '$BINARY' inbox --no-open >/dev/null 2>&1 </dev/null &" || true
scenario "an older version's detached restart, outside"

# 4. The window's Restart (Update, a linked computer's Update): the job restarts itself.
port=$(registry_field port)
before=$(registry_pid)
curl -fsS -X POST -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$port/api/inbox/restart" >/dev/null || echo "::warning::the restart route did not answer 2xx"
for _ in $(seq 1 40); do [ "$(registry_pid || true)" != "$before" ] && break; sleep 0.5; done
scenario "the window's Restart"

[ "$FAILED" = 0 ] && echo "OK: every start ended in the login session ($MODE)" || exit 1
