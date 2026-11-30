#!/usr/bin/env bash
# EXPERIMENT (do not merge). Can a Claude Code version be given the
# Plannotator plugin from the v0.29.8 tag, kept there, and moved forward again?
# Runs only in CI, in a throwaway HOME, with no login and no API key.
#
# Usage: plugin-tag-pin.sh pin|swap
#   pin:  E1 (add at the tag, install), E1c (the installer's two update
#         commands keep it there), E2 (forward again), E3 (loading) for each.
#   swap: E1b, today's install first, then (i) add at the tag over the
#         existing name, (ii) remove, add at the tag, install; E3 for each.
set -u

scenario="${1:?pin or swap}"
results="${RESULTS:?}"
repo="backnotprop/plannotator"
tag="v0.29.8"
id="plannotator@plannotator"
cfg="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
version=$(claude --version 2>/dev/null | sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1)

note() { echo "RESULT: $*"; echo "$*" >> "$results"; }

# Print the command, its output and its exit code. Never fails the job.
last_out=""
run() {
  echo
  echo "+ $*"
  last_out=$(timeout 600 "$@" 2>&1)
  last_rc=$?
  printf '%s\n' "$last_out"
  echo "[exit $last_rc]"
  return 0
}

# The installed record and what content it holds.
inspect() {
  label="$1"
  echo
  echo "=== inspect: $label ==="
  run claude plugin marketplace list --json
  mref=$(printf '%s\n' "$last_out" | jq -r '[.[] | select(.name=="plannotator")][0] | "source=\(.source // "-") repo=\(.repo // "-") ref=\(.ref // "none")"' 2>/dev/null || echo "unparsed")
  run claude plugin list --json
  list="$last_out"
  pv=$(printf '%s\n' "$list" | jq -r --arg id "$id" '[.[] | select(.id==$id)][0].version // "none"' 2>/dev/null || echo "unparsed")
  ip=$(printf '%s\n' "$list" | jq -r --arg id "$id" '[.[] | select(.id==$id)][0].installPath // ""' 2>/dev/null || echo "")
  rf=$(printf '%s\n' "$list" | jq -r --arg id "$id" '[.[] | select(.id==$id)][0].readFromFolder // ""' 2>/dev/null || echo "")
  errs=$(printf '%s\n' "$list" | jq -c --arg id "$id" '[.[] | select(.id==$id)][0] | {errors, notes}' 2>/dev/null || echo "")
  echo "--- installed_plugins.json"
  cat "$cfg/plugins/installed_plugins.json" 2>/dev/null || echo "(none)"
  echo
  echo "--- known_marketplaces.json"
  cat "$cfg/plugins/known_marketplaces.json" 2>/dev/null || echo "(none)"
  echo
  echo "--- plugin cache folders"
  ls -la "$cfg/plugins/cache/plannotator/plannotator/" 2>/dev/null || echo "(none)"
  sha=$(jq -r '.plugins["plannotator@plannotator"][0].gitCommitSha // "none"' "$cfg/plugins/installed_plugins.json" 2>/dev/null || echo "none")
  # The marketplace clone itself: which commit it sits on decides what a
  # later `plugin update` sees (once main's plugin.json says 0.29.9).
  mloc=$(jq -r '.plannotator.installLocation // ""' "$cfg/plugins/known_marketplaces.json" 2>/dev/null || echo "")
  mhead="none"
  if [ -n "$mloc" ] && [ -d "$mloc" ]; then
    mhead="$(git -C "$mloc" rev-parse --short=10 HEAD 2>/dev/null || echo '?') branch=$(git -C "$mloc" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?') describe=$(git -C "$mloc" describe --tags --exact-match 2>/dev/null || echo '-')"
    echo "--- marketplace clone $mloc: $mhead"
    git -C "$mloc" log -1 --format='%H %cs %s' 2>&1 || true
  fi
  mainsha=$(git ls-remote "https://github.com/$repo" refs/heads/main 2>/dev/null | cut -c1-10)
  note "[$version] $label: marketplace clone HEAD=$mhead (origin main is $mainsha)"
  content=""
  for d in "$ip" "$rf"; do
    [ -n "$d" ] || continue
    f="$d/hooks/mod/register.ts"
    echo "--- grep on('tool in $f"
    grep -n "on('tool" "$f" 2>&1 || true
    if grep -qF "on('tool.run'" "$f" 2>/dev/null; then c="MAIN(tool.run)"
    elif grep -qF "on('tool.*'" "$f" 2>/dev/null; then c="v0.29.8(tool.*)"
    else c="unknown"; fi
    content="$content ${d##*/plugins/}=$c"
  done
  [ -n "$content" ] || content=" no-install-path"
  note "[$version] $label: marketplace $mref | plugin version=$pv gitCommitSha=$sha | content:$content | list errors/notes=$errs"
}

# E3: does this engine load the installed plugin's hooks module? No login:
# `claude plugin test` (the engine's own test kit) on a staged copy of the
# installed plugin with its own tests, as scripts/test-claude-code-mod.sh does.
load() {
  label="$1"
  ip=$(claude plugin list --json 2>/dev/null | jq -r --arg id "$id" '[.[] | select(.id==$id)][0].installPath // ""' 2>/dev/null)
  echo
  echo "=== load: $label ($ip) ==="
  if [ -z "$ip" ] || [ ! -d "$ip" ]; then note "[$version] $label load: no install path"; return 0; fi
  run claude plugin details "$id"
  run claude plugin validate "$ip"
  stage=$(mktemp -d)
  mkdir -p "$stage/hooks"
  cp -R "$ip/.claude-plugin" "$stage/"
  cp "$ip/hooks/hooks.json" "$stage/hooks/"
  cp -R "$ip/hooks/mod" "$stage/hooks/mod"
  rm -rf "$stage/hooks/mod/testing"
  find "$stage/hooks/mod" -name '*.test.ts' -delete
  cp -R "$ip/tests" "$stage/tests"
  [ -n "$version" ] && printf "export const CLAUDE_CODE_VERSION: string | undefined = '%s'\n" "$version" > "$stage/tests/engine-under-test.ts"
  echo "+ claude plugin test <staged copy of $ip>"
  timeout 600 claude plugin test "$stage" > "$stage.raw" 2>&1
  trc=$?
  LC_ALL=C sed "s/$(printf '\033')\[[0-9;]*m//g" "$stage.raw" > "$stage.out"
  tail -n 60 "$stage.out"
  echo "[exit $trc]"
  fails=$(grep -c '^(fail) ' "$stage.out" || true)
  passes=$(grep -c '^(pass) ' "$stage.out" || true)
  refusal=$(grep -m 1 'plannotator: hooks module did not load' "$stage.out" | cut -c1-240 || true)
  if [ -n "$refusal" ]; then verdict="REFUSED: $refusal"
  elif [ "$trc" -eq 0 ]; then verdict="ACCEPTED (all tests pass)"
  else verdict="tests failed with no module refusal"; fi
  note "[$version] $label load (claude plugin test): exit=$trc pass=$passes fail=$fails => $verdict"
}

echo "Claude Code: $(claude --version 2>&1)"
note "[$version] scenario=$scenario HOME=$HOME (throwaway), no login"
run claude plugin --help
run claude plugin marketplace --help
run claude plugin install --help
run claude plugin update --help

case "$scenario" in
pin)
  # The other documented ref form, owner/repo@ref: accepted?
  run claude plugin marketplace add "$repo@$tag"
  note "[$version] E1 add $repo@$tag: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  run claude plugin marketplace list --json
  note "[$version] E1 @-form list: $(printf '%s' "$last_out" | jq -c '[.[] | {name, repo, ref}]' 2>/dev/null)"
  run claude plugin marketplace remove plannotator
  note "[$version] E1 remove after @-form: exit=$last_rc"

  # E1: the #ref form, then install.
  run claude plugin marketplace add "$repo#$tag"
  note "[$version] E1 add $repo#$tag: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  run claude plugin install "$id" --scope user
  note "[$version] E1 install: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  inspect "E1 pinned"
  load "E1 pinned"

  # E1c: what the installer runs today (install.sh update_claude_plugin_if_installed).
  run claude plugin marketplace update plannotator
  note "[$version] E1c marketplace update: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  run claude plugin update "$id" --scope user
  note "[$version] E1c plugin update: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  run claude plugin marketplace update
  note "[$version] E1c marketplace update (all): exit=$last_rc"
  inspect "E1c after installer's update commands"

  # E2: forward again.
  run claude plugin marketplace remove plannotator
  note "[$version] E2 remove: exit=$last_rc: $(printf '%s' "$last_out" | tr '\n' ' ' | cut -c1-240)"
  inspect "E2 after remove"
  run claude plugin marketplace add "$repo"
  note "[$version] E2 add $repo: exit=$last_rc"
  run claude plugin install "$id" --scope user
  note "[$version] E2 install: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  inspect "E2 forward again"
  load "E2 forward again"
  ;;
swap)
  # Today's flow: no ref, main's content.
  run claude plugin marketplace add "$repo"
  note "[$version] E1b add $repo: exit=$last_rc"
  run claude plugin install "$id" --scope user
  note "[$version] E1b install: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  inspect "E1b start (today's install)"
  load "E1b start (today's install)"

  # (i) add at the tag over the existing name, no remove.
  run claude plugin marketplace add "$repo#$tag"
  note "[$version] E1b(i) add $repo#$tag over existing: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  inspect "E1b(i) after add-over"
  run claude plugin marketplace update plannotator
  note "[$version] E1b(i) marketplace update: exit=$last_rc"
  run claude plugin update "$id" --scope user
  note "[$version] E1b(i) plugin update: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  inspect "E1b(i) after add-over + update commands"

  # (ii) remove, add at the tag, install (same plugin.json version "0.29.8").
  run claude plugin marketplace remove plannotator
  note "[$version] E1b(ii) remove: exit=$last_rc: $(printf '%s' "$last_out" | tr '\n' ' ' | cut -c1-240)"
  inspect "E1b(ii) after remove"
  run claude plugin marketplace add "$repo#$tag"
  note "[$version] E1b(ii) add $repo#$tag: exit=$last_rc"
  run claude plugin install "$id" --scope user
  note "[$version] E1b(ii) install: exit=$last_rc: $(printf '%s' "$last_out" | tail -n 1 | cut -c1-200)"
  inspect "E1b(ii) remove+add-at-tag+install"
  load "E1b(ii) remove+add-at-tag+install"
  ;;
*) echo "unknown scenario $scenario" >&2; exit 2 ;;
esac

echo
echo "===== results ====="
cat "$results"
