#!/usr/bin/env bash
# Made-up Inbox scene: 900 threads, 50 long-polling sessions, a window reading the list. CPU and a named profile.
set -uo pipefail
cd /w
if ! bun --version 2>/dev/null | grep -q '^1\.4'; then curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4" > /tmp/b0.log 2>&1 || exit 1; export PATH="$HOME/.bun/bin:$PATH"; fi
bun install --frozen-lockfile > /tmp/i.log 2>&1 || { tail -20 /tmp/i.log; exit 1; }
S=/tmp/scene
mkdir -p $S/home $S/proj $S/prof /w/out
export HOME=$S/home PLANNOTATOR_DATA_DIR=$S/data PLANNOTATOR_BROWSER=/usr/bin/true PLANNOTATOR_SKIP_BROWSER_OPEN=1 NO_BROWSER=1
git -C $S/proj init -q && git -C $S/proj -c user.email=a@b -c user.name=Ada commit -q --allow-empty -m init
LOAD=${LOAD_SECONDS:-120}
mkdir -p $S/data && echo '{"inboxDebug":true,"experimental":{"grid":true,"swarm":true,"coordinator":true,"thread-pane":true,"super":true,"assistant":true,"spaces":true,"views":true,"subagents":true}}' > $S/data/config.json
bun perf-scene/serve.ts $S/data $S/info1.json 900 > /w/out/seed-server.log 2>&1 &
SP=$!
for i in $(seq 1 120); do [ -f $S/info1.json ] && break; sleep 1; done
bun perf-scene/drive.ts seed $S/info1.json $S/proj 0 2>&1 | tail -5
kill $SP; wait $SP 2>/dev/null
tail -3 /w/out/seed-server.log
bun --cpu-prof --cpu-prof-dir=$S/prof perf-scene/serve.ts $S/data $S/info2.json $((LOAD + 15)) > /w/out/load-server.log 2>&1 &
SP=$!
for i in $(seq 1 120); do [ -f $S/info2.json ] && break; sleep 1; done
bun perf-scene/drive.ts load $S/info2.json $S/proj $LOAD 2>&1 | tail -3
wait $SP
grep -v "^\[" /w/out/load-server.log | head -60
P=$(ls $S/prof/*.cpuprofile | head -1)
cp "$P" /w/out/load.cpuprofile
bun perf-scene/analyze.ts "$P" > /w/out/analysis.txt 2>&1
head -120 /w/out/analysis.txt
