#!/usr/bin/env bash
# Send only the driver and delta. Boat downloads the public base directly.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
before=$(git rev-parse --verify "${1:-v0.29.32}^{commit}")
after=$(git rev-parse --verify "${2:-origin/main}^{commit}")
work=$(mktemp -d "$HOME/.inbox-bench.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
git init -q "$work"
cp scripts/inbox-bench/{run,window,history,history-window}.ts tests/e2e/raw-cdp.ts "$work"
printf '%s\n' "$before" "$after" > "$work/revisions"
git diff --binary --no-ext-diff "$before" "$after" > "$work/changes.patch"
workers=1000
net=-
cpu=-
threads=-
frames=-
view=-
layout=-
chat=-
pairs=3
size=large
mode=full
fixture=coordinator
for option in "${@:3}"; do
  case "$option" in
    --navigation-only) mode=navigation ;;
    --ordinary) fixture=ordinary ;;
    --workers=20) workers=20 ;;
    --history) fixture=history ;;
    --net=*) net="${option#--net=}" ;;
    --cpu=*) cpu="${option#--cpu=}" ;;
    --threads=*) threads="${option#--threads=}" ;;
    --frames) frames=1 ;;
    --view=*) view="${option#--view=}" ;;
    --chat=*) chat="${option#--chat=}" ;;
    --layout=all) layout=all ;;
    --pairs=*) pairs="${option#--pairs=}" ;;
    --size=*) size="${option#--size=}" ;;
    *) echo "Usage: $0 [base] [candidate] [--navigation-only] [--cpu=6] [--pairs=3] [--size=xlarge] [--layout=all] [--workers=20 | --ordinary | --history [--net=60,20] [--threads=50] [--frames] [--view=list] [--chat=1000]]" >&2; exit 2 ;;
  esac
done
if [ "$fixture" = ordinary ] && [ "$workers" != 1000 ]; then echo "Use --ordinary without --workers=20" >&2; exit 2; fi
printf '%s %s %s %s %s %s %s %s %s %s %s\n' "$workers" "$mode" "$fixture" "$net" "$cpu" "$threads" "$frames" "$view" "$pairs" "$chat" "$layout" > "$work/mode"
git -C "$work" add revisions changes.patch run.ts window.ts history.ts history-window.ts raw-cdp.ts mode

cat > "$work/boat.sh" <<'BOAT'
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
  cp run.ts window.ts history.ts history-window.ts "$rev/scripts/inbox-bench/"
  cp raw-cdp.ts "$rev/tests/e2e/raw-cdp.ts"
  (
    cd "$rev"
    bun install --frozen-lockfile >/tmp/install.log
    bun run --cwd apps/inbox build >/tmp/build.log
  )
done
read -r workers kind scenario net cpu threads frames view pairs chat layout < mode
export BENCH_NET="${net#-}" BENCH_CPU="${cpu#-}" BENCH_THREADS="${threads#-}" BENCH_FRAMES="${frames#-}" BENCH_VIEW="${view#-}" BENCH_CHAT="${chat#-}" BENCH_LAYOUT="${layout#-}"
args=()
if [ "$kind" = navigation ]; then args+=(--navigation-only); fi
if [ "$scenario" = ordinary ]; then args+=(--ordinary); fi
if [ "$scenario" = history ]; then echo "history: $(nproc) CPUs"; fi
if [ "$workers" = 20 ]; then args+=(--workers=20); fi
for round in $(seq "$pairs"); do
  set -- "$before" "$after"
  if ((round % 2 == 0)); then set -- "$after" "$before"; fi
  for rev; do
    echo "BEGIN $round $rev"
    if [ "$scenario" = history ]; then (cd "$rev" && timeout 20m bun scripts/inbox-bench/history.ts)
    else (cd "$rev" && timeout 10m bun scripts/inbox-bench/run.ts "${args[@]}"); fi
  done
done
BOAT

offload run --session "${OFFLOAD_SESSION:?set OFFLOAD_SESSION}" --team plannotator --size "$size" \
  --dir "$work" --hours 2 --why "Measure both production Inbox revisions ($fixture fixture)" --script "$work/boat.sh"
