#!/usr/bin/env bash
# Send only the driver and delta. Boat downloads the public base directly.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
before=$(git rev-parse --verify "${1:-v0.29.32}^{commit}")
after=$(git rev-parse --verify "${2:-origin/main}^{commit}")
work=$(mktemp -d "$HOME/.inbox-bench.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
git init -q "$work"
cp scripts/inbox-bench/{run,window}.ts "$work"
printf '%s\n' "$before" "$after" > "$work/revisions"
git diff --binary --no-ext-diff "$before" "$after" > "$work/changes.patch"
git -C "$work" add revisions changes.patch run.ts window.ts

offload run --session "${OFFLOAD_SESSION:?set OFFLOAD_SESSION}" --team plannotator \
  --dir "$work" --why "Measure both production Inbox revisions with 1000 workers, desktop and phone" -- '
set -euo pipefail
node -v
bun -v
before=$(head -1 revisions)
after=$(tail -1 revisions)
mkdir "$before"
curl -fsSL --retry 2 "https://codeload.github.com/backnotprop/plannotator/tar.gz/$before" |
  tar xz --strip-components=1 -C "$before"
cp -R "$before" "$after"
(export GIT_CEILING_DIRECTORIES="$PWD" && cd "$after" && git apply --binary ../changes.patch)
for rev in "$before" "$after"; do
  mkdir -p "$rev/scripts/inbox-bench"
  cp run.ts window.ts "$rev/scripts/inbox-bench/"
  (
    cd "$rev"
    bun install --frozen-lockfile >/tmp/install.log
    bun run --cwd apps/inbox build >/tmp/build.log
  )
done
for round in 1 2 3; do
  for rev in "$before" "$after"; do
    echo "BEGIN $round $rev"
    (cd "$rev" && timeout 10m bun scripts/inbox-bench/run.ts)
  done
done
'
