#!/usr/bin/env bash
# Size study (scratch): build the release binaries and variants, measure size, download size and speed.
set -uo pipefail
cd /w
if [ "$(bun --version 2>/dev/null)" != "1.4.4" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4" > /tmp/bun-install.log 2>&1 || { tail -5 /tmp/bun-install.log; exit 1; }
  export PATH="$HOME/.bun/bin:$PATH"
fi
echo "bun $(bun --version), node $(node --version), $(nproc) cpus"
bun install --frozen-lockfile > /tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
echo "######## bun build --help: trim / minify / bytecode flags"
bun build --help 2>&1 | grep -i -E "trim|minify|bytecode" | head -20
t=$(date +%s)
(bun run build:review && bun run build:hook) > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
echo "UI build $(( $(date +%s) - t )) s"
mkdir -p out
echo "######## dist files"
ls -la apps/hook/dist apps/hook/dist/diagram-engine apps/hook/dist/sem-diff | awk '{print $5, $9}'

BASE=(--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --format=esm --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true)
compile() { # label target extra-flags...
  local label=$1 target=$2; shift 2
  local s=$(date +%s)
  bun build apps/hook/server/index.ts "${BASE[@]}" "$@" --target=bun-$target --outfile "out/$label-${target%-baseline}" > "/tmp/c-$label-$target.log" 2>&1 || { echo "COMPILE FAIL $label $target"; tail -20 "/tmp/c-$label-$target.log"; }
  echo "compiled $label $target in $(( $(date +%s) - s )) s"
}
for tg in darwin-arm64 linux-x64-baseline; do
  compile base $tg --bytecode
  compile nobc $tg
  compile min $tg --bytecode --minify
done
compile base windows-x64-baseline --bytecode

echo "######## Bun runtime alone and paste binaries"
echo 'console.log(1)' > /tmp/empty.ts
for tg in darwin-arm64 linux-x64-baseline; do
  bun build /tmp/empty.ts --compile --target=bun-$tg --outfile "out/empty-${tg%-baseline}" > /dev/null 2>&1
  bun build apps/paste-service/targets/bun.ts --compile --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --target=bun-$tg --outfile "out/paste-${tg%-baseline}" > /dev/null 2>&1
done
bun build /tmp/empty.ts --compile --target=bun-windows-x64-baseline --outfile out/empty-windows-x64.exe > /dev/null 2>&1

echo "######## embedded files in the linux binary"
grep -a -o '/\$bunfs/root/[A-Za-z0-9._/-]*' out/base-linux-x64 | sort -u | head -80

echo "######## server bundle (no minify), by package"
bun build apps/hook/server/index.ts --target=bun --format=esm --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true --outdir /tmp/srv > /tmp/srv.log 2>&1 || tail -5 /tmp/srv.log
ls -la /tmp/srv | awk '{print $5, $9}'
bun scratch-size/server-parts.ts /tmp/srv/index.js
for v in "bc --bytecode" "minbc --bytecode --minify" "min --minify"; do
  set -- $v; n=$1; shift
  bun build apps/hook/server/index.ts --target=bun --format=esm "$@" --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true --outdir /tmp/srv-$n > /tmp/srv-$n.log 2>&1 || tail -5 /tmp/srv-$n.log
  echo "-- $n:"; ls -la /tmp/srv-$n | grep -E "\.(js|jsc)$" | awk '{print $5, $9}'
done

echo "######## page analysis"
bun scratch-size/analyze.ts 2>&1

echo "######## variant: zstd pages + diagram engine + wasm"
perl -0pi -e 's#"\.\./dist/(index|review|inbox)\.html"#"../dist/$1.html.zst"#g; s#readFileSync\(path as string, "utf8"\)#new TextDecoder().decode(Bun.zstdDecompressSync(readFileSync(path as string)))#' apps/hook/server/index.ts
perl -0pi -e 's#(/dist/diagram-engine/\w+\.js)"#$1.zst"#g; s#return Bun\.file\(path\)\.text\(\);#return new TextDecoder().decode(Bun.zstdDecompressSync(await Bun.file(path).bytes()));#' apps/hook/server/diagram-engine.ts
perl -0pi -e 's#(/dist/sem-diff/[\w.-]+\.wasm)"#$1.zst"#g; s#return Bun\.file\(path\)\.bytes\(\);#return Bun.zstdDecompressSync(await Bun.file(path).bytes());#' apps/hook/server/sem-diff.ts
grep -c "zst" apps/hook/server/index.ts apps/hook/server/diagram-engine.ts apps/hook/server/sem-diff.ts
FILES=(apps/hook/dist/index.html apps/hook/dist/review.html apps/hook/dist/inbox.html apps/hook/dist/diagram-engine/*.js apps/hook/dist/sem-diff/*.wasm)
bun scratch-size/pack-files.ts zst "${FILES[@]}"
for tg in darwin-arm64 linux-x64-baseline; do
  compile zst $tg --bytecode
  compile zstmin $tg --bytecode --minify
done
compile zst windows-x64-baseline --bytecode
grep -a -o '/\$bunfs/root/[A-Za-z0-9._/-]*' out/zst-linux-x64 | sort -u | grep -c zst

echo "######## variant: brotli instead of zstd"
perl -0pi -e 's#\.zst"#.br"#g; s#Bun\.zstdDecompressSync\(#require("node:zlib").brotliDecompressSync(#g' apps/hook/server/index.ts apps/hook/server/diagram-engine.ts apps/hook/server/sem-diff.ts
grep -c "brotli" apps/hook/server/index.ts apps/hook/server/diagram-engine.ts apps/hook/server/sem-diff.ts
bun scratch-size/pack-files.ts br "${FILES[@]}"
for tg in darwin-arm64 linux-x64-baseline; do compile br $tg --bytecode; done

echo "######## sizes: disk, gzip -9 -n, tar | xz -9 -T2 (as the release makes them)"
cat > /tmp/size1.sh <<'SH'
f=$1; cd /w/out
d=$(stat -c %s "$f"); g=$(gzip -9 -n -c "$f" | wc -c); x=$(tar --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - "$f" | xz -9 -T2 | wc -c)
printf "%s %.2f %.2f %.2f\n" "$f" "$(echo "$d/1000000" | bc -l)" "$(echo "$g/1000000" | bc -l)" "$(echo "$x/1000000" | bc -l)"
SH
chmod +x /tmp/size1.sh
echo "file disk_MB gz_MB txz_MB"
ls out | xargs -P 8 -n 1 /tmp/size1.sh | sort

echo "######## speed (linux-x64, this machine, ${RUNS:-10} runs, round robin)"
if ! node -e "require('/w/node_modules/@playwright/test').chromium.launch().then(b=>b.close())" > /tmp/pw.log 2>&1; then
  (npx playwright install --with-deps chromium || npx playwright install chromium) > /tmp/pwi.log 2>&1; tail -2 /tmp/pwi.log
fi
chmod +x out/*-linux-x64
RUNS=${RUNS:-10} node scratch-size/speed.cjs /w/out/speed.json base=/w/out/base-linux-x64 nobc=/w/out/nobc-linux-x64 min=/w/out/min-linux-x64 zst=/w/out/zst-linux-x64 zstmin=/w/out/zstmin-linux-x64 br=/w/out/br-linux-x64 2>&1 | tail -60
echo done
