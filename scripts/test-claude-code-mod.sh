#!/bin/sh
# Run the Claude Code mod's engine-harness tests (`claude plugin test`, Claude
# Code >= 2.1.287 with hooks modules on) against the plugin as it ships. The
# mod needs 2.1.326 or later; on an older engine see the floor check below.
#
# `claude plugin test <dir>` loads every *.test.ts in the plugin directory, and
# apps/hook also holds the CLI and its bun tests, which the harness cannot load.
# So this stages a copy of just the plugin parts: the manifest, hooks.json, the
# mod's sources (not its bun tests) and apps/hook/tests/.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
plugin="$root/apps/hook"
stage=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-mod-test.XXXXXX")
trap 'rm -rf "$stage"' EXIT INT TERM

mkdir -p "$stage/hooks"
cp -R "$plugin/.claude-plugin" "$stage/"
cp "$plugin/hooks/hooks.json" "$stage/hooks/"
cp -R "$plugin/hooks/mod" "$stage/hooks/mod"
rm -rf "$stage/hooks/mod/testing"
find "$stage/hooks/mod" -name '*.test.ts' -delete
cp -R "$plugin/tests" "$stage/tests"

# The version under test, for the tests that hold an engine to what its version
# offers (tests/engine-under-test.ts): a test's own `$` cannot tell.
version=$(claude --version 2>/dev/null | sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1)
echo "Claude Code under test: ${version:-unknown}"
if [ -n "$version" ]; then
  printf "export const CLAUDE_CODE_VERSION: string | undefined = '%s'\n" "$version" > "$stage/tests/engine-under-test.ts"
fi

# Claude Code before 2.1.326 has no tool.run event and refuses the whole hooks
# module for naming it, so the mod needs 2.1.326 or later (#3915). There the
# harness can show one thing: the kit loads the plugin and refuses its module
# for that reason alone: the run fails, and no module is refused for anything else.
# What it cannot show: the plugin's command hooks (hooks.json, plan review on
# ExitPlanMode) and the /plannotator-* skills, which the kit never runs.
floor=2.1.326
if [ -n "$version" ] && [ "$version" != "$floor" ] && [ "$(printf '%s\n%s\n' "$version" "$floor" | sort -V | head -n 1)" = "$version" ]; then
  echo "Claude Code $version is before $floor: the mod's module must be refused for naming tool.run, and nothing else may fail."
  raw="$stage/plugin-test.raw"
  out="$stage/plugin-test.out"
  if claude plugin test "$stage" > "$raw" 2>&1; then
    cat "$raw"
    echo "FAIL: the harness passed on $version; the module was expected to be refused" >&2
    exit 1
  fi
  # Without colour codes, so the lines can be counted.
  LC_ALL=C sed "s/$(printf '\033')\[[0-9;]*m//g" "$raw" > "$out"
  fails=$(grep -c '^(fail) ' "$out" || true)
  passes=$(grep -c '^(pass) ' "$out" || true)
  # Every "hooks module did not load" line must name the tool.run refusal (the
  # mod's, or the test's own stand-in guard's): a module refused for any other
  # reason fails the job. A test that never loads the module may still pass.
  refusals=$(grep -c 'hooks module did not load: ' "$out" || true)
  other=$(grep 'hooks module did not load: ' "$out" | grep -vc '"tool\.run" is not an event' || true)
  echo "tests: $fails failed, $passes passed; module refusals: $refusals, for another reason: $other"
  grep -m 1 'plannotator: hooks module did not load: .*"tool\.run" is not an event' "$out" | cut -c1-400 || true
  if [ "$fails" = 0 ] || [ "$other" != 0 ] \
    || ! grep -q 'plannotator: hooks module did not load: .*"tool\.run" is not an event' "$out"; then
    cat "$out"
    echo "FAIL: on $version the plannotator module must be refused for naming tool.run, and for no other reason" >&2
    exit 1
  fi
  # For the log, not asserted: what the engine's own check says of the plugin.
  echo "claude plugin validate (not asserted):"
  claude plugin validate "$stage" 2>&1 | cut -c1-400 || true
  exit 0
fi

claude plugin test "$stage"
