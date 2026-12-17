#!/bin/sh
set -eu
bun install --frozen-lockfile >/dev/null
bunx tsc --noEmit -p packages/inbox/tsconfig.json 2>&1 | head -30 || true
bun run build:review >/dev/null
bun run build:hook >/dev/null
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator
bunx playwright install chromium >/dev/null 2>&1 || true
(cd apps/inbox && node --max-old-space-size=4096 node_modules/vite/bin/vite.js build -c vite.try.config.ts) 2>&1 | grep -E "SIZES|built in|kB|rror" | tail -20
ls -l .local/try-build/
VIEW=1900x1000 OUT=.local/grade-shots bun run scripts/decide-grade.ts
VIEW=1440x900 OUT=.local/grade-shots-1440 bun run scripts/decide-grade.ts
