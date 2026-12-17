#!/bin/sh
set -eu
bun install --frozen-lockfile >/dev/null


bun run build:review >/dev/null
bun run build:hook >/dev/null
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator
bunx playwright install chromium >/dev/null 2>&1 || true
bun run test:e2e:inbox -- tests/e2e/inbox-decide-prose.spec.ts 2>&1 | tail -60
