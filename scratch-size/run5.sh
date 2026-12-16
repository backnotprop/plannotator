#!/usr/bin/env bash
# Size study, part 5 (scratch): what server-side Shiki (@pierre/diffs/ssr preloadFile) costs in the binary.
set -uo pipefail
cd /w
if [ "$(bun --version 2>/dev/null)" != "1.4.4" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4" > /tmp/bun-install.log 2>&1 || { tail -5 /tmp/bun-install.log; exit 1; }
  export PATH="$HOME/.bun/bin:$PATH"
fi
bun install --frozen-lockfile > /tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
(bun run build:review && bun run build:hook) > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
mkdir -p out
BASE=(--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --format=esm --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true)
compile() { local label=$1 target=$2; shift 2; bun build apps/hook/server/index.ts "${BASE[@]}" "$@" --target=bun-$target --outfile "out/$label-${target%-baseline}" > "/tmp/c-$label-$target.log" 2>&1 || { echo "COMPILE FAIL $label $target"; tail -20 "/tmp/c-$label-$target.log"; }; }
for tg in darwin-arm64 linux-x64-baseline; do compile base $tg --bytecode; compile basenobc $tg; done
perl -0pi -e 's#import \{ preloadFile \} from "\@pierre/diffs/ssr";#const preloadFile = async (_: unknown): Promise<{ prerenderedHTML?: string }> => { throw new Error("client renders"); };#' packages/server/reference-handlers.ts
grep -c "client renders" packages/server/reference-handlers.ts
for tg in darwin-arm64 linux-x64-baseline; do compile noshiki $tg --bytecode; compile noshikinobc $tg; done
bun build apps/hook/server/index.ts --target=bun --format=esm --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true --outdir /tmp/srv > /dev/null 2>&1; ls -la /tmp/srv/index.js | awk '{print "server bundle without ssr:", $5}'
bun scratch-size/server-parts.ts /tmp/srv/index.js | head -8
cat > /tmp/size1.sh <<'SH'
f=$1; cd /w/out
d=$(stat -c %s "$f"); g=$(gzip -9 -n -c "$f" | wc -c); x=$(tar --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - "$f" | xz -9 -T2 | wc -c)
awk -v f="$f" -v d="$d" -v g="$g" -v x="$x" 'BEGIN { printf "%s %.2f %.2f %.2f\n", f, d/1e6, g/1e6, x/1e6 }'
SH
chmod +x /tmp/size1.sh
echo "file disk_MB gz_MB txz_MB"
ls out | xargs -P 8 -n 1 /tmp/size1.sh | sort
chmod +x out/*-linux-x64
for b in base noshiki; do for i in 1 2 3 4 5 6 7 8 9 10; do s=$(date +%s%N); out/$b-linux-x64 --version > /dev/null; echo $(( ($(date +%s%N) - s) / 1000000 )); done | sort -n | awk -v b=$b '{a[NR]=$1} END {print b, "--version ms median", a[int((NR+1)/2)], "worst", a[NR]}'; done
