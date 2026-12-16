#!/usr/bin/env bash
set -uo pipefail
cd /w
if [ "$(bun --version 2>/dev/null)" != "1.4.4" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4" > /tmp/bun-install.log 2>&1 || { tail -5 /tmp/bun-install.log; exit 1; }
  export PATH="$HOME/.bun/bin:$PATH"
fi
bun install --frozen-lockfile > /tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
if ! node -e "require('/w/node_modules/@playwright/test').chromium.launch().then(b=>b.close())" > /tmp/pw.log 2>&1; then
  (npx playwright install --with-deps chromium || npx playwright install chromium) > /tmp/pwi.log 2>&1; tail -2 /tmp/pwi.log
fi
echo "######## Accept-Encoding from Chromium on plain http loopback"; node scratch-size/accept.cjs
(bun run build:review && bun run build:hook) > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
echo "######## download dedupe: the three pages in one tar.xz vs each alone"
cd apps/hook/dist
for f in index.html review.html inbox.html; do printf "%s xz-9 alone %s\n" $f $(xz -9 -T2 -c $f | wc -c); done
printf "three in one tar xz-9: %s\n" $(tar -cf - index.html review.html inbox.html | xz -9 -T2 | wc -c)
printf "three in one tar gzip-9: %s ; each gzip-9 summed: %s\n" $(tar -cf - index.html review.html inbox.html | gzip -9 | wc -c) $(( $(gzip -9 -c index.html | wc -c) + $(gzip -9 -c review.html | wc -c) + $(gzip -9 -c inbox.html | wc -c) ))
cd /w
echo "######## shared pack and per-asset gzip"
bun scratch-size/analyze2.ts
