#!/bin/sh
# Run the Claude Code mod's engine-harness tests (`claude plugin test`, Claude
# Code >= 2.1.287 with hooks modules on) against the plugin as it ships.
#
# `claude plugin test <dir>` loads every *.test.ts in the plugin directory, and
# apps/hook also holds the CLI and its bun tests, which the harness cannot load.
# So this stages a copy of just the plugin parts: the manifest, hooks.json, the
# mod's sources (not its bun tests) and apps/hook/tests/.
#
# Two plugins. The mod names no `tool.run` (its run hook is `tool.*`), so its
# module must load and every test pass on EVERY engine of the matrix, 2.1.287
# included. The companion plugin `plannotator-run` (apps/hook-run), whose one
# hook is `tool.run` by name, is loaded by the tests as an inline plugin from
# 2.1.326 (tests/register.test.ts); here it is also staged on its own and
# checked with `claude plugin validate`: refused for naming tool.run before
# 2.1.326, clean from 2.1.326.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
plugin="$root/apps/hook"
stage=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-mod-test.XXXXXX")
companion=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-run-test.XXXXXX")
trap 'rm -rf "$stage" "$companion"' EXIT INT TERM

mkdir -p "$stage/hooks"
cp -R "$plugin/.claude-plugin" "$stage/"
cp "$plugin/hooks/hooks.json" "$stage/hooks/"
cp -R "$plugin/hooks/mod" "$stage/hooks/mod"
rm -rf "$stage/hooks/mod/testing"
find "$stage/hooks/mod" -name '*.test.ts' -delete
cp -R "$plugin/tests" "$stage/tests"
# The companion's module, which the tests load as an inline plugin beside the
# mod (its `register` is self-contained).
cp "$root/apps/hook-run/hooks/register.ts" "$stage/tests/plannotator-run-register.ts"

# The companion plugin as it ships.
cp -R "$root/apps/hook-run/.claude-plugin" "$companion/"
cp -R "$root/apps/hook-run/hooks" "$companion/hooks"

# The version under test, for the tests that hold an engine to what its version
# offers (tests/engine-under-test.ts): a test's own `$` cannot tell.
version=$(claude --version 2>/dev/null | sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1)
echo "Claude Code under test: ${version:-unknown}"
if [ -n "$version" ]; then
  printf "export const CLAUDE_CODE_VERSION: string | undefined = '%s'\n" "$version" > "$stage/tests/engine-under-test.ts"
fi

# Claude Code before 2.1.326 has no tool.run event and refuses a whole hooks
# module that names it: there the companion must be refused, for that reason,
# and the mod must load and pass unaffected. What the kit cannot show: the
# plugin's command hooks (hooks.json, plan review on ExitPlanMode) and the
# /plannotator-* skills, which it never runs.
floor=2.1.326
old=0
if [ -n "$version" ] && [ "$version" != "$floor" ] && [ "$(printf '%s\n%s\n' "$version" "$floor" | sort -V | head -n 1)" = "$version" ]; then
  old=1
fi
# Without colour codes, so the lines can be counted.
strip() { LC_ALL=C sed "s/$(printf '\033')\[[0-9;]*m//g"; }
failed=0

echo "== claude plugin validate: plannotator =="
main_status=0
claude plugin validate "$stage" > "$stage/validate-main.raw" 2>&1 || main_status=$?
strip < "$stage/validate-main.raw" | cut -c1-400
echo "exit: $main_status"
if [ "$main_status" != 0 ]; then
  echo "FAIL: the plannotator plugin does not validate on ${version:-unknown}" >&2
  failed=1
fi

echo "== claude plugin validate: plannotator-run =="
run_status=0
claude plugin validate "$companion" > "$stage/validate-run.raw" 2>&1 || run_status=$?
strip < "$stage/validate-run.raw" | cut -c1-400
echo "exit: $run_status"
if [ "$old" = 1 ]; then
  if [ "$run_status" = 0 ] || ! strip < "$stage/validate-run.raw" | grep -q '"tool\.run" is not an event'; then
    echo "FAIL: on $version the plannotator-run plugin must be refused for naming tool.run" >&2
    failed=1
  fi
elif [ "$run_status" != 0 ]; then
  echo "FAIL: the plannotator-run plugin does not validate on ${version:-unknown}" >&2
  failed=1
fi

echo "== claude plugin test: plannotator, the companion inline from $floor =="
test_status=0
claude plugin test "$stage" > "$stage/plugin-test.raw" 2>&1 || test_status=$?
strip < "$stage/plugin-test.raw" > "$stage/plugin-test.out"
cat "$stage/plugin-test.out"
fails=$(grep -c '^(fail) ' "$stage/plugin-test.out" || true)
passes=$(grep -c '^(pass) ' "$stage/plugin-test.out" || true)
echo "== on ${version:-unknown}: $fails failed, $passes passed; exit $test_status =="
if [ "$test_status" != 0 ]; then
  echo "FAIL: claude plugin test failed on ${version:-unknown}" >&2
  failed=1
fi
# The mod's module must load on every engine, the companion's wherever the
# tests load it (2.1.326+). A test's own stand-in plugins are not checked here.
if grep -q 'plannotator\(-run\)\{0,1\}: hooks module did not load' "$stage/plugin-test.out"; then
  grep 'plannotator\(-run\)\{0,1\}: hooks module did not load' "$stage/plugin-test.out" | cut -c1-400
  echo "FAIL: the plannotator or plannotator-run module was refused on ${version:-unknown}" >&2
  failed=1
fi
exit "$failed"
