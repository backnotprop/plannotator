#!/usr/bin/env bash
# Size study, part 2 (scratch): partial bytecode (--bytecode-depth) against full bytecode, same machine.
set -uo pipefail
cd /w
if [ "$(bun --version 2>/dev/null)" != "1.4.4" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4" > /tmp/bun-install.log 2>&1 || { tail -5 /tmp/bun-install.log; exit 1; }
  export PATH="$HOME/.bun/bin:$PATH"
fi
bun install --frozen-lockfile > /tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
echo "bun 1.4.4 bytecode flags:"; bun build --help 2>&1 | grep -i -E "bytecode|trim"
BUNC=bun
if ! bun build --help 2>&1 | grep -q -- "--bytecode-depth"; then
  mkdir -p /tmp/b145 && curl -fsSL https://bun.sh/install | BUN_INSTALL=/tmp/b145 bash -s "bun-v1.4.5" > /tmp/b145.log 2>&1
  BUNC=/tmp/b145/bin/bun; echo "using $($BUNC --version) for every compile in this run"; $BUNC build --help 2>&1 | grep -i -E "bytecode|trim"
fi
(bun run build:review && bun run build:hook) > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
mkdir -p out
BASE=(--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --format=esm --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true)
compile() { local label=$1 target=$2; shift 2; $BUNC build apps/hook/server/index.ts "${BASE[@]}" "$@" --target=bun-$target --outfile "out/$label-${target%-baseline}" > "/tmp/c-$label.log" 2>&1 || { echo "COMPILE FAIL $label $target"; tail -20 "/tmp/c-$label.log"; }; }
for tg in darwin-arm64 linux-x64-baseline; do
  compile base $tg --bytecode
  compile nobc $tg
  compile d0 $tg --bytecode --bytecode-depth=0
  compile d1 $tg --bytecode --bytecode-depth=1
  compile d2 $tg --bytecode --bytecode-depth=2
  compile d3 $tg --bytecode --bytecode-depth=3
done
cat > /tmp/size1.sh <<'SH'
f=$1; cd /w/out
d=$(stat -c %s "$f"); g=$(gzip -9 -n -c "$f" | wc -c); x=$(tar --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - "$f" | xz -9 -T2 | wc -c)
printf "%s %.2f %.2f %.2f\n" "$f" "$(echo "$d/1000000" | bc -l)" "$(echo "$g/1000000" | bc -l)" "$(echo "$x/1000000" | bc -l)"
SH
chmod +x /tmp/size1.sh
echo "file disk_MB gz_MB txz_MB"
ls out | xargs -P 8 -n 1 /tmp/size1.sh | sort
if ! node -e "require('/w/node_modules/@playwright/test').chromium.launch().then(b=>b.close())" > /tmp/pw.log 2>&1; then
  (npx playwright install --with-deps chromium || npx playwright install chromium) > /tmp/pwi.log 2>&1; tail -2 /tmp/pwi.log
fi
chmod +x out/*-linux-x64
RUNS=${RUNS:-10} node scratch-size/speed.cjs /w/out/speed2.json base=/w/out/base-linux-x64 nobc=/w/out/nobc-linux-x64 d0=/w/out/d0-linux-x64 d1=/w/out/d1-linux-x64 d2=/w/out/d2-linux-x64 d3=/w/out/d3-linux-x64 2>&1 | tail -40
echo done
