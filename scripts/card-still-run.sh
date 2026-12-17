#!/bin/sh
set -eu
bun install --frozen-lockfile >/dev/null
bunx tsc --noEmit -p packages/inbox/tsconfig.json 2>&1 | head -20 || true
DOM_TESTS=1 bun test packages/core/inbox-question-alone.test.ts packages/inbox/decisionCardContract.test.tsx packages/inbox/decisionMode.test.tsx 2>&1 | grep -E "^\(fail\)|pass$|fail$|error:" | tail -20 || true
bun run build:review >/dev/null
bun run build:hook >/dev/null
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator
bunx playwright install chromium >/dev/null 2>&1 || true
bun run test:e2e:inbox -- tests/e2e/inbox-decide-prose.spec.ts 2>&1 | tail -60
