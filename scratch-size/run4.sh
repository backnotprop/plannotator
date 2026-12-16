#!/usr/bin/env bash
# Size study, part 4 (scratch): every variant's size and download size, and speed incl. the Inbox, one machine.
set -uo pipefail
cd /w
if [ "$(bun --version 2>/dev/null)" != "1.4.4" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4" > /tmp/bun-install.log 2>&1 || { tail -5 /tmp/bun-install.log; exit 1; }
  export PATH="$HOME/.bun/bin:$PATH"
fi
echo "bun $(bun --version), node $(node --version), $(nproc) cpus, $(uname -m)"
bun install --frozen-lockfile > /tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
(bun run build:review && bun run build:hook) > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
mkdir -p out
BASE=(--compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --format=esm --define '__CLI_VERSION__="0.29.99"' --define __PLANNOTATOR_RELEASE__=true)
compile() { local label=$1 target=$2; shift 2; bun build apps/hook/server/index.ts "${BASE[@]}" "$@" --target=bun-$target --outfile "out/$label-${target%-baseline}" > "/tmp/c-$label-$target.log" 2>&1 || { echo "COMPILE FAIL $label $target"; tail -20 "/tmp/c-$label-$target.log"; }; }
for tg in darwin-arm64 linux-x64-baseline; do
  compile base $tg --bytecode
  compile nobc $tg
  compile min $tg --bytecode --minify
  compile d1 $tg --bytecode --bytecode-depth=1
  compile d2 $tg --bytecode --bytecode-depth=2
done
compile base windows-x64-baseline --bytecode
echo 'console.log(1)' > /tmp/empty.ts
for tg in darwin-arm64 linux-x64-baseline windows-x64-baseline; do
  bun build /tmp/empty.ts --compile --target=bun-$tg --outfile "out/empty-${tg%-baseline}" > /dev/null 2>&1
  bun build apps/paste-service/targets/bun.ts --compile --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --target=bun-$tg --outfile "out/paste-${tg%-baseline}" > /dev/null 2>&1
done
# zstd: pages, diagram engine and wasm stored compressed, unpacked on first read
perl -0pi -e 's#"\.\./dist/(index|review|inbox)\.html"#"../dist/$1.html.zst"#g; s#readFileSync\(path as string, "utf8"\)#new TextDecoder().decode(Bun.zstdDecompressSync(readFileSync(path as string)))#' apps/hook/server/index.ts
perl -0pi -e 's#(/dist/diagram-engine/\w+\.js)"#$1.zst"#g; s#return Bun\.file\(path\)\.text\(\);#return new TextDecoder().decode(Bun.zstdDecompressSync(await Bun.file(path).bytes()));#' apps/hook/server/diagram-engine.ts
perl -0pi -e 's#(/dist/sem-diff/[\w.-]+\.wasm)"#$1.zst"#g; s#return Bun\.file\(path\)\.bytes\(\);#return Bun.zstdDecompressSync(await Bun.file(path).bytes());#' apps/hook/server/sem-diff.ts
FILES=(apps/hook/dist/index.html apps/hook/dist/review.html apps/hook/dist/inbox.html apps/hook/dist/diagram-engine/*.js apps/hook/dist/sem-diff/*.wasm)
bun scratch-size/pack-files.ts zst "${FILES[@]}"
for tg in darwin-arm64 linux-x64-baseline windows-x64-baseline; do
  compile zst $tg --bytecode
  compile zstd2 $tg --bytecode --bytecode-depth=2
  compile all $tg --bytecode --bytecode-depth=2 --minify
done
grep -a -c 'html\.zst' out/zst-linux-x64
perl -0pi -e 's#\.zst"#.br"#g; s#Bun\.zstdDecompressSync\(#require("node:zlib").brotliDecompressSync(#g' apps/hook/server/index.ts apps/hook/server/diagram-engine.ts apps/hook/server/sem-diff.ts
bun scratch-size/pack-files.ts br "${FILES[@]}"
for tg in darwin-arm64 linux-x64-baseline; do compile br $tg --bytecode; done

echo "######## sizes: disk, gzip -9 -n, tar | xz -9 -T2 (as the release makes them), MB = 10^6 bytes"
cat > /tmp/size1.sh <<'SH'
f=$1; cd /w/out
d=$(stat -c %s "$f"); g=$(gzip -9 -n -c "$f" | wc -c); x=$(tar --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - "$f" | xz -9 -T2 | wc -c)
awk -v f="$f" -v d="$d" -v g="$g" -v x="$x" 'BEGIN { printf "%s %.2f %.2f %.2f\n", f, d/1e6, g/1e6, x/1e6 }'
SH
chmod +x /tmp/size1.sh
echo "file disk_MB gz_MB txz_MB"
ls out | xargs -P 6 -n 1 /tmp/size1.sh | sort

echo "######## does the zstd binary serve sem-diff and the diagram engine? (strings present)"
grep -a -o '/\$bunfs/root/[A-Za-z0-9._/-]*' out/zst-linux-x64 | sort -u | head -40

echo "######## speed (linux-x64, this machine, round robin)"
if ! node -e "require('/w/node_modules/@playwright/test').chromium.launch().then(b=>b.close())" > /tmp/pw.log 2>&1; then
  (npx playwright install --with-deps chromium || npx playwright install chromium) > /tmp/pwi.log 2>&1; tail -2 /tmp/pwi.log
fi
chmod +x out/*-linux-x64
RUNS=${RUNS:-10} node scratch-size/speed.cjs /w/out/speed4.json base=/w/out/base-linux-x64 d1=/w/out/d1-linux-x64 d2=/w/out/d2-linux-x64 min=/w/out/min-linux-x64 zst=/w/out/zst-linux-x64 br=/w/out/br-linux-x64 zstd2=/w/out/zstd2-linux-x64 all=/w/out/all-linux-x64 2>&1 | grep -v "^round" | tail -40
echo done
