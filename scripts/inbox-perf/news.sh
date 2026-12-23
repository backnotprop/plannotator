#!/usr/bin/env bash
# Builds the window with its names kept, seeds a world once, then runs news.ts with each line of arguments given (news.sh "<name> <args>" ...). Results: .local/news-<name>.json
set -euo pipefail
perl -pi -e "s/esbuild: \{ charset: 'ascii' \}/esbuild: { charset: 'ascii', minifyIdentifiers: false, minifySyntax: true, minifyWhitespace: true }/" apps/inbox/vite.config.ts
grep -q "minifyIdentifiers: false" apps/inbox/vite.config.ts
mkdir -p .local/tls
[ -f apps/inbox/dist/index.html ] || bun run --cwd apps/inbox build > .local/build.log 2>&1 || { tail -40 .local/build.log; exit 1; }
[ -f .local/tls/key.pem ] || openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=127.0.0.1 -keyout .local/tls/key.pem -out .local/tls/cert.pem 2> /dev/null
seed="$(mktemp -d "${TMPDIR:-/tmp}/inbox-news-seed-XXXX")"
trap 'rm -rf "$seed"' EXIT
bun scripts/inbox-perf/seed.ts --preset "${E2E_NEWS_PRESET:-steady}" --out "$seed" > /dev/null
for line in "$@"; do
  name="${line%% *}"
  # shellcheck disable=SC2086
  bun scripts/inbox-perf/news.ts --root "$seed" --out ".local/news-${name}.json" ${line#* }
done
