#!/bin/sh
# Run the Claude Code mod's engine-harness tests (`claude plugin test`, Claude
# Code >= 2.1.287 with hooks modules on) against the plugin as it ships.
#
# `claude plugin test <dir>` loads every *.test.ts in the plugin directory, and
# apps/hook also holds the CLI and its bun tests, which the harness cannot load.
# So this stages a copy of just the plugin parts: the manifest, hooks.json, the
# mod's sources (not its bun tests) and apps/hook/tests/.
#
# EXPERIMENT (two plugins): the mod no longer names `tool.run` (a `tool.*` hook,
# as in v0.29.8), so its module must load and every test pass on EVERY engine of
# the matrix, 2.1.287 included. The companion plugin `plannotator-run`
# (apps/hook-run), whose one hook is `tool.run` by name, is loaded by the tests
# as an inline plugin; here it is also staged on its own and checked with
# `claude plugin validate`: refused for naming tool.run before 2.1.326, clean
# from 2.1.326.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
plugin="$root/apps/hook"
stage=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-mod-test.XXXXXX")
companion=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-run-test.XXXXXX")
probe=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-probe-test.XXXXXX")
trap 'rm -rf "$stage" "$companion" "$probe"' EXIT INT TERM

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

# A probe for another bridge, not used by the prototype: a module that adds a
# noun to `$` in `engine.create`. Only logged: does this engine accept it?
mkdir -p "$probe/.claude-plugin" "$probe/hooks"
printf '{ "name": "engine-create-probe", "version": "0.0.1", "description": "probe" }\n' > "$probe/.claude-plugin/plugin.json"
printf '{ "modules": ["./register.ts"] }\n' > "$probe/hooks/hooks.json"
cat > "$probe/hooks/register.ts" <<'EOF'
export function register(on: any) {
  on('engine.create', async ($: any, e: any, next: any) => {
    const built = await next(e)
    return { ...built, plannotatorProbe: { ping: async () => 'pong' } }
  })
}
EOF

# The version under test, for the tests that hold an engine to what its version
# offers (tests/engine-under-test.ts): a test's own `$` cannot tell.
version=$(claude --version 2>/dev/null | sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1)
echo "Claude Code under test: ${version:-unknown}"
if [ -n "$version" ]; then
  printf "export const CLAUDE_CODE_VERSION: string | undefined = '%s'\n" "$version" > "$stage/tests/engine-under-test.ts"
fi

floor=2.1.326
old=0
if [ -n "$version" ] && [ "$version" != "$floor" ] && [ "$(printf '%s\n%s\n' "$version" "$floor" | sort -V | head -n 1)" = "$version" ]; then
  old=1
fi
strip() { LC_ALL=C sed "s/$(printf '\033')\[[0-9;]*m//g"; }

# EXPERIMENT: where this engine decides the outcomes above (module refusal, one
# module per plugin, registration after register(), how tool.run picks hooks),
# a few short pieces of the installed build around fixed phrases, for the
# experiment's notes. Only when asked, and only into the file named by
# ENGINE_EXCERPTS_FILE, never into the job log (CI does not set it).
if [ -n "${ENGINE_EXCERPTS_FILE:-}" ]; then
  echo "engine excerpts written to $ENGINE_EXCERPTS_FILE (not printed)"
  exec 3>&1 1>>"$ENGINE_EXCERPTS_FILE"
  echo "== engine excerpts (${version:-unknown}) =="
  bin=$(command -v claude || true)
  real=$(readlink -f "$bin" 2>/dev/null || echo "$bin")
  pkg="$(npm root -g 2>/dev/null)/@anthropic-ai/claude-code"
  echo "claude: $real; package: $pkg"
  ls -la "$pkg" 2>/dev/null | head -n 20 || true
  files=$( { echo "$real"; find "$pkg" -type f \( -name '*.js' -o -name '*.mjs' -o -name 'claude' -o -name 'claude.exe' \) -size +500k 2>/dev/null; } | sort -u)
  for phrase in 'is not an event' 'one hooks module per plugin' 'register() returned' 'string literal' 'hooks module did not load' 'no hook answered this call' '"tool.run"' 'next.event' 'serve an allowed call at tool.run' 'ShadowRealm' 'runInContext' 'createContext' 'new Compartment' 'the scan of its hooks module did not see' 'a hook may not register hooks' 'globalThis'; do
    echo "--- phrase: $phrase"
    for f in $files; do
      [ -f "$f" ] || continue
      LC_ALL=C grep -aoF -m 3 "$phrase" "$f" > /dev/null 2>&1 || continue
      LC_ALL=C grep -aoE ".{0,160}$(printf '%s' "$phrase" | sed 's/[][\.*^$()+?{}|]/\\&/g').{0,160}" "$f" 2>/dev/null | head -n 3 | LC_ALL=C tr -cd '\11\12\40-\176' | sed "s|^|[$(basename "$f")] |" || true
    done
  done
  exec 1>&3 3>&-
fi

echo "== claude plugin validate: plannotator (main) =="
main_status=0
claude plugin validate "$stage" > "$stage/validate-main.raw" 2>&1 || main_status=$?
strip < "$stage/validate-main.raw" | cut -c1-400
echo "exit: $main_status"

echo "== claude plugin validate: plannotator-run (companion) =="
run_status=0
claude plugin validate "$companion" > "$stage/validate-run.raw" 2>&1 || run_status=$?
strip < "$stage/validate-run.raw" | cut -c1-400
echo "exit: $run_status"

echo "== claude plugin validate: engine.create probe (not asserted) =="
probe_status=0
claude plugin validate "$probe" > "$stage/validate-probe.raw" 2>&1 || probe_status=$?
strip < "$stage/validate-probe.raw" | cut -c1-400
echo "exit: $probe_status"

install_probe() {
  echo "== install probe (not asserted) on ${version:-unknown} =="
  for step in "plugin marketplace add $root" "plugin install plannotator@plannotator --scope user" "plugin install plannotator-run@plannotator --scope user" "plugin list" "plugin marketplace update plannotator" "plugin update plannotator-run@plannotator --scope user"; do
    echo "--- claude $step"
    step_status=0
    # shellcheck disable=SC2086
    timeout 60 claude $step > "$stage/install-step.raw" 2>&1 < /dev/null || step_status=$?
    strip < "$stage/install-step.raw" | tail -n 15 | cut -c1-300
    echo "exit: $step_status"
  done
  deps=$(mktemp -d "${TMPDIR:-/tmp}/plannotator-deps-test.XXXXXX")
  mkdir -p "$deps/.claude-plugin" "$deps/hooks"
  printf '{ "name": "deps-probe", "version": "0.0.1", "description": "probe", "dependencies": ["plannotator-run"] }\n' > "$deps/.claude-plugin/plugin.json"
  printf '{ "modules": ["./register.ts"] }\n' > "$deps/hooks/hooks.json"
  printf "export function register(on: any) {\n  on('session.start', async (\$: any, e: any, next: any) => next(e))\n}\n" > "$deps/hooks/register.ts"
  echo "--- claude plugin validate (dependencies probe)"
  deps_status=0
  claude plugin validate "$deps" > "$stage/validate-deps.raw" 2>&1 || deps_status=$?
  strip < "$stage/validate-deps.raw" | cut -c1-300
  echo "exit: $deps_status"
}

echo "== claude plugin test: plannotator (main), the companion inline =="
test_status=0
claude plugin test "$stage" > "$stage/plugin-test.raw" 2>&1 || test_status=$?
strip < "$stage/plugin-test.raw" > "$stage/plugin-test.out"
cat "$stage/plugin-test.out"
fails=$(grep -c '^(fail) ' "$stage/plugin-test.out" || true)
passes=$(grep -c '^(pass) ' "$stage/plugin-test.out" || true)
echo "== summary on ${version:-unknown} (old engine: $old) =="
echo "tests: $fails failed, $passes passed; exit $test_status"
echo "module refusals seen in the test output:"
grep 'hooks module did not load: ' "$stage/plugin-test.out" | sort | uniq -c | cut -c1-400 || true

failed=0
if [ "$test_status" != 0 ]; then
  echo "FAIL: claude plugin test failed on ${version:-unknown}" >&2
  failed=1
fi
if grep -q 'plannotator: hooks module did not load' "$stage/plugin-test.out"; then
  echo "FAIL: the main plannotator module was refused on ${version:-unknown}" >&2
  failed=1
fi
if [ "$old" = 1 ]; then
  # The companion must be refused here, for naming tool.run.
  if ! strip < "$stage/validate-run.raw" | grep -q 'tool\.run'; then
    echo "FAIL: on $version the companion was expected to be refused for naming tool.run" >&2
    failed=1
  fi
else
  if [ "$run_status" != 0 ]; then
    echo "FAIL: on $version the companion's validate failed" >&2
    failed=1
  fi
fi
# EXPERIMENT: what installing both plugins does on this engine (not asserted),
# after the harness run so nothing installed is loaded beside the staged copy.
# The checkout itself is the marketplace (a local folder), in the job's
# throwaway HOME and CLAUDE_CONFIG_DIR. Also: does this engine's validate take
# a plugin.json `dependencies` entry naming the companion?
if [ "${ENGINE_INSTALL_PROBE:-}" = 1 ]; then
  install_probe || true
fi
exit "$failed"
