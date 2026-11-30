#!/usr/bin/env bash
# EXPERIMENT (do not merge). Locate, inside the installed Claude Code build,
# the code paths behind the plugin commands this experiment runs, for
# interoperability analysis. Writes short excerpts to a file for the artifact
# only; the log shows match counts, not code.
set -u
out="${1:?output file}"
: > "$out"
root=$(npm root -g)
echo "npm root: $root"
ls -la "$root/@anthropic-ai/" 2>&1
src=""
for f in "$root/@anthropic-ai/claude-code/cli.js" "$root/@anthropic-ai/claude-code/cli.mjs"; do
  [ -f "$f" ] && src="$f" && break
done
if [ -z "$src" ]; then
  # Native build: the largest file under the package folders, its strings.
  big=$(find "$root/@anthropic-ai" -type f -size +20M 2>/dev/null | head -n 1)
  echo "native build file: ${big:-none}"
  [ -n "$big" ] || { echo "no source found" >> "$out"; exit 0; }
  src="$RUNNER_TEMP/cc-strings.txt"
  strings -n 6 "$big" > "$src"
fi
echo "source scanned: $src ($(wc -c < "$src") bytes)"
echo "source: $src" >> "$out"
while IFS= read -r pat; do
  [ -n "$pat" ] || continue
  n=$(grep -c -F -- "$pat" "$src" || true)
  echo "pattern [$pat]: $n lines"
  {
    echo
    echo "===== [$pat] ($n lines)"
    grep -o -E -- ".{0,260}$(printf '%s' "$pat" | sed 's/[][\.*^$(){}?+|/]/\\&/g').{0,260}" "$src" | head -n 3
  } >> "$out"
done <<'EOF'
already on disk
Successfully added marketplace
Invalid marketplace source format
is already at the latest version
.orphaned_at
Also uninstalled
FORCE_AUTOUPDATE_PLUGINS
Plugin updated:
gitCommitSha
is not an event
hooks module did not load
doesn't match its extraKnownMarketplaces
replacedSource
Plugin autoupdate
Checking for updates for plugin
autoUpdate:
EOF
